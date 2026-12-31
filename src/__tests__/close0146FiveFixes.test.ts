import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { buildDefaultKorItems } from '../domain/evalChecklist';
import { buildWhoChecksFromKorItems } from '../domain/whoEvidence';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem, PairEval } from '../types/adr';
import { decideDetailDistillAction, needsDetailDistill } from '../utils/detailDistill';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { classifyDechallengeQuestionScope, resolveScopedAnswerOverrides } from '../workspace/clarificationApply';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  vi.restoreAllMocks();
});

const checklist = (
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { notes?: Record<number, string>; locked?: number[]; unanswered?: number[] },
): CausalityChecklistItem[] =>
  labels.map((label, idx) => {
    const slot = idx + 1;
    const score = scores[slot] ?? 0;
    const isUnanswered = opts?.unanswered?.includes(slot);
    const isLocked = opts?.locked?.includes(slot);
    return {
      label,
      state: isUnanswered ? 'na' : score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      score: isUnanswered ? 0 : score,
      note: isUnanswered ? 'AI 미응답' : (opts?.notes?.[slot] ?? '합성 AI 근거'),
      ...(isUnanswered ? { unanswered: true } : {}),
      ...(isLocked ? { locked: true } : {}),
    };
  });

const makeQuestion = (over: Partial<EditQuestionItem>): EditQuestionItem => {
  const answerValue = over.answerValue ?? { kind: 'dechallenge', value: 'yes' };
  return {
    id: over.id ?? 'q_dech',
    question: over.question ?? '감량 후 호전되었나요?',
    slot: over.slot ?? 'dechallenge',
    status: over.status ?? 'answered',
    targetDrug: over.targetDrug ?? '새론정 10mg',
    targetAdr: over.targetAdr ?? '발진',
    selectedOption: over.selectedOption ?? (answerValue.value === 'yes' ? '예' : '아니오'),
    answerValue,
    options: over.options ?? [
      { label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } },
      { label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } },
    ],
    ...over,
  };
};

const makeCase = (opts: {
  detail?: string;
  action?: string;
  outcome?: string;
  questions?: EditQuestionItem[];
  pairEvals?: PairEval[];
}): AdrCase => {
  const detail = opts.detail ?? '2026-10-01 새론정 10mg 시작. 2026-10-03 발진 발생. 2026-10-04 새론정 5mg으로 감량 후 발진 부분 호전. 2026-10-05 완전 중단(이후 추적 미기록).';
  return {
    ...createBlankCase(),
    id: 'synth_close_0146',
    isBlank: false,
    rawEmr: detail,
    detail,
    editQuestionItems: opts.questions ?? [],
    adrRows: [{
      term: '발진',
      meddra: '',
      startDate: '2026-10-03',
      endDate: '',
      timeNote: '',
      outcome: opts.outcome ?? '회복중',
      sae: '비중대',
      action: '',
    }],
    suspectRows: [{
      drug: '새론정 10mg',
      kpicQuery: '',
      dose: '10mg',
      doseNote: '',
      freq: 'qd',
      interval: '',
      startDate: '2026-10-01',
      endDate: opts.action === '투여중지' ? '2026-10-05' : '',
      indication: '',
      meddraCode: '',
      action: opts.action ?? '투여중지',
      rechallenge: '모름',
      lot: '',
    }],
    evalSummary: {
      ...createBlankCase().evalSummary,
      pairEvals: opts.pairEvals,
    },
  };
};

const k2n3n8 = (pair: PairEval) => [
  pair.korItems?.[1].score,
  pair.naranjoItems?.[2].score,
  pair.naranjoItems?.[7].score,
];

describe('ADR Note 0.1.46 최종 마감 5항목 회귀 검증', () => {
  describe('① Naranjo 3번·8번 독립 근거 보존', () => {
    test('중단 후 호전 없음 답변이 독립적인 특이 길항제 근거 N3=+1을 지우지 않는다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const aiPair: PairEval = {
        id: 'ai_n3_indep',
        term: '발진',
        drug: '새론정 10mg',
        who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)',
        naranjo: '3점 (Possible)',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '회복중',
        source: 'ai',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '중단 후 호전' } }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 8: 0 }, { notes: { 3: '특이 길항제 투여 후 호전' } }),
      };
      const c = makeCase({
        action: '투여중지',
        questions: [makeQuestion({
          id: 'q_stop_no',
          question: '중단 후 호전되었나요?',
          selectedOption: '아니오',
          answerValue: { kind: 'dechallenge', value: 'no' },
        })],
        pairEvals: [aiPair],
      });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
      expect(k2n3n8(pair)).toEqual([-2, 1, 0]);
      expect(pair.naranjoItems?.[2].note).toBe('특이 길항제 투여 후 호전');
      expect(pair.aiNaranjoItems?.[2].score).toBe(1);
    });

    test('감량 후 호전 없음 답변이 독립적인 증량 시 악화 근거 N8=+1을 지우지 않는다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const aiPair: PairEval = {
        id: 'ai_n8_indep',
        term: '발진',
        drug: '새론정 10mg',
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '3점 (Possible)',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '회복중',
        source: 'ai',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0, 8: 1 }, { notes: { 8: '증량 시 증상 악화 확인' } }),
      };
      const c = makeCase({
        action: '용량감소',
        questions: [makeQuestion({
          id: 'q_red_no',
          question: '감량 후 호전되었나요?',
          selectedOption: '아니오',
          answerValue: { kind: 'dechallenge', value: 'no' },
        })],
        pairEvals: [aiPair],
      });
      const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
      expect(k2n3n8(pair)).toEqual([-2, 0, 1]);
      expect(pair.naranjoItems?.[7].note).toBe('증량 시 증상 악화 확인');
      expect(pair.aiNaranjoItems?.[7].score).toBe(1);
    });

    test('동일 근거의 명시적 사용자 정정·잠금은 존중하고, 무관 문항 수정 후 저장·재열기·재계산해도 유지된다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const aiPair: PairEval = {
        id: 'ai_persist',
        term: '발진',
        drug: '새론정 10mg',
        who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)',
        naranjo: '4점 (Possible)',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '회복중',
        source: 'ai',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 8: 1 }, {
          notes: { 3: '특이 길항제 근거', 8: '증량 시 악화 근거' },
          locked: [3],
        }),
      };
      const c = makeCase({
        action: '투여중지',
        questions: [
          makeQuestion({
            id: 'q_stop_no',
            question: '중단 후 호전되었나요?',
            selectedOption: '아니오',
            answerValue: { kind: 'dechallenge', value: 'no' },
          }),
          makeQuestion({
            id: 'q_red_no',
            question: '감량 후 호전되었나요?',
            selectedOption: '아니오',
            answerValue: { kind: 'dechallenge', value: 'no' },
          }),
        ],
        pairEvals: [aiPair],
      });
      const applied = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
      expect(k2n3n8(applied.evalSummary.pairEvals![0])).toEqual([-2, 1, 1]);

      const editedUnrelated: AdrCase = {
        ...applied,
        evalSummary: {
          ...applied.evalSummary,
          korItems: applied.evalSummary.korItems!.map((item, idx) =>
            idx === 2 ? { ...item, state: 'ok' as const, score: 1, note: '무관 문항 수정', locked: true } : item),
        },
      };
      const [reopened] = parseSavedCases([JSON.stringify(editedUnrelated)], DEFAULT_REPORT_CONFIG);
      const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
      expect(k2n3n8(recomputed.evalSummary.pairEvals![0])).toEqual([-2, 1, 1]);
      expect(recomputed.evalSummary.korItems?.[2]).toMatchObject({ score: 1, locked: true, note: '무관 문항 수정' });
      expect(recomputed.evalSummary.pairEvals?.[0].naranjoItems?.[2]).toMatchObject({ score: 1, locked: true, note: '특이 길항제 근거' });
      expect(recomputed.evalSummary.pairEvals?.[0].naranjoItems?.[7]).toMatchObject({ score: 1, note: '증량 시 악화 근거' });
      expect(recomputed.evalSummary.pairEvals?.[0].aiKorItems?.[1].score).toBe(3);
    });
  });

  describe('② 모호한 답변의 강제 처치 귀속 방지', () => {
    test('표 최종 조치가 투여중지여도 모호한 질문은 discontinuation으로 승격되지 않고 3/0/1 대조군을 깨지 않는다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const ambiguousQ = makeQuestion({ id: 'q_ambig', question: '이후 호전되었나요?' });
      const paraphrasedQ = makeQuestion({ id: 'q_para', question: '용량을 줄인 뒤 호전되었나요?' });
      const structuredParaQ = makeQuestion({
        id: 'q_para_struct',
        question: '용량을 줄인 뒤 호전되었나요?',
        selectedOption: '용량감소 후 호전',
        options: [{
          label: '용량감소 후 호전',
          value: '용량감소 후 호전',
          structuredValue: { kind: 'dechallenge', value: 'yes' },
          preview: { target: 'suspect', field: 'action', before: '투여중지', after: '용량감소', rowKey: '새론정 10mg' },
        }],
      });
      const explicitRedQ = makeQuestion({ id: 'q_red', question: '감량 후 호전되었나요?' });

      expect(classifyDechallengeQuestionScope(ambiguousQ)).toBe('ambiguous');
      expect(classifyDechallengeQuestionScope(paraphrasedQ)).toBe('ambiguous');
      expect(classifyDechallengeQuestionScope(structuredParaQ)).toBe('dose_reduction');
      expect(classifyDechallengeQuestionScope(explicitRedQ)).toBe('dose_reduction');

      const ambigCase = makeCase({ action: '투여중지', questions: [ambiguousQ] });
      const ovAmbig = resolveScopedAnswerOverrides(ambigCase, '새론정 10mg', '발진');
      expect(ovAmbig.discontinuation).toBe('none');
      expect(ovAmbig.doseReduction).toBe('none');
      expect(ovAmbig.dechallenge).toBe('yes');

      const [ambigPair] = await buildPairEvalsForCase(ambigCase, 'clinical');
      expect(k2n3n8(ambigPair)).toEqual([3, 0, 1]);
      expect(ambigPair.korItems?.[1].note).not.toContain('투여중지');
    });

    test('인용문에 감량과 중단이 함께 있어도 질문 자체 범위가 명확하면 오분류하지 않고, 모호하면 강제하지 않는다', () => {
      const clearRedWithBothQuote = makeQuestion({
        id: 'q_clear_red',
        question: '감량 후 호전되었나요?',
        purpose: '투여중지 경과까지 함께 참고',
        evidenceQuote: '2026-10-04 감량 후 부분 호전, 2026-10-05 완전 중단',
      });
      const ambigWithBothQuote = makeQuestion({
        id: 'q_ambig_quote',
        question: '이후 호전되었나요?',
        evidenceQuote: '2026-10-04 감량 후 부분 호전, 2026-10-05 완전 중단',
      });
      expect(classifyDechallengeQuestionScope(clearRedWithBothQuote)).toBe('dose_reduction');
      expect(classifyDechallengeQuestionScope(ambigWithBothQuote)).toBe('ambiguous');
    });

    test('명시적 중단 호전·분리 답변·보류·철회·미응답/유효 0점 대조군을 구분한다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const bothYes = makeCase({
        action: '투여중지',
        questions: [
          makeQuestion({ id: 'q_red', question: '감량 후 호전되었나요?' }),
          makeQuestion({ id: 'q_stop', question: '완전 중단 후 추가 호전이 있었나요?' }),
        ],
      });
      const [bothPair] = await buildPairEvalsForCase(bothYes, 'clinical');
      expect(k2n3n8(bothPair)).toEqual([3, 1, 1]);

      const redNoStopYes = makeCase({
        action: '투여중지',
        questions: [
          makeQuestion({ id: 'q_red_no', question: '감량 후 호전되었나요?', selectedOption: '아니오', answerValue: { kind: 'dechallenge', value: 'no' } }),
          makeQuestion({ id: 'q_stop_yes', question: '중단 후 호전되었나요?', selectedOption: '예', answerValue: { kind: 'dechallenge', value: 'yes' } }),
        ],
      });
      const [splitPair] = await buildPairEvalsForCase(redNoStopYes, 'clinical');
      expect(k2n3n8(splitPair)).toEqual([3, 1, 0]);

      const deferredCase = makeCase({
        action: '투여중지',
        questions: [makeQuestion({ id: 'q_def', question: '이후 호전되었나요?', status: 'deferred' })],
      });
      const ovDef = resolveScopedAnswerOverrides(deferredCase, '새론정 10mg', '발진');
      expect(ovDef.dechallenge).toBe('clear');
      expect(ovDef.discontinuation).toBe('none');
      expect(ovDef.doseReduction).toBe('none');

      const aiUnanswered: PairEval = {
        id: 'ai_unans',
        term: '발진',
        drug: '새론정 10mg',
        who: 'Possible (가능함)',
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '알 수 없음',
        source: 'ai',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }, { unanswered: [2] }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0, 8: 0 }),
      };
      const [unansPair] = await buildPairEvalsForCase(makeCase({ action: '용량감소', pairEvals: [aiUnanswered] }), 'clinical', [aiUnanswered]);
      expect(unansPair.korItems?.[1].unanswered).toBe(true);
      expect(unansPair.naranjoItems?.[2].unanswered).toBeUndefined();
      expect(unansPair.naranjoItems?.[2].score).toBe(0);
    });
  });

  describe('③ 동일 점수에서도 평가 근거와 사유 일치', () => {
    test('K2가 이미 +3(투여중지 후 호전)이어도 감량 후 호전 답변 시 쌍·대표·WHO 기준표·재열기 사유가 갱신된다', async () => {
      vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
      const aiPair: PairEval = {
        id: 'ai_same_score',
        term: '발진',
        drug: '새론정 10mg',
        who: 'Probable (상당히 확실함)',
        kor: '6점 (Probable)',
        naranjo: '3점 (Possible)',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '회복중',
        source: 'ai',
        korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
        naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 8: 0 }, { notes: { 3: '특이 길항제 근거 보존' } }),
      };
      const c = makeCase({
        action: '투여중지',
        questions: [makeQuestion({ id: 'q_red_yes', question: '감량 후 호전되었나요?' })],
        pairEvals: [aiPair],
      });
      const applied = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
      expect(applied.evalSummary.pairEvals?.[0].korItems?.[1].score).toBe(3);
      expect(applied.evalSummary.pairEvals?.[0].korItems?.[1].note).toBe('평가자 답변 반영 (감량 후 호전)');
      expect(applied.evalSummary.korItems?.[1].note).toBe('평가자 답변 반영 (감량 후 호전)');
      expect(applied.evalSummary.pairEvals?.[0].aiKorItems?.[1].note).toBe('투여중지 후 호전');
      expect(applied.evalSummary.pairEvals?.[0].naranjoItems?.[2]).toMatchObject({ score: 1, note: '특이 길항제 근거 보존' });
      expect(buildWhoChecksFromKorItems(applied).Probable[2].note).toBe('평가자 답변 반영 (감량 후 호전)');

      const [reopened] = parseSavedCases([JSON.stringify(applied)], DEFAULT_REPORT_CONFIG);
      expect(reopened.evalSummary.korItems?.[1].note).toBe('평가자 답변 반영 (감량 후 호전)');
      expect(buildWhoChecksFromKorItems(reopened).Probable[2].note).toBe('평가자 답변 반영 (감량 후 호전)');
    });

    test('buildDefaultKorItems는 감량/중단 모호 시 투여중지 후 호전으로 단정하지 않는다', () => {
      const c = makeCase({ action: '투여중지' });
      const items = buildDefaultKorItems({
        temporalOk: true,
        dechallengeImproved: true,
        discontinuationImproved: null,
        doseDependent: null,
        priorExposureAdr: null,
        concomCanExplain: null,
        nonDrugExplain: null,
        labelStatus: 'unknown',
        rechallengeRecurred: null,
        specificTestPositive: null,
        placeboRecurred: null,
        toxicLevelDetected: null,
        objectiveEvidence: false,
        delayedAfterStop: false,
        firstDoseIrr: false,
        ctcaeGrade: 0,
        saeHospitalization: false,
        saeMedicallyImportant: false,
      }, c);
      expect(items[1].score).toBe(3);
      expect(items[1].note).toContain('감량·중단');
      expect(items[1].note).not.toContain('투여중지');
    });
  });

  describe('④ 장문 Step A 사용자 검토 범위 보존', () => {
    const INSTRUCTIONS = [
      '병용약을 모두 검토하고 검토의견은 두 문장으로 써줘',
      '병용약을 모두 검토한 뒤 검토의견은 두 문장으로 써줘',
      '병용약을 모두 검토해 주세요. 검토의견은 두 문장으로 써줘.',
      '약물 투여 시각을 표에 넣은 다음 검토의견은 간결하게 써줘',
      '미복용 약은 표에서 제외한 뒤 검토의견은 한 줄로 써줘',
    ];

    test.each(INSTRUCTIONS)('혼합 자유 지시가 Step A와 Step C 모두에 도달한다: %s', async (instruction) => {
      let extractPrompt = '';
      let opinionPrompt = '';
      await runLongEmrPipeline({
        rawEmr: '합성약 가 100mg 2026-05-01 투여. 2026-05-02 발진 발생.',
        caseId: 'synth_step_a_scope',
        reportConfig: DEFAULT_REPORT_CONFIG,
        reviewInstruction: instruction,
        skipLiterature: true,
        enableChunkMap: false,
        callAi: async (prompt, meta) => {
          if (meta.stage === 'extract') {
            extractPrompt = prompt;
            return JSON.stringify({ adrRows: [], suspectRows: [], concomRows: [] });
          }
          opinionPrompt = prompt;
          return JSON.stringify({ opinion: '합성 검토의견', who: 'Possible (가능함)' });
        },
      });
      expect(extractPrompt).toContain(instruction);
      expect(opinionPrompt).toContain(instruction);
      expect(extractPrompt).toContain('문체·분량·표기 요청으로 표 추출 범위를 축소하지 않는다');
    });
  });

  describe('⑤ 약사가 직접 정리한 상세내용 보호', () => {
    test('서술문에 작성일자나 작성과 한 줄만 붙여도 자동 교체 대상이 아니다', () => {
      const proseWithDate = '작성일자: 2026-10-05\n68세 여성이 합성약 A 100mg을 2026-10-01부터 복용 후 2026-10-03 발진이 발생하여 중단 후 호전되었다.';
      const proseWithDept = '외래경과 작성과: 내과\n68세 여성이 합성약 A 100mg을 복용 후 발진이 발생하여 중단 후 호전되었다.';
      for (const detail of [proseWithDate, proseWithDept]) {
        const c: AdrCase = { ...createBlankCase(), id: 'synth_single_meta', isBlank: false, rawEmr: '', detail };
        expect(needsDetailDistill(c), detail).toBe(false);
        expect(decideDetailDistillAction(c, '대체 초안').mode, detail).toBe('propose_only');
      }
    });

    test('최초 붙여넣기(customDetailEdited=true)라도 다중 신호 원시 EMR은 최초 1회 자동 정리를 유지한다', () => {
      const rawEmr = '외래경과 작성과: 내과 (2026-10-05)\nS] 2026-10-01 합성약 A 100mg 복용 후 2026-10-03 발진\n작성자: 합성';
      const c: AdrCase = {
        ...createBlankCase(),
        id: 'synth_first_paste',
        isBlank: false,
        rawEmr,
        detail: rawEmr,
        customDetailEdited: true,
      };
      expect(needsDetailDistill(c)).toBe(true);
      expect(decideDetailDistillAction(c, '정리된 임상 서술문').mode).toBe('auto_replace');
    });

    test('동일·공백 차이·이미 거절된 상세내용 초안은 중복 제안하지 않고 원본을 지킨다', () => {
      const prose = '작성일자: 2026-10-05\n68세 여성이 합성약 A 복용 후 발진 발생.';
      const c: AdrCase = {
        ...createBlankCase(),
        id: 'synth_dedupe',
        isBlank: false,
        rawEmr: '',
        detail: prose,
        pendingProposals: [{
          id: 'sp_old_rej',
          kind: 'detail',
          label: '본문 정리 제안',
          summary: '거절된 초안',
          payload: { revisedDetail: '거절된   초안' },
          applied: false,
          rejected: true,
        }],
      };
      expect(decideDetailDistillAction(c, '작성일자: 2026-10-05  68세 여성이 합성약 A 복용 후 발진 발생.').mode).toBe('preserve');
      expect(decideDetailDistillAction(c, '거절된 초안').mode).toBe('preserve');
      expect(decideDetailDistillAction(c, '새로 받은 유용한 초안').mode).toBe('propose_only');
    });
  });
});
