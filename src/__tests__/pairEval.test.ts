import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { applyReviewResponse } from '../workspace/reviewResult';
import { useAiWorkflow } from '../workspace/useAiWorkflow';
import { buildPairEvalsForCase, dedupePairEvals, drugNameMatches } from '../workspace/pairEvaluation';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, ChatThread, ConcomRow, LlmConfig, PairEval, SuspectRow } from '../types/adr';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function adrRow(over: Partial<AdrRow>): AdrRow {
  return {
    term: '',
    meddra: '',
    startDate: '',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
    ...over,
  };
}

function suspectRow(over: Partial<SuspectRow>): SuspectRow {
  return {
    drug: '',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    rechallenge: '',
    lot: '',
    ...over,
  };
}

function concomRow(over: Partial<ConcomRow>): ConcomRow {
  return {
    drug: '',
    kpicQuery: '',
    dose: '',
    doseNote: '',
    freq: '',
    interval: '',
    startDate: '',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '',
    note: '',
    ...over,
  };
}

/** 서로 다른 의심약·발현일·중대성을 가진 2쌍짜리 합성 사례. */
function twoPairCase(): AdrCase {
  return {
    ...createBlankCase(),
    id: 'pair_synth',
    title: '합성 사례 — 서로 다른 진단 2건',
    detail:
      'ceftriaxone 투여 다음날 발열과 발진이 시작되었고 2주 뒤 물 설사가 지속되어 C. difficile 독소 검사가 양성이었다.',
    adrRows: [
      adrRow({
        term: 'ceftriaxone 과민반응',
        startDate: '2026-11-02',
        endDate: '2026-11-04',
        outcome: '회복됨',
        sae: '중대 (의학적으로 중요)',
        action: '항히스타민 투여',
      }),
      adrRow({
        term: 'C. difficile 감염',
        startDate: '2026-11-16',
        endDate: '2026-11-30',
        outcome: '회복중',
        sae: '비중대',
        action: '경구 반코마이신 시작',
      }),
    ],
    suspectRows: [
      suspectRow({
        drug: 'ceftriaxone 2g IV',
        kpicQuery: 'ceftriaxone',
        startDate: '2026-11-01',
        endDate: '2026-11-01',
        action: '투여중지',
        rechallenge: '재투여하지 않음',
      }),
      suspectRow({
        drug: 'vancomycin 125mg PO',
        kpicQuery: 'vancomycin',
        startDate: '2026-11-16',
        endDate: '2026-11-30',
        action: '용량변경없음',
        rechallenge: '재투여하지 않음',
      }),
    ],
    concomRows: [concomRow({ drug: 'omeprazole 20mg PO', note: '기저 복용약' })],
    evidence: [
      {
        drug: 'ceftriaxone',
        role: '의심약',
        status: '라벨',
        quote: '발진·발열 등 과민반응',
        sourceLabel: 'OpenFDA',
        url: '',
      },
    ],
  };
}

describe('쌍별(의심약 × 이상반응) 인과성 계산', () => {
  test('한글 약물명 내부의 일부분을 다른 약물로 연결하지 않는다', async () => {
    const c = twoPairCase();
    c.adrRows = [adrRow({ term: '저혈압' })];
    c.suspectRows = [suspectRow({ drug: '레미펜타닐 주사' })];
    c.concomRows = [];
    const result = await buildPairEvalsForCase(c, 'clinical', [{ id: 'p', term: '저혈압', drug: '펜타닐', who: 'Certain', kor: '9점', naranjo: '9점', ctcae: 'G4', sae: '', outcome: '' }]);
    expect(result[0].drug).toBe('');
    expect(result[0].who).toBe('미평가');
  });
  test('용량이 다른 동일 성분 약물을 각각 보존하고 다시 식별한다', async () => {
    const c = twoPairCase();
    c.adrRows = [adrRow({ term: '발진' })];
    c.suspectRows = [suspectRow({ drug: 'ceftriaxone (1g IV)' }), suspectRow({ drug: 'ceftriaxone (2g IV)' })];
    c.concomRows = [];
    const pairs = c.suspectRows.map((row, index): PairEval => ({ id: String(index), term: '발진', drug: row.drug, who: 'Possible', kor: '', naranjo: '', ctcae: '', sae: '', outcome: '' }));
    const result = await buildPairEvalsForCase(c, 'clinical', pairs);
    expect(result.map((pair) => pair.drug)).toEqual(['ceftriaxone (1g IV)', 'ceftriaxone (2g IV)']);
    const ambiguous = await buildPairEvalsForCase(c, 'clinical', [{ ...pairs[0], drug: 'ceftriaxone' }]);
    expect(ambiguous[0].who).toBe('미평가');
  });
  test('서로 다른 사건과 병용약의 독립 평가를 유지한다', async () => {
    const c = twoPairCase();
    c.adrRows = ['저혈당', '횡문근융해', '세로토닌 증후군'].map((term) => adrRow({ term, sae: '중대 (의학적으로 중요)', outcome: '회복됨' }));
    c.suspectRows = ['insulin', 'daptomycin', 'linezolid'].map((drug) => suspectRow({ drug, action: '투여중지' }));
    c.concomRows = ['atorvastatin', 'escitalopram'].map((drug) => concomRow({ drug, action: '투여중지' }));
    const makePair = (term: string, drug: string, who: string, naranjo: string, ctcae: string): PairEval => ({
      id: drug, term, drug, who, kor: '', naranjo, ctcae, sae: '중대', outcome: '회복됨',
    });
    const results = await buildPairEvalsForCase(c, 'clinical', [
      makePair('저혈당', 'insulin', 'Probable', '9점', 'G4'),
      makePair('횡문근융해', 'daptomycin', 'Probable', '5점', 'G3'),
      makePair('횡문근융해', 'atorvastatin', 'Probable', '5점', 'G3'),
      makePair('세로토닌 증후군', 'linezolid', 'Probable', '5점', 'G3'),
      makePair('세로토닌 증후군', 'escitalopram', 'Probable', '5점', 'G3'),
    ]);
    expect(results.map(({ term, drug, who, naranjo, ctcae }) => [term, drug, who, naranjo, ctcae])).toEqual([
      ['저혈당', 'insulin', 'Probable', '9점', 'G4'],
      ['횡문근융해', 'daptomycin', 'Probable', '5점', 'G3'],
      ['횡문근융해', 'atorvastatin', 'Probable', '5점', 'G3'],
      ['세로토닌 증후군', 'linezolid', 'Probable', '5점', 'G3'],
      ['세로토닌 증후군', 'escitalopram', 'Probable', '5점', 'G3'],
    ]);
    expect(results.every((pair) => pair.source === 'ai')).toBe(true);
  });
  test('하나의 이상반응과 연결된 의심약·병용약을 각각 유지한다', async () => {
    const c = twoPairCase();
    c.adrRows = [adrRow({ term: '횡문근융해', sae: '중대 (의학적으로 중요)', outcome: '회복됨' })];
    c.suspectRows = [suspectRow({ drug: 'daptomycin 500mg IV', action: '투여중지' })];
    c.concomRows = [concomRow({ drug: 'atorvastatin 20mg PO', action: '투여중지' })];
    const pair = (drug: string, naranjo: string): PairEval => ({
      id: drug, term: '횡문근융해', drug, who: 'Probable', kor: '9점', naranjo,
      ctcae: 'G3', sae: '중대', outcome: '회복됨',
    });
    const results = await buildPairEvalsForCase(c, 'clinical', [pair('daptomycin', '5점'), pair('atorvastatin', '4점')]);
    expect(results.map((item) => item.drug)).toEqual(['daptomycin 500mg IV', 'atorvastatin 20mg PO']);
    expect(results.map((item) => item.naranjo)).toEqual(['5점', '4점']);
  });

  test('연결 근거가 없으면 순서로 약물을 추측하지 않는다', async () => {
    const c = twoPairCase();
    const pairs = await buildPairEvalsForCase(c, 'clinical');

    expect(pairs).toHaveLength(2);
    expect(pairs[0].term).toBe('ceftriaxone 과민반응');
    expect(pairs[1].term).toBe('C. difficile 감염');

    // 연결 근거가 없는 여러 의심약은 행 순서로 추측하지 않는다.
    expect(pairs[0].drug).toBe('');
    expect(pairs[1].drug).toBe('');
    expect(pairs[0].who).toBe('미평가');
    expect(pairs[1].who).toBe('미평가');
    expect(pairs[0].sae).toBe('중대 (의학적으로 중요)');
    expect(pairs[1].sae).toBe('비중대');
  });

  test('AI가 준 쌍별 등급은 쌍마다 그 값으로 병합되고 한쪽 값으로 덮지 않는다', async () => {
    const c = twoPairCase();
    const prev: PairEval[] = [
      {
        id: 'ai_pair_0',
        term: 'ceftriaxone 과민반응',
        drug: 'ceftriaxone',
        who: 'Probable (상당히 확실함)',
        kor: '9점 (Probable)',
        naranjo: '6점 (Probable)',
        ctcae: 'CTCAE G3 · 중대성(SAE) 검토',
        sae: '중대 (의학적으로 중요)',
        outcome: '회복됨',
      },
      {
        id: 'ai_pair_1',
        term: 'C. difficile 감염',
        drug: 'vancomycin',
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '2점 (Possible)',
        ctcae: 'CTCAE G2 · 비중대',
        sae: '비중대',
        outcome: '회복중',
      },
    ];

    const pairs = await buildPairEvalsForCase(c, 'clinical', prev);
    expect(pairs[0].who).toBe('Probable (상당히 확실함)');
    expect(pairs[1].who).toBe('Possible (가능함)');
    expect(pairs[0].kor).toBe('9점 (Probable)');
    expect(pairs[1].kor).toBe('3점 (Possible)');
    expect(pairs[0].naranjo).toBe('6점 (Probable)');
    expect(pairs[1].naranjo).toBe('2점 (Possible)');
  });

  test('평가자 답변 없이 표만 미회복이면 AI Probable을 보존·안내하고, 평가자가 아니오로 답하면 차단한다', async () => {
    const c = {
      ...createBlankCase(),
      id: 'guard_not_improved',
      detail: '합성약 A 투여 후 발진이 발생했고 중단 후에도 발진이 지속되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-01-02', outcome: '회복되지 않음' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-01-01', action: '투여중지' })],
    };
    const aiProbable = {
      id: 'ai_probable',
      term: '발진',
      drug: '합성약 A',
      who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)',
      naranjo: '5점 (Probable)',
      ctcae: 'CTCAE G2 · 비중대',
      sae: '비중대',
      outcome: '회복되지 않음',
    };
    const preserved = await buildPairEvalsForCase(c, 'clinical', [aiProbable]);
    expect(preserved[0].who).toBe('Probable (상당히 확실함)');
    expect(preserved[0].whoBlocked).toBeUndefined();
    expect(preserved[0].source).toBe('ai');
    expect(preserved[0].gradeConflict).toContain('중단 후 호전 여부 미상');

    const answeredNo = {
      ...c,
      editQuestionItems: [{
        id: 'q_no', question: '중단 후 호전?', slot: 'dechallenge', status: 'answered' as const,
        targetDrug: '합성약 A', targetAdr: '발진', selectedOption: '아니오',
        answerValue: { kind: 'dechallenge' as const, value: 'no' as const },
        options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge' as const, value: 'no' as const } }],
      }],
    };
    const blocked = await buildPairEvalsForCase(answeredNo, 'clinical', [aiProbable]);
    expect(blocked[0].who).toContain('Possible');
    expect(blocked[0].who).not.toMatch(/Probable|Certain/);
    expect(blocked[0].kor).toBe('미평가');
    expect(blocked[0].naranjo).toBe('미평가');
    expect(blocked[0].source).toBe('rule');
    expect(blocked[0].gradeConflict).toContain('중단 후 호전 없음');
    expect(blocked[0].gradeConflict).toContain('확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
    expect(blocked[0].gradeConflict).not.toContain('척도 미응답');
  });

  test('중단 후 호전 여부가 미상이면 AI의 Probable을 남기고 확인하지 못한 기준과 규칙 등급을 함께 알린다', async () => {
    const c = {
      ...createBlankCase(),
      id: 'guard_unknown_recovery',
      detail: '합성약 A 투여 후 발진이 발생했으며 이후 경과는 기록되지 않았다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-01-02', outcome: '모름' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-01-01', action: '투여중지' })],
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_probable',
        term: '발진',
        drug: '합성약 A',
        who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)',
        naranjo: '5점 (Probable)',
        ctcae: 'CTCAE G2 · 비중대',
        sae: '비중대',
        outcome: '모름',
      },
    ]);
    expect(result[0]).toMatchObject({ who: 'Probable (상당히 확실함)', aiWho: 'Probable (상당히 확실함)', ruleWho: 'Possible (가능함)', source: 'ai' });
    expect(result[0].whoBlocked).toBeUndefined();
    expect(result[0].gradeConflict).toContain('중단 후 호전 여부 미상');
  });

  test('시간관계·중단 후 호전·대체원인 배제가 명확한 정상 Probable은 AI 상향 가드가 막지 않는다', async () => {
    const c = {
      ...createBlankCase(),
      id: 'guard_clear_probable',
      detail: '합성약 A 투여 후 발진이 발생했고 투여 중단 후 발진이 호전되었다.',
      adrRows: [adrRow({ term: '발진', startDate: '2026-01-02', outcome: '회복됨' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-01-01', action: '투여중지' })],
    };
    const probable = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_probable',
        term: '발진',
        drug: '합성약 A',
        who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)',
        naranjo: '5점 (Probable)',
        ctcae: 'CTCAE G2 · 비중대',
        sae: '비중대',
        outcome: '회복됨',
      },
    ]);
    expect(probable[0].who).toBe('Probable (상당히 확실함)');
    expect(probable[0].whoBlocked).toBeUndefined();
    expect(probable[0].gradeConflict).toContain('문항 없이 총점만 제시됨');

    const certain = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_certain',
        term: '발진',
        drug: '합성약 A',
        who: 'Certain (확실함)',
        kor: '12점 (Certain)',
        naranjo: '8점 (Definite)',
        ctcae: 'CTCAE G2 · 비중대',
        sae: '비중대',
        outcome: '회복됨',
      },
    ]);
    expect(certain[0].who).toContain('Possible');
    expect(certain[0].gradeConflict).toContain('재투여 양성 또는 결정적 특이검사 미확인');

    const rechallengeCase = {
      ...c,
      suspectRows: [{ ...c.suspectRows[0], rechallenge: '재투여함 - 이상사례 재발' }],
    };
    const confirmedCertain = await buildPairEvalsForCase(rechallengeCase, 'clinical', [
      {
        id: 'ai_certain_confirmed',
        term: '발진',
        drug: '합성약 A',
        who: 'Certain (확실함)',
        kor: '12점 (Certain)',
        naranjo: '9점 (Definite)',
        ctcae: 'CTCAE G2 · 비중대',
        sae: '비중대',
        outcome: '회복됨',
      },
    ]);
    expect(confirmedCertain[0].who).toBe('Certain (확실함)');
    expect(confirmedCertain[0].whoBlocked).toBeUndefined();
    expect(confirmedCertain[0].gradeConflict).toContain('문항 없이 총점만 제시됨');
  });

  test('AI 쌍의 약물명이 등록된 의심약과 맞지 않으면 그 쌍은 규칙 계산값을 쓴다', async () => {
    const c = twoPairCase();
    const computed = await buildPairEvalsForCase(c, 'clinical');
    const prev: PairEval[] = [
      {
        id: 'ai_pair_0',
        term: 'ceftriaxone 과민반응',
        drug: '존재하지 않는 약',
        who: 'Certain (확실함)',
        kor: '13점 (Certain)',
        naranjo: '9점 (Definite)',
        ctcae: 'CTCAE G4',
        sae: '비중대',
        outcome: '회복됨',
      },
    ];

    const pairs = await buildPairEvalsForCase(c, 'clinical', prev);
    expect(pairs[0].who).toBe(computed[0].who);
    expect(pairs[0].naranjo).toBe(computed[0].naranjo);
  });

  test('추가 확인 가능한 시간 공백(Conditional)에서 AI Possible은 객관적 모순이 아니므로 점수와 함께 보존한다', async () => {
    const c = {
      ...createBlankCase(),
      id: 'guard_unassessable_obj',
      detail: '합성약 A 관련 두드러기가 보고되었으나 투여일과 발현일 정보 없음. CK 420 측정됨.',
      adrRows: [adrRow({ term: '두드러기', startDate: '', outcome: '모름' })],
      suspectRows: [suspectRow({ drug: '합성약 A', startDate: '', action: '알 수 없음' })],
    };
    const result = await buildPairEvalsForCase(c, 'clinical', [
      {
        id: 'ai_possible',
        term: '두드러기',
        drug: '합성약 A',
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '4점 (Possible)',
        ctcae: 'CTCAE G1 · 비중대',
        sae: '비중대',
        outcome: '모름',
      },
    ]);
    expect(result[0].who).toBe('Possible (가능함)');
    expect(result[0].kor).toBe('3점 (Possible)');
    expect(result[0].naranjo).toBe('4점 (Possible)');
    expect(result[0].source).toBe('ai');
    expect(result[0].whoBlocked).toBeUndefined();
    expect(result[0].gradeConflict).toContain('문항 없이 총점만 제시됨');
  });
});

test('preserves locked pair items without leaking them to another drug pair', async () => {
  const c: AdrCase = {
    ...createBlankCase(),
    id: 'pair_lock_synth',
    detail:
      '2026-11-01 합성약 A와 합성약 B를 투여한 뒤 2026-11-02 발진이 발생했고 두 약을 모두 중단하자 회복되었다.',
    adrRows: [adrRow({ term: '발진', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' })],
    suspectRows: [
      suspectRow({ drug: '합성약 A', startDate: '2026-11-01', action: '투여중지' }),
      suspectRow({ drug: '합성약 B', startDate: '2026-11-01', action: '투여중지' }),
    ],
    concomRows: [],
  };
  const pairBase: Omit<PairEval, 'id' | 'drug' | 'korItems' | 'naranjoItems'> = {
    term: '발진',
    who: '',
    kor: '',
    naranjo: '',
    ctcae: '',
    sae: '비중대',
    outcome: '회복됨',
  };
  const prevA: PairEval = {
    ...pairBase,
    id: 'pair_a',
    drug: '합성약 A',
    korItems: [
      { label: '1. 시간적 선후관계', state: 'no', score: -3, note: 'A 잠금 메모', locked: true },
    ],
    naranjoItems: [
      { label: '10. 객관적 증거', state: 'ok', score: 1, note: 'A 나란조 잠금', locked: true },
    ],
  };
  const prevB: PairEval = {
    ...pairBase,
    id: 'pair_b',
    drug: '합성약 B',
    korItems: [
      { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: 'B 잠금 메모', locked: true },
    ],
    naranjoItems: [
      { label: '10. 객관적 증거', state: 'na', score: 0, note: 'B 나란조 잠금', locked: true },
    ],
  };

  const result = await buildPairEvalsForCase(c, 'clinical', [prevA, prevB]);
  const pairA = result.find((pair) => pair.drug === '합성약 A');
  const pairB = result.find((pair) => pair.drug === '합성약 B');
  expect(pairA).toBeDefined();
  expect(pairB).toBeDefined();

  expect(pairA?.korItems?.[0]).toMatchObject({ score: -3, note: 'A 잠금 메모', locked: true });
  expect(pairA?.naranjoItems?.[9]).toMatchObject({ score: 1, note: 'A 나란조 잠금', locked: true });
  expect(pairB?.korItems?.[0]).toMatchObject({ score: 3, note: 'B 잠금 메모', locked: true });
  expect(pairB?.naranjoItems?.[9]).toMatchObject({ score: 0, note: 'B 나란조 잠금', locked: true });
  expect(pairA?.naranjoItems?.[1]).toMatchObject({ score: 2, locked: false });
  expect(pairB?.naranjoItems?.[1]).toMatchObject({ score: 2, locked: false });
  expect(pairA?.korItems?.[1].locked).toBe(false);
  expect(pairB?.korItems?.[1].locked).toBe(false);

  expect(pairA?.korItems?.some((item) => item.note.includes('B 잠금'))).toBe(false);
  expect(pairB?.korItems?.some((item) => item.note.includes('A 잠금'))).toBe(false);

  const korTotalA = (pairA?.korItems || []).reduce((sum, item) => sum + item.score, 0);
  const korTotalB = (pairB?.korItems || []).reduce((sum, item) => sum + item.score, 0);
  expect(pairA?.kor).toContain(`${korTotalA}점`);
  expect(pairB?.kor).toContain(`${korTotalB}점`);
});

test('a new drug pair does not inherit the case-level manual score in web fallback', async () => {
  const base = createBlankCase();
  const c: AdrCase = {
    ...base,
    detail: '2026-11-01 합성약 A 투여 후 2026-11-02 발진이 생겼다.',
    suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01' })],
    adrRows: [adrRow({ term: '발진', startDate: '2026-11-02' })],
    evalSummary: {
      ...base.evalSummary,
      korItems: [{ label: '1. 시간적 선후관계', state: 'no', score: -3, note: '사례 전체에 한정', locked: true }],
    },
  };
  const [pair] = await buildPairEvalsForCase(c, 'clinical');
  expect(pair.drug).toBe('합성약 A');
  expect(pair.korItems?.[0]).toMatchObject({ locked: false });
  expect(pair.korItems?.[0]?.note).not.toBe('사례 전체에 한정');
});

test.each(['review', 'chat'] as const)('%s keeps the manual checklist for the matching pair', async (flow) => {
  const base = createBlankCase();
  const locked = { label: '1. 시간적 선후관계', state: 'no' as const, score: -3, note: '수동 근거', locked: true };
  const aiPair = {
    drug: '합성약 A', term: '발진', who: 'Probable (상당히 확실함)', kor: '15점 (Certain)', naranjo: '7점 (Probable)', korItems: [3,3,1,2,1,2,0,3].map((score,i)=>({label:`${i+1}`,state:(score>0?'ok':'na') as 'ok'|'na',score,note:'합성'})), naranjoItems: [1,2,1,2,0,1,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:(score>0?'ok':'na') as 'ok'|'na',score,note:'합성'})), ctcae: 'Grade 2', sae: '비중대', outcome: '회복됨',
  };
  const source: AdrCase = {
    ...base,
    detail: '2026-11-01 합성약 A를 투여한 뒤 2026-11-02 발진이 발생했다.',
    suspectRows: [suspectRow({ drug: '합성약 A', startDate: '2026-11-01' })],
    adrRows: [adrRow({ term: '발진', startDate: '2026-11-02' })],
    evalSummary: {
      ...base.evalSummary,
      pairEvals: [{ ...aiPair, id: 'old_pair', who: 'Possible (가능함)', kor: '5점 (Possible)', naranjo: '', ctcae: '', korItems: [locked] }],
    },
  };
  const response: Extract<ParseAdrUpdateResult, { ok: true }> = {
    ok: true, data: { causality: { pairs: [aiPair] } }, cleanReply: '', warnings: [],
  };
  let working: AdrCase;
  if (flow === 'review') {
    working = applyReviewResponse(source, response).working;
  } else {
    let captured: AdrCase | undefined;
    const thread: ChatThread = {
      id: 'thread_pair_lock',
      caseId: source.id,
      title: '합성 대화',
      updatedAt: '2026-12-05',
      messages: [],
    };
    const llmConfig: LlmConfig = {
      provider: 'auto',
      model: '',
      ollamaLocalUrl: 'http://127.0.0.1:11434',
      ollamaCloudUrl: 'https://ollama.com',
      customBaseUrl: '',
      maskPhiForCloud: true,
      confirmPhiBeforeSend: false,
      enabledProviders: [],
      visibleModels: {},
      reasoningEffort: 'auto',
    };
    const { result } = renderHook(() => useAiWorkflow({
      curCase: source,
      curCaseIdRef: { current: source.id },
      getCaseById: (id) => (id === source.id ? source : undefined),
      updateCaseById: vi.fn(),
      policy: 'clinical',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      customDict: [],
      llmConfig,
      providerStatuses: [],
      latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: DEFAULT_REPORT_CONFIG } },
      writingSettings: DEFAULT_WRITING_SETTINGS,
      fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: source.id, requestId: 0, queriedKeys: [], failedTargets: [] })),
      isLatestEvidenceRequest: () => true,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
      messages: [],
      commitMessagesToThread: vi.fn(),
      activateThread: vi.fn(),
      pendingChoicePayloadsRef: { current: new Map() },
      reportScopedRulesRef: { current: {} },
      setReportScopedRules: vi.fn(),
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true, data: { reply: '검토 완료', providerUsed: 'stub', phiMasked: false } } as never,
        parsed: response,
      })),
      sendChatRequest: vi.fn(async () => null),
      requestPhiConfirmationIfNeeded: vi.fn(async () => ({ proceed: true, extraMaskTerms: [] })),
      evaluationWorkSeq: { current: 0 },
      trackBackgroundWork: async (work) => work(),
      applyCaseCausalityFromFacts: async (target) => {
        captured = target;
        return target;
      },
      curStep: 3,
      chatScope: 'review',
      changeStep: vi.fn(),
      setPendingStepConfirm: vi.fn(),
      updateReportConfig: vi.fn(),
      showToast: vi.fn(),
    }));
    await act(async () => {
      await result.current.handleSendChat('보고서를 검토해 주세요', []);
    });
    expect(captured).toBeDefined();
    working = captured!;
  }
  const mergedAiPair = working.evalSummary.pairEvals?.find((item) => item.drug === '합성약 A' && item.term === '발진');
  expect(mergedAiPair).toMatchObject({
    ctcae: 'Grade 2',
    naranjo: '7점 (Probable)',
  });
  expect(mergedAiPair?.korItems?.[0]).toMatchObject(locked);
  expect(mergedAiPair?.korItems?.length).toBe(8);
  const [pair] = await buildPairEvalsForCase(working, 'clinical', working.evalSummary.pairEvals);
  expect(pair.korItems?.[0]).toMatchObject(locked);
  expect(pair.kor).toContain(`${pair.korItems?.reduce((sum, item) => sum + item.score, 0)}점`);
  expect(pair.kor).not.toBe(aiPair.kor);
});

describe('pair drug identity comparison', () => {
  test('matches a registered full name with the AI short name used by pair evaluation', () => {
    expect(drugNameMatches('합성약 A (SyntheticA)', '합성약 A')).toBe(true);
    expect(drugNameMatches('합성약 A', '합성약 A (SyntheticA)')).toBe(false);
    expect(drugNameMatches('합성약 A (SyntheticA)', '합성약 A') || drugNameMatches('합성약 A', '합성약 A (SyntheticA)')).toBe(true);
    expect(drugNameMatches('합성약 AB', '합성약 A')).toBe(false);
    expect(drugNameMatches('합성약 A 20mg', '합성약 A')).toBe(true);
  });
});

describe('표의 같은 약을 다른 이름으로 적은 쌍', () => {
  const rowName = '합성약 A 20U inj (성분가)';
  const reordered = '합성약 A (성분가) 20U inj';
  const chart: AdrCase = { ...createBlankCase(), id: 'same_row', isBlank: false, detail: '합성약 A 투여 후 오심 발생함.', adrRows: [adrRow({ term: '오심', startDate: '2026-12-03' })], suspectRows: [suspectRow({ drug: rowName, startDate: '2026-12-02' })] };
  const blank: PairEval = { id: 'blank', term: '오심', drug: reordered, who: '미평가' } as PairEval;
  const rated: PairEval = { id: 'rated', term: '오심', drug: rowName, who: 'Unlikely (가능성 적음)', aiWho: 'Unlikely (가능성 적음)' } as PairEval;

  test.each([['빈 쌍이 먼저', [blank, rated]], ['AI 쌍이 먼저', [rated, blank]]])('%s 와도 AI가 평가한 쌍 하나만 남긴다', async (_label, pairs) => {
    const result = await buildPairEvalsForCase(chart, 'clinical', pairs);
    expect(result.map(({ drug, who, source }) => ({ drug, who, source }))).toEqual([{ drug: rowName, who: 'Unlikely (가능성 적음)', source: 'ai' }]);
  });

  test('평가자가 잠근 쌍은 나중에 온 AI 쌍으로 바꾸지 않는다', () => {
    const locked = { ...rated, id: 'locked', who: 'Probable (상당히 확실함)', whoLocked: true } as PairEval;
    expect(dedupePairEvals([locked, rated]).map((pair) => pair.id)).toEqual(['locked']);
    expect(dedupePairEvals([rated, locked]).map((pair) => pair.id)).toEqual(['locked']);
    expect(dedupePairEvals([rated, { ...rated, id: 'later' } as PairEval]).map((pair) => pair.id)).toEqual(['rated']);
  });
});
