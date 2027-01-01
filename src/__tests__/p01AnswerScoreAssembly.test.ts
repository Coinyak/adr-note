import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { buildDefaultKorItems, buildDefaultNaranjoItems } from '../domain/evalChecklist';
import { whoGradeNotice } from '../domain/gradeNotice';
import { gradeRecheckSignals } from '../domain/gradeRecheckSignals';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { resolveScopedAnswerOverrides } from '../workspace/clarificationApply';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { clarificationAnswerMatchesCase } from '../workspace/reviewSnapshot';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  vi.restoreAllMocks();
});

const checklist = (
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { unanswered?: number[]; locked?: number[]; note?: string },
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
      note: isUnanswered ? 'AI 미응답' : (opts?.note ?? '합성 문항'),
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
}): AdrCase => ({
  ...createBlankCase(),
  id: 'synth_p01',
  isBlank: false,
  rawEmr: opts.detail ?? '2026-10-01 새론정 10mg 시작. 2026-10-03 발진 발생. 2026-10-04 새론정 5mg으로 감량.',
  detail: opts.detail ?? '2026-10-01 새론정 10mg 시작. 2026-10-03 발진 발생. 2026-10-04 새론정 5mg으로 감량.',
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
    action: opts.action ?? '용량감소',
    rechallenge: '모름',
    lot: '',
  }],
  evalSummary: {
    ...createBlankCase().evalSummary,
    pairEvals: opts.pairEvals,
  },
});

const k2n3n8 = (pair: PairEval) => [
  pair.korItems?.[1].score,
  pair.naranjoItems?.[2].score,
  pair.naranjoItems?.[7].score,
];

describe('P0-1 사용자 답변 → 최종 점수 조립 및 저장 후 재계산', () => {
  test('핵심 대조군: 감량 단독 약물에 감량 후 호전=예 답변 시 규칙 경로 K2/N3/N8은 3/0/1', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      action: '용량감소',
      questions: [makeQuestion({ question: '감량 후 호전되었나요?' })],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 0, 1]);

    const applied = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
    expect([
      applied.evalSummary.korItems?.[1].score,
      applied.evalSummary.naranjoItems?.[2].score,
      applied.evalSummary.naranjoItems?.[7].score,
    ]).toEqual([3, 0, 1]);

    const [reopened] = parseSavedCases([JSON.stringify(applied)], DEFAULT_REPORT_CONFIG);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
    expect([
      recomputed.evalSummary.pairEvals?.[0].korItems?.[1].score,
      recomputed.evalSummary.pairEvals?.[0].naranjoItems?.[2].score,
      recomputed.evalSummary.pairEvals?.[0].naranjoItems?.[7].score,
    ]).toEqual([3, 0, 1]);
  });

  test('기존 AI N3=0, N8=0인 감량 단독 사례에 감량 후 호전=예 답변 시 K2/N3/N8은 3/0/1', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_1',
      term: '발진',
      drug: '새론정 10mg',
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '2점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '회복중',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0, 8: 0 }),
    };
    const c = makeCase({
      action: '용량감소',
      questions: [makeQuestion({ question: '감량 후 호전되었나요?' })],
      pairEvals: [aiPair],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
    expect(k2n3n8(pair)).toEqual([3, 0, 1]);
    expect(pair.korItems?.[1].note).toContain('감량');
  });

  test('감량 후 호전 답변은 기존 AI의 특이 길항제 근거 N3=+1을 지우지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_antag',
      term: '발진',
      drug: '새론정 10mg',
      who: 'Probable (상당히 확실함)',
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '회복중',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 8: 0 }),
    };
    const c = makeCase({
      action: '용량감소',
      questions: [makeQuestion({ question: '감량 후 호전되었나요?' })],
      pairEvals: [aiPair],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
    expect(k2n3n8(pair)).toEqual([3, 1, 1]);
  });

  test('표 최종 조치가 투여중지로 바뀌어도 과거 감량 후 호전 답변을 N3=+1로 소급 승격하지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      detail: '2026-10-01 새론정 10mg 시작. 2026-10-03 발진 발생. 2026-10-04 감량. 2026-10-05 완전 중단.',
      action: '투여중지',
      questions: [makeQuestion({ question: '감량 후 호전되었나요?' })],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 0, 1]);
    expect(pair.korItems?.[1].note).not.toContain('투여중지');
    expect(pair.korItems?.[1].note).toMatch(/용량감소|감량/);
  });

  test('감량 후 무반응(아니오) + 중단 후 호전(예) 두 답변 공존 시 3/1/0을 산출한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      detail: '2026-10-01 새론정 10mg 시작. 2026-10-03 발진. 2026-10-04 감량. 2026-10-05 중단.',
      action: '투여중지',
      questions: [
        makeQuestion({
          id: 'q_red',
          question: '감량 후 호전되었나요?',
          selectedOption: '아니오',
          answerValue: { kind: 'dechallenge', value: 'no' },
        }),
        makeQuestion({
          id: 'q_stop',
          question: '중단 후 호전되었나요?',
          selectedOption: '예',
          answerValue: { kind: 'dechallenge', value: 'yes' },
        }),
      ],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 1, 0]);
  });

  test('감량 후 호전(예) + 중단 후 미기록(open) 시 3/0/1을 유지한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      detail: '2026-10-01 새론정 10mg 시작. 2026-10-03 발진. 2026-10-04 감량. 2026-10-05 중단.',
      action: '투여중지',
      questions: [
        makeQuestion({ id: 'q_red', question: '감량 후 호전되었나요?' }),
        makeQuestion({
          id: 'q_stop_open',
          question: '완전 중단 후 추가 호전이 있었나요?',
          status: 'open',
          selectedOption: undefined,
          answerValue: undefined,
        }),
      ],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 0, 1]);
  });

  test('감량 후 호전(예) + 중단 후 추가 호전(예) 시 3/1/1이 된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      detail: '2026-10-01 새론정 10mg 시작. 2026-10-03 발진. 2026-10-04 감량. 2026-10-05 중단.',
      action: '투여중지',
      questions: [
        makeQuestion({ id: 'q_red', question: '감량 후 호전되었나요?' }),
        makeQuestion({ id: 'q_stop', question: '완전 중단 후 추가 호전이 있었나요?' }),
      ],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 1, 1]);
  });

  test('모호한 공통 답변(감량 또는 중단)은 N3·N8을 강제 가점하지 않는다', () => {
    const c = makeCase({
      action: '투여중지',
      questions: [makeQuestion({ question: '감량 또는 중단 후 호전되었나요?' })],
    });
    const ov = resolveScopedAnswerOverrides(c, '새론정 10mg', '발진');
    expect(ov.dechallenge).toBe('yes');
    expect(ov.discontinuation).toBe('none');
    expect(ov.doseReduction).toBe('none');
  });

  test('감량 단독 K2=+3 사유는 투여중지가 아니라 용량감소로 표시된다', () => {
    const c = makeCase({
      detail: '2026-10-04 감량 후 발진 호전. 2026-10-05 완전 중단.',
      action: '투여중지',
    });
    const facts = {
      temporalOk: true,
      dechallengeImproved: true,
      discontinuationImproved: null,
      doseDependent: true,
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
    };
    const kor = buildDefaultKorItems(facts, c);
    expect(kor[1].score).toBe(3);
    expect(kor[1].note).toContain('용량감소');
    expect(kor[1].note).not.toContain('투여중지');
  });

  test('clarificationAnswerMatchesCase는 감량 답변을 감량 채널과 대조한다', () => {
    const c = makeCase({
      detail: '2026-10-04 감량 후 발진 호전. 2026-10-05 완전 중단 후 발진 미호전.',
      action: '투여중지',
      outcome: '알 수 없음',
    });
    const redQ = makeQuestion({ id: 'q_red', question: '감량 후 호전되었나요?' });
    const stopQ = makeQuestion({ id: 'q_stop', question: '중단 후 호전되었나요?' });
    expect(clarificationAnswerMatchesCase(redQ, c)).toBe(true);
    expect(clarificationAnswerMatchesCase(stopQ, c)).toBe(false);
  });

  test('gradeNotice는 감량 호전 없음 답변을 감량으로 구분하고, 재질문 S1/S3 면제를 과도하게 하지 않는다', () => {
    const notice = whoGradeNotice({
      aiWho: 'Probable (상당히 확실함)',
      facts: {
        temporalOk: true,
        temporalState: 'plausible_dated',
        dechallengeImproved: false,
        discontinuationImproved: null,
        concomCanExplain: false,
        nonDrugExplain: false,
      },
      overrides: { rechallenge: 'none', doseReduction: 'no' },
      continued: false,
      hasRecoveryEvidence: false,
    });
    expect(notice).toContain('감량 후 호전 없음');

    // N3 잠금(특이 길항제)만 있고 K2가 긍정인 상태에서 표 조치가 없으면 S3를 면제하지 않는다
    const s3 = gradeRecheckSignals({
      grade: 'Probable',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 2: 3 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 3: 1 }),
      actions: [''],
      lockedNaranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 3: 1 }, { locked: [3] }),
    });
    expect(s3).toContain('S3');

    // 감량 단독 호전='아니오'만 답한 상태에서 AI가 Probable + K2<=0, N3<=0이면 S1을 면제하지 않는다
    const s1 = gradeRecheckSignals({
      grade: 'Probable',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 2: 0 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 3: 0 }),
      actions: ['투여중지'],
      answered: { dechallenge: true, doseReductionOnly: true },
    });
    expect(s1).toContain('S1');
  });

  test('evaluateCausalitySafe에서 discontinuationImproved 생략(구버전)과 명시적 null을 구분한다', () => {
    const c = makeCase({ action: '용량감소' });
    const legacy = {
      temporalOk: true,
      dechallengeImproved: true,
      priorExposureAdr: null,
      concomCanExplain: null,
      nonDrugExplain: null,
      labelStatus: 'unknown',
      rechallengeRecurred: null,
      specificTestPositive: null,
      placeboRecurred: null,
      toxicLevelDetected: null,
      doseDependent: null,
      objectiveEvidence: false,
      delayedAfterStop: false,
      firstDoseIrr: false,
      ctcaeGrade: 0,
      saeHospitalization: false,
      saeMedicallyImportant: false,
    };
    expect(buildDefaultNaranjoItems(legacy, c)[2].score).toBe(1);
    expect(buildDefaultNaranjoItems({ ...legacy, discontinuationImproved: null }, c)[2].score).toBe(0);
  });

  test('결과(outcome)가 비어 있어도 명시적 감량 후 호전=예 답변은 쌍·대표 평가 모두 3/0/1로 반영된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeCase({
      action: '용량감소',
      outcome: '',
      questions: [makeQuestion({ question: '감량 후 호전되었나요?' })],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical');
    expect(k2n3n8(pair)).toEqual([3, 0, 1]);

    const applied = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG);
    expect([
      applied.evalSummary.korItems?.[1].score,
      applied.evalSummary.naranjoItems?.[2].score,
      applied.evalSummary.naranjoItems?.[7].score,
    ]).toEqual([3, 0, 1]);
  });
});

test('중단 미호전 답변은 보존하되 감량 질문 미답변을 부정으로 합치지 않는다', () => {
  const stop = makeQuestion({ question: '중단 후 호전되었나요?', answerValue: { kind: 'dechallenge', value: 'no' } });
  const pending = makeQuestion({ id: 'red', status: 'open', selectedOption: undefined, answerValue: undefined });
  const read = (...questions: EditQuestionItem[]) =>
    resolveScopedAnswerOverrides(makeCase({ questions, action: '투여중지' }), '새론정 10mg', '발진');
  expect(read(stop)).toMatchObject({ discontinuation: 'no', dechallenge: 'no' });
  expect(read(stop, pending)).toMatchObject({ discontinuation: 'no', doseReduction: 'clear', dechallenge: 'clear' });
});
