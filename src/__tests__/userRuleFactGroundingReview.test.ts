import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase } from '../types/adr';
import { holdUngroundedNumbers } from './support/reviewPath';
import { applyParsedReview } from '../workspace/reviewResult';

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_fact_grounding',
    isBlank: false,
    rawEmr: '합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.',
    detail: '합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.',
    suspectRows: [{
      drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
      freq: '1', interval: '1', startDate: '2026-11-01', endDate: '2026-11-02',
      indication: '합성 적응증', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
    }],
    adrRows: [{
      term: '발진', meddra: '', startDate: '2026-11-01', endDate: '2026-11-03',
      timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
    }],
    ...over,
  };
}

function sourceCase(rawEmr: string, over: Partial<AdrCase> = {}): AdrCase {
  return caseWith({ rawEmr, detail: rawEmr, ...over });
}

function drugs(...names: string[]): AdrCase['suspectRows'] {
  return names.map((drug, index) => ({
    drug, kpicQuery: drug, dose: '1', doseNote: '', freq: '1', interval: '1',
    startDate: `2026-11-0${index + 1}`, endDate: '', indication: '합성 적응증',
    meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
  }));
}

describe('R01 — 원문 관측값의 비교 방향·단위 보존과 참고 기준 분리', () => {
  const observed = sourceCase('합성약 A 10mg 투여 후 발진. ANC 500/µL 미만. 체온 39.0°C 이상. AST 300 U/L 초과.');

  test('원문과 후보가 같은 비교 방향·단위·값이면 유지하고 기호·한영 비교어를 같은 원칙으로 본다', () => {
    const same = holdUngroundedNumbers(observed, {
      opinion: 'ANC 500/µL 미만, 체온 39.0°C 이상, AST 300 U/L 초과로 확인되었다.',
      detail: 'ANC 500/mm³ 미만이며 체온 39.0°C 이상, AST 300 U/L 초과이다.',
    } as never);
    expect(same.warnings).toEqual([]);
    expect(same.data.opinion).toContain('ANC 500/µL 미만');
    expect(same.data.detail).toContain('ANC 500/mm³ 미만');

    const symbol = holdUngroundedNumbers(observed, {
      opinion: 'ANC <500/mm³ 확인. 체온 ≥39.0°C 확인. AST >300 U/L 확인.',
    } as never);
    expect(symbol.warnings).toEqual([]);
    expect(symbol.data.opinion).toContain('<500/mm³');

    const englishSource = sourceCase('ANC below 500/µL 확인. 체온 39.0°C or higher 확인. AST 300 U/L or more 확인.');
    const english = holdUngroundedNumbers(englishSource, {
      opinion: 'ANC <500/µL 확인. 체온 39.0°C 이상 확인. AST 300 U/L 이상 확인.',
    } as never);
    expect(english.warnings).toEqual([]);
    expect(english.data.opinion).toContain('ANC <500/µL');
  });

  test('원문이 미만인 값을 정확히 그 수치로 확정하거나 방향을 바꾸면 값을 남기고 경고를 낸다', () => {
    const exact = holdUngroundedNumbers(observed, { opinion: 'ANC 500/µL 확인.' } as never);
    expect(exact.data.opinion).toBe('ANC 500/µL 확인.');
    expect(exact.warnings.length).toBeGreaterThan(0);
    const temp = holdUngroundedNumbers(observed, { opinion: '체온 39.0°C 확인.' } as never);
    expect(temp.data.opinion).toBe('체온 39.0°C 확인.');
    expect(temp.warnings.length).toBeGreaterThan(0);
    const row = holdUngroundedNumbers(observed, {
      adrRows: [{ ...observed.adrRows[0], timeNote: 'ANC 500/µL' }],
    } as never);
    expect(row.data.adrRows?.[0].timeNote).toBe('ANC 500/µL');
    expect(row.warnings.length).toBeGreaterThan(0);
  });

  test('원문에 없는 한국어·영문 비교 표현과 무관한 비교어 옆의 수치는 경고를 남긴다', () => {
    const base = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    for (const opinion of [
      '환자 ANC 500/mm³ 미만으로 확인됨.',
      '용량 999mg 이상 투여됨.',
      'ANC <500/mm³로 확인되며 3일 이상 지속됨.',
      '환자 ANC 420/mm³ 미만으로 확인됨.',
      'ANC below 500/µL 확인.',
    ]) {
      const guarded = holdUngroundedNumbers(base, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBe(opinion);
      expect(guarded.warnings.length, opinion).toBeGreaterThan(0);
    }
  });

  test('원문에 인용된 참고 기준은 환자 관측값으로 승격되지 않고 참고 기준 언급은 정상 의견을 유지한다', () => {
    const referenceOnly = sourceCase('정상 참고 ANC <500/µL. 합성약 A 10mg 투여 후 발진.');
    for (const opinion of ['ANC 500/µL 확인.', 'ANC <500/µL 확인.', '환자 ANC 500/mm³ 미만으로 확인됨.']) {
      expect(verifyNumericFormulationGuard({ rawText: referenceOnly.rawEmr, opinion }).violations, opinion).toEqual([
        expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
      ]);
      const guarded = holdUngroundedNumbers(referenceOnly, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBe(opinion);
    }
    const row = holdUngroundedNumbers(referenceOnly, {
      adrRows: [{ ...referenceOnly.adrRows[0], timeNote: 'ANC <500/µL' }],
    } as never);
    expect(row.data.adrRows?.[0].timeNote).toBe('ANC <500/µL');
    expect(row.warnings.length).toBeGreaterThan(0);

    const observation = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    const mixed = holdUngroundedNumbers(observation, {
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC <500/µL 기준에 해당하지 않으며 ANC 420/µL로 확인되었다.',
    } as never);
    expect(mixed.warnings).toEqual([]);
    expect(mixed.data.opinion).toContain('ANC 420/µL');
    expect(mixed.data.detail).toContain('ANC 420/µL');
    const referenceRow = holdUngroundedNumbers(observation, {
      adrRows: [{ ...observation.adrRows[0], timeNote: 'ANC <500/µL' }],
    } as never);
    expect(referenceRow.data.adrRows?.[0].timeNote).toBe('ANC <500/µL');
    expect(referenceRow.warnings.length).toBeGreaterThan(0);
  });
});

describe('R01 후속 — 쉼표 소수·별도 참고범위·도구별 빈도 경계', () => {
  test('쉼표가 있는 소수 수치를 구분하고 뒤에 별도로 적힌 참고범위가 앞 관측값을 가리지 않는다', () => {
    const decimal = sourceCase('합성약 A 10mg 투여 후 발진. ANC 1,000.5 확인.');
    expect(holdUngroundedNumbers(decimal, { opinion: 'ANC 1,000.5 확인.' } as never).warnings).toEqual([]);
    const wrongDecimal = holdUngroundedNumbers(decimal, { opinion: 'ANC 1,000.9 확인.' } as never);
    expect(wrongDecimal.data.opinion).toBe('ANC 1,000.9 확인.');
    expect(wrongDecimal.warnings.length).toBeGreaterThan(0);

    const rangeAfter = sourceCase('합성약 A 10mg 투여 후 발진. ANC 900, 정상 범위 1500 이상.');
    const kept = holdUngroundedNumbers(rangeAfter, { opinion: 'ANC 900 확인. 정상 범위 1500 이상은 참고 기준이다.' } as never);
    expect(kept.warnings).toEqual([]);
    expect(kept.data.opinion).toContain('ANC 900 확인');
    const rangeWrong = holdUngroundedNumbers(rangeAfter, { opinion: 'ANC 1500 이상 확인.' } as never);
    expect(rangeWrong.data.opinion).toBe('ANC 1500 이상 확인.');
    expect(rangeWrong.warnings.length).toBeGreaterThan(0);
  });

  test('비교기호가 붙은 체중·신장 메타값은 정확한 수치를 근거로 보완하지 않고 표의 약물별 용량 교환을 막는다', () => {
    const metaCase = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진.',
      detail: '합성약 A 10mg 투여 후 발진.',
      meta: [{ k: '체중', v: '<70 kg' }, { k: '신장', v: '>=165 cm' }],
    });
    const boundedMeta = holdUngroundedNumbers(metaCase, { patient: { weight: '70', height: '165' } } as never);
    expect(boundedMeta.data.patient?.weight).toBe('70');
    expect(boundedMeta.warnings.length).toBeGreaterThanOrEqual(2);
    const bareMeta = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진.',
      detail: '합성약 A 10mg 투여 후 발진.',
      meta: [{ k: '체중', v: '70' }, { k: '신장', v: '165' }],
    });
    expect(holdUngroundedNumbers(bareMeta, { patient: { weight: '70', height: '165' } } as never).data.patient?.weight).toBe('70');

    const table = caseWith({
      rawEmr: '합성약 A와 합성약 B 복용 후 발진.',
      detail: '합성약 A와 합성약 B 복용 후 발진.',
      suspectRows: drugs('합성약 A', '합성약 B').map((row) => ({
        ...row, doseNote: row.drug === '합성약 A' ? '5mg' : '10mg',
      })),
    });
    const swapped = holdUngroundedNumbers(table, {
      suspectRows: table.suspectRows.map((row) => ({
        ...row, doseNote: row.drug === '합성약 A' ? '10mg' : '5mg',
      })),
    } as never);
    expect(swapped.data.suspectRows?.find((row) => row.drug === '합성약 A')?.doseNote).toBe('5mg');
    expect(swapped.data.suspectRows?.find((row) => row.drug === '합성약 B')?.doseNote).toBe('10mg');
  });

});

describe('R03 · U04 — 일치하는 정상 행 유지', () => {
  test('복합제·제형·병용약·시점 차이와 일치하는 정상 행은 유지한다', () => {
    const working = sourceCase('합성약 A 20mg과 합성약 B 80mg 복용 후 발진.', { suspectRows: drugs('합성약 A', '합성약 B') });
    const good = holdUngroundedNumbers(working, {
      opinion: '합성약 A 20mg과 합성약 B 80mg 복용.',
      detail: '합성약 B 80mg 복용 후 합성약 A 20mg 투여.',
    } as never);
    expect(good.warnings).toEqual([]);
    expect(good.data.opinion).toContain('합성약 A 20mg');
  });
});

describe('U01 — 같은 문장·인용의 약물별 용량 귀속', () => {
  const working = sourceCase('합성약 A 20mg과 합성약 B 80mg 복용 후 발진.', { suspectRows: drugs('합성약 A', '합성약 B') });

  test('다른 약물의 용량과 문서 전체 숫자만으로 허용하지 않는다', () => {
    const valid = holdUngroundedNumbers(working, { opinion: '합성약 A 20mg 복용 후 발진.' } as never);
    expect(valid.warnings).toEqual([]);
    for (const opinion of ['합성약 A 80mg 복용 후 발진.', '합성약 A 90mg 복용 후 발진.', '합성약 B 20mg 복용 후 발진.']) {
      const guarded = holdUngroundedNumbers(working, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBe(opinion);
      expect(guarded.warnings.length, opinion).toBeGreaterThan(0);
    }
    const bValid = holdUngroundedNumbers(working, { opinion: '합성약 B 80mg 복용 후 발진.' } as never);
    expect(bValid.warnings).toEqual([]);
  });

  test('약물 순서 변경과 표 필드·복수 회차에서도 같은 귀속 원칙을 쓴다', () => {
    const reordered = sourceCase('합성약 B 80mg과 합성약 A 20mg 복용 후 발진.', { suspectRows: drugs('합성약 A', '합성약 B') });
    const wrongOrder = holdUngroundedNumbers(reordered, { opinion: '합성약 A 80mg 복용.' } as never);
    expect(wrongOrder.data.opinion).toBe('합성약 A 80mg 복용.');
    expect(wrongOrder.warnings.length).toBeGreaterThan(0);
    expect(holdUngroundedNumbers(reordered, { opinion: '합성약 A 20mg 복용.' } as never).warnings).toEqual([]);

    const rows = working.suspectRows.map((row) => ({ ...row })) as unknown[];
    const held = holdUngroundedNumbers(working, {
      suspectRows: rows.map((row) => {
        const record = row as Record<string, unknown>;
        return record.drug === '합성약 A' ? { ...record, doseNote: '80mg' } : { ...record, doseNote: '80mg' };
      }),
    } as never);
    const heldRows = held.data.suspectRows ?? [];
    expect(heldRows.find((row) => row.drug === '합성약 A')?.doseNote).toBe('80mg');
    expect(heldRows.find((row) => row.drug === '합성약 B')?.doseNote).toBe('80mg');
    expect(held.warnings.length).toBeGreaterThan(0);

    const rounds = sourceCase('합성약 A 20mg 2026-11-01 시작. 합성약 A 40mg 2026-11-10 시작.', {
      suspectRows: drugs('합성약 A'),
    });
    expect(holdUngroundedNumbers(rounds, { opinion: '합성약 A 20mg과 합성약 A 40mg 투여.' } as never).warnings).toEqual([]);
    const wrongRound = holdUngroundedNumbers(rounds, { opinion: '합성약 A 70mg 투여.' } as never);
    expect(wrongRound.data.opinion).toBe('합성약 A 70mg 투여.');
    expect(wrongRound.warnings.length).toBeGreaterThan(0);
  });
});

describe('U04 — B 사실 가드의 관측값·참고 수치·총량·빈도·증상 횟수 구분', () => {
  test('참고 기준과 관측값을 분리하고 정상 의견을 유지하며 참고 기준을 환자 값으로 저장하지 않는다', () => {
    const working = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    const guarded = holdUngroundedNumbers(working, {
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC 420/µL 확인. ANC <500/µL는 참고 기준이다.',
    } as never);
    expect(guarded.warnings).toEqual([]);
    expect(guarded.data.opinion).toContain('ANC 420/µL');
    expect(guarded.data.opinion).toContain('<500/µL는 참고 기준');
  });

  test('숫자만 일치하는 체중·신장은 차단하고 실제 체중·신장 근거가 있으면 유지한다', () => {
    const coincidental = sourceCase('합성약 A 70mg 투여 후 발진. ANC 165 확인.');
    const blocked = holdUngroundedNumbers(coincidental, { patient: { weight: '70', height: '165' } } as never);
    expect(blocked.data.patient?.weight).toBe('70');
    expect(blocked.data.patient?.height).toBe('165');
    expect(blocked.warnings.length).toBeGreaterThanOrEqual(2);

    const grounded = sourceCase('합성약 A 70mg 투여 후 발진. 체중 70kg, 신장 165cm.');
    const allowed = holdUngroundedNumbers(grounded, { patient: { weight: '70', height: '165' } } as never);
    expect(allowed.data.patient?.weight).toBe('70');
    expect(allowed.data.patient?.height).toBe('165');
    expect(allowed.warnings).toEqual([]);
  });

  test('근거 없는 점수 요약은 규칙 판정과 무관하게 자동 확정하지 않는다', () => {
    const working = sourceCase('합성약 A 10mg 투여 후 발진.');
    const guarded = holdUngroundedNumbers(working, {
      causality: {
        pairs: [
          { term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)', kor: '8점 (Probable)', naranjo: '8점 (Definite)' },
          {
            term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '3점 (Possible)',
            korItems: [{ id: 'k1', question: '합성 문항', answer: '예', points: 1 }],
            naranjoItems: [{ id: 'n1', question: '합성 문항', answer: '예', points: 1 }],
          },
        ],
      },
    } as never);
    expect(guarded.data.causality?.pairs?.[0].kor).toBe('8점 (Probable)');
    expect(guarded.data.causality?.pairs?.[0].naranjo).toBe('');
    expect(guarded.data.causality?.pairs?.[1].kor).toBe('3점 (Possible)');
    expect(guarded.data.causality?.pairs?.[1].naranjo).toBe('3점 (Possible)');

    const applied = applyParsedReview({
      working,
      parsed: {
        ok: true as const,
        warnings: [],
        cleanReply: '',
        data: {
          opinion: '합성약 A 10mg 투여 후 발진. Naranjo 8점으로 판단한다.',
          causality: { pairs: [{ term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)', naranjo: '8점 (Definite)' }] },
        },
      } as never,
      sourceDetail: working.detail,
      sourceRawEmr: working.rawEmr,
      reportProgress: () => {},
    });
    expect(applied.working.evalSummary.pairEvals?.some((pair) => pair.naranjo === '8점 (Definite)')).not.toBe(true);
  });
});
