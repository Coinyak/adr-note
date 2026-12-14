import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { useCaseWorkspace } from '../workspace/useCaseWorkspace';

vi.mock('../services/tauri/save', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/tauri/save')>(),
  saveCaseSafe: vi.fn(async () => {}),
  deleteCaseSafe: vi.fn(async () => {}),
}));

vi.mock('../services/tauri/settings', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/tauri/settings')>(),
  listenNativeCloseSafe: vi.fn(async () => () => {}),
  destroyNativeWindowSafe: vi.fn(async () => {}),
}));

test('large AI change can create and restore a persisted checkpoint', () => {
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 체크포인트', detail: '정리 전 본문' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => {
    result.current.updateCurCase((prev) => ({
      ...prev,
      detail: '정리 후 본문',
      checkpoints: [{ id: 'checkpoint_1', caseId: item.id, createdAt: '2026-12-14T00:00:00Z', label: 'AI 본문 정리 전', reason: 'ai_detail_apply', snapshot: item }],
    }));
  });
  expect(result.current.curCase.checkpoints?.[0]?.snapshot.detail).toBe('정리 전 본문');
  act(() => result.current.restoreCheckpoint('checkpoint_1'));
  expect(result.current.curCase.detail).toBe('정리 전 본문');
  expect(result.current.curCase.checkpoints?.[0]?.restoredAt).toBeTruthy();
});

test('checkpoint creation keeps every pre-edit snapshot and the latest first', () => {
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 한도', detail: '원문' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  for (let index = 0; index < 40; index += 1) {
    act(() => { result.current.createCheckpoint(item.id, 'manual', `수동 ${index + 1}`); });
  }
  const checkpoints = result.current.curCase.checkpoints ?? [];
  expect(checkpoints).toHaveLength(40);
  expect(checkpoints[0]?.label).toBe('수동 40');
});

test('checkpoint snapshots exclude earlier checkpoints and stored size grows linearly', () => {
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 선형', detail: '같은 크기의 합성 본문입니다.' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  const sizes = new Map<number, number>();
  for (let index = 0; index < 40; index += 1) {
    act(() => { result.current.createCheckpoint(item.id, 'manual', `선형 ${index + 1}`); });
    const count = index + 1;
    if ([4, 8, 12, 40].includes(count)) {
      sizes.set(count, JSON.stringify(result.current.curCase).length);
    }
  }
  const checkpoints = result.current.curCase.checkpoints ?? [];
  expect(checkpoints).toHaveLength(40);
  expect(checkpoints.every((checkpoint) => !('checkpoints' in checkpoint.snapshot))).toBe(true);
  const size4 = sizes.get(4) ?? 0;
  const size8 = sizes.get(8) ?? 0;
  const size12 = sizes.get(12) ?? 0;
  const size40 = sizes.get(40) ?? 0;
  // Four times the checkpoints must not mean exponential duplication.
  expect(size8).toBeLessThan(size4 * 3);
  expect(size12).toBeLessThan(size4 * 4);
  expect(size40).toBeLessThan(size12 * 4.5);
});

test('restoring an earlier checkpoint preserves later evaluation history', () => {
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 재평가 보존', detail: '복원 전 본문' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  let checkpointId = '';
  act(() => { checkpointId = result.current.createCheckpoint(item.id, 'manual', 'E1 이전') ?? ''; });
  const history = [{
    id: 'eval_e1', evaluatedAt: '2026-12-14T00:00:00Z',
    model: { provider: 'rules', model: 'local' },
    ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
    pairs: [], severity: '미평가', opinion: 'E1',
  }, {
    id: 'eval_e2', evaluatedAt: '2026-12-14T01:00:00Z',
    model: { provider: 'rules', model: 'local' },
    ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
    pairs: [], severity: '미평가', opinion: 'E2',
  }];
  act(() => {
    result.current.updateCurCase((prev) => ({ ...prev, detail: 'E2 이후 본문', evaluationHistory: history }));
  });
  act(() => { expect(result.current.restoreCheckpoint(checkpointId)).toBe(true); });
  expect(result.current.curCase.detail).toBe('복원 전 본문');
  expect(result.current.curCase.evaluationHistory?.map((entry) => entry.id)).toEqual(['eval_e1', 'eval_e2']);
  const checkpoint = result.current.curCase.checkpoints?.find((entry) => entry.id === checkpointId);
  expect(checkpoint?.snapshot.evaluationHistory).toBeUndefined();
});

test('forty checkpoints survive JSON reopen and restore with undo/redo', () => {
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 재열기', detail: '복원 전 본문' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  let checkpointId = '';
  act(() => { checkpointId = result.current.createCheckpoint(item.id, 'manual', '수동 복원 지점') ?? ''; });
  for (let index = 0; index < 39; index += 1) {
    act(() => { result.current.createCheckpoint(item.id, 'manual', `추가 ${index + 1}`); });
  }
  act(() => {
    result.current.updateCurCase((prev) => ({ ...prev, detail: '복원 후 본문' }));
  });

  const reopened = JSON.parse(JSON.stringify(result.current.curCase)) as typeof item;
  act(() => { result.current.replaceCasesLocal([reopened]); result.current.setCurCaseId(item.id); });
  expect(result.current.curCase.checkpoints).toHaveLength(40);
  act(() => { expect(result.current.restoreCheckpoint(checkpointId)).toBe(true); });
  expect(result.current.curCase.detail).toBe('복원 전 본문');
  act(() => { result.current.onUndo(); });
  expect(result.current.curCase.detail).toBe('복원 후 본문');
  act(() => { result.current.onRedo(); });
  expect(result.current.curCase.detail).toBe('복원 전 본문');
});
