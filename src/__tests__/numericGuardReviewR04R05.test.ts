import { describe, expect, test } from 'vitest';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';
import { MAX_REPAIR_CALLS, runTargetedRepair } from '../workspace/ai/targetedRepair';
import type { VerificationViolation } from '../domain/verification/types';

interface StepARows {
  adrRows: unknown[];
  suspectRows: unknown[];
  concomRows: unknown[];
}

function suspiciousRow(over: Record<string, unknown> = {}) {
  return {
    drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '50mg', freq: '1', interval: '1',
    startDate: '2026-09-01', endDate: '', indication: '합성 적응증', meddraCode: '',
    action: '투여중지', rechallenge: '모름', lot: '', ...over,
  };
}

describe('R04 — targetedRepair 부분 교정·행 식별 안정성', () => {
  const raw = '2026-09-01 합성약 A 50mg 투여 후 발진.';
  const doc = indexEmrLocal(raw, 'case_r04', { referenceDate: '2026-12-01' });
  const verify = (rows: StepARows) => verifyNumericFormulationGuard({
    rawText: raw,
    spans: doc.spans,
    adrRows: rows.adrRows as never,
    suspectRows: rows.suspectRows as never,
    concomRows: rows.concomRows as never,
  }).violations.filter((item) => item.severity === 'error');

  test('같은 행의 용량만 고치는 부분 수리를 채택하고 남은 날짜 오류만 보류한다', async () => {
    const candidate = suspiciousRow({ doseNote: '999mg', startDate: '2026-09-09' });
    const original = verify({ adrRows: [], suspectRows: [candidate], concomRows: [] });
    expect(original.filter((item) => item.details?.field === 'doseNote')).toHaveLength(1);
    expect(original.filter((item) => item.details?.field === 'startDate')).toHaveLength(1);
    const working: StepARows = {
      adrRows: [],
      suspectRows: [suspiciousRow({ doseNote: '50mg', startDate: '2026-09-01' })],
      concomRows: [],
    };
    let calls = 0;
    const repaired = await runTargetedRepair<StepARows>({
      input: { stage: 'A', violations: original, rows: { suspectRows: [candidate] }, spans: doc.spans },
      initial: { adrRows: [], suspectRows: [candidate], concomRows: [] },
      repair: async () => {
        calls += 1;
        return { adrRows: [], suspectRows: [suspiciousRow({ doseNote: '50mg', startDate: '2026-09-09' })], concomRows: [] };
      },
      verify,
    });
    expect(calls).toBe(MAX_REPAIR_CALLS);
    expect(repaired.rejectedReason).toBeUndefined();
    expect((repaired.result.suspectRows[0] as Record<string, unknown>).doseNote).toBe('50mg');
    expect(repaired.violations.some((item) => item.details?.field === 'doseNote')).toBe(false);
    expect(repaired.violations.some((item) => item.details?.field === 'startDate')).toBe(true);

    const quarantined = quarantineStructuredRows(repaired.result, repaired.violations, working);
    const row = quarantined.rows.suspectRows?.[0] as Record<string, unknown> | undefined;
    expect(row?.doseNote).toBe('50mg');
    expect(row?.startDate).not.toBe('2026-09-09');
    expect(quarantined.quarantined.every((item) => item.field === 'startDate')).toBe(true);
  });

  test('정상 필드 문구 정리와 행 순서 변경은 새 오류로 보지 않는다', async () => {
    const rawTwo = '2026-09-01 합성약 A 50mg 투여 후 발진. ANC 420/µL. 합성약 B 10mg 투여. CK 120.';
    const docTwo = indexEmrLocal(rawTwo, 'case_r04_two', { referenceDate: '2026-12-01' });
    const rowsA = [
      suspiciousRow({ drug: '합성약 A', doseNote: '999mg', indication: '기존 표시' }),
      { ...suspiciousRow({ drug: '합성약 B', doseNote: '10mg' }), doseNote: '777mg' },
    ];
    const violationsTwo = verifyNumericFormulationGuard({
      rawText: rawTwo,
      spans: docTwo.spans,
      suspectRows: rowsA as never,
    }).violations.filter((item) => item.severity === 'error');
    expect(violationsTwo.length).toBeGreaterThanOrEqual(2);
    const reordered = await runTargetedRepair<StepARows>({
      input: { stage: 'A', violations: violationsTwo, rows: { suspectRows: rowsA }, spans: docTwo.spans },
      initial: { adrRows: [], suspectRows: rowsA, concomRows: [] },
      repair: async () => ({
        adrRows: [],
        suspectRows: [
          suspiciousRow({ drug: '합성약 B', doseNote: '777mg', indication: '정리된 표시' }),
          suspiciousRow({ drug: '합성약 A', doseNote: '50mg', indication: '정리된 표시' }),
        ],
        concomRows: [],
      }),
      verify: (value) => verifyNumericFormulationGuard({
        rawText: rawTwo,
        spans: docTwo.spans,
        suspectRows: value.suspectRows as never,
      }).violations.filter((item) => item.severity === 'error'),
    });
    // 남아 있는 B 오류는 원래 있던 오류 수를 넘지 않으면 순서·문구 변경만으로 거절하지 않는다.
    expect(reordered.rejectedReason).toBeUndefined();
    expect(reordered.result.suspectRows.map((row) => (row as Record<string, unknown>).drug)).toEqual(['합성약 B', '합성약 A']);
    expect(reordered.violations).toHaveLength(1);
    expect(reordered.violations[0].details).toMatchObject({ kind: 'suspect', rowKey: '합성약 B', field: 'doseNote', value: '777mg' });
  });

  test('오류를 다른 잘못된 날짜 값으로 바꾸면 총수가 줄어도 거절한다', async () => {
    const candidate = suspiciousRow({ doseNote: '999mg', startDate: '2026-09-09' });
    const original = verify({ adrRows: [], suspectRows: [candidate], concomRows: [] });
    const rejected = await runTargetedRepair<StepARows>({
      input: { stage: 'A', violations: original, rows: { suspectRows: [candidate] }, spans: doc.spans },
      initial: { adrRows: [], suspectRows: [candidate], concomRows: [] },
      repair: async () => ({
        adrRows: [],
        suspectRows: [suspiciousRow({ doseNote: '50mg', startDate: '2026-09-99' })],
        concomRows: [],
      }),
      verify,
    });
    expect(rejected.rejectedReason).toBe('new_error_introduced');
    expect((rejected.result.suspectRows[0] as Record<string, unknown>).doseNote).toBe('999mg');
  });

  test('같은 이름의 다른 회차로 옮긴 오류와 안정 식별이 안 되는 중복 행은 거절한다', async () => {
    const original: VerificationViolation = {
      code: 'V3', severity: 'error', message: 'A ANC 240',
      details: {
        kind: 'adr', rowIndex: 0, rowKey: '발진', field: 'timeNote', analyte: 'ANC', value: '240/ul',
        reason: 'contradiction', citedSpanIds: ['S1'],
      },
    };
    const moved: VerificationViolation = {
      ...original,
      details: { ...original.details, rowIndex: 1, citedSpanIds: ['S2'] },
    };
    const rejected = await runTargetedRepair<{ rows: string[] }>({
      input: {
        stage: 'A',
        violations: [original],
        rows: {
          adrRows: [
            { term: '발진', timeNote: 'ANC 240/µL', startDate: '2026-12-01', evidenceSpans: [{ spanId: 'S1' }] },
            { term: '발진', timeNote: 'ANC 420/µL', startDate: '2026-12-02', evidenceSpans: [{ spanId: 'S2' }] },
          ],
        },
      },
      initial: { rows: ['A'] },
      repair: async () => ({ rows: ['B'] }),
      verify: () => [moved],
    });
    expect(rejected.rejectedReason).toBe('new_error_introduced');
    expect(rejected.result).toEqual({ rows: ['A'] });

    const ambiguous: VerificationViolation = {
      code: 'V3', severity: 'error', message: '합성약 A 999mg',
      details: { kind: 'suspect', rowIndex: 0, rowKey: '합성약 A', field: 'doseNote', value: '999mg', reason: 'dosage' },
    };
    const unstable = await runTargetedRepair<StepARows>({
      input: {
        stage: 'A',
        violations: [ambiguous],
        rows: {
          suspectRows: [
            suspiciousRow({ doseNote: '999mg', startDate: '2026-09-01' }),
            suspiciousRow({ doseNote: '50mg', startDate: '2026-09-02' }),
          ],
        },
      },
      initial: { adrRows: [], suspectRows: [suspiciousRow({ doseNote: '999mg', startDate: '2026-09-01' })], concomRows: [] },
      repair: async () => ({ adrRows: [], suspectRows: [suspiciousRow({ doseNote: '50mg', startDate: '2026-09-01' })], concomRows: [] }),
      verify: () => [],
    });
    expect(unstable.rejectedReason).toBeTruthy();
    expect((unstable.result.suspectRows[0] as Record<string, unknown>).doseNote).toBe('999mg');

    const sameSpanRows = [
      { ...suspiciousRow({ doseNote: '999mg', startDate: '2026-09-01' }), evidenceSpans: [{ spanId: 'S1' }] },
      { ...suspiciousRow({ doseNote: '50mg', startDate: '2026-09-02' }), evidenceSpans: [{ spanId: 'S1' }] },
    ];
    const sameSpanOriginal: VerificationViolation = {
      ...ambiguous,
      details: { ...ambiguous.details, citedSpanIds: ['S1'] },
    };
    const sameSpan = await runTargetedRepair<StepARows>({
      input: { stage: 'A', violations: [sameSpanOriginal], rows: { suspectRows: sameSpanRows } },
      initial: { adrRows: [], suspectRows: [sameSpanRows[0]], concomRows: [] },
      repair: async () => ({ adrRows: [], suspectRows: [sameSpanRows[0]], concomRows: [] }),
      verify: () => [],
    });
    expect(sameSpan.rejectedReason).toBe('unstable_row_identity');
  });
});

describe('R05 — 상대 기간의 사건 문맥과 기준일', () => {
  const source = '2026-03-01 합성약 A 투약 시작. 2026-03-04 발진 발생.';

  test('사건이 상대 표현 앞뒤와 행 필드에 명시되면 인정한다', () => {
    for (const opinion of [
      '투약 3일 후 발진이 발생했다.',
      '발진은 투약 3일 후 발생함.',
      '합성약 A 투약 3일 후 발진이 발생했다.',
    ]) {
      const result = verifyNumericFormulationGuard({ rawText: source, opinion });
      expect(result.violations.filter((item) => item.details?.reason === 'relative_date'), opinion).toEqual([]);
    }
    const row = verifyNumericFormulationGuard({
      rawText: source,
      adrRows: [{ term: '발진', startDate: '2026-03-04', endDate: '', timeNote: '투약 3일 후', outcome: '', sae: '비중대' }],
    });
    expect(row.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);
  });

  test('중간에 무관한 경과 문장이 있어도 날짜 쌍과 사건 문맥이 명확하면 인정한다', () => {
    const spaced = '2026-03-01 합성약 A 투약 시작. 활력징후 안정. 2026-03-04 발진 발생.';
    const result = verifyNumericFormulationGuard({ rawText: spaced, opinion: '투약 3일 후 발진이 발생했다.' });
    expect(result.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);
  });

  test('무관한 날짜쌍·다른 약 회차·반대 방향·불명확한 기준일은 보류한다', () => {
    const unrelatedDatePair = verifyNumericFormulationGuard({
      rawText: '2026-03-01 검사 시행. 2026-03-04 발진 발생.',
      opinion: '투약 3일 후 발진이 발생했다.',
    });
    expect(unrelatedDatePair.violations.some((item) => item.details?.reason === 'relative_date')).toBe(true);

    const otherDrug = '2026-03-01 합성약 A 투약. 2026-03-04 합성약 B 투약. 2026-03-07 발진 발생.';
    expect(verifyNumericFormulationGuard({
      rawText: otherDrug,
      opinion: '합성약 A 투약 3일 후 발진이 발생했다.',
    }).violations.some((item) => item.details?.reason === 'relative_date')).toBe(true);
    expect(verifyNumericFormulationGuard({
      rawText: otherDrug,
      opinion: '합성약 B 투약 3일 후 발진이 발생했다.',
    }).violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);

    expect(verifyNumericFormulationGuard({
      rawText: source,
      opinion: '발진 3일 후 투약이 시작되었다.',
    }).violations.some((item) => item.details?.reason === 'relative_date')).toBe(true);

    expect(verifyNumericFormulationGuard({
      rawText: '합성약 A 투약 후 발진이 발생했다.',
      opinion: '투약 3일 후 발진이 발생했다.',
    }).violations.some((item) => item.details?.reason === 'relative_date')).toBe(true);

    expect(verifyNumericFormulationGuard({
      rawText: '2026-03-01 발진, 2026-03-04 투여.',
      opinion: '투여 3일 후 발진이 발생했다.',
    }).violations.some((item) => item.details?.reason === 'relative_date')).toBe(true);
  });

  test('이내·경은 확정 날짜로 파생하지 않고 째 상대 날짜도 사건 문맥과 함께 검증한다', () => {
    for (const source of ['2026-03-01 투여 시작. 3일 이내 발진.', '2026-03-01 투여 시작. 3일경 발진.']) {
      const derived = verifyNumericFormulationGuard({ rawText: source, opinion: '2026-03-04 발진이 발생했다.' });
      expect(derived.violations.some((item) => item.details?.reason === 'date' && item.message.includes('2026-03-04')), source).toBe(true);
    }
    const ordinal = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 후 3일째 발진 발생.',
      opinion: '투여 3일째 발진이 발생했다.',
    });
    expect(ordinal.violations.filter((item) => item.details?.reason === 'relative_date')).toEqual([]);
    const ordinalChanged = verifyNumericFormulationGuard({
      rawText: '2026-03-01 투여 후 3일째 발진 발생.',
      opinion: '투여 99일째 발진이 발생했다.',
    });
    expect(ordinalChanged.violations.some((item) => item.details?.reason === 'relative_date' && item.message.includes('99일후'))).toBe(true);
  });
});
