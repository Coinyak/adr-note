import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { LlmConfig } from '../types/adr';
import { usePhiGate } from '../workspace/usePhiGate';

const cloudLlmConfig: LlmConfig = {
  provider: 'openAiApi',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: true,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

const okReply = {
  ok: true as const,
  data: { reply: '```adr-update\n{"opinion":"합성 의견"}\n```', providerUsed: 'openai', phiMasked: true },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('usePhiGate', () => {
  test('blocks the AI send when the user rejects the confirmation', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.callAiWithAdrJsonRetry>;
    act(() => {
      request = result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: ['합성환자'],
        injectStreamReviewBrief: true,
      });
    });
    expect(result.current.pendingPhiConfirm).not.toBeNull();

    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await request;
    });

    await waitFor(() => expect(result.current.pendingPhiConfirm).toBeNull());
    expect(send).not.toHaveBeenCalled();
    await expect(request).resolves.toEqual({
      live: { ok: false, offlinePreview: false, phiCancelled: true, error: '사용자가 외부 전송을 취소했습니다.' },
      parsed: null,
    });
  });

  test('sendChatRequest returns null when the user rejects the plain-chat confirmation', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.sendChatRequest>;
    act(() => {
      request = result.current.sendChatRequest({
        actionLabel: '채팅 요청',
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: ['합성환자'],
        injectStreamReviewBrief: false,
      });
    });
    expect(result.current.pendingPhiConfirm).not.toBeNull();
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await expect(request).resolves.toBeNull();
    });
    expect(send).not.toHaveBeenCalled();
  });

  test('sendChatRequest forwards the approved mask terms once', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 답변', providerUsed: 'openai', phiMasked: true },
    });
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.sendChatRequest>;
    act(() => {
      request = result.current.sendChatRequest({
        actionLabel: '채팅 요청',
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: [],
        reasoningEffort: 'low',
        injectStreamReviewBrief: false,
      });
    });
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
      await request;
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ reasoningEffort: 'low' }),
      extraMaskTerms: ['합성어'],
    }));
  });

  test('forwards extra mask terms when the modal approves the send', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue(okReply);
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.callAiWithAdrJsonRetry>;
    act(() => {
      request = result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: ['합성환자'],
        injectStreamReviewBrief: true,
      });
    });
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
      await request;
    });

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ extraMaskTerms: ['합성어'] }));
    await expect(request).resolves.toMatchObject({ live: { ok: true } });
  });

  test('resolves the previous confirmation as blocked when a second request arrives', async () => {
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let first!: ReturnType<typeof result.current.requestPhiConfirmationIfNeeded>;
    let second!: ReturnType<typeof result.current.requestPhiConfirmationIfNeeded>;
    act(() => {
      first = result.current.requestPhiConfirmationIfNeeded({
        actionLabel: '첫 요청',
        previewText: '첫 미리보기',
        patientNames: [],
      });
    });
    act(() => {
      second = result.current.requestPhiConfirmationIfNeeded({
        actionLabel: '둘째 요청',
        previewText: '둘째 미리보기',
        patientNames: [],
      });
    });

    expect(result.current.pendingPhiConfirm?.actionLabel).toBe('둘째 요청');
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['둘째'] });
    });

    await expect(first).resolves.toEqual({ proceed: false, extraMaskTerms: [] });
    await expect(second).resolves.toEqual({ proceed: true, extraMaskTerms: ['둘째'] });
  });

  test('propagates an abort to a pending confirmation', async () => {
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));
    const controller = new AbortController();

    let request!: ReturnType<typeof result.current.requestPhiConfirmationIfNeeded>;
    act(() => {
      request = result.current.requestPhiConfirmationIfNeeded({
        actionLabel: '중단 요청',
        previewText: '중단 미리보기',
        patientNames: [],
        signal: controller.signal,
      });
    });
    expect(result.current.pendingPhiConfirm).not.toBeNull();

    act(() => controller.abort());
    await expect(request).resolves.toEqual({ proceed: false, extraMaskTerms: [] });
    await waitFor(() => expect(result.current.pendingPhiConfirm).toBeNull());
  });

  test('rejects an already-aborted request without opening the modal', async () => {
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));
    const controller = new AbortController();
    controller.abort();

    await expect(result.current.requestPhiConfirmationIfNeeded({
      actionLabel: '중단 요청',
      previewText: '중단 미리보기',
      patientNames: [],
      signal: controller.signal,
    })).resolves.toEqual({ proceed: false, extraMaskTerms: [] });
    expect(result.current.pendingPhiConfirm).toBeNull();
  });

  test('resolves a pending confirmation as blocked when the hook unmounts', async () => {
    const { result, unmount } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.requestPhiConfirmationIfNeeded>;
    act(() => {
      request = result.current.requestPhiConfirmationIfNeeded({
        actionLabel: '언마운트 요청',
        previewText: '언마운트 미리보기',
        patientNames: [],
      });
    });
    expect(result.current.pendingPhiConfirm).not.toBeNull();

    act(() => unmount());

    await expect(request).resolves.toEqual({ proceed: false, extraMaskTerms: [] });
  });

  test('skips the modal when the provider does not require cloud confirmation', async () => {
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...cloudLlmConfig, provider: 'ollamaLocal' },
      providerStatuses: [],
    }));

    await expect(result.current.requestPhiConfirmationIfNeeded({
      actionLabel: '로컬 요청',
      previewText: '로컬 미리보기',
      patientNames: [],
    })).resolves.toEqual({ proceed: true, extraMaskTerms: [] });
    expect(result.current.pendingPhiConfirm).toBeNull();
  });

  test('preserves confirmed images and allowCloudImages across ADR JSON format retries', async () => {
    const confirmedImg = 'data:image/png;base64,redactedSynthetic';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true,
        data: { reply: 'not valid adr-update json', providerUsed: 'antigravity', phiMasked: true },
      })
      .mockResolvedValueOnce(okReply);
    const { result } = renderHook(() => usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] }));

    let request!: ReturnType<typeof result.current.callAiWithAdrJsonRetry>;
    act(() => {
      request = result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: [],
        imagesBase64: ['data:image/png;base64,originalSynthetic'],
        injectStreamReviewBrief: true,
      });
    });

    await act(async () => {
      result.current.resolvePhiConfirmation({
        proceed: true,
        extraMaskTerms: [],
        imagesBase64: [confirmedImg],
        allowCloudImages: true,
      });
      await request;
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1, expect.objectContaining({
      imagesBase64: ['data:image/png;base64,redactedSynthetic'],
      allowCloudImages: true,
    }));
    expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({
      imagesBase64: ['data:image/png;base64,redactedSynthetic'],
      allowCloudImages: true,
    }));
    expect(send).toHaveBeenNthCalledWith(1, expect.objectContaining({
      injectStreamReviewBrief: true,
    }));
    expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({
      injectStreamReviewBrief: true,
    }));
  });

  test('reuses the approved provider and re-confirms a different fallback recipient', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue(okReply);
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...cloudLlmConfig, model: 'gpt-6.2-sol' },
      providerStatuses: [],
    }));

    let request!: ReturnType<typeof result.current.callAiWithAdrJsonRetry>;
    act(() => {
      request = result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: [],
        injectStreamReviewBrief: true,
      });
    });
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
      await request;
    });

    const gate = send.mock.calls[0][0].authorizeAttempt;
    expect(gate).toBeTypeOf('function');
    const attempt = {
      provider: 'openAiApi' as const,
      model: 'gpt-6.2-sol',
      external: true,
      reason: 'retry' as const,
      systemPrompt: '합성 시스템',
      userPrompt: '합성 요청',
      imagesBase64: [],
      reasoningEffort: 'medium',
    };

    await act(async () => {
      await expect(gate!(attempt)).resolves.toMatchObject({ proceed: true, extraMaskTerms: ['합성어'] });
    });
    expect(result.current.pendingPhiConfirm).toBeNull();

    let fallback!: ReturnType<NonNullable<typeof gate>>;
    act(() => {
      fallback = gate!({ ...attempt, provider: 'geminiApi', model: 'gemini-2.5-flash', reason: 'fallback' });
    });
    expect(result.current.pendingPhiConfirm?.providerLabel).toContain('Google Gemini');
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await expect(fallback).resolves.toEqual({ proceed: false });
    });
  });

  test('forwards an explicit disabled review-brief intent', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue(okReply);
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...cloudLlmConfig, provider: 'ollamaLocal', maskPhiForCloud: false },
      providerStatuses: [],
    }));

    await act(async () => {
      await result.current.callAiWithAdrJsonRetry({
        systemPrompt: '표현만 다듬는다.\n```adr-update\n{}\n```',
        userPrompt: '합성 요청',
        patientNames: [],
        injectStreamReviewBrief: false,
      });
    });

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ injectStreamReviewBrief: false }));
  });
});
