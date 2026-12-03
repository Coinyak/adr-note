import { describe, expect, test } from 'vitest';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, AdrRow, ConcomRow, PairEval, SuspectRow } from '../types/adr';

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
    c.suspectRows = ['insulin', 'daptomycin', 'linezolid'].map((drug) => suspectRow({ drug }));
    c.concomRows = ['atorvastatin', 'escitalopram'].map((drug) => concomRow({ drug }));
    const makePair = (term: string, drug: string, who: string, naranjo: string, ctcae: string): PairEval => ({
      id: drug, term, drug, who, kor: '', naranjo, ctcae, sae: '중대', outcome: '회복됨',
    });
    const results = await buildPairEvalsForCase(c, 'clinical', [
      makePair('저혈당', 'insulin', 'Certain', '9점', 'G4'),
      makePair('횡문근융해', 'daptomycin', 'Probable', '5점', 'G3'),
      makePair('횡문근융해', 'atorvastatin', 'Probable', '5점', 'G3'),
      makePair('세로토닌 증후군', 'linezolid', 'Probable', '5점', 'G3'),
      makePair('세로토닌 증후군', 'escitalopram', 'Probable', '5점', 'G3'),
    ]);
    expect(results.map(({ term, drug, who, naranjo, ctcae }) => [term, drug, who, naranjo, ctcae])).toEqual([
      ['저혈당', 'insulin', 'Certain', '9점', 'G4'],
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
    c.suspectRows = [suspectRow({ drug: 'daptomycin 500mg IV' })];
    c.concomRows = [concomRow({ drug: 'atorvastatin 20mg PO' })];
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
        who: 'Certain (확실함)',
        kor: '13점 (Certain)',
        naranjo: '9점 (Definite)',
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
    expect(pairs[0].who).toBe('Certain (확실함)');
    expect(pairs[1].who).toBe('Possible (가능함)');
    expect(pairs[0].kor).toBe('13점 (Certain)');
    expect(pairs[1].kor).toBe('3점 (Possible)');
    expect(pairs[0].naranjo).toBe('9점 (Definite)');
    expect(pairs[1].naranjo).toBe('2점 (Possible)');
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
});
