import { act, renderHook, waitFor, cleanup } from '@testing-library/react';
import * as tauriSave from '../services/tauri/save';
import { afterEach, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';

import { useCaseWorkspace } from '../workspace/useCaseWorkspace';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('failed autosave remains visible and retry writes latest edit', async () => {
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '첫 편집' })));
  await waitFor(() => expect(result.current.saveFailures).toHaveLength(1));
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '최신 편집' })));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.saveFailures).toHaveLength(0));
  expect(JSON.parse(save.mock.calls[1][3]).detail).toBe('최신 편집');
});

test('autosaves every document changed in one React batch', async () => {
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'home', showToast: vi.fn() }));
  const items = Array.from({ length: 21 }, (_, index) => ({
    ...createBlankCase(),
    id: `합성_일괄_${index + 1}`,
    title: `합성 문서 ${index + 1}`,
  }));
  act(() => result.current.replaceCasesLocal(items));
  act(() => {
    for (const item of items) {
      result.current.updateCaseById(item.id, (c) => ({ ...c, detail: `${item.title} 편집` }));
    }
  });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(21));
  const savedIds = new Set(save.mock.calls.map((call) => call[0]));
  expect(savedIds).toEqual(new Set(items.map((item) => item.id)));
  for (const call of save.mock.calls) {
    expect(JSON.parse(call[3]).detail).toBe(
      `${items.find((item) => item.id === call[0])!.title} 편집`,
    );
  }
});

test('failed restore remains in memory and retry persists it without false success', async () => {
  vi.spyOn(tauriSave, 'deleteCaseSafe').mockResolvedValue(undefined);
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
  const toast = vi.fn();
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'home', showToast: toast }));
  const item = { ...createBlankCase(), title: '합성 복구' };
  act(() => result.current.replaceCasesLocal([item]));
  await act(async () => result.current.handleDeleteDoc(item.id));
  await act(async () => result.current.handleUndoDelete());
  expect(result.current.cases).toContainEqual(item);
  expect(result.current.saveFailures).toHaveLength(1);
  expect(toast).not.toHaveBeenCalledWith('삭제된 문서를 복원했습니다.');
  await act(async () => result.current.retryFailedSaves());
  expect(result.current.saveFailures).toHaveLength(0);
  expect(JSON.parse(save.mock.calls[1][3]).title).toBe('합성 복구');
});

test('a late failed write cannot hide a later successful write', async () => {
  let rejectFirst!: (error: Error) => void;
  const first = new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValueOnce(first).mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '첫 편집' })));
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '최신 편집' })));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await act(async () => rejectFirst(new Error('disk')));
  expect(result.current.saveFailures).toHaveLength(0);
  expect(JSON.parse(save.mock.calls[1][3]).detail).toBe('최신 편집');
});

test('edits during deletion do not save after the document is deleted', async () => {
  let finishDelete!: () => void;
  const deletion = new Promise<void>((resolve) => { finishDelete = resolve; });
  vi.spyOn(tauriSave, 'deleteCaseSafe').mockReturnValue(deletion);
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => { void result.current.handleDeleteDoc(item.id); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '삭제 중 편집' })));
  await act(async () => finishDelete());
  expect(save).not.toHaveBeenCalled();
  expect(result.current.cases).toHaveLength(0);
  await act(async () => result.current.handleUndoDelete());
  expect(JSON.parse(save.mock.calls[0][3]).detail).toBe('삭제 중 편집');
});

test('Ctrl+S reports failure and a later retry clears it', async () => {
  vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
  const toast = vi.fn();
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: toast }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  expect(result.current.saveFailures).toHaveLength(1);
  expect(toast).not.toHaveBeenCalledWith('저장했습니다.');
  const close = new Event('beforeunload', { cancelable: true });
  expect(window.dispatchEvent(close)).toBe(false);
  await act(async () => result.current.retryFailedSaves());
  expect(result.current.saveFailures).toHaveLength(0);
});

test('manual save does not claim latest changes were saved when editing during write', async () => {
  let finish!: () => void;
  vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  const toast = vi.fn();
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: toast }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => { void result.current.saveCurrentCase(); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '저장 중 편집' })));
  await act(async () => finish());
  expect(toast).not.toHaveBeenCalledWith('저장했습니다.');
  expect(toast).toHaveBeenCalledWith('저장 중 변경된 내용이 있습니다. 최신 내용을 확인해 주세요.');
});

test('shows a persistent failure and retry action in the app', async () => {
  const { App } = await import('../App');
  const { render, screen, fireEvent } = await import('@testing-library/react');
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
  await act(async () => { render(<App />); });
  fireEvent.click(screen.getByTestId('home-new-doc'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  expect(screen.getByRole('alert')).toHaveTextContent('저장하지 못했습니다');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 저장' })); });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('retry cannot clear a failure when local rewrite changes the saved snapshot', async () => {
  let finishRetry!: () => void;
  const retry = new Promise<void>((resolve) => { finishRetry = resolve; });
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockReturnValueOnce(retry).mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  await act(async () => result.current.saveCurrentCase());
  expect(result.current.saveFailures).toHaveLength(1);
  act(() => { void result.current.retryFailedSaves(); });
  act(() => result.current.rewriteCasesLocal((c) => ({ ...c, detail: '재작성된 내용' })));
  await act(async () => finishRetry());
  expect(result.current.saveFailures).toHaveLength(1);
  await act(async () => result.current.retryFailedSaves());
  expect(JSON.parse(save.mock.calls[2][3]).detail).toBe('재작성된 내용');
  expect(result.current.saveFailures).toHaveLength(0);
});

test('update flush saves a local rewrite that occurs during the first write', async () => {
  let finish!: () => void;
  const first = new Promise<void>((resolve) => { finish = resolve; });
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValueOnce(first).mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  let flushing!: Promise<void>;
  act(() => { flushing = result.current.flushPendingSaves(); });
  act(() => result.current.rewriteCasesLocal((c) => ({ ...c, detail: '최신 재작성' })));
  await act(async () => { finish(); await flushing; });
  expect(save).toHaveBeenCalledTimes(2);
  expect(JSON.parse(save.mock.calls[1][3]).detail).toBe('최신 재작성');
});

const nativeClose = vi.hoisted(() => ({ handler: undefined as undefined | ((event: { preventDefault: () => void }) => Promise<void>), destroy: vi.fn() }));
vi.mock('../services/tauri/save', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/tauri/save')>(),
}));
vi.mock('../services/tauri/settings', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/tauri/settings')>(),
  listenNativeCloseSafe: async (handler: typeof nativeClose.handler) => { nativeClose.handler = handler; return () => { nativeClose.handler = undefined; }; },
  destroyNativeWindowSafe: nativeClose.destroy,
}));

test('native close waits for a failed in-flight write and offers an explicit discard', async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValue(new Promise<void>((_resolve, fail) => { reject = fail; }));
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => { void result.current.saveCurrentCase(); });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const preventDefault = vi.fn();
  let closing!: Promise<void>;
  act(() => { closing = nativeClose.handler!({ preventDefault }); });
  expect(nativeClose.destroy).not.toHaveBeenCalled();
  await act(async () => { reject(new Error('disk')); await closing; });
  expect(preventDefault).toHaveBeenCalled();
  expect(result.current.saveFailures).toHaveLength(1);
  expect(result.current.closeBlocked).toBe(true);
  expect(nativeClose.destroy).not.toHaveBeenCalled();
});

test('native close waits for an in-flight successful write and closes normally', async () => {
  let resolve!: () => void;
  vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValue(new Promise<void>((done) => { resolve = done; }));
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => { void result.current.saveCurrentCase(); });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  let closing!: Promise<void>;
  act(() => { closing = nativeClose.handler!(event); });
  expect(nativeClose.destroy).not.toHaveBeenCalled();
  await act(async () => { resolve(); await closing; });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(result.current.closeBlocked).toBe(false);
});

test('blocked native close offers retry and requires explicit confirmation to discard', async () => {
  const { App } = await import('../App');
  const { render, screen, fireEvent } = await import('@testing-library/react');
  nativeClose.destroy.mockClear();
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValue(new Error('disk'));
  await act(async () => { render(<App />); });
  fireEvent.click(screen.getByTestId('home-new-doc'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  await act(async () => { await nativeClose.handler!(event); });
  expect(event.preventDefault).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '다시 저장' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 종료' }));
  expect(nativeClose.destroy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(screen.queryByRole('button', { name: '변경 사항 버리고 종료' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 종료' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '변경 사항 버리고 종료' })); });
  expect(nativeClose.destroy).toHaveBeenCalledTimes(1);
});

test('native close preserves the existing autosave-off policy', async () => {
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '수동 저장 전 편집' })));
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  await act(async () => { await nativeClose.handler!(event); });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test('a new close failure requires fresh discard confirmation after recovery', async () => {
  const { App } = await import('../App');
  const { render, screen, fireEvent } = await import('@testing-library/react');
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  vi.spyOn(tauriSave, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValueOnce(undefined).mockRejectedValue(new Error('disk'));
  await act(async () => { render(<App />); });
  fireEvent.click(screen.getByTestId('home-new-doc'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  await act(async () => { await nativeClose.handler!({ preventDefault: vi.fn() }); });
  fireEvent.click(screen.getByRole('button', { name: '저장하지 않고 종료' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 저장' })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  await act(async () => { await nativeClose.handler!({ preventDefault: vi.fn() }); });
  expect(screen.getByRole('button', { name: '저장하지 않고 종료' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '변경 사항 버리고 종료' })).not.toBeInTheDocument();
});

test('native close saves an early edit and repeated later edits batched together', async () => {
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const first = { ...createBlankCase(), id: '합성_A', title: '합성 문서 A' };
  const second = { ...createBlankCase(), id: '합성_B', title: '합성 문서 B' };
  act(() => {
    result.current.replaceCasesLocal([first, second]);
    result.current.setCurCaseId(first.id);
  });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  let closing!: Promise<void>;
  act(() => {
    result.current.updateCaseById(first.id, (c) => ({ ...c, detail: 'A 최신 편집' }));
    for (let index = 0; index < 20; index += 1) {
      result.current.updateCaseById(second.id, (c) => ({ ...c, detail: `B 최신 편집 ${index + 1}` }));
    }
    closing = nativeClose.handler!(event);
  });
  await act(async () => { await closing; });
  expect(event.preventDefault).not.toHaveBeenCalled();
  const latestById = new Map(save.mock.calls.map((call) => [call[0], JSON.parse(call[3])]));
  expect(latestById.get(first.id)?.detail).toBe('A 최신 편집');
  expect(latestById.get(second.id)?.detail).toBe('B 최신 편집 20');
});

test('native close waits for a queued edit to commit before deciding', async () => {
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), id: '합성_커밋전', title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  let closing!: Promise<void>;
  let closed = false;
  await act(async () => {
    result.current.updateCurCase((c) => ({ ...c, detail: '커밋 전 편집' }));
    closing = nativeClose.handler!(event).then(() => { closed = true; });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(closed).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
  await act(async () => { await closing; });
  expect(save).toHaveBeenCalled();
  expect(JSON.parse(save.mock.calls[save.mock.calls.length - 1][3]).detail).toBe('커밋 전 편집');
  expect(event.preventDefault).not.toHaveBeenCalled();
});

test('native close attempts an autosave queued before the next render', async () => {
  let finish!: () => void;
  const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: vi.fn() }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  await waitFor(() => expect(nativeClose.handler).toBeDefined());
  const event = { preventDefault: vi.fn() };
  let closing!: Promise<void>;
  let closed = false;
  act(() => {
    result.current.updateCurCase((c) => ({ ...c, detail: '닫기 직전 편집' }));
    closing = nativeClose.handler!(event).then(() => { closed = true; });
  });
  await act(async () => { await Promise.resolve(); });
  expect(closed).toBe(false);
  expect(save).toHaveBeenCalled();
  expect(JSON.parse(save.mock.calls[save.mock.calls.length - 1][3]).detail).toBe('닫기 직전 편집');
  await act(async () => { finish(); await closing; });
  expect(event.preventDefault).not.toHaveBeenCalled();
});

test('manual save during a pending autosave writes once and reports saved', async () => {
  let finish!: () => void;
  const save = vi.spyOn(tauriSave, 'saveCaseSafe')
    .mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }))
    .mockResolvedValue(undefined);
  const toast = vi.fn();
  const { result, rerender } = renderHook(
    ({ autosaveOn }: { autosaveOn: boolean }) => useCaseWorkspace({ autosaveOn, view: 'editor', showToast: toast }),
    { initialProps: { autosaveOn: false } },
  );
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '저장 직전 편집' })));
  let manual!: Promise<void>;
  act(() => { manual = result.current.saveCurrentCase(); });
  act(() => { rerender({ autosaveOn: true }); });
  await act(async () => { finish(); await manual; });
  expect(save).toHaveBeenCalledTimes(1);
  expect(JSON.parse(save.mock.calls[0][3]).detail).toBe('저장 직전 편집');
  expect(toast).toHaveBeenCalledWith('저장했습니다.');
});

test('manual save reports changed content when autosave starts a newer write', async () => {
  let finish!: () => void;
  vi.spyOn(tauriSave, 'saveCaseSafe')
    .mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }))
    .mockResolvedValue(undefined);
  const toast = vi.fn();
  const { result } = renderHook(() => useCaseWorkspace({ autosaveOn: true, view: 'editor', showToast: toast }));
  const item = { ...createBlankCase(), title: '합성 문서' };
  act(() => { result.current.replaceCasesLocal([item]); result.current.setCurCaseId(item.id); });
  let manual!: Promise<void>;
  act(() => { manual = result.current.saveCurrentCase(); });
  act(() => result.current.updateCurCase((c) => ({ ...c, detail: '저장 중 편집' })));
  await act(async () => { finish(); await manual; });
  expect(toast).toHaveBeenCalledWith('저장 중 변경된 내용이 있습니다. 최신 내용을 확인해 주세요.');
});
