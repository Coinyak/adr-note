import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { SelectionQuote } from '../workspace/useSelectionQuote';
import { useSelectionQuote } from '../workspace/useSelectionQuote';

test('pending selection stays in its original thread and is absent from another conversation', () => {
  const curCase = { ...createBlankCase(), id: 'case_shared_selection' };
  const args = {
    curCase,
    curStep: 2 as const,
    activeThreadId: 'thread_first',
    curCaseIdRef: { current: curCase.id },
    lastAppliedChange: null,
  };
  const { result, rerender } = renderHook(
    (activeThreadId: string) => useSelectionQuote({ ...args, activeThreadId }),
    { initialProps: 'thread_first' },
  );
  const quote: SelectionQuote = {
    caseId: curCase.id,
    threadId: 'thread_first',
    text: '합성 선택 문장',
    source: 'detail',
    left: 1,
    top: 1,
    noteAnchor: null,
    capturedAt: '2026-12-14T00:00:00Z',
  } as SelectionQuote;
  act(() => result.current.rememberSelection(quote));
  expect(result.current.structuredChatContextRef.current.selection?.threadId).toBe('thread_first');
  rerender('thread_second');
  expect(result.current.structuredChatContextRef.current.selection).toBeUndefined();
  rerender('thread_first');
  expect(result.current.structuredChatContextRef.current.selection?.text).toBe('합성 선택 문장');
});
