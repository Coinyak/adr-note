import { renderHook, act, render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import type { AdrCase } from '../types/adr';
import { useReviewVerification } from '../workspace/ai/useReviewVerification';

function makeCase(opinion: string, evalPatch: Partial<AdrCase['evalSummary']> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'sync_test_case',
    isBlank: false,
    title: '동기화 합성 사례',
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

describe('검토의견 동기화 버튼 및 안전 적용 (Part A)', () => {
  test('1. 단일 WHO 불일치는 정상 동기화되고 applied=true, autoFixable=true로 기록된다', () => {
    const c = makeCase('WHO-UMC Probable로 평가한다.');
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe('WHO-UMC Possible로 평가한다.');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts).toHaveLength(1);
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'who',
      applied: true,
      autoFixable: true,
    });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('동기화했습니다');
  });

  test('1b. 자유서술 접두가 포함된 WHO 불일치는 원문을 보존하고 확인 전용으로 남긴다', () => {
    const opinion = '가상약 모노 투여 후 발진은 WHO-UMC Probable로 평가한다.';
    const c = makeCase(opinion);
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(opinion);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'who',
      applied: false,
      autoFixable: false,
    });
  });

  test('2. 점수가 있는 한국형 불일치는 정상 동기화된다', () => {
    const c = makeCase('한국형 6점 (Probable)로 평가했다.', { kor: '3점 (Possible)' });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe('한국형 3점 (Possible)로 평가했다.');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'kor',
      applied: true,
      autoFixable: true,
    });
  });

  test('3. 점수가 있는 Naranjo 불일치는 정상 동기화된다', () => {
    const c = makeCase('Naranjo 7점 (Probable)로 평가했다.', { naranjo: '4점 (Possible)' });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe('Naranjo 4점 (Possible)로 평가했다.');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'naranjo',
      applied: true,
      autoFixable: true,
    });
  });

  test('4. 점수 없이 등급만 있는 한국형 불일치는 autoFixable=false이며 동기화 후에도 미해결로 남고 정확한 안내를 표시한다', () => {
    const opinion = '한국형 기준 Unlikely로 평가하였다.';
    const c = makeCase(opinion, { kor: '3점 (Possible)' });
    const ctx = setupHook(c);
    const detected = ctx.seedConflicts();

    expect(detected.conflicts).toHaveLength(1);
    expect(detected.conflicts[0]).toMatchObject({ field: 'kor', applied: false, autoFixable: false });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(opinion);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts).toHaveLength(1);
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'kor',
      applied: false,
      autoFixable: false,
    });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('자동 동기화할 수 있는 항목이 없습니다');
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).not.toContain('불일치가 없습니다');
  });

  test('5. 점수 없이 등급만 있는 Naranjo 불일치는 autoFixable=false로 확인 전용 처리된다', () => {
    const opinion = 'Naranjo 기준 Probable로 평가하였다.';
    const c = makeCase(opinion, { naranjo: '4점 (Possible)' });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(opinion);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({
      field: 'naranjo',
      applied: false,
      autoFixable: false,
    });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('자동 동기화할 수 있는 항목이 없습니다');
  });

  test('6. WHO는 수정 가능하지만 한국형 등급 단독 표기는 수정 불가능하면 WHO만 적용하고 한국형은 미해결로 남긴다', () => {
    const opinion = '평가 결과 WHO-UMC는 Probable, 한국형 3.0은 Unlikely, Naranjo는 Possible로 분류되었다.';
    const c = makeCase(opinion, {
      who: 'Conditional (평가곤란)',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
    });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(
      '평가 결과 WHO-UMC는 Conditional, 한국형 3.0은 Unlikely, Naranjo는 Possible로 분류되었다.',
    );
    const after = ctx.hook.result.current.reviewVerification?.causalityConflicts ?? [];
    expect(after.find((x) => x.field === 'who')).toMatchObject({ applied: true, autoFixable: true });
    expect(after.find((x) => x.field === 'kor')).toMatchObject({ applied: false, autoFixable: false });
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('1건을 동기화했습니다');
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('1건은 직접 확인');
  });

  test('7. 여러 충돌 중 2건만 수정 가능하고 1건이 확인 전용이면 2건만 applied=true이고 1건은 미해결로 유지된다', () => {
    const opinion = 'WHO-UMC 기준으로 Probable, 한국형 기준으로 Unlikely, Naranjo 7점 (Probable)로 평가하였다.';
    const c = makeCase(opinion, {
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
    });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(
      'WHO-UMC 기준으로 Possible, 한국형 기준으로 Unlikely, Naranjo 4점 (Possible)로 평가하였다.',
    );
    const after = ctx.hook.result.current.reviewVerification?.causalityConflicts ?? [];
    expect(after.filter((x) => x.applied).map((x) => x.field).sort()).toEqual(['naranjo', 'who']);
    expect(after.filter((x) => !x.applied).map((x) => x.field)).toEqual(['kor']);
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('2건을 동기화했습니다');
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('1건은 직접 확인');
  });

  test('8. WHO와 Naranjo/한국형이 하나의 등급을 공유하는 문장은 동기화 버튼에서도 원문을 보존하고 확인 전용으로 남긴다', () => {
    for (const opinion of [
      'WHO-UMC와 Naranjo 모두 Probable로 평가한다.',
      'WHO-UMC/한국형 기준 Probable로 평가한다.',
    ]) {
      const c = makeCase(opinion, {
        who: 'Possible (가능함)',
        kor: '6점 (Probable)',
        naranjo: '6점 (Probable)',
      });
      const ctx = setupHook(c);
      ctx.seedConflicts();

      act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

      expect(ctx.getCase().opinion).toBe(opinion);
      expect(ctx.updateCaseById).not.toHaveBeenCalled();
      const whoConflict = ctx.hook.result.current.reviewVerification?.causalityConflicts.find((x) => x.field === 'who');
      expect(whoConflict).toMatchObject({ applied: false, autoFixable: false });
    }
  });

  test('9. 인용문·부정문·가정문·한 절 내 복수 등급은 동기화 버튼으로도 우회 수정하지 않는다', () => {
    const cases = [
      '이전 메모에 "WHO-UMC Probable로 평가한다."고 적혀 있었다.',
      'WHO-UMC Probable로 보기 어렵다.',
      '만약 재투여가 있었다면 WHO-UMC Probable로 평가한다.',
      'WHO-UMC Probable 또는 Possible로 평가한다.',
    ];
    for (const opinion of cases) {
      const c = makeCase(opinion, { who: 'Unlikely (가능성 적음)' });
      const result = reconcileOpinionCausality(opinion, c.evalSummary, { apply: true });
      expect(result.opinion, opinion).toBe(opinion);
      for (const conflict of result.conflicts) {
        expect(conflict.applied, opinion).toBe(false);
        expect(conflict.autoFixable, opinion).toBe(false);
      }
    }

    const quotedScale = '초기 메모에 "Naranjo 7점 (Probable)"이라고 기재되어 있었다.';
    const quotedResult = reconcileOpinionCausality(quotedScale, makeCase(quotedScale, { naranjo: '4점 (Possible)' }).evalSummary, { apply: true });
    expect(quotedResult.opinion).toBe(quotedScale);
    expect(quotedResult.conflicts[0]).toMatchObject({ field: 'naranjo', applied: false, autoFixable: false });
  });

  test('10. [0.1.46 PART A 변경] 과거 평가와 현재 평가가 한 문장에 병기된 경우 원문을 보존하고 확인 전용으로 남긴다', () => {
    // 이전 기대 동작: 한 문장 내 대비 접속사로 분리해 현재 결론(Possible→Unlikely)만 자동 치환.
    // 변경 이유: PART A 확정 범위상 과거·현재 혼재 문장은 직접 확인 대상으로 제한한다.
    const opinion = '초기에는 WHO-UMC Probable로 평가했으나 현재는 WHO-UMC Possible로 평가했다.';
    const c = makeCase(opinion, { who: 'Unlikely (가능성 적음)' });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });

    expect(ctx.getCase().opinion).toBe(opinion);
    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts[0]).toMatchObject({ applied: false, autoFixable: false });
  });

  test('11. 독립 척도의 등급이 서로 달라도 평가표와 의견이 모두 일치하면 충돌이 0건이다', () => {
    const opinion = 'WHO-UMC 기준으로 Possible, 한국형 v2.0 9점 (Probable), Naranjo 점수 5(Probable)로 평가하였다.';
    const c = makeCase(opinion, {
      who: 'Possible (가능함)',
      kor: '9점 (Probable)',
      naranjo: '5점 (Probable)',
    });
    const res = reconcileOpinionCausality(opinion, c.evalSummary, { apply: true });
    expect(res.conflicts).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  test('12. 사용자가 직접 의견을 수정한 뒤 동기화를 누르면 수정된 현재 의견 기준으로 다시 대조한다', () => {
    const initial = makeCase('가상약 모노는 WHO-UMC Probable로 평가한다.');
    const ctx = setupHook(initial);
    ctx.seedConflicts();

    // 사용자가 직접 의견을 이미 수정한 상태
    ctx.setCase({ ...initial, opinion: '가상약 모노는 WHO-UMC Possible로 평가한다.', customOpinionEdited: true });

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(initial.id); });

    expect(ctx.updateCaseById).not.toHaveBeenCalled();
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts).toEqual([]);
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toBe('동기화할 등급 불일치가 없습니다.');
  });

  test('13. 동기화를 두 번 연속 실행해도 이미 적용된 항목은 중복 수정되지 않고 미해결 확인 전용 항목은 그대로 남는다', () => {
    const opinion = 'WHO-UMC 기준으로 Probable, 한국형 3.0 기준으로 Unlikely로 평가하였다.';
    const c = makeCase(opinion, { who: 'Possible (가능함)', kor: '3점 (Possible)' });
    const ctx = setupHook(c);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });
    expect(ctx.updateCaseById).toHaveBeenCalledTimes(1);

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(c.id); });
    expect(ctx.updateCaseById).toHaveBeenCalledTimes(1);
    expect(ctx.getCase().opinion).toBe('WHO-UMC 기준으로 Possible, 한국형 3.0 기준으로 Unlikely로 평가하였다.');
    expect(ctx.hook.result.current.reviewVerification?.causalityConflicts).toEqual([
      expect.objectContaining({ field: 'kor', applied: false, autoFixable: false }),
    ]);
    expect(ctx.toastMessages[ctx.toastMessages.length - 1]).toContain('자동 동기화할 수 있는 항목이 없습니다');
  });

  test('14. 동기화 후 Undo 복원, 저장·재열기 왕복, 다중 쌍 중 다른 쌍 불일치 보존을 유지한다', () => {
    const base = createBlankCase();
    const multi: AdrCase = {
      ...base,
      id: 'sync_multi_case',
      isBlank: false,
      title: '다중 쌍 동기화',
      opinion: '가상약 알파의 발진은 WHO-UMC Probable로 평가한다. 가상약 베타의 오심은 한국형 기준 Unlikely로 평가한다.',
      showOpinion: true,
      evalSummary: {
        ...base.evalSummary,
        who: 'Possible (가능함)',
        kor: '3점 (Possible)',
        naranjo: '4점 (Possible)',
        pairEvals: [
          { id: 'p1', drug: '가상약 알파', term: '발진', who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '' },
          { id: 'p2', drug: '가상약 베타', term: '오심', who: 'Probable (상당히 확실함)', kor: '6점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'G1', sae: '비중대', outcome: '' },
        ],
      },
    };
    const ctx = setupHook(multi);
    ctx.seedConflicts();

    act(() => { ctx.hook.result.current.applyReviewCausalityFix(multi.id); });

    // 가상약 알파 WHO만 수정되고 가상약 베타 한국형 확인 전용 충돌은 보존된다.
    expect(ctx.getCase().opinion).toBe(
      '가상약 알파의 발진은 WHO-UMC Possible로 평가한다. 가상약 베타의 오심은 한국형 기준 Unlikely로 평가한다.',
    );
    expect(ctx.updateCaseById.mock.calls[0][2]).toBe(true); // Undo 스냅샷 기록 필수
    expect(ctx.undoStack).toHaveLength(1);
    const remaining = (ctx.hook.result.current.reviewVerification?.causalityConflicts ?? []).filter((x) => !x.applied);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ drug: '가상약 베타', field: 'kor', autoFixable: false });

    // 저장·재열기 왕복
    const parsed = parseSavedCases([JSON.stringify(ctx.getCase())], DEFAULT_REPORT_CONFIG);
    expect(parsed[0]?.opinion).toBe(ctx.getCase().opinion);

    // Undo 복원
    ctx.undo();
    expect(ctx.getCase().opinion).toBe(multi.opinion);
  });

  test('15. VerificationSummaryCard는 확인 전용 항목에서 버튼을 숨기고, 부분 적용 시 적용됨/직접 확인 필요를 구분한다', () => {
    const baseCase = makeCase('WHO-UMC 기준으로 Possible, 한국형 기준으로 Unlikely로 평가하였다.');

    // 확인 전용만 있는 경우: 버튼 숨김 + (직접 확인 필요) 표시
    const { rerender } = render(
      <VerificationSummaryCard
        curCase={baseCase}
        onApplyCausalityFix={vi.fn()}
        summary={{
          caseId: baseCase.id,
          source: 'single',
          violations: [],
          questions: [],
          repullHits: [],
          blockedRowKeys: [],
          causalityConflicts: [{
            pairKey: 'case',
            term: '',
            drug: '',
            field: 'kor',
            found: 'Unlikely',
            expected: '3점 (Possible)',
            sentence: '한국형 기준으로 Unlikely로 평가하였다.',
            reason: '검토의견의 한국형 표기(Unlikely)가 최종 평가표(3점 (Possible))와 다릅니다.',
            applied: false,
            autoFixable: false,
          }],
        }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 1건')).toBeInTheDocument();
    expect(screen.getByText(/\(직접 확인 필요\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '평가표 등급으로 검토의견 동기화' })).not.toBeInTheDocument();

    // 수정 가능 항목이 포함된 경우: 버튼 표시 + (적용됨) / (직접 확인 필요) 동시 구분
    const onFix = vi.fn();
    rerender(
      <VerificationSummaryCard
        curCase={{ ...baseCase, opinion: baseCase.opinion + ' Naranjo 7점 (Probable)으로 평가한다.' }}
        onApplyCausalityFix={onFix}
        summary={{
          caseId: baseCase.id,
          source: 'single',
          violations: [],
          questions: [],
          repullHits: [],
          blockedRowKeys: [],
          causalityConflicts: [
            {
              pairKey: 'case',
              term: '',
              drug: '',
              field: 'who',
              found: 'Probable',
              expected: 'Possible (가능함)',
              sentence: 'WHO-UMC 기준으로 Probable',
              reason: 'WHO 불일치',
              applied: true,
              autoFixable: true,
            },
            {
              pairKey: 'case',
              term: '',
              drug: '',
              field: 'kor',
              found: 'Unlikely',
              expected: '3점 (Possible)',
              sentence: '한국형 기준으로 Unlikely',
              reason: '한국형 불일치',
              applied: false,
              autoFixable: false,
            },
            {
              pairKey: 'case',
              term: '',
              drug: '',
              field: 'naranjo',
              found: '7점 Probable',
              expected: '4점 (Possible)',
              sentence: 'Naranjo 7점 (Probable)',
              reason: 'Naranjo 불일치',
              applied: false,
              autoFixable: true,
            },
          ],
        }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 2건')).toBeInTheDocument();
    expect(screen.getByText(/\(적용됨\)/)).toBeInTheDocument();
    expect(screen.getByText(/\(직접 확인 필요\)/)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: '평가표 등급으로 검토의견 동기화' });
    fireEvent.click(btn);
    expect(onFix).toHaveBeenCalledWith(baseCase.id, [
      expect.objectContaining({ field: 'who', applied: true }),
      expect.objectContaining({ field: 'kor', autoFixable: false }),
      expect.objectContaining({ field: 'naranjo', autoFixable: true }),
    ]);

    // 실행 취소(Undo) 등으로 의견이 다시 충돌 상태로 돌아오면 (적용됨) 대신 미해결 충돌과 동기화 버튼을 복원한다.
    const revertedCase = makeCase('WHO-UMC 기준으로 Probable로 평가하였다.', {
      who: 'Possible (가능함)',
      kor: '미평가',
      naranjo: '미평가',
    });
    rerender(
      <VerificationSummaryCard
        curCase={revertedCase}
        onApplyCausalityFix={onFix}
        summary={{
          caseId: revertedCase.id,
          source: 'single',
          violations: [],
          questions: [],
          repullHits: [],
          blockedRowKeys: [],
          causalityConflicts: [{
            pairKey: 'case',
            term: '',
            drug: '',
            field: 'who',
            found: 'Probable',
            expected: 'Possible (가능함)',
            sentence: 'WHO-UMC 기준으로 Probable로 평가하였다.',
            reason: 'WHO 불일치',
            applied: true,
            autoFixable: true,
          }],
        }}
      />,
    );
    expect(screen.getByText('검토의견 등급 표기 확인 1건')).toBeInTheDocument();
    expect(screen.queryByText(/\(적용됨\)/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '평가표 등급으로 검토의견 동기화' })).toBeInTheDocument();
  });
});
