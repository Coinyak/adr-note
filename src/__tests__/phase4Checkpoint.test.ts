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
