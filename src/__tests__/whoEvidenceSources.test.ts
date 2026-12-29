import { describe, expect, test } from 'vitest';
import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import { createBlankCase } from '../data/seedCases';
import { buildWhoChecksFromKorItems } from '../domain/whoEvidence';
import type { AdrCase, AdrRow, CausalityChecklistItem, ConcomRow, PairEval, SuspectRow } from '../types/adr';
import type { LongEmrPipelineOutput } from '../workspace/ai/longEmrPipeline';
import { buildParsedReview, isCaseWhoFromRule, numericHoldOf } from '../workspace/ai/reviewReplySpans';

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const CERTAIN = 'Certain (확실함)';

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '합성발진',
  meddra: '',
  startDate: '2026-09-03',
  endDate: '',
  timeNote: '',
  outcome: '회복됨',
  sae: '비중대',
  action: '',
  ...over,
});

const drug = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A',
  kpicQuery: '',
  dose: '1',
  doseNote: '10mg',
  freq: '1',
  interval: '1',
  startDate: '2026-09-01',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '재투여하지 않음',
  lot: '',
  ...over,
});

const concom = (name: string): ConcomRow => ({
  drug: name,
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
});

const pair = (over: Partial<PairEval> = {}): PairEval => ({
  id: 'ai_pair_0_합성발진',
  term: '합성발진',
  drug: '합성약 A',
  who: PROBABLE,
  kor: '',
  naranjo: '',
  ctcae: '',
  sae: '비중대',
  outcome: '회복됨',
  ...over,
});

const aiKor = (overrides: Record<number, Partial<CausalityChecklistItem>> = {}): CausalityChecklistItem[] => {
  const base: CausalityChecklistItem[] = [
    { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '투여 직후 발진' },
    { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '중단 후 호전' },
    { label: '3. 이상사례 과거력', state: 'na', score: 0, note: '' },
    { label: '4. 병용약물', state: 'ok', score: 2, note: '병용약 단독 설명 어려움' },
    { label: '5. 비약물요인', state: 'ok', score: 1, note: '비약물 요인 없음' },
    { label: '6. 약물에 대해 알려진 정보', state: 'ok', score: 3, note: '허가사항 기재' },
    { label: '7. 재투약', state: 'na', score: 0, note: '' },
    { label: '8. 특이적인 검사', state: 'na', score: 0, note: '' },
  ];
  return base.map((item, idx) => ({ ...item, ...(overrides[idx + 1] ?? {}) }));
};

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => {
  const base = createBlankCase();
  return {
    ...base,
    id: 'who_sources_synth',
    isBlank: false,
    adrRows: [adr()],
    suspectRows: [drug()],
    ...over,
    evalSummary: {
      ...base.evalSummary,
      who: PROBABLE,
      ...over.evalSummary,
    },
  };
};

function expectAllUnmarked(checks: ReturnType<typeof buildWhoChecksFromKorItems>) {
  for (const cat of WHO_OFFICIAL_CATS) {
    checks[cat.key].forEach((item) => {
      expect(item).toEqual({ state: 'na', note: '' });
    });
  }
}

const basePipelineOutput = (over: Partial<LongEmrPipelineOutput> = {}): LongEmrPipelineOutput => ({
  ok: true,
  mode: 'decomposed',
  rows: {
    adrRows: [adr()],
    suspectRows: [drug()],
    concomRows: [],
  },
  opinion: '합성 검토의견입니다.',
  timeline: [],
  mapCalls: 0,
  extractCalls: 1,
  repairCalls: 0,
  opinionCalls: 1,
  llmCalls: 2,
  spans: [],
  annotations: [],
  pageIndex: [],
  compiledRules: {
    rules: [],
    requiredOpinionTerms: [],
    forbiddenOpinionTerms: [],
    forbiddenPatterns: [],
    maxOpinionSentences: null,
  } as unknown as LongEmrPipelineOutput['compiledRules'],
  evidence: [],
  ruleEval: {
    who: PROBABLE,
    kor: '9점 (상당히 확실함)',
    naranjo: '6점 (상당히 확실함)',
    ctcae: 'CTCAE G2 · 비중대',
    emrBox: '합성 라벨 안내',
    dataSufficiency: 'sufficient',
  },
  violations: [],
  verification: [],
  repullContext: '',
  repullHits: [],
  ...over,
});

describe('WHO 기준표는 현재 표와 일치하는 확실한 근거만 투영한다 (#241)', () => {
  test('의심약명이 바뀌거나 삭제되면 고유 대표 쌍이어도 이전 근거를 숨긴다', () => {
    const renamed = makeCase({
      suspectRows: [drug({ drug: '합성약 B' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(renamed));

    const deleted = makeCase({
      suspectRows: [],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(deleted));
  });

  test('이상반응명이 바뀌거나 삭제되면 고유 대표 쌍이어도 이전 근거를 숨긴다', () => {
    const renamed = makeCase({
      adrRows: [adr({ term: '합성간손상' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(renamed));

    const deleted = makeCase({
      adrRows: [],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(deleted));
  });

  test('표 밖 쌍(off_)과 약물명이 빈 쌍(표에 의심약 존재)은 근거를 표시하지 않는다', () => {
    const offTable = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ id: 'off_0_합성발진', source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(offTable));

    const drugless = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ drug: '', source: 'ai', aiKorItems: aiKor() })],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(drugless));
  });

  test('유니코드 공백·대소문자 차이만 있는 일치 쌍은 정상 투영한다', () => {
    const normalized = makeCase({
      adrRows: [adr({ term: '합성\u00a0발진' })],
      suspectRows: [drug({ drug: 'Drug\u00a0A' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ term: '합성  발진', drug: 'drug a', source: 'ai', aiKorItems: aiKor() })],
      },
    });
    const checks = buildWhoChecksFromKorItems(normalized);
    expect(checks.Probable[0]).toEqual({ state: 'ok', note: '투여 직후 발진' });
    expect(checks.Probable[2]).toEqual({ state: 'ok', note: '중단 후 호전' });
  });

  test('최고 쌍이 동점이거나 표에서 삭제됐으면 다른 쌍 근거로 대체하지 않는다', () => {
    const tied = makeCase({
      suspectRows: [drug({ drug: '합성약 A' }), drug({ drug: '합성약 B' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          pair({ drug: '합성약 A', who: PROBABLE, source: 'ai', aiKorItems: aiKor() }),
          pair({ id: 'ai_pair_1_합성발진', drug: '합성약 B', who: PROBABLE, source: 'ai', aiKorItems: aiKor({ 1: { note: '다른 약 근거' } }) }),
        ],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(tied));

    const topDeleted = makeCase({
      suspectRows: [drug({ drug: '합성약 A' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          pair({ id: 'ai_pair_0_삭제약', drug: '삭제된 약', who: CERTAIN, source: 'ai', aiKorItems: aiKor({ 1: { note: '삭제약 근거' } }) }),
          pair({ id: 'ai_pair_1_합성약A', drug: '합성약 A', who: POSSIBLE, source: 'ai', aiKorItems: aiKor({ 1: { note: '남은 약 근거' } }) }),
        ],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(topDeleted));
  });

  test('다른 약물이 섞이지 않고 유일 최고 쌍의 근거만 표시하며 병용약으로 옮겨진 일치 행도 유지한다', () => {
    const multi = makeCase({
      suspectRows: [drug({ drug: '합성약 A' }), drug({ drug: '합성약 B' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          pair({ id: 'ai_pair_0', drug: '합성약 A', who: POSSIBLE, source: 'ai', aiKorItems: aiKor({ 1: { note: 'A 근거' } }) }),
          pair({ id: 'ai_pair_1', drug: '합성약 B', who: PROBABLE, source: 'ai', aiKorItems: aiKor({ 1: { note: 'B 근거' } }) }),
        ],
      },
    });
    expect(buildWhoChecksFromKorItems(multi).Probable[0]).toEqual({ state: 'ok', note: 'B 근거' });

    const movedToConcom = makeCase({
      suspectRows: [drug({ drug: '합성약 B' })],
      concomRows: [concom('합성약 A')],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ drug: '합성약 A', source: 'ai', aiKorItems: aiKor({ 1: { note: '병용약행 근거' } }) })],
      },
    });
    expect(buildWhoChecksFromKorItems(movedToConcom).Probable[0]).toEqual({ state: 'ok', note: '병용약행 근거' });
  });

  test('규칙 생성 korItems나 출처 불명 summary 문항은 AI 근거로 표시하지 않고, aiKorItems·기존 AI 명시 pair·미응답 제외는 정확히 처리한다', () => {
    const ruleOnly = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'rule', korItems: aiKor() })],
        korItems: aiKor(),
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(ruleOnly));

    const unknownSummaryWithPair = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: undefined })],
        korItems: aiKor(),
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(unknownSummaryWithPair));

    const unknownSummaryNoPairs = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [],
        korItems: aiKor(),
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(unknownSummaryNoPairs));

    const ruleSourceWithAiRaw = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'rule', aiKorItems: aiKor({ 1: { note: '원답 근거' } }), korItems: aiKor({ 1: { note: '규칙 덮어쓰기' } }) })],
      },
    });
    expect(buildWhoChecksFromKorItems(ruleSourceWithAiRaw).Probable[0]).toEqual({ state: 'ok', note: '원답 근거' });

    const legacyAiExplicit = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: undefined, korItems: aiKor({ 1: { note: '기존 AI 근거' }, 2: { state: 'na', note: 'AI 미응답', unanswered: true } }) })],
      },
    });
    const legacyChecks = buildWhoChecksFromKorItems(legacyAiExplicit);
    expect(legacyChecks.Probable[0]).toEqual({ state: 'ok', note: '기존 AI 근거' });
    expect(legacyChecks.Probable[2]).toEqual({ state: 'na', note: '' });
  });
});

describe('수동 잠금 문항 우선순위와 na 삭제 반영 (#241)', () => {
  test('단일 매칭 쌍에서 evalSummary.korItems locked 항목은 해당 슬롯만 AI 원답보다 우선하고 na로 지운 것도 반영한다', () => {
    const lockedCleared = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor() })],
        korItems: [
          { label: '1. 시간적 선후관계', state: 'na', score: 0, note: '', locked: true },
          { label: '2. 감량 또는 중단', state: 'no', score: -2, note: '평가자 직접 수정', locked: true },
          { label: '4. 병용약물', state: 'na', score: 0, note: '', locked: true },
        ],
      },
    });
    const checks = buildWhoChecksFromKorItems(lockedCleared);
    expect(checks.Probable[0]).toEqual({ state: 'na', note: '' });
    expect(checks.Unlikely[0]).toEqual({ state: 'na', note: '' });
    expect(checks.Probable[2]).toEqual({ state: 'no', note: '평가자 직접 수정' });
    expect(checks.Probable[1]).toEqual({ state: 'na', note: '비약물요인: 비약물 요인 없음' });
  });

  test('다중 쌍에서는 evalSummary.korItems locked가 다른 쌍에 섞이지 않고 쌍별 locked만 존중한다', () => {
    const multi = makeCase({
      suspectRows: [drug({ drug: '합성약 A' }), drug({ drug: '합성약 B' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          pair({ id: 'ai_pair_0', drug: '합성약 A', who: POSSIBLE, source: 'ai', aiKorItems: aiKor({ 1: { note: 'A' } }) }),
          pair({
            id: 'ai_pair_1',
            drug: '합성약 B',
            who: PROBABLE,
            source: 'ai',
            aiKorItems: aiKor({ 1: { note: 'B AI' }, 2: { note: 'B 중단 AI' } }),
            korItems: [{ label: '2. 감량 또는 중단', state: 'na', score: 0, note: '', locked: true }],
          }),
        ],
        korItems: [{ label: '1. 시간적 선후관계', state: 'no', score: -3, note: '소유 불명 잠금', locked: true }],
      },
    });
    const checks = buildWhoChecksFromKorItems(multi);
    expect(checks.Probable[0]).toEqual({ state: 'ok', note: 'B AI' });
    expect(checks.Probable[2]).toEqual({ state: 'na', note: '' });
  });

  test('쌍이 없을 때는 단일 표에서 locked summary 문항만 투영하고 다중/삭제 표에서는 숨긴다', () => {
    const single = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [],
        korItems: [
          { label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '잠금 근거', locked: true },
          { label: '2. 감량 또는 중단', state: 'ok', score: 3, note: '비잠금 출처불명' },
        ],
      },
    });
    const checks = buildWhoChecksFromKorItems(single);
    expect(checks.Probable[0]).toEqual({ state: 'ok', note: '잠금 근거' });
    expect(checks.Probable[2]).toEqual({ state: 'na', note: '' });

    const rulePairLocked = makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'rule', korItems: [{ label: '1. 시간적 선후관계', state: 'no', score: -3, note: '규칙쌍 수동잠금', locked: true }] })],
      },
    });
    expect(buildWhoChecksFromKorItems(rulePairLocked).Probable[0]).toEqual({ state: 'no', note: '규칙쌍 수동잠금' });

    const multiNoPairs = makeCase({
      suspectRows: [drug({ drug: '합성약 A' }), drug({ drug: '합성약 B' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [],
        korItems: [{ label: '1. 시간적 선후관계', state: 'ok', score: 3, note: '잠금 근거', locked: true }],
      },
    });
    expectAllUnmarked(buildWhoChecksFromKorItems(multiNoPairs));
  });
});

describe('Probable 4번 재투여 매핑은 재발(ok)만 no이고 음성(no)은 na로 사유만 남긴다 (#241)', () => {
  test('q7=ok는 Probable 4번 no, Certain 4번 ok', () => {
    const checks = buildWhoChecksFromKorItems(makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor({ 7: { state: 'ok', score: 3, note: '재투여 시 재발' } }) })],
      },
    }));
    expect(checks.Probable[3]).toEqual({ state: 'no', note: '재투여 시 재발' });
    expect(checks.Certain[3]).toEqual({ state: 'ok', note: '재투여 시 재발' });
  });

  test('q7=no는 전처치 여부 불명이므로 Probable 4번 na(사유 유지), Certain 4번 no', () => {
    const checks = buildWhoChecksFromKorItems(makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor({ 7: { state: 'no', score: -2, note: '재투여 시 재발 없음' } }) })],
      },
    }));
    expect(checks.Probable[3]).toEqual({ state: 'na', note: '재투여 시 재발 없음' });
    expect(checks.Certain[3]).toEqual({ state: 'no', note: '재투여 시 재발 없음' });
  });

  test('q7=na는 Probable/Certain 4번 모두 na로 사유만 남긴다', () => {
    const checks = buildWhoChecksFromKorItems(makeCase({
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [pair({ source: 'ai', aiKorItems: aiKor({ 7: { state: 'na', score: 0, note: '재투여 미시행' } }) })],
      },
    }));
    expect(checks.Probable[3]).toEqual({ state: 'na', note: '재투여 미시행' });
    expect(checks.Certain[3]).toEqual({ state: 'na', note: '재투여 미시행' });
  });
});

describe('buildParsedReview는 유효한 AI CTCAE 없이 ruleEval.ctcae를 쓸 때 AI 사유를 붙이지 않는다 (#241)', () => {
  test.each([undefined, '', '   ', '미평가'])('aiCtcae=%j이면 ruleEval.ctcae만 쓰고 aiCtcaeReason을 버린다', (aiCtcae) => {
    const parsed = buildParsedReview(basePipelineOutput({
      aiCtcae,
      aiCtcaeReason: '이전 AI 사유',
    }));
    expect(parsed).not.toBeNull();
    expect(parsed?.data.causality?.ctcae).toBe('CTCAE G2 · 비중대');
    expect(parsed?.data.causality?.ctcaeReason).toBeUndefined();
    expect(parsed?.data.causality?.who).toBe(PROBABLE);
    expect(parsed?.data.causality?.kor).toBe('9점 (상당히 확실함)');
    expect(parsed?.data.causality?.naranjo).toBe('6점 (상당히 확실함)');
    expect(parsed?.data.causality?.emrBox).toBe('합성 라벨 안내');
    expect(isCaseWhoFromRule(parsed!)).toBe(true);
  });

  test('유효한 aiCtcae가 있으면 AI 등급·사유와 기존 파이프라인 필드를 모두 보존한다', () => {
    const hold = { rows: [], sanitized: {} };
    const parsed = buildParsedReview(basePipelineOutput({
      aiWho: POSSIBLE,
      aiCtcae: 'CTCAE G3 · 중대 (입원/연장)',
      aiCtcaeReason: '입원 연장으로 Grade 3',
      aiPairs: [{ term: '합성발진', drug: '합성약 A', who: POSSIBLE, aiFirstWho: PROBABLE }],
      rows: {
        adrRows: [adr()],
        suspectRows: [drug()],
        concomRows: [],
        pairEvals: [{ term: '합성발진', drug: '합성약 A', who: POSSIBLE }],
      },
      numericHold: hold,
    }));
    expect(parsed).not.toBeNull();
    expect(parsed?.data.causality?.ctcae).toBe('CTCAE G3 · 중대 (입원/연장)');
    expect(parsed?.data.causality?.ctcaeReason).toBe('입원 연장으로 Grade 3');
    expect(parsed?.data.causality?.who).toBe(POSSIBLE);
    expect(parsed?.data.causality?.pairs?.[0]?.aiFirstWho).toBe(PROBABLE);
    expect(numericHoldOf(parsed!)).toBe(hold);
    expect(isCaseWhoFromRule(parsed!)).toBe(false);
  });
});
