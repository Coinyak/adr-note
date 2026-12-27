import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  KOR_CHECKLIST_LABELS,
  NARANJO_CHECKLIST_LABELS,
  fallbackChecklistItems,
  filterAiChecklistAgainstFacts,
} from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { deriveClinicalFacts, deriveClinicalFactsForPair, evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, AdrRow, CausalityChecklistItem, EditQuestionItem, PairEval, SuspectRow } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { verifyPreservedTableWithExistingOpinion } from '../workspace/ai/stepCOpinionRecovery';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import { deriveCaseFactsWithSources, derivePairFactsWithSources } from '../workspace/scopedFactAuthority';
import { resolvePipelineAuthoritativeFacts } from '../workspace/ai/longEmrPipelineSupport';
import { evaluateRowsForReview } from '../workspace/ai/singleReviewExecution';

const makeSuspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약 A',
  kpicQuery: '',
  dose: '10mg',
  doseNote: '',
  freq: '',
  interval: '',
  startDate: '',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '모름',
  lot: '',
  ...over,
});

const makeAdr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '설사',
  meddra: '',
  startDate: '',
  endDate: '',
  timeNote: '',
  outcome: '모름',
  sae: '비중대',
  action: '',
  ...over,
});

const checklist = (labels: readonly string[], scores: Record<number, number | null>): CausalityChecklistItem[] =>
  labels.flatMap((label, index) => {
    const score = scores[index + 1];
    if (score === null) return [];
    const value = score ?? 0;
    return [{
      label,
      state: value > 0 ? 'ok' : value < 0 ? 'no' : 'na',
      score: value,
      note: `AI-${index + 1}`,
    }];
  });

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'synth_fact_authority',
  isBlank: false,
  detail: '',
  rawEmr: '',
  suspectRows: [makeSuspect()],
  adrRows: [makeAdr()],
  ...over,
});

const makeAiPair = (over: Partial<PairEval> = {}): PairEval => ({
  id: 'ai_1',
  term: '설사',
  drug: '합성약 A',
  who: 'Possible (가능함)',
  kor: '미평가',
  naranjo: '미평가',
  ctcae: 'CTCAE G1 · 비중대',
  sae: '비중대',
  outcome: '모름',
  korItems: checklist(KOR_CHECKLIST_LABELS, {}),
  naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, {}),
  ...over,
});

const makeQuestion = (
  slot: 'dechallenge' | 'rechallenge' | 'alternative_cause',
  status: EditQuestionItem['status'],
  answerValue?: EditQuestionItem['answerValue'],
  selected = 'val',
): EditQuestionItem => ({
  id: `q_${slot}_${status}_${selected}`,
  question: `${slot}?`,
  slot,
  status,
  targetDrug: '합성약 A',
  targetAdr: '설사',
  selectedOption: status === 'answered' ? selected : undefined,
  answerValue: status === 'answered' ? answerValue : undefined,
  options: answerValue ? [{ label: selected, value: selected, structuredValue: answerValue }] : [],
} as EditQuestionItem);

const makeContinuedQuestion = (): EditQuestionItem => ({
  id: 'q_continued',
  question: '투여 조치?',
  slot: 'drug_action',
  status: 'answered',
  targetDrug: '합성약 A',
  targetAdr: '설사',
  selectedOption: 'continued',
  answerValue: { kind: 'drug_action', value: 'continued' },
  options: [{ label: '유지', value: 'continued', structuredValue: { kind: 'drug_action', value: 'continued' } }],
} as EditQuestionItem);

describe('AI 근거 출처 분리 — 본문 단서 불변성', () => {
  const narrativeVariants = [
    ['빈 본문', ''],
    ['투여 후 서술', '합성약 A 투여 후 설사 발생.'],
    ['본원 기록 없는 전언', '본원 처방 기록 없음. 과거 타병원 복용 후 설사 발생했다는 환자 진술.'],
    ['본문만 중단 후 지속', '중단 후에도 설사 지속.'],
    ['본문만 병용약 원인', '병용약물이 원인으로 설명 가능함.'],
    ['본문만 비약물 원인', '패혈증이 원인으로 설명 가능함.'],
    ['본문만 시간 역전', '2026-01-05 합성약 A 투여 전 2026-01-01 설사 발현.'],
  ] as const;

  test('날짜 없는 표에서 본문 단서가 바뀌어도 AI 문항 점수·WHO·whoBlocked·평가불가·KAERS 치명 경고는 변하지 않는다', async () => {
    const snapshots: Array<unknown> = [];
    const conflictByLabel = new Map<string, string | undefined>();
    for (const [label, detail] of narrativeVariants) {
      const c = makeCase({
        detail,
        rawEmr: detail,
        suspectRows: [makeSuspect({ startDate: '', action: '' })],
        adrRows: [makeAdr({ startDate: '', outcome: '모름' })],
      });
      const aiPair = makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 0, 2: 3, 4: 2, 5: 1 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 0, 3: 1, 5: 2 }),
      });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
      const kaersFatal = kaersCopyWarnings({
        ...c,
        evalSummary: { ...c.evalSummary, who: pair.who, pairEvals: [pair] },
      }).includes('V5 치명 검증 오류가 남아 있습니다');
      snapshots.push({
        label,
        who: pair.who,
        whoBlocked: pair.whoBlocked ?? null,
        korScores: pair.korItems?.map((item) => item.score),
        naranjoScores: pair.naranjoItems?.map((item) => item.score),
        source: pair.source,
        kaersFatal,
      });
      conflictByLabel.set(label, pair.gradeConflict);
    }

    const base = snapshots[0] as Record<string, unknown>;
    for (const snap of snapshots) {
      const item = snap as Record<string, unknown>;
      expect({ ...item, label: undefined }, String(item.label)).toEqual({ ...base, label: undefined });
      expect(item.who, String(item.label)).toBe('Probable (상당히 확실함)');
      expect(item.whoBlocked, String(item.label)).toBeNull();
      expect(item.kaersFatal, String(item.label)).toBe(false);
    }
    expect(conflictByLabel.get('본원 기록 없는 전언') ?? '').not.toContain('전언');
    expect(conflictByLabel.get('본문만 병용약 원인') ?? '').not.toContain('병용약');
    expect(conflictByLabel.get('본문만 비약물 원인') ?? '').not.toContain('비약물');
    expect(conflictByLabel.get('본문만 중단 후 지속') ?? '').not.toContain('본문 단서');
  });

  test('표가 정순 날짜일 때도 본문 단서(전언·대체원인·중단 지속)는 AI 평가와 차단된 Certain 대체 등급을 오염시키지 않는다', async () => {
    for (const detail of [
      '본원 처방 기록 없음. 환자 구두 진술.',
      '합성약 A 중단 후 설사 지속.',
      '병용약물이 원인일 수 있음.',
      '기저질환 악화가 원인임.',
    ]) {
      const dated = makeCase({
        detail,
        rawEmr: detail,
        suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
        adrRows: [makeAdr({ startDate: '2026-01-03', outcome: '회복됨' })],
      });
      const [probable] = await buildPairEvalsForCase(dated, 'clinical', [
        makeAiPair({
          who: 'Probable (상당히 확실함)',
          korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
          naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 5: 2 }),
        }),
      ]);
      expect(probable.who, detail).toBe('Probable (상당히 확실함)');
      expect(probable.whoBlocked, detail).toBeUndefined();
      expect(probable.korItems?.[1].score, detail).toBe(3);
      expect(probable.korItems?.[3].score, detail).toBe(2);
      expect(probable.korItems?.[4].score, detail).toBe(1);
      expect(probable.naranjoItems?.[2].score, detail).toBe(1);
      expect(probable.naranjoItems?.[4].score, detail).toBe(2);
      expect(kaersCopyWarnings({
        ...dated,
        evalSummary: { ...dated.evalSummary, who: probable.who, pairEvals: [probable] },
      }), detail).not.toContain('V5 치명 검증 오류가 남아 있습니다');

      // 근거 없는 Certain은 차단하되 대체 등급에 본문 전언(Unassessable)을 유입시키지 않는다.
      const [blockedCertain] = await buildPairEvalsForCase(dated, 'clinical', [
        makeAiPair({ who: 'Certain (확실함)' }),
      ]);
      expect(blockedCertain.whoBlocked, detail).toBe(true);
      expect(blockedCertain.who, detail).toBe('Possible (가능함)');
      expect(blockedCertain.ruleWho, detail).toBe('Possible (가능함)');
      expect(blockedCertain.gradeConflict, detail).toContain('재투여 양성 또는 결정적 특이검사 미확인');
    }
  });

  test('caseCausality는 본문 전언이 있어도 보호된 AI 쌍(Possible)을 Unassessable로 덮어쓰지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const detail = '본원 처방 기록 없음. 과거 타병원 복용 후 설사 발생했다는 환자 진술.';
    const c = makeCase({
      detail,
      rawEmr: detail,
      suspectRows: [makeSuspect({ startDate: '', action: '알 수 없음' })],
      adrRows: [makeAdr({ startDate: '', outcome: '모름' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [makeAiPair({ who: 'Possible (가능함)', source: 'ai' })],
      },
    });
    const next = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(next.evalSummary.pairEvals?.[0].who).toBe('Possible (가능함)');
    expect(next.evalSummary.who).toBe('Possible (가능함)');
  });
});

describe('표 날짜 역전 강제 vs 정순 비가점 및 부분 응답', () => {
  test('표의 정순 날짜는 AI 0점/-3점을 올리지 않고, 역전 날짜만 본문 전언이 있어도 -3/-1·Unlikely를 강제한다', async () => {
    const forward = makeCase({
      detail: '합성약 A 투여 후 설사 발생.',
      suspectRows: [makeSuspect({ startDate: '2026-03-01' })],
      adrRows: [makeAdr({ startDate: '2026-03-03' })],
    });
    const [zeroKept] = await buildPairEvalsForCase(forward, 'clinical', [
      makeAiPair({
        who: 'Possible (가능함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 0 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 0 }),
      }),
    ]);
    expect([zeroKept.korItems?.[0].score, zeroKept.naranjoItems?.[1].score]).toEqual([0, 0]);

    const [negKept] = await buildPairEvalsForCase(forward, 'clinical', [
      makeAiPair({
        who: 'Possible (가능함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: -3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: -1 }),
      }),
    ]);
    expect([negKept.korItems?.[0].score, negKept.naranjoItems?.[1].score]).toEqual([-3, -1]);

    const reversedWithHearsay = makeCase({
      detail: '본원 처방 기록 없음. 환자 구두 진술.',
      suspectRows: [makeSuspect({ startDate: '2026-03-05' })],
      adrRows: [makeAdr({ startDate: '2026-03-01' })],
    });
    const [forced] = await buildPairEvalsForCase(reversedWithHearsay, 'clinical', [
      makeAiPair({
        who: 'Possible (가능함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
      }),
    ]);
    expect([forced.korItems?.[0].score, forced.naranjoItems?.[1].score]).toEqual([-3, -1]);
    expect(forced.who).toBe('Unlikely (가능성 적음)');
    expect(forced.whoBlocked).toBe(true);
    expect(kaersCopyWarnings({
      ...reversedWithHearsay,
      evalSummary: { ...reversedWithHearsay.evalSummary, who: 'Possible (가능함)', pairEvals: [{ ...forced, who: 'Possible (가능함)' }] },
    })).toContain('V5 치명 검증 오류가 남아 있습니다');
  });

  test('AI 부분 문항 응답에서 누락된 슬롯은 정순 날짜·본문 추정으로 +3/+2/+1을 재주입하지 않는다', async () => {
    const c = makeCase({
      detail: '합성약 A 투여 후 설사 발생. 중단 후 호전. 병용약 및 비약물 원인 배제. CK 420.',
      suspectRows: [makeSuspect({ startDate: '2026-03-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-03-03', outcome: '회복됨' })],
      evidence: [{ drug: '합성약 A', role: '의심약', status: '실시간 확인됨', quote: 'diarrhea', sourceLabel: 'OpenFDA', url: 'https://example.test' }],
    });
    const [partial] = await buildPairEvalsForCase(c, 'clinical', [
      makeAiPair({
        who: 'Possible (가능함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: null, 2: null, 4: null, 5: null, 6: null, 8: null }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 1: null, 2: null, 3: null, 5: null, 10: null }),
      }),
    ]);
    expect(partial.korItems?.map((item) => item.score)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(partial.naranjoItems?.map((item) => item.score)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    const bundle = derivePairFactsWithSources(c, c.adrRows[0], c.suspectRows[0]);
    const onlyFirstKor = { label: KOR_CHECKLIST_LABELS[0], state: 'na' as const, score: 0, note: 'AI-1' };
    expect(filterAiChecklistAgainstFacts([onlyFirstKor], 'kor', bundle.authoritativeFacts)).toEqual([onlyFirstKor]);
    const localAuth = evaluateFactsLocalFallback(bundle.authoritativeFacts, 'clinical', c);
    expect(fallbackChecklistItems(localAuth.korItems, 'kor', bundle.authoritativeFacts)).toEqual([]);
  });

  test('척도 전체 누락(naranjoItems=[])은 미평가·빈 목록+안내로 두고, 전부 기각·WHO 차단은 정순 가점 없이 요약·rule 재평가를 보존한다', async () => {
    const korOnly = checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 });
    const narratives = ['', '본원 처방 기록 없음. 환자 구두 진술.', '중단 후 발진 호전됨.', '병용약물이 원인으로 설명 가능함.'];
    const naranjoSnapshots = await Promise.all(narratives.map(async (detail) => {
      const c = makeCase({
        detail,
        suspectRows: [makeSuspect({ startDate: '2026-01-05', action: '투여중지' })],
        adrRows: [makeAdr({ term: '발진', startDate: '2026-01-06', outcome: '모름' })],
      });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [
        makeAiPair({ term: '발진', who: 'Probable (상당히 확실함)', korItems: korOnly, naranjoItems: [] }),
      ]);
      return { naranjo: pair.naranjo, naranjoItems: pair.naranjoItems, conflict: pair.gradeConflict?.includes('Naranjo 척도 미응답'), source: pair.source };
    }));
    expect(naranjoSnapshots).toEqual(narratives.map(() => ({ naranjo: '미평가', naranjoItems: undefined, conflict: true, source: 'ai' })));

    // AI 항목 전부 기각(전부 표 역전 모순)은 역전(-3/-1)만 강제하고, WHO 차단은 정순 가점을 재주입하지 않는다.
    const revCase = makeCase({
      detail: '합성약 A 중단 후 설사 호전.',
      suspectRows: [makeSuspect({ startDate: '2026-01-10', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-05', outcome: '회복됨' })],
    });
    const [allRejected] = await buildPairEvalsForCase(revCase, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, note: 'AI' }],
        naranjoItems: [{ label: NARANJO_CHECKLIST_LABELS[1], state: 'ok', score: 2, note: 'AI' }],
      }),
    ]);
    expect([allRejected.korItems?.[0].score, allRejected.naranjoItems?.[1].score]).toEqual([-3, -1]);
    expect(allRejected.who).toBe('Unlikely (가능성 적음)');

    const datedStop = makeCase({
      detail: '합성약 A 투여 후 설사 호전.',
      suspectRows: [makeSuspect({ startDate: '2026-01-05', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-06', outcome: '회복됨' })],
    });
    const [blockedSummaryOnly] = await buildPairEvalsForCase(datedStop, 'clinical', [{
      id: 'ai_cert', term: '설사', drug: '합성약 A', who: 'Certain (확실함)',
      kor: '12점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
    }]);
    expect(blockedSummaryOnly.whoBlocked).toBe(true);
    expect([blockedSummaryOnly.kor, blockedSummaryOnly.naranjo]).toEqual(['12점 (Certain)', '9점 (Definite)']);
    expect([blockedSummaryOnly.korItems, blockedSummaryOnly.naranjoItems]).toEqual([undefined, undefined]);

    // 정상 요약만 있는 AI 응답과 기존 source='rule' 재평가는 각각 보존·규칙 재계산한다.
    const [summaryOnly] = await buildPairEvalsForCase(datedStop, 'clinical', [{
      id: 'ai_sum', term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
    }]);
    expect(summaryOnly).toMatchObject({ kor: '7점 (Probable)', naranjo: '5점 (Probable)', source: 'ai', korItems: undefined, naranjoItems: undefined });

    const [ruleReeval] = await buildPairEvalsForCase(datedStop, 'clinical', [{
      id: 'rule_prev', term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)', naranjo: '5점 (Probable)', ctcae: 'G1', sae: '비중대', outcome: '회복됨', source: 'rule',
    }]);
    expect(ruleReeval.source).toBe('rule');
    expect(ruleReeval.korItems?.[0].score).toBe(3);
  });

  test('caseCausality는 AI Certain 기각으로 source=rule이 된 쌍도 본문 전언만으로 상단만 평가불가로 덮지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const detail = '본원 처방 기록 없음. 환자 구두 진술.';
    const c = makeCase({
      detail, rawEmr: detail,
      suspectRows: [makeSuspect({ startDate: '2026-01-05', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-06', outcome: '회복됨' })],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [{
          id: 'ai_c', term: '설사', drug: '합성약 A', who: 'Certain (확실함)',
          kor: '12점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '회복됨',
        }],
      },
    });
    const next = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(next.evalSummary.pairEvals?.[0].whoBlocked).toBe(true);
    expect(next.evalSummary.pairEvals?.[0].source).toBe('ai');
    expect(next.evalSummary.who).toBe('Possible (가능함)');
    expect(next.evalSummary.pairEvals?.[0].who).toBe('Possible (가능함)');
  });
});

describe('부분호전·미회복·평가자 답변·잠금 우선', () => {
  test('표 미회복+투여중지에서는 부분호전·단순지속 모두 AI +3·Probable을 지키고 안내하며, 평가자 아니오만 차단한다', async () => {
    const partialCase = makeCase({
      detail: '2026-01-01 합성약 A 투여 후 2026-01-02 설사 발생. 중단 후 설사 횟수 감소, 완전 회복은 되지 않음.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복되지 않음' })],
    });
    const [partialPair] = await buildPairEvalsForCase(partialCase, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      }),
    ]);
    expect([partialPair.korItems?.[1].score, partialPair.naranjoItems?.[2].score]).toEqual([3, 1]);
    expect(partialPair.who).toBe('Probable (상당히 확실함)');
    expect(partialPair.whoBlocked).toBeUndefined();
    expect(kaersCopyWarnings({
      ...partialCase,
      evalSummary: { ...partialCase.evalSummary, who: partialPair.who, pairEvals: [partialPair] },
    })).not.toContain('V5 치명 검증 오류가 남아 있습니다');

    // 표에 투여중지가 없으면 본문 중단+지속만으로 차단하지 않는다.
    const noTableStop = makeCase({
      detail: '의심약 중단 후 설사 호전 없이 지속.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복되지 않음' })],
    });
    const [noStopPair] = await buildPairEvalsForCase(noTableStop, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      }),
    ]);
    expect([noStopPair.korItems?.[1].score, noStopPair.naranjoItems?.[2].score]).toEqual([3, 1]);
    expect(noStopPair.who).toBe('Probable (상당히 확실함)');
    expect(noStopPair.whoBlocked).toBeUndefined();

    // 표 투여중지 + 미회복 + 단순 지속은 평가자 답변 없이 자동 감점·차단하지 않고 안내만 남긴다(P1).
    const persistentCase = makeCase({
      detail: '2026-01-01 합성약 A 투여 후 2026-01-02 설사 발생. 중단 후에도 설사 지속(개선 근거 없음).',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복되지 않음' })],
    });
    const [unblocked] = await buildPairEvalsForCase(persistentCase, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      }),
    ]);
    expect([unblocked.korItems?.[1].score, unblocked.naranjoItems?.[2].score]).toEqual([3, 1]);
    expect(unblocked.who).toBe('Probable (상당히 확실함)');
    expect(unblocked.whoBlocked).toBeUndefined();
    expect(unblocked.gradeConflict).toContain('표 결과(미회복)와 AI 호전 점수 충돌');

    const [blocked] = await buildPairEvalsForCase({
      ...persistentCase,
      editQuestionItems: [makeQuestion('dechallenge', 'answered', { kind: 'dechallenge', value: 'no' }, 'no')],
    }, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      }),
    ]);
    expect([blocked.korItems?.[1].score, blocked.naranjoItems?.[2].score]).toEqual([-2, 0]);
    expect(blocked.who).toBe('Possible (가능함)');
    expect(blocked.whoBlocked).toBe(true);
  });

  test('미확정 확인 질문은 본문 단서(호전 없음·대체원인)를 권위 사실로 승격하지 않으며, 명시 답변·잠금이 우선한다', async () => {
    for (const status of ['open', 'reopened', 'deferred', 'unknown', 'not_applicable'] as const) {
      const c = makeCase({
        detail: '중단 후 설사 지속. 병용약물이 원인임. 패혈증이 원인임.',
        suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
        adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '모름' })],
        editQuestionItems: [
          makeQuestion('dechallenge', status),
          makeQuestion('alternative_cause', status),
        ],
      });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [
        makeAiPair({
          who: 'Probable (상당히 확실함)',
          korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
          naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 5: 2 }),
        }),
      ]);
      expect(pair.who, status).toBe('Probable (상당히 확실함)');
      expect(pair.whoBlocked, status).toBeUndefined();
      expect([pair.korItems?.[1].score, pair.korItems?.[3].score, pair.korItems?.[4].score], status).toEqual([3, 2, 1]);
    }

    // 계속 투여 답변은 표의 미회복보다 우선해 호전 없음(-2)을 강제하지 않는다.
    const continuedCase = makeCase({
      detail: '중단 후 설사 지속.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복되지 않음' })],
      editQuestionItems: [makeContinuedQuestion()],
    });
    const [continuedPair] = await buildPairEvalsForCase(continuedCase, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
      }),
    ]);
    expect(continuedPair.who).toBe('Probable (상당히 확실함)');
    expect(continuedPair.korItems?.[1].score).toBe(3);

    // 명시적 대체원인 답변(disease)은 본문과 무관하게 우선하지만, 잠긴 문항은 덮어쓰지 않는다.
    const answeredDisease = makeCase({
      detail: '다른 원인 배제됨.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복됨' })],
      editQuestionItems: [makeQuestion('alternative_cause', 'answered', { kind: 'alternative_cause', value: 'disease' }, 'disease')],
    });
    const [altBlocked] = await buildPairEvalsForCase(answeredDisease, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 0, 5: 1 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 5: 2 }),
      }),
    ]);
    expect(altBlocked.whoBlocked).toBe(true);
    expect([altBlocked.korItems?.[4].score, altBlocked.naranjoItems?.[4].score]).toEqual([-1, -1]);

    const lockedKor5 = checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 0, 5: 1 }).map((item, idx) =>
      idx === 4 ? { ...item, locked: true, note: '수동 잠금' } : item);
    const [withLock] = await buildPairEvalsForCase(answeredDisease, 'clinical', [
      makeAiPair({ who: 'Probable (상당히 확실함)', korItems: lockedKor5 }),
    ]);
    expect(withLock.korItems?.[4]).toMatchObject({ score: 1, locked: true, note: '수동 잠금' });
  });
});

describe('장문 V5·단문 V5·AI 자체 모순·규칙 전용 보존', () => {
  test('longEmrPipeline V5는 본문 전언·중단 지속·대체원인만으로 V5 오류나 자동 수리 호출을 만들지 않는다', async () => {
    const raw = '2026-01-01 합성약 A 10mg 투여 후 2026-01-02 설사 발생. 본원 처방 기록 없음. 중단 후에도 설사 지속. 패혈증이 원인임.';
    const doc = indexEmrLocal(raw, 'case_v5_narrative_safe');
    const spanId = doc.spans[0].spanId;
    let repairCalls = 0;
    const out = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_v5_narrative_safe',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      spans: doc.spans,
      annotations: doc.annotations,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') {
          return JSON.stringify({
            adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '모름', evidenceSpans: [{ spanId, quote: '설사 발생' }] })],
            suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지', evidenceSpans: [{ spanId, quote: '합성약 A 10mg' }] })],
            concomRows: [],
            pairEvals: [{ term: '설사', drug: '합성약 A' }],
          });
        }
        if (stage === 'repair') {
          repairCalls += 1;
          return JSON.stringify({ opinion: '수리됨', causality: { who: 'Possible (가능함)' } });
        }
        return JSON.stringify({ opinion: 'WHO-UMC Probable로 평가한다.', causality: { who: 'Probable (상당히 확실함)' } });
      },
    });
    expect(repairCalls).toBe(0);
    expect(out.violations.filter((v) => v.code === 'V5' && v.severity === 'error')).toEqual([]);
    expect(out.comparisonCards.length).toBeGreaterThan(0);

    // Step C 의견 실패 시 보존된 기존 의견 검증도 동일한 authoritativeFacts를 공유한다.
    const preserved = makeCase({
      detail: raw,
      rawEmr: raw,
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '모름' })],
    });
    const preservedBundle = derivePairFactsWithSources(preserved, preserved.adrRows[0], preserved.suspectRows[0]);
    const preservedCheck = verifyPreservedTableWithExistingOpinion({
      rows: { adrRows: preserved.adrRows, suspectRows: preserved.suspectRows, concomRows: [] },
      existingOpinion: 'WHO-UMC Probable로 평가한다.',
      facts: preservedBundle.facts,
      authoritativeFacts: preservedBundle.authoritativeFacts,
      ruleWho: 'Unassessable (평가불가)',
    });
    expect(preservedCheck.violations.filter((v) => v.code === 'V5' && v.severity === 'error')).toEqual([]);
  });

  test('verifyTier1GuidelineAudit·evaluateRowsForReview는 authoritativeFacts 기준으로 AI V5 오류를 판정하고 안내를 남긴다', async () => {
    const c = makeCase({
      detail: '패혈증이 원인임. 본원 처방 기록 없음.',
      rawEmr: '패혈증이 원인임. 본원 처방 기록 없음.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복됨' })],
    });
    const evaluated = await evaluateRowsForReview(
      {
        working: c,
        userPrompt: '',
        reportConfig: DEFAULT_REPORT_CONFIG,
        caseRules: [],
        policy: 'clinical',
        userRefs: [],
        pathBCases: [],
        evidence: [],
        confirmedAnswers: [],
        llmConfig: { provider: 'auto', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto' },
        providerStatuses: [],
        signal: new AbortController().signal,
        reportProgress: () => {},
        onAttempt: () => {},
        callAiWithAdrJsonRetry: async () => { throw new Error('unused'); },
      },
      { adrRows: c.adrRows, suspectRows: c.suspectRows, concomRows: [] },
      false,
    );
    const v5 = verifyTier1GuidelineAudit({
      facts: evaluated.facts,
      authoritativeFacts: evaluated.authoritativeFacts,
      ruleWho: evaluated.ruleEval.who,
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(v5.violations.filter((v) => v.code === 'V5' && v.severity === 'error')).toEqual([]);
    expect(v5.cards).toHaveLength(1);
  });

  test('AI 자체 모순(Kor 4=-3/Kor 5=-1)과 Certain 요건은 계속 차단하고 AI 없는 규칙 전용 평가는 변하지 않는다', async () => {
    const c = makeCase({
      detail: '합성약 A 투여 후 설사 발생. 중단 후 설사 지속. 본원 처방 기록 없음.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복됨' })],
    });
    const [selfConflict] = await buildPairEvalsForCase(c, 'clinical', [
      makeAiPair({
        who: 'Probable (상당히 확실함)',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: -3, 5: 0 }),
      }),
    ]);
    expect(selfConflict.whoBlocked).toBe(true);
    expect(selfConflict.who).toBe('Possible (가능함)');
    expect(selfConflict.gradeConflict).toContain('AI 자기모순');

    const hearsayRule = makeCase({
      detail: '본원 처방 기록 없음. 환자 구두 진술.',
      suspectRows: [makeSuspect({ startDate: '', action: '알 수 없음' })],
      adrRows: [makeAdr({ startDate: '', outcome: '모름' })],
    });
    const ruleFacts = deriveClinicalFacts(hearsayRule)!;
    expect(ruleFacts.temporalState).toBe('missing_unverifiable');
    expect(evaluateFactsLocalFallback(ruleFacts, 'clinical', hearsayRule).who).toBe('Unassessable (평가불가)');

    const narrativeRule = makeCase({
      detail: '합성약 A 투여 후 설사 발생. 중단 후에도 설사 지속.',
      suspectRows: [makeSuspect({ startDate: '', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '', outcome: '' })],
    });
    const pairRuleFacts = deriveClinicalFactsForPair(narrativeRule, narrativeRule.adrRows[0], narrativeRule.suspectRows[0]);
    expect(pairRuleFacts.temporalState).toBe('plausible_narrative');
    expect(pairRuleFacts.dechallengeImproved).toBe(false);
    const [ruleOnlyPair] = await buildPairEvalsForCase(narrativeRule, 'clinical');
    expect(ruleOnlyPair.source).toBe('rule');
    expect(ruleOnlyPair.korItems?.[0].score).toBe(3);
    expect(ruleOnlyPair.korItems?.[1].score).toBe(-2);
  });

  test('다중약물 V5는 대표 쌍 근거·잠금을 우선하고 모호한 교차곱·첫 의심약으로는 자동 차단하지 않으며 applyScopedAnswers와 결과를 공유한다', () => {
    const drugA = makeSuspect({ drug: '합성약 A', startDate: '2026-01-10', action: '투여중지', rechallenge: '모름' });
    const drugB = makeSuspect({ drug: '합성약 B', startDate: '2026-01-01', action: '용량변경없음', rechallenge: '모름' });
    const rash = makeAdr({ term: '발진', startDate: '2026-01-05', outcome: '회복되지 않음' });
    const lockedKor8: CausalityChecklistItem[] = [{ label: '8. 특이적인 검사', state: 'ok', score: 3, note: '잠금', locked: true }];
    const multi = makeCase({ detail: '두 약 병용.', suspectRows: [drugA, drugB], adrRows: [rash] });

    // 모호/동점 상태: A의 역전·중단+미회복이 B를 자동 차단하지 않는다.
    const ambiguous = deriveCaseFactsWithSources(multi)!;
    expect(ambiguous.authoritativeFacts.temporalOk).toBeNull();
    expect(ambiguous.authoritativeFacts.dechallengeImproved).toBeNull();

    // 대표 쌍이 B(Probable)로 유일하면 B의 정순 날짜가 우선된다.
    const repB = resolvePipelineAuthoritativeFacts({
      caseLike: multi,
      pairs: [
        { term: '발진', drug: '합성약 A', who: 'Possible (가능함)', korItems: lockedKor8 },
        { term: '발진', drug: '합성약 B', who: 'Probable (상당히 확실함)' },
      ],
      fallbackAuthoritativeFacts: ambiguous.authoritativeFacts,
    });
    expect(repB.temporalOk).toBe(true);
    expect(repB.specificTestPositive).toBeNull();

    // 대표 쌍이 A(Certain)이고 A에 8번(+3) 잠금이 있으면 보존된다.
    const repA = resolvePipelineAuthoritativeFacts({
      caseLike: multi,
      pairs: [
        { term: '발진', drug: '합성약 A', who: 'Certain (확실함)', korItems: lockedKor8 },
        { term: '발진', drug: '합성약 B', who: 'Possible (가능함)' },
      ],
      fallbackAuthoritativeFacts: ambiguous.authoritativeFacts,
    });
    expect(repA.temporalOk).toBe(false);
    expect(repA.specificTestPositive).toBe(true);

    // 모든 쌍이 명백히 역전되면 대표 쌍이 없어도 차단한다.
    const allRev = deriveCaseFactsWithSources(makeCase({
      detail: '두 약 병용.',
      suspectRows: [drugA, makeSuspect({ drug: '합성약 B', startDate: '2026-01-12' })],
      adrRows: [rash],
    }))!;
    expect(allRev.authoritativeFacts.temporalOk).toBe(false);

    // applyScopedAnswers와 buildFactBundle(derivePairFactsWithSources)이 같은 답변 적용 결과를 낸다.
    const answeredCase = makeCase({
      detail: '중단 후 설사 지속.',
      suspectRows: [makeSuspect({ startDate: '2026-01-01', action: '투여중지' })],
      adrRows: [makeAdr({ startDate: '2026-01-02', outcome: '회복되지 않음' })],
      editQuestionItems: [
        makeQuestion('alternative_cause', 'answered', { kind: 'alternative_cause', value: 'disease' }, 'disease'),
      ],
    });
    const pairBundle = derivePairFactsWithSources(answeredCase, answeredCase.adrRows[0], answeredCase.suspectRows[0]);
    const direct = applyScopedAnswers(answeredCase, '합성약 A', '설사', deriveClinicalFactsForPair(answeredCase, answeredCase.adrRows[0], answeredCase.suspectRows[0]));
    expect(pairBundle.facts.nonDrugExplain).toBe(direct.nonDrugExplain);
    expect(pairBundle.facts.concomCanExplain).toBe(direct.concomCanExplain);
  });
});
