import { describe, expect, test } from 'vitest';
import { cancelWorkForScope, isWorkForScope } from '../workspace/ai/workCancellation';
import { resolveChatIntent } from '../workspace/ai/chatIntent';

function work(scope: { threadId: string; caseId?: string } | { caseId: string }) {
  const controller = new AbortController();
  return { ...scope, controller };
}

describe('AI work scope isolation', () => {
  test('cancels only the active thread or case and keeps other work', () => {
    const sameThread = work({ threadId: 'thread_a', caseId: 'case_1' });
    const sameCase = work({ caseId: 'case_1' });
    const other = work({ threadId: 'thread_b', caseId: 'case_2' });
    const remaining = cancelWorkForScope([sameThread, sameCase, other], 'thread_a', 'case_1');

    expect(sameThread.controller.signal.aborted).toBe(true);
    expect(sameCase.controller.signal.aborted).toBe(true);
    expect(other.controller.signal.aborted).toBe(false);
    expect(remaining).toEqual([other]);
    expect(isWorkForScope(sameThread, 'thread_a', 'case_1')).toBe(true);
    expect(isWorkForScope(other, 'thread_a', 'case_1')).toBe(false);
  });

  test('classifies a long EMR paste in an empty write report as a write request', () => {
    const intent = resolveChatIntent({
      text: '주호소: 발열\n현병력: 3일 전부터 발진\n처방: 합성약 A 1정\n경과: 발진이 일부 호전됨. '.repeat(12),
      chatScope: 'write',
      detail: '',
    });
    expect(intent.forceLongPasteWrite).toBe(true);
    expect(intent.readOnlyRequest).toBe(false);
    expect(intent.effectiveScope).toBe('write');
  });

  test('keeps ask scope read-only even for a long paste', () => {
    const intent = resolveChatIntent({
      text: '주호소: 발열\n현병력: 3일 전부터 발진\n처방: 합성약 A 1정',
      chatScope: 'ask',
      detail: '',
    });
    expect(intent.isAskScope).toBe(true);
    expect(intent.readOnlyRequest).toBe(true);
    expect(intent.forceLongPasteWrite).toBe(false);
  });
});
