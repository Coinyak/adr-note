import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { applyEvalSummaryPatch } from '../workspace/whoChoice';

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
    targetDrug: over.targetDrug ?? '가상정 10mg',
    targetAdr: over.targetAdr ?? '두드러기',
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
  action?: string;
  outcome?: string;
  questions?: EditQuestionItem[];
  pairEvals?: PairEval[];
}): AdrCase => {
  const detail = '2026-10-01 가상정 10mg 투여 시작. 2026-10-03 두드러기 발생. 2026-10-04 5mg 감량 후 경과 관찰. 2026-10-05 완전 중단.';
  return {
    ...createBlankCase(),
    id: 'synth_answer_conflict',
    isBlank: false,
    rawEmr: detail,
    detail,
    editQuestionItems: opts.questions ?? [],
    adrRows: [{
      term: '두드러기',
      meddra: '',
      startDate: '2026-10-03',
      endDate: '',
      timeNote: '',
      outcome: opts.outcome ?? '알 수 없음',
      sae: '비중대',
      action: '',
    }],
    suspectRows: [{
      drug: '가상정 10mg',
      kpicQuery: '',
      dose: '10mg',
      doseNote: '',
      freq: 'qd',
      interval: '',
      startDate: '2026-10-01',
      endDate: opts.action === '용량감소' ? '' : '2026-10-05',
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

describe('N3·N8·K2 평가자 답변 상충 노출 및 평가창 대표 쌍 동기화', () => {
  test('AI N3=+1과 평가자 중단 후 호전 없음 답변이 상충하면 점수는 유지하되 scaleConflict로 노출한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_n3_conflict',
      term: '두드러기',
      drug: '가상정 10mg',
      who: 'Probable (상당히 확실함)',
      kor: '6점 (Probable)',
      naranjo: '3점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: '완전 중단 후 호전' } }),
    };
    const c = makeCase({
      questions: [makeQuestion({
        id: 'q_stop_no',
        question: '완전 중단 후 호전되었나요?',
        selectedOption: '아니오',
        answerValue: { kind: 'dechallenge', value: 'no' },
      })],
      pairEvals: [aiPair],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
    expect(pair.naranjoItems?.[2].score).toBe(1);
    expect(pair.scaleConflict).toContain('Naranjo 3번');
    expect(pair.scaleConflict).toContain('중단 후 호전 없음');
    expect(pair.aiNaranjoItems?.[2].score).toBe(1);
  });

  test('AI N8=+1과 평가자 감량 후 호전 없음 답변이 상충하면 점수는 유지하되 scaleConflict로 노출한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_n8_conflict',
      term: '두드러기',
      drug: '가상정 10mg',
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 0 }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 8: 1 }, { notes: { 8: '감량 후 호전' } }),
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
    expect(pair.naranjoItems?.[7].score).toBe(1);
    expect(pair.scaleConflict).toContain('Naranjo 8번');
    expect(pair.scaleConflict).toContain('감량 후 호전 없음');
    expect(pair.aiNaranjoItems?.[7].score).toBe(1);
  });

  test('AI K2=+3에서 감량=예 후 중단=아니오 공존 시 K2 상충을 scaleConflict로 노출하고 N3 상충과 함께 보여 준다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_k2_split',
      term: '두드러기',
      drug: '가상정 10mg',
      who: 'Probable (상당히 확실함)',
      kor: '6점 (Probable)',
      naranjo: '4점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1, 8: 1 }, { unanswered: [4] }),
    };
    const c = makeCase({
      questions: [
        makeQuestion({ id: 'q_red_yes', question: '감량 후 호전되었나요?' }),
        makeQuestion({
          id: 'q_stop_no',
          question: '완전 중단 후 호전되었나요?',
          selectedOption: '아니오',
          answerValue: { kind: 'dechallenge', value: 'no' },
        }),
      ],
      pairEvals: [aiPair],
    });
    const [pair] = await buildPairEvalsForCase(c, 'clinical', [aiPair]);
    expect(pair.scaleConflict).toContain('한국형 2번');
    expect(pair.scaleConflict).toContain('Naranjo 3번');
    expect(pair.naranjoItems?.[3].unanswered).toBe(true);
  });

  test('applyEvalSummaryPatch로 대표 체크리스트를 수정하면 대표 쌍에 동기화하되 AI 원답 스냅샷은 유지하고 재계산 후 충돌이 사라진다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_sync',
      term: '두드러기',
      drug: '가상정 10mg',
      who: 'Probable (상당히 확실함)',
      kor: '6점 (Probable)',
      naranjo: '3점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: '완전 중단 후 호전' } }),
    };
    const base = makeCase({
      questions: [makeQuestion({
        id: 'q_stop_no',
        question: '완전 중단 후 호전되었나요?',
        selectedOption: '아니오',
        answerValue: { kind: 'dechallenge', value: 'no' },
      })],
      pairEvals: [aiPair],
    });
    const applied = await applyCaseCausalityFromFacts(base, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(applied.evalSummary.pairEvals?.[0].scaleConflict).toContain('Naranjo 3번');

    const fixedNaranjoItems = applied.evalSummary.naranjoItems!.map((item, idx) => (
      idx === 2
        ? { ...item, state: 'no' as const, score: 0, note: '평가자 답변 반영 (중단 후 호전 없음)', locked: true }
        : item
    ));
    const patched = applyEvalSummaryPatch(applied, {
      naranjoItems: fixedNaranjoItems,
      naranjo: '2점 (Possible)',
    });
    expect(patched.evalSummary.pairEvals?.[0].naranjoItems?.[2]).toMatchObject({
      score: 0,
      locked: true,
      note: '평가자 답변 반영 (중단 후 호전 없음)',
    });
    expect(patched.evalSummary.pairEvals?.[0].aiNaranjoItems?.[2]).toMatchObject({
      score: 1,
      note: '완전 중단 후 호전',
    });

    const recomputed = await applyCaseCausalityFromFacts(patched, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(recomputed.evalSummary.pairEvals?.[0].naranjoItems?.[2].score).toBe(0);
    expect(recomputed.evalSummary.pairEvals?.[0].scaleConflict).toBeUndefined();
  });

  test('EvaluationModal에서 N3 상충 행의 답변 반영(0점) 및 독립 근거 유지(+1) 버튼이 잠금과 사유를 정확히 갱신한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aiPair: PairEval = {
      id: 'ai_modal',
      term: '두드러기',
      drug: '가상정 10mg',
      who: 'Probable (상당히 확실함)',
      kor: '6점 (Probable)',
      naranjo: '3점 (Possible)',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 2: '투여중지 후 호전' } }),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: '특이 길항제 투여 후 호전' } }),
    };
    const base = makeCase({
      questions: [makeQuestion({
        id: 'q_stop_no',
        question: '완전 중단 후 호전되었나요?',
        selectedOption: '아니오',
        answerValue: { kind: 'dechallenge', value: 'no' },
      })],
      pairEvals: [aiPair],
    });
    const applied = await applyCaseCausalityFromFacts(base, 'clinical', DEFAULT_REPORT_CONFIG);
    const onUpdate = vi.fn();
    const { rerender } = render(
      <EvaluationModal
        curCase={applied}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={onUpdate}
        onToast={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '답변 반영 (0점)' }));
    const [applyPatch, , applyMeta] = onUpdate.mock.calls[0];
    const appliedState = applyEvalSummaryPatch(applied, applyPatch, applyMeta);
    expect(appliedState.evalSummary.pairEvals?.[0].naranjoItems?.[2]).toMatchObject({
      score: 0,
      state: 'no',
      note: '평가자 답변 반영 (중단 후 호전 없음)',
      locked: true,
    });

    fireEvent.click(screen.getByRole('button', { name: '독립 근거 유지 (+1)' }));
    const [keepPatch, , keepMeta] = onUpdate.mock.calls[1];
    const keptState = applyEvalSummaryPatch(applied, keepPatch, keepMeta);
    expect(keptState.evalSummary.pairEvals?.[0].naranjoItems?.[2]).toMatchObject({
      score: 1,
      state: 'ok',
      note: '특이 길항제 투여 후 호전',
      locked: true,
    });
    const other = { ...aiPair, id: 'other', drug: '다른 약', who: 'Certain' };
    const changed = { ...applied, suspectRows: [...applied.suspectRows, { ...applied.suspectRows[0], drug: other.drug }],
      evalSummary: { ...applied.evalSummary, pairEvals: [aiPair, other] } };
    rerender(<EvaluationModal curCase={changed} evalTab="naranjo" setEvalTab={vi.fn()} onUpdateEvalSummary={onUpdate} onClose={vi.fn()} />);
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(aiPair.drug);
    expect(screen.getByRole('button', { name: '답변 반영 (0점)' })).toBeVisible();
  });
});
