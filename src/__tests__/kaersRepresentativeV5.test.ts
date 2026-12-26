import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, AdrRow, CausalityChecklistItem, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { kaersCopyWarnings } from '../workspace/kaersReportText';

const makeSuspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A 10mg',
  kpicQuery: '',
  dose: '10mg',
  doseNote: '',
  freq: '1',
  interval: '1',
  startDate: '2026-12-01',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '모름',
  lot: '',
  ...over,
});

const makeAdr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '발진',
  meddra: '',
  startDate: '2026-12-02',
  endDate: '',
  timeNote: '',
  outcome: '회복됨',
  sae: '비중대',
  action: '',
  ...over,
});

const makePair = (over: Partial<PairEval> = {}): PairEval => ({
  id: 'pair_1',
  term: '발진',
  drug: '합성약 A 10mg',
  who: 'Possible (가능함)',
  kor: '3점 (Possible)',
  naranjo: '2점 (Possible)',
  ctcae: '',
  sae: '비중대',
  outcome: '회복됨',
  ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'case_rep_v5',
  isBlank: false,
  rawEmr: '2026-12-01 합성약 A, 합성약 B 투여. 2026-12-02 발진 발생.',
  detail: '2026-12-01 합성약 A, 합성약 B 투여. 2026-12-02 발진 발생.',
  opinion: '',
  suspectRows: [makeSuspect()],
  adrRows: [makeAdr()],
  ...over,
});

const lockedKor8Positive: CausalityChecklistItem[] = [
  { label: '8. 특이적인 검사', state: 'ok', score: 3, note: '수동 잠금', locked: true },
];

const unlockedKor8Positive: CausalityChecklistItem[] = [
  { label: '8. 특이적인 검사', state: 'ok', score: 3, note: 'AI 자동', locked: false },
];

const makeRechallengeQuestion = (
  targetDrug: string,
  targetAdr: string,
  value: 'yes' | 'no',
  status: EditQuestionItem['status'] = 'answered',
): EditQuestionItem => ({
  id: `q_rech_${targetDrug}_${targetAdr}`,
  question: `${targetDrug} 재투여 시 ${targetAdr}이 재발했나요?`,
  slot: 'rechallenge',
  targetDrug,
  targetAdr,
  status,
  selectedOption: value,
  answerValue: status === 'answered' ? { kind: 'rechallenge', value } : undefined,
  options: [
    { label: '예', value: 'yes', structuredValue: { kind: 'rechallenge', value: 'yes' } },
    { label: '아니오', value: 'no', structuredValue: { kind: 'rechallenge', value: 'no' } },
  ],
});

describe('Blocking 1: 대표 등급 소유 쌍의 근거 일치 (의심약 순서 무관)', () => {
  test('A Possible(재발 없음) + B Certain(재발 있음)은 A→B와 B→A 모두 V5 경고가 없다', () => {
    const drugA = makeSuspect({ drug: '합성약 A 10mg', rechallenge: '재투여함 - 이상사례 재발하지 않음' });
    const drugB = makeSuspect({ drug: '합성약 B 20mg', rechallenge: '재투여함 - 이상사례 재발' });
    const pairA = makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' });
    const pairB = makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' });
    const evalSummary = { ...createBlankCase().evalSummary, who: 'Certain (확실함)', pairEvals: [pairA, pairB] };

    const ab = makeCase({ suspectRows: [drugA, drugB], evalSummary });
    const ba = makeCase({ suspectRows: [drugB, drugA], evalSummary });
    expect(kaersCopyWarnings(ab)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings(ba)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('역방향: A Possible(재발 있음) + B Certain(재발 없음)은 A→B와 B→A 모두 V5 경고를 표시한다', () => {
    const drugA = makeSuspect({ drug: '합성약 A 10mg', rechallenge: '재투여함 - 이상사례 재발' });
    const drugB = makeSuspect({ drug: '합성약 B 20mg', rechallenge: '재투여함 - 이상사례 재발하지 않음' });
    const pairA = makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' });
    const pairB = makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' });
    const evalSummary = { ...createBlankCase().evalSummary, who: 'Certain (확실함)', pairEvals: [pairA, pairB] };

    const ab = makeCase({ suspectRows: [drugA, drugB], evalSummary });
    const ba = makeCase({ suspectRows: [drugB, drugA], evalSummary });
    expect(kaersCopyWarnings(ab)).toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings(ba)).toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('변형 사례: 다른 약물·이상반응에서 비대표 약물의 시간 역전이 대표 쌍(Probable)을 오류로 만들지 않는다', () => {
    const drugX = makeSuspect({ drug: '신약엑스 50mg', startDate: '2026-12-10', rechallenge: '모름' });
    const drugY = makeSuspect({ drug: '신약와이 100mg', startDate: '2026-12-01', rechallenge: '모름' });
    const adrHives = makeAdr({ term: '두드러기', startDate: '2026-12-05', outcome: '회복됨' });
    const pairX = makePair({ id: 'px', term: '두드러기', drug: '신약엑스 50mg', who: 'Unlikely (가능성 적음)' });
    const pairY = makePair({ id: 'py', term: '두드러기', drug: '신약와이 100mg', who: 'Probable (상당히 확실함)' });
    const evalSummary = { ...createBlankCase().evalSummary, who: 'Probable (상당히 확실함)', pairEvals: [pairX, pairY] };

    const xy = makeCase({ suspectRows: [drugX, drugY], adrRows: [adrHives], evalSummary });
    const yx = makeCase({ suspectRows: [drugY, drugX], adrRows: [adrHives], evalSummary });
    expect(kaersCopyWarnings(xy)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings(yx)).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    // 반대로 대표 쌍 자체가 시간 역전이면 순서와 무관하게 오류를 잡는다.
    const reversedSummary = {
      ...createBlankCase().evalSummary,
      who: 'Probable (상당히 확실함)',
      pairEvals: [
        makePair({ id: 'px2', term: '두드러기', drug: '신약엑스 50mg', who: 'Probable (상당히 확실함)' }),
        makePair({ id: 'py2', term: '두드러기', drug: '신약와이 100mg', who: 'Possible (가능함)' }),
      ],
    };
    expect(kaersCopyWarnings(makeCase({ suspectRows: [drugX, drugY], adrRows: [adrHives], evalSummary: reversedSummary })))
      .toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings(makeCase({ suspectRows: [drugY, drugX], adrRows: [adrHives], evalSummary: reversedSummary })))
      .toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('대표 쌍을 명확히 식별할 수 없으면 첫 의심약을 임의로 대표 근거로 사용하지 않는다', () => {
    const drugA = makeSuspect({ drug: '합성약 A 10mg', rechallenge: '재투여함 - 이상사례 재발하지 않음' });
    const drugB = makeSuspect({ drug: '합성약 B 20mg', rechallenge: '재투여함 - 이상사례 재발' });

    // pairEvals가 비어 있는 다중 의심약 사례
    const noPairsAB = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Certain (확실함)', pairEvals: [] },
    });
    const noPairsBA = makeCase({
      suspectRows: [drugB, drugA],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Certain (확실함)', pairEvals: [] },
    });
    expect(kaersCopyWarnings(noPairsAB)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings(noPairsBA)).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    // 최고 등급이 동점인 다중 쌍 사례
    const tied = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Certain (확실함)' }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' }),
        ],
      },
    });
    expect(kaersCopyWarnings(tied)).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    // pair.drug가 현재 의심약/병용약 표와 매칭되지 않는 사례
    const unmatched = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [makePair({ id: 'pUnknown', drug: '존재하지않는약 5mg', who: 'Certain (확실함)' })],
      },
    });
    expect(kaersCopyWarnings(unmatched)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });
});

describe('Blocking 2: 확인 질문 답변 및 쌍별 특이검사 잠금 반영', () => {
  test('재투여가 미상이어도 해당 쌍의 확인 질문에 재발(yes)로 답했으면 Certain V5 오류가 없다', () => {
    const cur = makeCase({
      suspectRows: [makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' })],
      editQuestionItems: [makeRechallengeQuestion('합성약 A 10mg', '발진', 'yes')],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [makePair({ drug: '합성약 A 10mg', who: 'Certain (확실함)' })],
      },
    });
    expect(kaersCopyWarnings(cur)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('역방향: 확인 질문 답변이 아니오(no)·미응답·다른 약물이면 Certain V5 경고를 유지한다', () => {
    const answeredNo = makeCase({
      suspectRows: [makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' })],
      editQuestionItems: [makeRechallengeQuestion('합성약 A 10mg', '발진', 'no')],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [makePair({ drug: '합성약 A 10mg', who: 'Certain (확실함)' })],
      },
    });
    expect(kaersCopyWarnings(answeredNo)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const openQuestion = makeCase({
      suspectRows: [makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' })],
      editQuestionItems: [makeRechallengeQuestion('합성약 A 10mg', '발진', 'yes', 'open')],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [makePair({ drug: '합성약 A 10mg', who: 'Certain (확실함)' })],
      },
    });
    expect(kaersCopyWarnings(openQuestion)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const otherDrugAnswer = makeCase({
      suspectRows: [
        makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' }),
        makeSuspect({ drug: '합성약 B 20mg', rechallenge: '모름' }),
      ],
      editQuestionItems: [makeRechallengeQuestion('합성약 A 10mg', '발진', 'yes')],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' }),
        ],
      },
    });
    expect(kaersCopyWarnings(otherDrugAnswer)).toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('변형 사례: Probable에서 확인 질문이 중단 후 호전 없음(no)으로 확정되면 V5 경고를 표시한다', () => {
    const dechallengeNo: EditQuestionItem = {
      id: 'q_dech_no',
      question: '중단 후 호전되었나요?',
      slot: 'dechallenge',
      targetDrug: '합성약 A 10mg',
      targetAdr: '발진',
      status: 'answered',
      selectedOption: 'no',
      answerValue: { kind: 'dechallenge', value: 'no' },
      options: [
        { label: '예', value: 'yes', structuredValue: { kind: 'dechallenge', value: 'yes' } },
        { label: '아니오', value: 'no', structuredValue: { kind: 'dechallenge', value: 'no' } },
      ],
    };
    const cur = makeCase({
      adrRows: [makeAdr({ outcome: '회복중' })],
      editQuestionItems: [dechallengeNo],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Probable (상당히 확실함)',
        pairEvals: [makePair({ who: 'Probable (상당히 확실함)' })],
      },
    });
    expect(kaersCopyWarnings(cur)).toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('대표 쌍의 pairEvals[].korItems에 한국형 8번 +3 잠금이 있으면 Certain V5 오류가 없다', () => {
    const drugA = makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' });
    const drugB = makeSuspect({ drug: '합성약 B 20mg', rechallenge: '모름' });
    const cur = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)', korItems: lockedKor8Positive }),
        ],
      },
    });
    expect(kaersCopyWarnings(cur)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('역방향: 비대표 쌍의 잠금·미잠금 8번 +3·다중 쌍 사례 요약 잠금은 대표 쌍 Certain 근거로 인정하지 않는다', () => {
    const drugA = makeSuspect({ drug: '합성약 A 10mg', rechallenge: '모름' });
    const drugB = makeSuspect({ drug: '합성약 B 20mg', rechallenge: '모름' });

    const nonRepLock = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)', korItems: lockedKor8Positive }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' }),
        ],
      },
    });
    expect(kaersCopyWarnings(nonRepLock)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const unlocked = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)', korItems: unlockedKor8Positive }),
        ],
      },
    });
    expect(kaersCopyWarnings(unlocked)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const summaryLockMultiPair = makeCase({
      suspectRows: [drugA, drugB],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        korItems: lockedKor8Positive,
        pairEvals: [
          makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Possible (가능함)' }),
          makePair({ id: 'pB', drug: '합성약 B 20mg', who: 'Certain (확실함)' }),
        ],
      },
    });
    expect(kaersCopyWarnings(summaryLockMultiPair)).toContain('V5 치명 검증 오류가 남아 있습니다');

    // 단일 쌍에서는 기존대로 사례 요약 잠금을 인정한다.
    const summaryLockSinglePair = makeCase({
      suspectRows: [drugA],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Certain (확실함)',
        korItems: lockedKor8Positive,
        pairEvals: [makePair({ id: 'pA', drug: '합성약 A 10mg', who: 'Certain (확실함)' })],
      },
    });
    expect(kaersCopyWarnings(summaryLockSinglePair)).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });
});
