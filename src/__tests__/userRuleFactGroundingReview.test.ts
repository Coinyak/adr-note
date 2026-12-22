import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ReportConfig } from '../types/adr';
import { guardReviewOutputFacts } from '../workspace/ai/ruleOutputFactGuard';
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
    const same = guardReviewOutputFacts(observed, {
      opinion: 'ANC 500/µL 미만, 체온 39.0°C 이상, AST 300 U/L 초과로 확인되었다.',
      detail: 'ANC 500/mm³ 미만이며 체온 39.0°C 이상, AST 300 U/L 초과이다.',
    } as never);
    expect(same.warnings).toEqual([]);
    expect(same.data.opinion).toContain('ANC 500/µL 미만');
    expect(same.data.detail).toContain('ANC 500/mm³ 미만');

    const symbol = guardReviewOutputFacts(observed, {
      opinion: 'ANC <500/mm³ 확인. 체온 ≥39.0°C 확인. AST >300 U/L 확인.',
    } as never);
    expect(symbol.warnings).toEqual([]);
    expect(symbol.data.opinion).toContain('<500/mm³');

    const englishSource = sourceCase('ANC below 500/µL 확인. 체온 39.0°C or higher 확인. AST 300 U/L or more 확인.');
    const english = guardReviewOutputFacts(englishSource, {
      opinion: 'ANC <500/µL 확인. 체온 39.0°C 이상 확인. AST 300 U/L 이상 확인.',
    } as never);
    expect(english.warnings).toEqual([]);
    expect(english.data.opinion).toContain('ANC <500/µL');
  });

  test('원문이 미만인 값을 정확히 그 수치로 확정하거나 방향을 바꾸면 보류한다', () => {
    const exact = guardReviewOutputFacts(observed, { opinion: 'ANC 500/µL 확인.' } as never);
    expect(exact.data.opinion).toBeUndefined();
    expect(exact.warnings.length).toBeGreaterThan(0);
    const temp = guardReviewOutputFacts(observed, { opinion: '체온 39.0°C 확인.' } as never);
    expect(temp.data.opinion).toBeUndefined();
    const row = guardReviewOutputFacts(observed, {
      adrRows: [{ ...observed.adrRows[0], timeNote: 'ANC 500/µL' }],
    } as never);
    expect(row.data.adrRows?.[0].timeNote).toBe('');
  });

  test('원문에 없는 한국어·영문 비교 표현과 무관한 비교어 옆의 수치가 검증을 통과하지 않는다', () => {
    const base = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    for (const opinion of [
      '환자 ANC 500/mm³ 미만으로 확인됨.',
      '용량 999mg 이상 투여됨.',
      'ANC <500/mm³로 확인되며 3일 이상 지속됨.',
      '환자 ANC 420/mm³ 미만으로 확인됨.',
      'ANC below 500/µL 확인.',
    ]) {
      const guarded = guardReviewOutputFacts(base, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBeUndefined();
      expect(guarded.warnings.length, opinion).toBeGreaterThan(0);
    }
  });

  test('원문에 인용된 참고 기준은 환자 관측값으로 승격되지 않고 참고 기준 언급은 정상 의견을 유지한다', () => {
    const referenceOnly = sourceCase('정상 참고 ANC <500/µL. 합성약 A 10mg 투여 후 발진.');
    for (const opinion of ['ANC 500/µL 확인.', 'ANC <500/µL 확인.', '환자 ANC 500/mm³ 미만으로 확인됨.']) {
      const guarded = guardReviewOutputFacts(referenceOnly, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBeUndefined();
    }
    const row = guardReviewOutputFacts(referenceOnly, {
      adrRows: [{ ...referenceOnly.adrRows[0], timeNote: 'ANC <500/µL' }],
    } as never);
    expect(row.data.adrRows?.[0].timeNote).toBe('');

    const observation = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    const mixed = guardReviewOutputFacts(observation, {
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC <500/µL 기준에 해당하지 않으며 ANC 420/µL로 확인되었다.',
    } as never);
    expect(mixed.warnings).toEqual([]);
    expect(mixed.data.opinion).toContain('ANC 420/µL');
    expect(mixed.data.detail).toContain('ANC 420/µL');
    const referenceRow = guardReviewOutputFacts(observation, {
      adrRows: [{ ...observation.adrRows[0], timeNote: 'ANC <500/µL' }],
    } as never);
    expect(referenceRow.data.adrRows?.[0].timeNote).toBe('');
  });
});

describe('R01 후속 — 쉼표 소수·별도 참고범위·도구별 빈도 경계', () => {
  test('쉼표가 있는 소수 수치를 구분하고 뒤에 별도로 적힌 참고범위가 앞 관측값을 가리지 않는다', () => {
    const decimal = sourceCase('합성약 A 10mg 투여 후 발진. ANC 1,000.5 확인.');
    expect(guardReviewOutputFacts(decimal, { opinion: 'ANC 1,000.5 확인.' } as never).warnings).toEqual([]);
    expect(guardReviewOutputFacts(decimal, { opinion: 'ANC 1,000.9 확인.' } as never).data.opinion).toBeUndefined();

    const rangeAfter = sourceCase('합성약 A 10mg 투여 후 발진. ANC 900, 정상 범위 1500 이상.');
    const kept = guardReviewOutputFacts(rangeAfter, { opinion: 'ANC 900 확인. 정상 범위 1500 이상은 참고 기준이다.' } as never);
    expect(kept.warnings).toEqual([]);
    expect(kept.data.opinion).toContain('ANC 900 확인');
    expect(guardReviewOutputFacts(rangeAfter, { opinion: 'ANC 1500 이상 확인.' } as never).data.opinion).toBeUndefined();
  });

  test('비교기호가 붙은 체중·신장 메타값은 정확한 수치를 근거로 보완하지 않고 표의 약물별 용량 교환을 막는다', () => {
    const metaCase = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진.',
      detail: '합성약 A 10mg 투여 후 발진.',
      meta: [{ k: '체중', v: '<70 kg' }, { k: '신장', v: '>=165 cm' }],
    });
    expect(guardReviewOutputFacts(metaCase, { patient: { weight: '70', height: '165' } } as never).data.patient).toBeUndefined();
    const bareMeta = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진.',
      detail: '합성약 A 10mg 투여 후 발진.',
      meta: [{ k: '체중', v: '70' }, { k: '신장', v: '165' }],
    });
    expect(guardReviewOutputFacts(bareMeta, { patient: { weight: '70', height: '165' } } as never).data.patient?.weight).toBe('70');

    const table = caseWith({
      rawEmr: '합성약 A와 합성약 B 복용 후 발진.',
      detail: '합성약 A와 합성약 B 복용 후 발진.',
      suspectRows: drugs('합성약 A', '합성약 B').map((row) => ({
        ...row, doseNote: row.drug === '합성약 A' ? '5mg' : '10mg',
      })),
    });
    const swapped = guardReviewOutputFacts(table, {
      suspectRows: table.suspectRows.map((row) => ({
        ...row, doseNote: row.drug === '합성약 A' ? '10mg' : '5mg',
      })),
    } as never);
    expect(swapped.data.suspectRows?.find((row) => row.drug === '합성약 A')?.doseNote).toBe('5mg');
    expect(swapped.data.suspectRows?.find((row) => row.drug === '합성약 B')?.doseNote).toBe('10mg');
  });

  test('앞 약물의 빈도를 뒤 약물에 물려 총량을 계산하지 않는다', () => {
    const working = sourceCase('약물A 5mg BID, 약물B 10mg 복용 후 발진.');
    expect(guardReviewOutputFacts(working, { opinion: '약물A 1일 총용량 10mg으로 요약한다.' } as never).warnings).toEqual([]);
    expect(guardReviewOutputFacts(working, { opinion: '약물B 1일 총용량 20mg으로 요약한다.' } as never).data.opinion).toBeUndefined();
  });
});

describe('R03 · U04 — 영문·한국어 투여 빈도와 1일 총량 근거', () => {
  test.each([
    ['합성약 A 50mg BID 복용 후 발진.', '100mg'],
    ['합성약 A 50mg TID 복용 후 발진.', '150mg'],
    ['합성약 A 50mg QID 복용 후 발진.', '200mg'],
    ['합성약 A 50mg q12h 복용 후 발진.', '100mg'],
    ['합성약 A 50mg q8h 복용 후 발진.', '150mg'],
    ['합성약 A 50mg q6h 복용 후 발진.', '200mg'],
    ['합성약 A 50mg 1일 2회 복용 후 발진.', '100mg'],
  ])('같은 약물·회차에 연결된 투여 빈도면 1일 총량을 인정한다: %s', (raw, total) => {
    const working = sourceCase(raw);
    const guarded = guardReviewOutputFacts(working, {
      opinion: `합성약 A 1일 총용량 ${total}으로 요약한다.`,
    } as never);
    expect(guarded.warnings).toEqual([]);
    expect(guarded.data.opinion).toContain(total);
  });

  test('증상 횟수·다른 약물의 빈도로 총량을 계산하지 않고 총량을 1회량으로 허용하지 않는다', () => {
    const vomiting = sourceCase('합성약 A 50mg 투여. 구토 2회.');
    expect(guardReviewOutputFacts(vomiting, { opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' } as never).data.opinion).toBeUndefined();

    const twoDrugs = sourceCase('합성약 A 50mg 1일 1회, 합성약 B 10mg 1일 2회 복용 후 발진.');
    expect(guardReviewOutputFacts(twoDrugs, { opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' } as never).data.opinion).toBeUndefined();
    expect(guardReviewOutputFacts(twoDrugs, { opinion: '합성약 A 1일 총용량 20mg으로 요약한다.' } as never).data.opinion).toBeUndefined();
    expect(guardReviewOutputFacts(twoDrugs, { opinion: '합성약 B 1일 총용량 20mg으로 요약한다.' } as never).warnings).toEqual([]);
    expect(guardReviewOutputFacts(twoDrugs, { opinion: '합성약 A 1일 총용량 50mg으로 요약한다.' } as never).warnings).toEqual([]);

    const twice = sourceCase('합성약 A 50mg 1일 2회 복용 후 발진.');
    expect(guardReviewOutputFacts(twice, { opinion: '합성약 A 1회 100mg 투여.' } as never).data.opinion).toBeUndefined();
    expect(guardReviewOutputFacts(twice, { opinion: '합성약 A 50mg 1회 투여.' } as never).warnings).toEqual([]);

    const decimal = sourceCase('약물A 2.5mg BID 복용 후 발진.');
    expect(guardReviewOutputFacts(decimal, { opinion: '약물A 1일 총용량 5mg으로 요약한다.' } as never).warnings).toEqual([]);
    const shared = sourceCase('약물A 10mg 및 약물B 20mg BID 복용 후 발진.');
    expect(guardReviewOutputFacts(shared, { opinion: '약물A 1일 총용량 20mg으로 요약한다.' } as never).data.opinion).toBeUndefined();
    expect(guardReviewOutputFacts(shared, { opinion: '약물B 1일 총용량 40mg으로 요약한다.' } as never).warnings).toEqual([]);
  });

  test('일시 변경·필요 시 투여·모호한 간격은 임의로 총량을 계산하지 않는다', () => {
    for (const raw of [
      '합성약 A 50mg 1일 2회 필요 시 복용 후 발진.',
      '합성약 A 50mg 1일 2회 일시 변경 후 발진.',
      '합성약 A 50mg q10h 복용 후 발진.',
      '합성약 A 50mg 격일 복용 후 발진.',
    ]) {
      const guarded = guardReviewOutputFacts(sourceCase(raw), { opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' } as never);
      expect(guarded.data.opinion, raw).toBeUndefined();
    }
  });

  test('중지한 약도 중지 전 처방의 1일 총량은 원문에서 계산한 값으로 인정한다', () => {
    for (const raw of ['합성약 A 50mg 1일 2회 투여 중지 후 발진.', '합성약 A 50mg 1일 2회 복용하다 중단함.']) {
      expect(guardReviewOutputFacts(sourceCase(raw), { opinion: '합성약 A 1일 총용량 100mg으로 요약한다.' } as never).warnings, raw).toEqual([]);
    }
  });

  test('복합제·제형·병용약·시점 차이와 일치하는 정상 행은 유지한다', () => {
    const working = sourceCase('합성약 A 20mg과 합성약 B 80mg 복용 후 발진.', { suspectRows: drugs('합성약 A', '합성약 B') });
    const good = guardReviewOutputFacts(working, {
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
    const valid = guardReviewOutputFacts(working, { opinion: '합성약 A 20mg 복용 후 발진.' } as never);
    expect(valid.warnings).toEqual([]);
    for (const opinion of ['합성약 A 80mg 복용 후 발진.', '합성약 A 90mg 복용 후 발진.', '합성약 B 20mg 복용 후 발진.']) {
      const guarded = guardReviewOutputFacts(working, { opinion } as never);
      expect(guarded.data.opinion, opinion).toBeUndefined();
    }
    const bValid = guardReviewOutputFacts(working, { opinion: '합성약 B 80mg 복용 후 발진.' } as never);
    expect(bValid.warnings).toEqual([]);
  });

  test('약물 순서 변경과 표 필드·복수 회차에서도 같은 귀속 원칙을 쓴다', () => {
    const reordered = sourceCase('합성약 B 80mg과 합성약 A 20mg 복용 후 발진.', { suspectRows: drugs('합성약 A', '합성약 B') });
    expect(guardReviewOutputFacts(reordered, { opinion: '합성약 A 80mg 복용.' } as never).data.opinion).toBeUndefined();
    expect(guardReviewOutputFacts(reordered, { opinion: '합성약 A 20mg 복용.' } as never).warnings).toEqual([]);

    const rows = working.suspectRows.map((row) => ({ ...row })) as unknown[];
    const held = guardReviewOutputFacts(working, {
      suspectRows: rows.map((row) => {
        const record = row as Record<string, unknown>;
        return record.drug === '합성약 A' ? { ...record, doseNote: '80mg' } : { ...record, doseNote: '80mg' };
      }),
    } as never);
    const heldRows = held.data.suspectRows ?? [];
    expect(heldRows.find((row) => row.drug === '합성약 A')?.doseNote).not.toBe('80mg');
    expect(heldRows.find((row) => row.drug === '합성약 B')?.doseNote).toBe('80mg');

    const rounds = sourceCase('합성약 A 20mg 2026-11-01 시작. 합성약 A 40mg 2026-11-10 시작.', {
      suspectRows: drugs('합성약 A'),
    });
    expect(guardReviewOutputFacts(rounds, { opinion: '합성약 A 20mg과 합성약 A 40mg 투여.' } as never).warnings).toEqual([]);
    expect(guardReviewOutputFacts(rounds, { opinion: '합성약 A 60mg 투여.' } as never).data.opinion).toBeUndefined();
  });
});

describe('U04 — B 사실 가드의 관측값·참고 수치·총량·빈도·증상 횟수 구분', () => {
  test('참고 기준과 관측값을 분리하고 정상 의견을 유지하며 참고 기준을 환자 값으로 저장하지 않는다', () => {
    const working = sourceCase('합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.');
    const guarded = guardReviewOutputFacts(working, {
      opinion: 'ANC <500/µL는 참고 기준이며 ANC 420/µL 확인.',
      detail: 'ANC 420/µL 확인. ANC <500/µL는 참고 기준이다.',
    } as never);
    expect(guarded.warnings).toEqual([]);
    expect(guarded.data.opinion).toContain('ANC 420/µL');
    expect(guarded.data.opinion).toContain('<500/µL는 참고 기준');
  });

  test('숫자만 일치하는 체중·신장은 차단하고 실제 체중·신장 근거가 있으면 유지한다', () => {
    const coincidental = sourceCase('합성약 A 70mg 투여 후 발진. ANC 165 확인.');
    const blocked = guardReviewOutputFacts(coincidental, { patient: { weight: '70', height: '165' } } as never);
    expect(blocked.data.patient?.weight).toBeUndefined();
    expect(blocked.data.patient?.height).toBeUndefined();
    expect(blocked.warnings.length).toBeGreaterThanOrEqual(2);

    const grounded = sourceCase('합성약 A 70mg 투여 후 발진. 체중 70kg, 신장 165cm.');
    const allowed = guardReviewOutputFacts(grounded, { patient: { weight: '70', height: '165' } } as never);
    expect(allowed.data.patient?.weight).toBe('70');
    expect(allowed.data.patient?.height).toBe('165');
    expect(allowed.warnings).toEqual([]);
  });

  test('근거 없는 점수 요약은 규칙 판정과 무관하게 자동 확정하지 않는다', () => {
    const working = sourceCase('합성약 A 10mg 투여 후 발진.');
    const guarded = guardReviewOutputFacts(working, {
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
    expect(guarded.data.causality?.pairs?.[0].kor).toBe('');
    expect(guarded.data.causality?.pairs?.[0].naranjo).toBe('');
    expect(guarded.data.causality?.pairs?.[1].kor).toBe('3점 (Possible)');
    expect(guarded.data.causality?.pairs?.[1].naranjo).toBe('3점 (Possible)');

    const config: ReportConfig = { ...DEFAULT_REPORT_CONFIG };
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
      reportConfig: config,
      caseRules: [],
    });
    expect(applied.working.evalSummary.pairEvals?.some((pair) => pair.naranjo === '8점 (Definite)')).not.toBe(true);
  });
});
