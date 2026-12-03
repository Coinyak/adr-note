import { act, renderHook, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import * as bridge from '../services/tauriBridge';
import { useCaseWorkspace } from '../workspace/useCaseWorkspace';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('failed autosave remains visible and retry writes latest edit', async () => {
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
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

test('failed restore remains in memory and retry persists it without false success', async () => {
  vi.spyOn(bridge, 'deleteCaseSafe').mockResolvedValue(undefined);
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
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
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockReturnValueOnce(first).mockResolvedValue(undefined);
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
  vi.spyOn(bridge, 'deleteCaseSafe').mockReturnValue(deletion);
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockResolvedValue(undefined);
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
  vi.spyOn(bridge, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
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
  vi.spyOn(bridge, 'saveCaseSafe').mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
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
  vi.spyOn(bridge, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined);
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
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockRejectedValueOnce(new Error('disk')).mockReturnValueOnce(retry).mockResolvedValue(undefined);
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
  const save = vi.spyOn(bridge, 'saveCaseSafe').mockReturnValueOnce(first).mockResolvedValue(undefined);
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
