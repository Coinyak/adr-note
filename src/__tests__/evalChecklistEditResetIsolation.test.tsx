import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { pairKey } from '../workspace/pairEvaluation';
import { useClarificationAnswerActions } from '../workspace/useClarificationAnswerActions';
import {
  applyEvalSummaryPatch,
  applyEvalSummaryPatchWithStatus,
  choosePairWho,
  editableChecklistTargetPair,
  resolveChecklistPresentation,
  resolveDisplayedScaleSummary,
  type ChecklistItemEditMeta,
} from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  vi.restoreAllMocks();
});

const PROBABLE = 'Probable (상당히 확실함)';
const POSSIBLE = 'Possible (가능함)';
const DRUG_A = '합성약 A';
const DRUG_B = '합성약 B';
const RASH = '발진';

function makeChecklist(
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { notes?: Record<number, string>; locked?: number[]; unanswered?: number[] },
): CausalityChecklistItem[] {
  return labels.map((label, idx) => {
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
}

function pairByDrug(c: AdrCase, drug: string, term = RASH): PairEval {
  const found = c.evalSummary.pairEvals?.find((pair) => pair.drug === drug && pair.term === term);
  if (!found) throw new Error(`Pair not found: ${drug} / ${term}`);
  return found;
}

function countLocked(c: AdrCase): number {
  const caseLocked = [
    ...(c.evalSummary.korItems ?? []),
    ...(c.evalSummary.naranjoItems ?? []),
  ].filter((i) => i.locked).length;
  const pairLocked = (c.evalSummary.pairEvals ?? []).flatMap((p) => [
    ...(p.korItems ?? []),
    ...(p.naranjoItems ?? []),
  ]).filter((i) => i.locked).length;
  return caseLocked + pairLocked;
}

function makeBaseTwoPairCase(opts?: {
  pairAOverrides?: Partial<PairEval>;
  pairBOverrides?: Partial<PairEval>;
  summaryOverrides?: Partial<AdrCase['evalSummary']>;
  questions?: EditQuestionItem[];
}): AdrCase {
  const detail = [
    '2026-10-01 합성약 A 10mg, 합성약 B 5mg 시작.',
    '2026-10-03 발진 발생.',
    '2026-10-05 합성약 A 중단(중단 후 호전 여부 미확인).',
    '2026-10-06 합성약 B 투여 유지.',
  ].join(' ');
  const aKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'A 한국형 1번 초기', 2: 'A 한국형 2번 초기' } });
  const aNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 1: 'A 나란조 1번 초기', 3: 'A 나란조 3번 원답' } });
  const bKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'B 한국형 1번 초기', 2: 'B 한국형 2번 초기' } });
  const bNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 1: 'B 나란조 1번 초기', 3: 'B 나란조 3번 고유' } });
  const pairA: PairEval = {
    id: 'ai_pair_a',
    term: RASH,
    drug: DRUG_A,
    who: POSSIBLE,
    aiWho: POSSIBLE,
    ruleWho: POSSIBLE,
    kor: '6점 (Probable)',
    naranjo: '3점 (Possible)',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '알 수 없음',
    source: 'ai',
    aiKorItems: aKor,
    aiNaranjoItems: aNar,
    korItems: aKor,
    naranjoItems: aNar,
    ...opts?.pairAOverrides,
  };
  const pairB: PairEval = {
    id: 'ai_pair_b',
    term: RASH,
    drug: DRUG_B,
    who: POSSIBLE,
    aiWho: POSSIBLE,
    ruleWho: POSSIBLE,
    kor: '6점 (Probable)',
    naranjo: '3점 (Possible)',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '알 수 없음',
    source: 'ai',
    aiKorItems: bKor,
    aiNaranjoItems: bNar,
    korItems: bKor,
    naranjoItems: bNar,
    ...opts?.pairBOverrides,
  };
  return {
    ...createBlankCase(),
    id: 'synth_repro_edit_reset',
    isBlank: false,
    rawEmr: detail,
    detail,
    editQuestionItems: opts?.questions,
    adrRows: [{
      term: RASH,
      meddra: '',
      startDate: '2026-10-03',
      endDate: '',
      timeNote: '',
      outcome: '알 수 없음',
      sae: '비중대',
      action: '',
    }],
    suspectRows: [
      {
        drug: DRUG_A, kpicQuery: '', dose: '10mg', doseNote: '', freq: 'qd', interval: '',
        startDate: '2026-10-01', endDate: '2026-10-05', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
      },
      {
        drug: DRUG_B, kpicQuery: '', dose: '5mg', doseNote: '', freq: 'qd', interval: '',
        startDate: '2026-10-01', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '',
      },
    ],
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: POSSIBLE,
      kor: '6점 (Probable)',
      naranjo: '3점 (Possible)',
      pairEvals: [pairA, pairB],
      ...opts?.summaryOverrides,
    },
  };
}

function makeActionHarness(initial: AdrCase) {
  let current = initial;
  const toasts: string[] = [];
  const evalSeq = { current: 0 };
  const recomputeCalls: AdrCase[] = [];
  const { result } = renderHook(() => useClarificationAnswerActions({
    curCase: current,
    policy: 'clinical',
    evaluationWorkSeq: evalSeq,
    getCaseById: (id) => (id === current.id ? current : undefined),
    updateCaseById: (id, updater) => {
      if (id === current.id) current = updater(current);
    },
    updateCurCase: (updater) => {
      current = updater(current);
    },
    createCheckpoint: vi.fn(),
    applyCaseCausalityFromFacts: async (target) => {
      recomputeCalls.push(target);
      return applyCaseCausalityFromFacts(target, 'clinical', DEFAULT_REPORT_CONFIG);
    },
    setChatOpen: vi.fn(),
    setChatScope: vi.fn(),
    handleSendChat: vi.fn(async () => {}),
    handleJumpToField: vi.fn(),
    showToast: (msg) => toasts.push(msg),
  }));
  return {
    getCurrent: () => current,
    setCurrent: (next: AdrCase) => { current = next; },
    toasts,
    recomputeCalls,
    evalSeq,
    actions: result.current,
  };
}

describe('PR #252 반례 1: 동점 사례 편집 보존 및 타 쌍 격리', () => {
  test('한국형·나란조 동점 상태에서 메모와 배지 수정이 사례에만 남고 A·B 쌍에는 쓰이지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const tied = makeBaseTwoPairCase();
    expect(uniqueRepresentativePair(tied.evalSummary.pairEvals)).toBeNull();

    const h = makeActionHarness(tied);
    const korView = render(
      <EvaluationModal
        curCase={h.getCurrent()}
        evalTab="kor"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={h.actions.handleUpdateEvalSummary}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent('사례 (동점 · 대표 쌍 미확정)');
    fireEvent.change(screen.getByLabelText(`${KOR_CHECKLIST_LABELS[0]} 근거`), {
      target: { value: '동점 한국형 1번 메모' },
    });
    expect(h.toasts).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: `${KOR_CHECKLIST_LABELS[1]} 판정` }));
    expect(h.toasts).toHaveLength(1);
    korView.unmount();

    const narView = render(
      <EvaluationModal
        curCase={h.getCurrent()}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={h.actions.handleUpdateEvalSummary}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`), {
      target: { value: '동점 나란조 1번 메모' },
    });
    expect(h.toasts).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: `${NARANJO_CHECKLIST_LABELS[2]} 판정` }));
    expect(h.toasts).toHaveLength(2);
    narView.unmount();

    const [reopened] = parseSavedCases([JSON.stringify(h.getCurrent())], DEFAULT_REPORT_CONFIG);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);

    for (const stage of [h.getCurrent(), reopened, recomputed]) {
      expect(stage.evalSummary.korItems?.[0]).toMatchObject({ note: '동점 한국형 1번 메모', locked: true });
      expect(stage.evalSummary.korItems?.[1]).toMatchObject({ locked: true });
      expect(stage.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '동점 나란조 1번 메모', locked: true });
      expect(stage.evalSummary.naranjoItems?.[2]).toMatchObject({ locked: true });
      expect(pairByDrug(stage, DRUG_A).korItems?.[0].note).toBe('A 한국형 1번 초기');
      expect(pairByDrug(stage, DRUG_B).korItems?.[0].note).toBe('B 한국형 1번 초기');
      expect(pairByDrug(stage, DRUG_A).naranjoItems?.[0].note).toBe('A 나란조 1번 초기');
      expect(pairByDrug(stage, DRUG_B).naranjoItems?.[0].note).toBe('B 나란조 1번 초기');
      expect(pairByDrug(stage, DRUG_A).korItems?.some((i) => i.locked)).toBe(false);
      expect(pairByDrug(stage, DRUG_B).korItems?.some((i) => i.locked)).toBe(false);
      expect(pairByDrug(stage, DRUG_A).naranjoItems?.some((i) => i.locked)).toBe(false);
      expect(pairByDrug(stage, DRUG_B).naranjoItems?.some((i) => i.locked)).toBe(false);
    }

    // 동점 해소(B를 Probable로 올림) → 다시 동점 복귀 시에도 사례 잠금과 B 잠금이 분리 유지된다.
    expect(uniqueRepresentativePair(recomputed.evalSummary.pairEvals)).toBeNull();
    const resolvedToB = choosePairWho(recomputed, pairByDrug(recomputed, DRUG_B).id, PROBABLE);
    expect(uniqueRepresentativePair(resolvedToB.evalSummary.pairEvals)?.drug).toBe(DRUG_B);
    expect(resolvedToB.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '동점 나란조 1번 메모', locked: true });
    expect(pairByDrug(resolvedToB, DRUG_B).naranjoItems?.[0].note).toBe('B 나란조 1번 초기');

    const backToTie = choosePairWho(resolvedToB, pairByDrug(resolvedToB, DRUG_B).id, null);
    expect(uniqueRepresentativePair(backToTie.evalSummary.pairEvals)).toBeNull();
    expect(backToTie.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '동점 나란조 1번 메모', locked: true });
  });

  test('동점일 때는 특정 쌍 전용 확인 답변 상충 버튼을 노출하지 않는다', () => {
    const tiedWithQ = makeBaseTwoPairCase({
      questions: [{
        id: 'q_a_stop_no',
        question: '완전 중단 후 호전되었나요?',
        slot: 'dechallenge',
        status: 'answered',
        targetDrug: DRUG_A,
        targetAdr: RASH,
        selectedOption: '아니오',
        answerValue: { kind: 'dechallenge', value: 'no' },
        options: [{ label: '아니오', value: '아니오', structuredValue: { kind: 'dechallenge', value: 'no' } }],
      }],
    });
    render(
      <EvaluationModal
        curCase={tiedWithQ}
        evalTab="kor"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent('사례 (동점 · 대표 쌍 미확정)');
    expect(screen.queryByRole('button', { name: /호전 없음 정정/ })).toBeNull();
  });
});

describe('PR #252 반례 2: 대상·척도별 복원 격리 및 단일 토스트', () => {
  test('B 표시 중 나란조 복원 시 B 나란조만 복원되고 숨은 A의 WHO/N3 잠금·B 한국형은 보존되며 토스트는 1회만 뜬다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aRawNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: 'A N3 원답' } });
    const aEditedNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0 }, { notes: { 3: 'A N3 직접정정' }, locked: [3] });
    const bRawNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 1: 'B N1 원답', 3: 'B N3 원답' } });
    const bEditedNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 1: 'B N1 수동메모', 3: 'B N3 고유' }, locked: [1, 3] });
    const bEditedKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'B 한국형 수동' }, locked: [1] });
    const c = makeBaseTwoPairCase({
      pairAOverrides: { who: POSSIBLE, aiWho: PROBABLE, whoLocked: true, kor: '1점 (Doubtful)', naranjo: '3점 (Possible)', aiNaranjoItems: aRawNar, naranjoItems: aEditedNar },
      pairBOverrides: { who: POSSIBLE, aiWho: POSSIBLE, kor: '6점 (Probable)', naranjo: '3점 (Possible)', aiNaranjoItems: bRawNar, naranjoItems: bEditedNar, korItems: bEditedKor },
    });
    expect(representativePair(c.evalSummary.pairEvals)?.drug).toBe(DRUG_B);

    const h = makeActionHarness(c);
    const view = render(
      <EvaluationModal
        curCase={h.getCurrent()}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={h.actions.handleUpdateEvalSummary}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    fireEvent.click(screen.getByRole('button', { name: '나란조 초기 판정 복원' }));
    view.unmount();

    const afterRecompute = await applyCaseCausalityFromFacts(h.getCurrent(), 'clinical', DEFAULT_REPORT_CONFIG);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]).toContain(DRUG_B);
    expect(h.recomputeCalls).toHaveLength(1);

    expect(pairByDrug(afterRecompute, DRUG_A).whoLocked).toBe(true);
    expect(pairByDrug(afterRecompute, DRUG_A).who).toBe(POSSIBLE);
    expect(pairByDrug(afterRecompute, DRUG_A).naranjoItems?.[2]).toMatchObject({ score: 0, locked: true, note: 'A N3 직접정정' });
    expect(pairByDrug(afterRecompute, DRUG_A).aiNaranjoItems?.[2]).toMatchObject({ score: 1, note: 'A N3 원답' });

    expect(pairByDrug(afterRecompute, DRUG_B).naranjoItems?.some((i) => i.locked)).toBe(false);
    expect(pairByDrug(afterRecompute, DRUG_B).naranjoItems?.[0].note).toBe('B N1 원답');
    expect(pairByDrug(afterRecompute, DRUG_B).korItems?.[0]).toMatchObject({ note: 'B 한국형 수동', locked: true });

    // 이미 복원된 상태에서 한 번 더 눌러도 토스트·재계산 0회.
    const r2 = applyEvalSummaryPatchWithStatus(
      afterRecompute,
      { naranjoItems: undefined },
      { caseId: afterRecompute.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }, resetScale: 'naranjo' },
    );
    expect(r2.status).toBe('unchanged');
  });

  test('WHO 탭 복원은 대표를 A로 돌려놓더라도 A/B의 한국형·나란조 잠금을 풀지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aEditedNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0 }, { notes: { 3: 'A N3 잠금 유지' }, locked: [3] });
    const bEditedKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'B K1 잠금 유지' }, locked: [1] });
    const c = makeBaseTwoPairCase({
      pairAOverrides: { who: POSSIBLE, aiWho: PROBABLE, whoLocked: true, kor: '1점 (Doubtful)', naranjoItems: aEditedNar },
      pairBOverrides: { who: POSSIBLE, aiWho: POSSIBLE, kor: '6점 (Probable)', korItems: bEditedKor },
    });
    const h = makeActionHarness(c);
    render(
      <EvaluationModal
        curCase={h.getCurrent()}
        evalTab="who"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={h.actions.handleUpdateEvalSummary}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'WHO-UMC 초기 판정 복원' }));
    const after = await applyCaseCausalityFromFacts(h.getCurrent(), 'clinical', DEFAULT_REPORT_CONFIG);

    expect(h.toasts).toHaveLength(1);
    expect(representativePair(after.evalSummary.pairEvals)?.drug).toBe(DRUG_A);
    expect(pairByDrug(after, DRUG_A).whoLocked).toBeUndefined();
    expect(pairByDrug(after, DRUG_A).naranjoItems?.[2]).toMatchObject({ score: 0, locked: true, note: 'A N3 잠금 유지' });
    expect(pairByDrug(after, DRUG_B).korItems?.[0]).toMatchObject({ locked: true, note: 'B K1 잠금 유지' });
  });

  test('CTCAE·SAE 복원과 동점 사례 복원은 타 범위 잠금을 건드리지 않는다', () => {
    const aKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 3 }, { notes: { 1: 'A 잠금' }, locked: [1] });
    const caseKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: 0 }, { notes: { 1: '사례 잠금' }, locked: [1] });
    const c = makeBaseTwoPairCase({
      pairAOverrides: { korItems: aKor },
      summaryOverrides: {
        korItems: caseKor,
        ctcaeGrades: [{ grade: 2, label: 'G2', definition: '중등도', state: 'ok', note: '수동' }],
      },
    });
    const afterCtcae = applyEvalSummaryPatch(c, { ctcaeGrades: undefined, saeItems: undefined }, { caseId: c.id });
    expect(afterCtcae.evalSummary.ctcaeGrades).toBeUndefined();
    expect(afterCtcae.evalSummary.korItems?.[0]).toMatchObject({ note: '사례 잠금', locked: true });
    expect(pairByDrug(afterCtcae, DRUG_A).korItems?.[0]).toMatchObject({ note: 'A 잠금', locked: true });

    const afterCaseReset = applyEvalSummaryPatch(
      afterCtcae,
      { korItems: undefined },
      { caseId: c.id, target: { kind: 'case' }, resetScale: 'kor' },
    );
    expect(afterCaseReset.evalSummary.korItems).toBeUndefined();
    expect(pairByDrug(afterCaseReset, DRUG_A).korItems?.[0]).toMatchObject({ note: 'A 잠금', locked: true });
  });
});

describe('PR #252 반례 3: 같은 번호의 서로 다른 수동값(M1/M2) 공존', () => {
  test.each([
    { label: '메모만 다름', caseItem: { score: 0, state: 'no' as const, note: 'M1' }, pairItem: { score: 0, state: 'no' as const, note: 'M2' } },
    { label: '점수 다름', caseItem: { score: -3, state: 'no' as const, note: '같은 메모' }, pairItem: { score: 3, state: 'ok' as const, note: '같은 메모' } },
    { label: '미응답 여부 다름', caseItem: { score: 0, state: 'na' as const, note: 'M1', unanswered: true }, pairItem: { score: 0, state: 'no' as const, note: 'M1' } },
  ])('$label (한국형·나란조): 저장·재열기·재계산 2회 반복에도 M1과 M2 모두 보존되고 잠금이 늘지 않는다', async ({ caseItem, pairItem }) => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const caseKor = makeChecklist(KOR_CHECKLIST_LABELS, {}, { locked: [1] }).map((it, idx) => (idx === 0 ? { ...it, ...caseItem, locked: true } : it));
    const pairBKor = makeChecklist(KOR_CHECKLIST_LABELS, {}, { locked: [1] }).map((it, idx) => (idx === 0 ? { ...it, ...pairItem, locked: true } : it));
    const caseNar = makeChecklist(NARANJO_CHECKLIST_LABELS, {}, { locked: [1] }).map((it, idx) => (idx === 0 ? { ...it, ...caseItem, locked: true } : it));
    const pairBNar = makeChecklist(NARANJO_CHECKLIST_LABELS, {}, { locked: [1] }).map((it, idx) => (idx === 0 ? { ...it, ...pairItem, locked: true } : it));
    const aLowKor = makeChecklist(KOR_CHECKLIST_LABELS, { 1: -2, 2: 3 }, { notes: { 1: 'A 한국형 1번 초기' } });
    const aLowNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 1: 0, 2: 1 }, { notes: { 1: 'A 나란조 1번 초기' } });
    const c = makeBaseTwoPairCase({
      pairAOverrides: { who: POSSIBLE, kor: '1점 (Doubtful)', naranjo: '1점 (Possible)', aiKorItems: aLowKor, korItems: aLowKor, aiNaranjoItems: aLowNar, naranjoItems: aLowNar },
      pairBOverrides: { who: PROBABLE, aiWho: PROBABLE, kor: '6점 (Probable)', naranjo: '4점 (Possible)', korItems: pairBKor, naranjoItems: pairBNar },
      summaryOverrides: { korItems: caseKor, naranjoItems: caseNar },
    });
    const initialLockCount = countLocked(c);

    const [r1] = parseSavedCases([JSON.stringify(c)], DEFAULT_REPORT_CONFIG);
    const c1 = await applyCaseCausalityFromFacts(r1, 'clinical', DEFAULT_REPORT_CONFIG);
    const [r2] = parseSavedCases([JSON.stringify(c1)], DEFAULT_REPORT_CONFIG);
    const c2 = await applyCaseCausalityFromFacts(r2, 'clinical', DEFAULT_REPORT_CONFIG);

    for (const stage of [r1, c1, r2, c2]) {
      expect(stage.evalSummary.korItems?.[0]).toMatchObject({ ...caseItem, locked: true });
      expect(stage.evalSummary.naranjoItems?.[0]).toMatchObject({ ...caseItem, locked: true });
      expect(pairByDrug(stage, DRUG_B).korItems?.[0]).toMatchObject({ ...pairItem, locked: true });
      expect(pairByDrug(stage, DRUG_B).naranjoItems?.[0]).toMatchObject({ ...pairItem, locked: true });
      expect(countLocked(stage)).toBe(initialLockCount);
    }

    const rep = editableChecklistTargetPair(c2.evalSummary.pairEvals);
    expect(rep?.drug).toBe(DRUG_B);
    expect(resolveChecklistPresentation(c2, 'kor').items[0]).toMatchObject({ ...pairItem, locked: true });
    expect(resolveDisplayedScaleSummary(c2, 'kor')).toBe(pairByDrug(c2, DRUG_B).kor);
  });
});

describe('PR #252 반례 4: 삭제·불일치 대상의 늦은 편집 차단 및 비동기 순서 역전 방지', () => {
  test('마지막 쌍 삭제 후 늦은 쌍 편집, 중복 pairKey, 표 밖 쌍, 사례 ID 불일치는 거절되고 정상 무쌍 사례 편집은 허용된다', () => {
    const c = makeBaseTwoPairCase();
    const lateItems = makeChecklist(NARANJO_CHECKLIST_LABELS, { 1: 1 }, { notes: { 1: '삭제된 A 메모' }, locked: [1] });

    const withoutPairs: AdrCase = { ...c, evalSummary: { ...c.evalSummary, pairEvals: [], naranjoItems: undefined } };
    const deletedRes = applyEvalSummaryPatchWithStatus(
      withoutPairs,
      { naranjoItems: lateItems, naranjo: '1점 (Possible)' },
      { caseId: c.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [1] },
    );
    expect(deletedRes.status).toBe('rejected');
    expect(deletedRes.next.evalSummary.naranjoItems).toBeUndefined();

    // 중복 pairKey 거절
    const dupCase: AdrCase = {
      ...c,
      evalSummary: { ...c.evalSummary, pairEvals: [pairByDrug(c, DRUG_A), { ...pairByDrug(c, DRUG_A), id: 'dup_a' }] },
    };
    expect(applyEvalSummaryPatchWithStatus(
      dupCase,
      { naranjoItems: lateItems },
      { target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [1] },
    ).status).toBe('rejected');

    // 표 밖 쌍 거절
    const offCase: AdrCase = {
      ...c,
      evalSummary: { ...c.evalSummary, pairEvals: [{ ...pairByDrug(c, DRUG_A), id: 'off_0_x' }] },
    };
    expect(applyEvalSummaryPatchWithStatus(
      offCase,
      { naranjoItems: lateItems },
      { target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [1] },
    ).status).toBe('rejected');

    // 사례 ID 불일치 거절
    expect(applyEvalSummaryPatchWithStatus(
      c,
      { naranjoItems: lateItems },
      { caseId: 'other_case_id', target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [1] },
    ).status).toBe('rejected');

    // 처음부터 쌍이 없는 정상 사례 편집은 허용
    const normalNoPairRes = applyEvalSummaryPatchWithStatus(
      withoutPairs,
      { naranjoItems: lateItems, naranjo: '1점 (Possible)' },
      { caseId: c.id, target: { kind: 'case' }, editedSlots: [1] },
    );
    expect(normalNoPairRes.status).toBe('applied');
    expect(normalNoPairRes.next.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '삭제된 A 메모', locked: true });
  });

  test('늦은 쌍 편집이 거절되면 성공 토스트·재계산 없이 경고만 표시하고, 미응답 메모 수정은 미응답을 유지한다', () => {
    const base = makeBaseTwoPairCase({
      pairAOverrides: {
        who: POSSIBLE,
        kor: '0점 (Unlikely)',
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, {}),
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2 }, { unanswered: [5] }),
      },
      pairBOverrides: {
        who: POSSIBLE,
        kor: '6점 (Probable)',
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2 }, { unanswered: [5] }),
      },
    });
    const noPair = { ...base, evalSummary: { ...base.evalSummary, pairEvals: [], naranjoItems: undefined } };
    const h = makeActionHarness(noPair);
    act(() => {
      h.actions.handleUpdateEvalSummary(
        { naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 1: 1 }, { locked: [1] }) },
        false,
        { caseId: noPair.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [1] },
      );
    });
    expect(h.toasts).toEqual(['편집 대상이 변경되었거나 삭제되어 반영하지 않았습니다. 현재 대상을 다시 확인해 주세요.']);
    expect(h.recomputeCalls).toHaveLength(0);
    expect(h.getCurrent().evalSummary.naranjoItems).toBeUndefined();

    // 미응답 문항 메모만 수정 → unanswered 유지 + silent(토스트 0)
    const h2 = makeActionHarness(base);
    let latest = base;
    const onUpdate = (patch: Partial<AdrCase['evalSummary']>, silent?: boolean, meta?: ChecklistItemEditMeta) => {
      h2.actions.handleUpdateEvalSummary(patch, silent, meta);
      latest = h2.getCurrent();
    };
    render(
      <EvaluationModal
        curCase={base}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={onUpdate}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[4]} 근거`), {
      target: { value: '미응답 메모만 보완' },
    });
    expect(pairByDrug(latest, DRUG_B).naranjoItems?.[4]).toMatchObject({
      unanswered: true,
      locked: true,
      note: '미응답 메모만 보완',
    });
    expect(h2.toasts).toHaveLength(0);
  });

  test('한글 입력 요소는 대상 쌍 전환 시 key가 바뀌어 조합 상태가 섞이지 않고, 늦은 비동기 재계산은 최신 편집을 덮지 않는다', async () => {
    const c = makeBaseTwoPairCase({
      pairAOverrides: { who: POSSIBLE, kor: '0점 (Unlikely)', korItems: makeChecklist(KOR_CHECKLIST_LABELS, {}) },
      pairBOverrides: { who: POSSIBLE, kor: '6점 (Probable)' },
    });
    const { rerender } = render(
      <EvaluationModal
        curCase={c}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const inputB = screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`);
    const switchedToA = choosePairWho(c, pairByDrug(c, DRUG_A).id, PROBABLE);
    rerender(
      <EvaluationModal
        curCase={switchedToA}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const inputA = screen.getByLabelText(`${NARANJO_CHECKLIST_LABELS[0]} 근거`);
    expect(inputA).not.toBe(inputB);

    // 느린 재계산이 도는 중 사용자가 새 수정을 하면, 늦게 끝난 재계산은 버려진다.
    let resolveSlow!: (v: AdrCase) => void;
    let current = c;
    const evalSeq = { current: 0 };
    const { result } = renderHook(() => useClarificationAnswerActions({
      curCase: current,
      policy: 'clinical',
      evaluationWorkSeq: evalSeq,
      getCaseById: (id) => (id === current.id ? current : undefined),
      updateCaseById: (id, updater) => { if (id === current.id) current = updater(current); },
      updateCurCase: (updater) => { current = updater(current); },
      createCheckpoint: vi.fn(),
      applyCaseCausalityFromFacts: () => new Promise<AdrCase>((res) => { resolveSlow = res; }),
      setChatOpen: vi.fn(),
      setChatScope: vi.fn(),
      handleSendChat: vi.fn(async () => {}),
      handleJumpToField: vi.fn(),
      showToast: vi.fn(),
    }));
    act(() => {
      result.current.handleUpdateEvalSummary(
        { naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 1: 1 }, { notes: { 1: '첫 편집' }, locked: [1] }) },
        false,
        { caseId: c.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }, editedSlots: [1] },
      );
    });
    act(() => {
      result.current.handleUpdateEvalSummary(
        { naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 1: 0 }, { notes: { 1: '최신 편집' }, locked: [1] }) },
        true,
        { caseId: c.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) }, editedSlots: [1] },
      );
    });
    await act(async () => {
      resolveSlow({ ...c, evalSummary: { ...c.evalSummary, naranjo: '9점 (Definite)' } });
      await Promise.resolve();
    });
    expect(pairByDrug(current, DRUG_B).naranjoItems?.[0]).toMatchObject({ score: 0, note: '최신 편집', locked: true });
    expect(current.evalSummary.naranjo).not.toBe('9점 (Definite)');
  });

  test('쌍 편집의 상단 투영 복사본은 쌍을 직접 제거해도 독립 사례 잠금으로 되살아나지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const aNar = makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }, { notes: { 3: 'A N3 원답' } });
    const c = makeBaseTwoPairCase({
      pairAOverrides: { who: PROBABLE, aiWho: PROBABLE, kor: '6점 (Probable)', naranjo: '3점 (Possible)', aiNaranjoItems: aNar, naranjoItems: aNar },
      pairBOverrides: { who: POSSIBLE, aiWho: POSSIBLE, kor: '1점 (Doubtful)', naranjo: '1점 (Possible)' },
    });
    const editedA = applyEvalSummaryPatch(
      c,
      { naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 0 }, { notes: { 3: 'A 전용 수정' }, locked: [3] }) },
      { caseId: c.id, target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_A) }, editedSlots: [3] },
    );
    expect(pairByDrug(editedA, DRUG_A).naranjoItems?.[2]).toMatchObject({ note: 'A 전용 수정', locked: true });
    expect(editedA.evalSummary.naranjoItems?.[2].locked).toBeFalsy();

    // A를 목록에서 삭제하고 재계산해도 A의 표시 복사본이 사례 잠금이나 B 잠금으로 되살아나지 않는다.
    const removedA: AdrCase = {
      ...editedA,
      suspectRows: editedA.suspectRows.filter((row) => row.drug !== DRUG_A),
      evalSummary: {
        ...editedA.evalSummary,
        pairEvals: editedA.evalSummary.pairEvals!.filter((pair) => pair.drug !== DRUG_A),
      },
    };
    const afterRecompute = await applyCaseCausalityFromFacts(removedA, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(afterRecompute.evalSummary.naranjoItems?.[2].locked).toBeFalsy();
    expect(afterRecompute.evalSummary.naranjoItems?.[2].note).not.toBe('A 전용 수정');
    expect(pairByDrug(afterRecompute, DRUG_B).naranjoItems?.[2].locked).toBeFalsy();
  });
});
