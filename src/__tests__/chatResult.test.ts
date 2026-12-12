import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { finalizeChatReport, shouldRetryEmptyDetail } from '../workspace/ai/chatResult';

describe('chat result application', () => {
  test('retries only a write request whose response has no detail', () => {
    expect(shouldRetryEmptyDetail({
      scope: 'write',
      forceLongPasteWrite: false,
      prompt: '보고서를 작성해줘',
      text: '보고서를 작성해줘',
      detail: '',
    })).toBe(true);
    expect(shouldRetryEmptyDetail({
      scope: 'review',
      forceLongPasteWrite: false,
      prompt: '보고서를 작성해줘',
      text: '보고서를 작성해줘',
      detail: '',
    })).toBe(false);
    expect(shouldRetryEmptyDetail({
      scope: 'write',
      forceLongPasteWrite: false,
      prompt: '안녕',
      text: '안녕',
      detail: '이미 반영된 본문',
    })).toBe(false);
  });

  test('recomputes causality and timeline for review but not for a write draft', async () => {
    const source = createBlankCase();
    const applyCausality = vi.fn(async (target: typeof source) => ({
      ...target,
      evalSummary: { ...target.evalSummary, who: '합성 판정' },
    }));

    const reviewed = await finalizeChatReport({
      working: source,
      scope: 'review',
      policy: 'clinical',
      signal: new AbortController().signal,
      applyCausality,
      hasCausalityPairs: false,
    });
    expect(applyCausality).toHaveBeenCalledWith(source, 'clinical', undefined, { recomputePairs: true });
    expect(reviewed.aborted).toBe(false);
    expect(reviewed.working.evalSummary.who).toBe('합성 판정');
    expect(reviewed.working.timeline).toEqual(expect.any(Array));

    applyCausality.mockClear();
    const written = await finalizeChatReport({
      working: source,
      scope: 'write',
      policy: 'clinical',
      signal: new AbortController().signal,
      applyCausality,
      hasCausalityPairs: true,
    });
    expect(applyCausality).not.toHaveBeenCalled();
    expect(written.working).toBe(source);
  });

  test('reports an abort after applying an in-flight result', async () => {
    const source = createBlankCase();
    const controller = new AbortController();
    const result = await finalizeChatReport({
      working: source,
      scope: 'review',
      policy: 'clinical',
      signal: controller.signal,
      applyCausality: async () => {
        controller.abort();
        return source;
      },
      hasCausalityPairs: true,
    });
    expect(result.aborted).toBe(true);
  });
});
