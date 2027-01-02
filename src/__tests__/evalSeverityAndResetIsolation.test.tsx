import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EvaluationModal } from '../components/modals/EvaluationModal';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, PairEval } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { pairKey } from '../workspace/pairEvaluation';
import { useClarificationAnswerActions } from '../workspace/useClarificationAnswerActions';
import {
  applyEvalSummaryPatch,
  applyEvalSummaryPatchWithStatus,
  choosePairWho,
} from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DRUG_A = '합성약 A';
const DRUG_B = '합성약 B';
const RASH = '발진';
const POSSIBLE = 'Possible (가능함)';
const PROBABLE = 'Probable (상당히 확실함)';

function buildItems(
  labels: readonly string[],
  scores: Record<number, number>,
  opts?: { notes?: Record<number, string>; locked?: number[] },
): CausalityChecklistItem[] {
  return labels.map((label, idx) => {
    const slot = idx + 1;
    const score = scores[slot] ?? 0;
    return {
      label,
      state: score > 0 ? 'ok' : score < 0 ? 'no' : 'na',
      score,
      note: opts?.notes?.[slot] ?? `원답 ${slot}`,
      ...(opts?.locked?.includes(slot) ? { locked: true } : {}),
    };
  });
}

function makeSinglePairCase(opts?: {
  caseNarNote?: string;
  lockCase?: boolean;
  lockPairNar?: boolean;
  pairNarNote?: string;
}): AdrCase {
  const pairKor = buildItems(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: 'B 한국형 원답 1' } });
  const pairNar = buildItems(NARANJO_CHECKLIST_LABELS, { 1: 0, 2: 2, 3: 1 }, {
    notes: { 1: opts?.pairNarNote ?? 'B 나란조 원답 1' },
    locked: opts?.lockPairNar ? [1] : [],
  });
  const caseNar = buildItems(NARANJO_CHECKLIST_LABELS, { 1: 1, 2: 2, 3: 1 }, {
    notes: { 1: opts?.caseNarNote ?? '사례 나란조 정정' },
    locked: opts?.lockCase ? [1] : [],
  });
  const detail = '2026-08-02 합성약 B 복용 시작. 2026-08-04 발진 기록.';
  return {
    ...createBlankCase(),
    id: 'synth_severity_reset',
    isBlank: false,
    title: '합성 복원·중증도 점검',
    detail,
    rawEmr: detail,
    adrRows: [{ term: RASH, meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: [{ drug: DRUG_B, kpicQuery: '', dose: '', doseNote: '', freq: 'qd', interval: '', startDate: '2026-08-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '' }],
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: POSSIBLE,
      kor: formatKorSummary(pairKor),
      naranjo: formatNaranjoSummary(caseNar),
      naranjoItems: caseNar,
      pairEvals: [{
        id: 'synth_pair_0',
        drug: DRUG_B,
        term: RASH,
        who: POSSIBLE,
        aiWho: POSSIBLE,
        ruleWho: PROBABLE,
        kor: formatKorSummary(pairKor),
        naranjo: formatNaranjoSummary(pairNar),
        ctcae: '미평가',
        sae: '비중대',
        outcome: '알 수 없음',
        source: 'ai',
        korItems: pairKor,
        naranjoItems: pairNar,
        aiKorItems: structuredClone(pairKor),
        aiNaranjoItems: structuredClone(pairNar),
      }],
    },
  };
}

function makeTieCase(): AdrCase {
  const drugs = [DRUG_A, DRUG_B];
  const pairs: PairEval[] = drugs.map((drug, idx) => {
    const korItems = buildItems(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3 }, { notes: { 1: `${drug} 원답 1` } });
    const naranjoItems = buildItems(NARANJO_CHECKLIST_LABELS, { 1: 0, 2: 2, 3: 1 }, { notes: { 1: `${drug} 원답 1` } });
    return {
      id: `tie_pair_${idx}`,
      drug,
      term: RASH,
      who: POSSIBLE,
      aiWho: POSSIBLE,
      ruleWho: drug === DRUG_B ? PROBABLE : POSSIBLE,
      kor: formatKorSummary(korItems),
      naranjo: formatNaranjoSummary(naranjoItems),
      ctcae: '미평가',
      sae: '비중대',
      outcome: '알 수 없음',
      source: 'ai',
      korItems,
      naranjoItems,
      aiKorItems: structuredClone(korItems),
      aiNaranjoItems: structuredClone(naranjoItems),
    };
  });
  const detail = `2026-08-02 ${drugs.join(', ')} 복용 시작. 2026-08-04 발진 기록.`;
  return {
    ...createBlankCase(),
    id: 'synth_flow4_tie',
    isBlank: false,
    detail,
    rawEmr: detail,
    adrRows: [{ term: RASH, meddra: '', startDate: '2026-08-04', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
    suspectRows: drugs.map((drug) => ({ drug, kpicQuery: '', dose: '', doseNote: '', freq: 'qd', interval: '', startDate: '2026-08-02', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', rechallenge: '모름', lot: '' })),
    evalSummary: {
      ...createBlankCase().evalSummary,
      who: POSSIBLE,
      pairEvals: pairs,
      kor: pairs[0].kor,
      naranjo: pairs[0].naranjo,
      korItems: structuredClone(pairs[0].korItems),
      naranjoItems: structuredClone(pairs[0].naranjoItems),
    },
  };
}

const pairBOf = (summary: AdrCase['evalSummary']) => summary.pairEvals!.find((p) => p.drug === DRUG_B)!;

describe('증상 D: B 복원 두 번 연속 실행 시 사례 잠금이 절대 풀리지 않고 대상이 고정된다', () => {
  test('첫 복원은 B만 해제하고 두 번째 복원은 상태·토스트·재계산 0회로 종료된다', () => {
    const c = makeSinglePairCase({
      lockCase: true,
      lockPairNar: true,
      caseNarNote: '사례 메모',
      pairNarNote: '쌍 직접 메모',
    });
    let current = c;
    const toasts: string[] = [];
    const recomputes: AdrCase[] = [];
    const evalSeq = { current: 0 };
    const { result } = renderHook(() => useClarificationAnswerActions({
      curCase: current,
      policy: 'clinical',
      evaluationWorkSeq: evalSeq,
      getCaseById: (id) => (id === current.id ? current : undefined),
      updateCaseById: (id, updater) => { if (id === current.id) current = updater(current); },
      updateCurCase: (updater) => { current = updater(current); },
      createCheckpoint: vi.fn(),
      applyCaseCausalityFromFacts: async (target) => {
        recomputes.push(target);
        return target;
      },
      setChatOpen: vi.fn(),
      setChatScope: vi.fn(),
      handleSendChat: vi.fn(async () => {}),
      handleJumpToField: vi.fn(),
      showToast: (msg) => toasts.push(msg),
    }));

    const view = render(
      <EvaluationModal
        curCase={current}
        evalTab="naranjo"
        setEvalTab={vi.fn()}
        onUpdateEvalSummary={(patch, silent, meta) => {
          act(() => { result.current.handleUpdateEvalSummary(patch, silent, meta); });
          view.rerender(
            <EvaluationModal
              curCase={current}
              evalTab="naranjo"
              setEvalTab={vi.fn()}
              onUpdateEvalSummary={(p, s, m) => {
                act(() => { result.current.handleUpdateEvalSummary(p, s, m); });
              }}
              onClose={vi.fn()}
            />,
          );
        }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    const resetBtn = screen.getByRole('button', { name: '나란조 초기 판정 복원' });
    fireEvent.click(resetBtn);
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    expect(pairBOf(current.evalSummary).naranjoItems?.[0].locked).toBeFalsy();
    expect(current.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '사례 메모', locked: true });
    expect(toasts).toHaveLength(1);
    expect(recomputes).toHaveLength(1);

    fireEvent.click(resetBtn);
    expect(screen.getByTestId('eval-edit-target')).toHaveTextContent(`${DRUG_B} — ${RASH}`);
    expect(pairBOf(current.evalSummary).naranjoItems?.[0].locked).toBeFalsy();
    expect(current.evalSummary.naranjoItems?.[0]).toMatchObject({ note: '사례 메모', locked: true });
    expect(toasts).toHaveLength(1);
    expect(recomputes).toHaveLength(1);

    const explicitCaseReset = applyEvalSummaryPatchWithStatus(
      current,
      {},
      { caseId: current.id, target: { kind: 'case' }, action: { kind: 'reset', scale: 'naranjo' } },
    );
    expect(explicitCaseReset.status).toBe('applied');
    expect(explicitCaseReset.next.evalSummary.naranjoItems).toBeUndefined();
  });
});

describe('증상 E: 무관한 척도 재계산은 CTCAE·SAE 수동 근거를 유지하고 실제 근거 변경은 갱신한다', () => {
  test('나란조 복원·배지 변경·WHO 복원·정책 전환 후에도 CTCAE·SAE 메모가 보존된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeSinglePairCase({ lockPairNar: true });
    const withSeverity: AdrCase = {
      ...c,
      evalSummary: {
        ...c.evalSummary,
        ctcae: 'CTCAE G2 · 비중대',
        ctcaeSource: 'manual',
        ctcaeReason: '수동 중증도 사유',
        ctcaeGrades: [{ grade: 2, label: 'Grade 2', definition: '중등도', state: 'ok', note: '중증도 근거 C' }],
        saeItems: [{ label: '입원 또는 입원기간 연장', state: 'no', note: '중대성 근거 S' }],
      },
    };
    const afterReset = await applyCaseCausalityFromFacts(
      applyEvalSummaryPatch(withSeverity, {}, {
        caseId: withSeverity.id,
        target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
        action: { kind: 'reset', scale: 'naranjo' },
      }),
      'clinical',
      DEFAULT_REPORT_CONFIG,
      undefined,
      { preserveCtcaeSae: true },
    );
    const afterPolicy = await applyCaseCausalityFromFacts(afterReset, 'strict', DEFAULT_REPORT_CONFIG);
    const [reopened] = parseSavedCases([JSON.stringify(afterPolicy)], DEFAULT_REPORT_CONFIG);
    expect(reopened.evalSummary.ctcae).toBe('CTCAE G2 · 비중대');
    expect(reopened.evalSummary.ctcaeSource).toBe('manual');
    expect(reopened.evalSummary.ctcaeReason).toBe('수동 중증도 사유');
    expect(reopened.evalSummary.ctcaeGrades?.[0].note).toBe('중증도 근거 C');
    expect(reopened.evalSummary.saeItems?.[0].note).toBe('중대성 근거 S');
  });

  test('대조군: 실제 근거 변경·명시적 CTCAE/SAE 복원·새 AI 리뷰는 자동 체크리스트를 갱신한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const c = makeSinglePairCase();
    const withAuto: AdrCase = {
      ...c,
      adrRows: [{ ...c.adrRows[0], term: '발열' }],
      detail: '2026-08-02 합성약 B 시작. 2026-08-04 발열 38.2℃.',
      evalSummary: {
        ...c.evalSummary,
        ctcae: 'CTCAE G1 · 비중대',
        ctcaeSource: 'auto',
        ctcaeGrades: [{ grade: 1, label: 'Grade 1', definition: '경증', state: 'ok', note: '옛 자동 메모' }],
        saeItems: [{ label: '입원', state: 'no', note: '옛 SAE 메모' }],
      },
    };
    const changed = await applyCaseCausalityFromFacts(
      withAuto,
      'clinical',
      DEFAULT_REPORT_CONFIG,
      { detail: '2026-08-02 합성약 B 시작. 2026-08-04 발열 39.5℃.' },
    );
    expect(changed.evalSummary.ctcae).toContain('G2');
    expect(changed.evalSummary.ctcaeGrades).toBeUndefined();
    expect(changed.evalSummary.saeItems).toBeUndefined();

    const cleared = await applyCaseCausalityFromFacts(withAuto, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { newAiReview: true });
    expect(cleared.evalSummary.ctcaeGrades).toBeUndefined();
    expect(cleared.evalSummary.saeItems).toBeUndefined();
  });
});

describe('비동기 순서 역전 및 flow4_ab_unlocked 단계별 보존', () => {
  test('느린 재계산이 뒤늦게 완료되어도 후속 메모·배지·CTCAE 수정이 덮이지 않는다', async () => {
    let resolveSlow!: (v: AdrCase) => void;
    let current = makeSinglePairCase({ lockPairNar: true });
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
      result.current.handleUpdateEvalSummary({}, false, {
        caseId: current.id,
        target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
        action: { kind: 'badge', scale: 'naranjo', slot: 1, state: 'ok', score: 1 },
      });
    });
    act(() => {
      result.current.handleUpdateEvalSummary({}, true, {
        caseId: current.id,
        target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
        action: { kind: 'note', scale: 'naranjo', slot: 1, note: '최신 B 메모' },
      });
    });
    await act(async () => {
      resolveSlow({ ...current, evalSummary: { ...current.evalSummary, naranjo: '9점 (Definite)' } });
      await Promise.resolve();
    });
    expect(pairBOf(current.evalSummary).naranjoItems?.[0]).toMatchObject({ score: 1, note: '최신 B 메모', locked: true });
    expect(current.evalSummary.naranjo).not.toBe('9점 (Definite)');
  });

  test('flow4_ab_unlocked: A 미잠금 → B 전환 → B_N1_EDITED_MEMO 편집·저장·재열기·재계산 시 상단 locked는 거짓이고 B 메모는 유지된다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const base = makeTieCase();
    const switched = choosePairWho(base, pairBOf(base.evalSummary).id, PROBABLE);
    const edited = applyEvalSummaryPatch(switched, {}, {
      caseId: switched.id,
      target: { kind: 'pair', pairKey: pairKey(RASH, DRUG_B) },
      action: { kind: 'note', scale: 'naranjo', slot: 1, note: 'B_N1_EDITED_MEMO' },
    });
    expect(pairBOf(edited.evalSummary).naranjoItems?.[0]).toMatchObject({ note: 'B_N1_EDITED_MEMO', locked: true });
    expect(edited.evalSummary.naranjoItems?.[0].locked).toBeFalsy();

    const [reopened] = parseSavedCases([JSON.stringify(edited)], DEFAULT_REPORT_CONFIG);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
    for (const stage of [edited, reopened, recomputed]) {
      expect(pairBOf(stage.evalSummary).naranjoItems?.[0]).toMatchObject({ note: 'B_N1_EDITED_MEMO', locked: true });
      expect(stage.evalSummary.naranjoItems?.[0].locked).toBeFalsy();
    }
  });
});
