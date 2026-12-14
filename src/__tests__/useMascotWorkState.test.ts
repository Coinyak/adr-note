import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { LlmConfig } from '../types/adr';
import { useMascotWorkState } from '../workspace/ai/useMascotWorkState';

const llmConfig: LlmConfig = {
  provider: 'auto',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

function setup(activeThreadId = 'thread_synthetic') {
  return renderHook(() => useMascotWorkState({
    chatScope: 'write',
    llmConfig,
    providerStatuses: [],
    activeThreadIdRef: { current: activeThreadId },
  }));
}

test('a completed work with no progress lines still records its id, scope, time, and status', () => {
  const { result } = setup();
  const controller = new AbortController();
  let stop!: (status?: 'success' | 'cancelled' | 'failed') => void;
  act(() => {
    stop = result.current.startMascotWork({ caseId: 'case_synthetic', activity: 'review', controller });
  });
  act(() => { stop(); });

  const record = result.current.completedMascotLines['thread:thread_synthetic'];
  expect(record).toMatchObject({
    activity: 'review',
    lines: [],
    status: 'success',
    threadId: 'thread_synthetic',
    caseId: 'case_synthetic',
  });
  expect(record?.workId).toMatch(/^work_/);
  expect(record?.completedAt).toBeGreaterThanOrEqual(record?.startedAt ?? 0);
  expect(result.current.pendingMascotWork).toHaveLength(0);
});

test('cancelling a scoped work records the cancelled status and aborts it', () => {
  const { result } = setup();
  const controller = new AbortController();
  act(() => {
    result.current.startMascotWork({ caseId: 'case_synthetic', activity: 'answer', controller });
  });

  let cancelled = false;
  act(() => {
    cancelled = result.current.cancelScopedWork('thread_synthetic', 'case_synthetic');
  });

  expect(cancelled).toBe(true);
  expect(controller.signal.aborted).toBe(true);
  expect(result.current.completedMascotLines['thread:thread_synthetic']).toMatchObject({
    activity: 'answer',
    status: 'cancelled',
    lines: [],
  });
});
