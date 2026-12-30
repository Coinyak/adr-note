import { renderHook, act, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { createBlankCase } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { conflictTargetSignature, reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import type { AdrCase, CausalityChecklistItem } from '../types/adr';
import { useReviewVerification } from '../workspace/ai/useReviewVerification';

const mkPartialItems = (labels: readonly string[], scores: Record<number, number>): CausalityChecklistItem[] =>
  labels.map((label, idx) => ({
    label,
    state: scores[idx + 1] !== undefined ? 'ok' : 'na',
    score: scores[idx + 1] ?? 0,
    note: scores[idx + 1] !== undefined ? '합성 근거' : '',
    unanswered: scores[idx + 1] === undefined,
  }));

function makeCase(opinion: string, evalPatch: Partial<AdrCase['evalSummary']> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'sync_counter_case',
    isBlank: false,
    title: '동기화 반례 합성 사례',
    opinion,
    showOpinion: true,
    customOpinionEdited: false,
    evalSummary: {
      ...base.evalSummary,
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: [],
      ...evalPatch,
    },
  };
}

function setupHook(initialCase: AdrCase) {
  let state = initialCase;
  const undoStack: AdrCase[] = [];
  const toastMessages: string[] = [];
  const updateCaseById = vi.fn((id: string, updater: (prev: AdrCase) => AdrCase, pushUndo = false) => {
    if (state.id !== id) return;
    const next = updater(state);
    if (next !== state) {
      if (pushUndo) undoStack.push(state);
      state = next;
    }
  });
  const hook = renderHook(() => useReviewVerification({
    getCaseById: (id) => (state.id === id ? state : undefined),
    updateCaseById,
    showToast: (msg) => toastMessages.push(msg),
  }));
  const seedConflicts = () => {
    const detected = reconcileOpinionCausality(state.opinion, state.evalSummary, { apply: false });
    act(() => {
      hook.result.current.setReviewVerification({
        caseId: state.id,
        source: 'single',
        violations: [],
        questions: [],
        repullHits: [],
        blockedRowKeys: [],
        causalityConflicts: detected.conflicts,
      });
    });
    return detected;
  };
  return {
    hook,
    getCase: () => state,
    setCase: (next: AdrCase) => { state = next; },
    undo: () => { if (undoStack.length > 0) state = undoStack.pop()!; },
    undoStack,
    toastMessages,
    updateCaseById,
    seedConflicts,
  };
}

describe('검토의견 동기화 안전 반례 회귀 (S7~S15)', () => {
  test.each([
    ['S7 부정문', 'Naranjo 5점으로 볼 수 없다.', 'naranjo'],
    ['S8 가정문', '재투여 반응이 있었다면 한국형 6점으로 평가했을 것이다.', 'kor'],
    ['S9 과거 기록', '이전 평가에서 Naranjo 5점으로 기록했다.', 'naranjo'],
    ['S13 인용문', '전원 문서에 "Naranjo 5점"이라고 적혀 있다.', 'naranjo'],
    ['같은 절 경쟁 점수(추정)', '한국형 6점 또는 한국형 7점으로 추정했다.', 'kor'],
    ['같은 절 경쟁 점수(평가)', '한국형 6점 또는 한국형 7점으로 평가했다.', 'kor'],
  ])('%s: 확인 전용으로 남기고 원문을 절대 변경하지 않는다', (_label, opinion, field) => {
    const c = makeCase(opinion);
    const ctx = setupHook(c);
    const detected = ctx.seedConflicts();

    expect(detected.conflicts).toHaveLength(1);
    expect(detected.conflicts[0]).toMatchObject({ field, applied: false, autoFixable: false });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(opinion);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('자동 동기화할 수 있는 항목이 없습니다');
  });

  test('S10 명확한 현재 결론 점수는 정상적으로 동기화된다', () => {
    const c = makeCase('Naranjo 5점으로 평가한다.');
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe('Naranjo 4점 (Possible)으로 평가한다.');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'naranjo',
      applied: true,
      autoFixable: true,
    });
  });

  test('S11 WHO 카드만 표시된 상태에서 수동 편집으로 과거 Naranjo를 추가해도 기존 버튼 클릭으로 바뀌지 않는다', () => {
    const initial = makeCase('WHO-UMC Probable로 평가한다.');
    const ctx = setupHook(initial);
    ctx.seedConflicts();

    // 사용자가 WHO를 직접 고치고 과거 Naranjo 기록을 덧붙인 상태
    const edited = 'WHO-UMC Possible로 평가한다. 과거 Naranjo 5점으로 기록했다.';
    ctx.setCase({ ...initial, opinion: edited, customOpinionEdited: true });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });

    expect(ctx.getCase().opinion).toBe(edited);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    const refreshed = ctx.hook.result.current.reviewVerification?.causalityConflicts ?? [];
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('직접 확인');

    // 갱신된 카드에서는 확인 전용이므로 동기화 버튼이 숨겨진다.
    render(
      <VerificationSummaryCard
        curCase={ctx.getCase()}
        onApplyCausalityFix={vi.fn()}
        summary={ctx.hook.result.current.reviewVerification}
      />,
    );
    expect(screen.queryByRole('button', { name: '평가표 등급으로 검토의견 동기화' })).not.toBeInTheDocument();
    expect(screen.getByText(/\(직접 확인 필요\)/)).toBeInTheDocument();
  });

  test('S11 변형 1: 카드가 본 WHO 대신 수정 가능한 Naranjo가 새로 생기면 첫 클릭은 새로고침만 하고 두 번째 클릭에서 반영한다', () => {
    const initial = makeCase('WHO-UMC Probable로 평가한다.');
    const ctx = setupHook(initial);
    ctx.seedConflicts();

    const edited = 'WHO-UMC Possible로 평가한다. Naranjo 5점으로 평가한다.';
    ctx.setCase({ ...initial, opinion: edited });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });
    expect(ctx.getCase().opinion).toBe(edited);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('새로 불러왔습니다');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'naranjo',
      applied: false,
      autoFixable: true,
    });

    // 새 항목을 확인한 뒤 다시 누르면 정상 반영된다.
    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });
    expect(ctx.getCase().opinion).toBe('WHO-UMC Possible로 평가한다. Naranjo 4점 (Possible)으로 평가한다.');
    expect(ctx.updateCaseById).toHaveBeenCalledTimes(1);
  });

  test('S11 변형 2: 같은 약·증상·척도라도 표시된 문장이 달라졌으면 첫 클릭에서 수정하지 않고 새로고침한다', () => {
    const initial = makeCase('Naranjo 5점으로 평가한다.');
    const ctx = setupHook(initial);
    ctx.seedConflicts();

    const edited = '종합하면 Naranjo 5점으로 평가한다.';
    ctx.setCase({ ...initial, opinion: edited });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });
    expect(ctx.getCase().opinion).toBe(edited);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('새로 불러왔습니다');
  });

  test('S11 변형 3: 카드 표시 후 평가표 목표 등급이 바뀌었으면 첫 클릭에서 수정하지 않고 새로고침한다', () => {
    const initial = makeCase('Naranjo 5점으로 평가한다.', { naranjo: '4점 (Possible)' });
    const ctx = setupHook(initial);
    ctx.seedConflicts();

    ctx.setCase({
      ...initial,
      evalSummary: { ...initial.evalSummary, naranjo: '2점 (Possible)' },
    });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });
    expect(ctx.getCase().opinion).toBe('Naranjo 5점으로 평가한다.');
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      expected: '2점 (Possible)',
    });
  });

  test('S12 미완성·미산정 척도는 절대 상태 문구로 의견을 치환하지 않고 확인 전용으로 표시한다', () => {
    const cases: Array<{ opinion: string; evalPatch: Partial<AdrCase['evalSummary']>; field: 'kor' | 'naranjo'; expected: string }> = [
      {
        opinion: 'Naranjo 5점 (Probable)으로 평가한다.',
        evalPatch: { naranjo: '미완성 (1/10문항)' },
        field: 'naranjo',
        expected: '미완성 (1/10문항)',
      },
      {
        opinion: 'Naranjo 5점으로 평가한다.',
        evalPatch: { naranjo: '미완성 (1/10문항)' },
        field: 'naranjo',
        expected: '미완성 (1/10문항)',
      },
      {
        opinion: 'Naranjo는 Probable로 평가한다.',
        evalPatch: { naranjo: '미완성 (1/10문항)' },
        field: 'naranjo',
        expected: '미완성 (1/10문항)',
      },
      {
        opinion: 'Naranjo 5점 (Probable)으로 평가한다.',
        evalPatch: { naranjo: '1점 (Possible)', naranjoItems: mkPartialItems(NARANJO_CHECKLIST_LABELS, { 1: 1 }) },
        field: 'naranjo',
        expected: '미완성 (1/10문항)',
      },
      {
        opinion: '한국형 6점 (Probable)으로 평가한다.',
        evalPatch: { kor: '미완성 (2/8문항)', korItems: mkPartialItems(KOR_CHECKLIST_LABELS, { 1: 3 }) },
        field: 'kor',
        expected: '미완성 (1/8문항)',
      },
      {
        opinion: '한국형 6점 (Probable)으로 평가한다.',
        evalPatch: { kor: '미완성 (2/8문항)', korItems: mkPartialItems(KOR_CHECKLIST_LABELS, { 1: 2 }) },
        field: 'kor',
        expected: '미산정',
      },
      {
        opinion: '한국형 6점 (Probable)으로 평가한다.',
        evalPatch: { kor: '미완성 (2/8문항)' },
        field: 'kor',
        expected: '미완성 (2/8문항)',
      },
      {
        opinion: 'Naranjo 5점 (Probable)으로 평가한다.',
        evalPatch: { naranjo: '미산정' },
        field: 'naranjo',
        expected: '미산정',
      },
    ];
    for (const tc of cases) {
      const c = makeCase(tc.opinion, tc.evalPatch);
      const res = reconcileOpinionCausality(tc.opinion, c.evalSummary, { apply: true });
      expect(res.opinion, `${tc.opinion} / ${JSON.stringify(tc.evalPatch)}`).toBe(tc.opinion);
      expect(res.conflicts).toHaveLength(1);
      expect(res.conflicts[0]).toMatchObject({
        field: tc.field,
        expected: tc.expected,
        applied: false,
        autoFixable: false,
      });
    }
  });

  test('S14 WHO 현재 결론과 Naranjo 부정문이 함께 있으면 WHO만 수정하고 Naranjo는 미해결 확인 전용으로 남긴다', () => {
    const opinion = 'WHO-UMC Probable로 평가한다. Naranjo 5점으로 볼 수 없다.';
    const c = makeCase(opinion);
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe('WHO-UMC Possible로 평가한다. Naranjo 5점으로 볼 수 없다.');
    const after = ctx.hook.result.current.reviewVerification?.causalityConflicts ?? [];
    expect(after.find((x) => x.field === 'who')).toMatchObject({ applied: true, autoFixable: true });
    expect(after.find((x) => x.field === 'naranjo')).toMatchObject({ applied: false, autoFixable: false });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('1건을 동기화했습니다');
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('1건은 직접 확인');
  });

  test('평가불가 목표에서 괄호 안이 임상 근거 설명이면 덮어쓰지 않고 확인 전용으로 보존한다', () => {
    const opinion = 'Naranjo 5점 (대체원인 미확인)으로 평가한다.';
    const c = makeCase(opinion, { naranjo: '평가불가 (정보 부족)' });
    const res = reconcileOpinionCausality(opinion, c.evalSummary, { apply: true });
    expect(res.opinion).toBe(opinion);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
  });

  test('WHO 미평가 상태에서도 한국형·Naranjo 불일치를 독립 검증하고, 모두 미평가면 충돌이 0건이다', () => {
    const single = makeCase('한국형 6점으로 평가한다. Naranjo 5점으로 평가한다.', {
      who: '미평가',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
    });
    const singleRes = reconcileOpinionCausality(single.opinion, single.evalSummary, { apply: true });
    expect(singleRes.conflicts.map((x) => x.field).sort()).toEqual(['kor', 'naranjo']);
    expect(singleRes.opinion).toBe('한국형 3점 (Possible)으로 평가한다. Naranjo 4점 (Possible)으로 평가한다.');

    const multi = makeCase('가상약 알파의 발진은 Naranjo 5점으로 평가한다.', {
      who: '미평가',
      kor: '미평가',
      naranjo: '미평가',
      pairEvals: [
        { id: 'p1', drug: '가상약 알파', term: '발진', who: '미평가', kor: '미평가', naranjo: '4점 (Possible)', ctcae: '', sae: '비중대', outcome: '' },
        { id: 'p2', drug: '가상약 베타', term: '오심', who: '미평가', kor: '미평가', naranjo: '6점 (Probable)', ctcae: '', sae: '비중대', outcome: '' },
      ],
    });
    const multiRes = reconcileOpinionCausality(multi.opinion, multi.evalSummary, { apply: false });
    expect(multiRes.conflicts).toHaveLength(1);
    expect(multiRes.conflicts[0]).toMatchObject({ drug: '가상약 알파', field: 'naranjo', autoFixable: true });

    const unevaluated = makeCase('한국형 6점으로 평가한다. Naranjo 5점으로 평가한다.', {
      who: '미평가',
      kor: '미평가',
      naranjo: '미평가',
      pairEvals: [],
    });
    expect(reconcileOpinionCausality(unevaluated.opinion, unevaluated.evalSummary, { apply: true }).conflicts).toEqual([]);
  });

  test('allowedTargetSignatures가 지정되면 허용된 대상만 변경되고, 같은 문장 안 두 허용 대상도 함께 적용된다', () => {
    const opinion = 'WHO-UMC Probable로 평가한다. Naranjo 5점으로 평가한다.';
    const c = makeCase(opinion);
    const detected = reconcileOpinionCausality(opinion, c.evalSummary, { apply: false });
    const whoOnly = new Set([conflictTargetSignature(detected.conflicts.find((x) => x.field === 'who')!)]);
    const scoped = reconcileOpinionCausality(opinion, c.evalSummary, { apply: true, allowedTargetSignatures: whoOnly });
    expect(scoped.opinion).toBe('WHO-UMC Possible로 평가한다. Naranjo 5점으로 평가한다.');
    expect(scoped.conflicts.find((x) => x.field === 'who')?.applied).toBe(true);
    expect(scoped.conflicts.find((x) => x.field === 'naranjo')?.applied).toBe(false);

    // 같은 문장 안에 WHO와 Naranjo가 함께 있어도 두 서명 모두 허용되면 함께 반영된다.
    const sameSentence = 'WHO-UMC Probable, Naranjo 5점 (Probable)로 평가한다.';
    const sameDetected = reconcileOpinionCausality(sameSentence, c.evalSummary, { apply: false });
    const bothAllowed = new Set(sameDetected.conflicts.map(conflictTargetSignature));
    const sameApplied = reconcileOpinionCausality(sameSentence, c.evalSummary, { apply: true, allowedTargetSignatures: bothAllowed });
    expect(sameApplied.opinion).toBe('WHO-UMC Possible, Naranjo 4점 (Possible)로 평가한다.');
    expect(sameApplied.conflicts.every((x) => x.applied)).toBe(true);
  });
});
