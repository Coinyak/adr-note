import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
  Channel: class {
    constructor(readonly onmessage: (message: string) => void) {}
  },
}));

import type { LlmConfig, ProviderStatus } from '../types/adr';
import { usePhiGate } from '../workspace/usePhiGate';

const baseConfig: LlmConfig = {
  provider: 'ollamaLocal',
  model: 'local-model',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: true,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

const openAi: ProviderStatus = {
  id: 'openAiApi',
  label: 'OpenAI',
  category: 'api_key',
  available: true,
  detail: '연결됨',
  models: ['gpt-6.2-sol'],
};

const local: ProviderStatus = {
  id: 'ollamaLocal',
  label: 'Ollama Local',
  category: 'local',
  available: true,
  detail: '연결됨',
  models: ['local-model'],
};

const gemini: ProviderStatus = {
  id: 'geminiApi',
  label: 'Gemini',
  category: 'api_key',
  available: true,
  detail: '연결됨',
  models: ['gemini-2.5-flash'],
};

function sends(): Array<Record<string, any>> {
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === 'send_llm_chat_cmd')
    .map(([, args]) => args.request);
}

function externalSends(): Array<Record<string, any>> {
  return sends().filter((request) => request.config.provider !== 'ollamaLocal');
}

const okReply = {
  reply: '```adr-update\n{"opinion":"합성 의견"}\n```',
  providerUsed: 'OpenAiApi',
  phiMasked: true,
};

afterEach(() => {
  cleanup();
  mockInvoke.mockReset();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('actual PHI recipient gate integration', () => {
  test('shows the confirmation for an external fallback even when the configured provider is local', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [local, openAi];
      if (cmd === 'send_llm_chat_cmd') {
        if (args.request.config.provider === 'ollamaLocal') throw 'Ollama 오류 (503)';
        return okReply;
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: baseConfig,
      providerStatuses: [local, openAi],
    }));

    let request!: ReturnType<typeof result.current.callAiWithAdrJsonRetry>;
    act(() => {
      request = result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: ['합성환자'],
        injectStreamReviewBrief: true,
      });
    });

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(result.current.pendingPhiConfirm?.providerLabel).toContain('OpenAI');
    expect(externalSends()).toHaveLength(0);
    expect(sends()).toHaveLength(2);

    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await request;
    });

    await expect(request).resolves.toMatchObject({
      live: { ok: false, phiCancelled: true },
      parsed: null,
    });
    expect(externalSends()).toHaveLength(0);
  });

  test('sends the external fallback only after the actual recipient is approved', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [local, openAi];
      if (cmd === 'send_llm_chat_cmd') {
        if (args.request.config.provider === 'ollamaLocal') throw 'Ollama 오류 (503)';
        return okReply;
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: baseConfig,
      providerStatuses: [local, openAi],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(externalSends()).toHaveLength(0);

    await act(async () => {
      result.current.resolvePhiConfirmation({
        proceed: true,
        extraMaskTerms: ['합성추가'],
      });
      await request;
    });

    expect(externalSends()).toHaveLength(1);
    expect(externalSends()[0]?.extraMaskTerms).toEqual(['합성추가']);
    await expect(request).resolves.toMatchObject({ live: { ok: true } });
  });

  test('re-detects an external recipient when the previous auto list is empty', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [gemini];
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.config.provider).toBe('geminiApi');
        return { ...okReply, providerUsed: 'GeminiApi' };
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...baseConfig, provider: 'auto', model: '' },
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(result.current.pendingPhiConfirm?.providerLabel).toContain('Gemini');
    expect(sends()).toHaveLength(0);

    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await request;
    });
    expect(sends()).toHaveLength(0);
  });

  test('re-detects an external recipient when the previous auto list was local-first', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [gemini];
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.config.provider).toBe('geminiApi');
        return { ...okReply, providerUsed: 'GeminiApi' };
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...baseConfig, provider: 'auto', model: '' },
      providerStatuses: [local, gemini],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(sends()).toHaveLength(0);

    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await request;
    });
    expect(sends()).toHaveLength(0);
  });

  test('does not ask twice for the same recipient across a JSON format re-request', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'send_llm_chat_cmd') {
        const count = sends().length;
        return count === 1
          ? { reply: '형식이 아닌 합성 응답', providerUsed: 'OpenAiApi', phiMasked: true }
          : okReply;
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...baseConfig, provider: 'openAiApi', model: 'gpt-6.2-sol' },
      providerStatuses: [openAi],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
      await request;
    });

    expect(sends()).toHaveLength(2);
    expect(sends().every((value) => value.extraMaskTerms.includes('합성어'))).toBe(true);
    expect(result.current.pendingPhiConfirm).toBeNull();
    await expect(request).resolves.toMatchObject({ live: { ok: true }, parsed: { ok: true } });
  });

  test('does not ask twice when a pre-send approval used an empty model', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.config.provider).toBe('geminiApi');
        expect(args.request.config.model).toBe('');
        return { ...okReply, providerUsed: 'GeminiApi' };
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: {
        ...baseConfig,
        provider: 'geminiApi',
        model: '',
        visibleModels: { geminiApi: ['gemini-3-pro-preview'] },
      },
      providerStatuses: [gemini],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(sends()).toHaveLength(0);
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
      await request;
    });

    expect(sends()).toHaveLength(1);
    expect(sends()[0]?.extraMaskTerms).toEqual(['합성어']);
    expect(result.current.pendingPhiConfirm).toBeNull();
    await expect(request).resolves.toMatchObject({ live: { ok: true } });
  });

  test('asks again when a JSON format retry re-detects another initial model', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    let detectCount = 0;
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'detect_providers_cmd') {
        detectCount += 1;
        return [{ ...gemini, models: detectCount === 1 ? ['gemini-2.5-flash'] : ['gemini-3.1-pro-preview'] }];
      }
      if (cmd === 'send_llm_chat_cmd') {
        return sends().length === 1
          ? { reply: '형식이 아닌 합성 응답', providerUsed: 'GeminiApi', phiMasked: true }
          : okReply;
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...baseConfig, provider: 'auto', model: '' },
      providerStatuses: [{ ...gemini, models: [] }],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(result.current.pendingPhiConfirm?.providerLabel).toContain('기본 모델');
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: [] });
    });

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(result.current.pendingPhiConfirm?.providerLabel).toContain('gemini-3.1-pro-preview');
    expect(sends()).toHaveLength(1);

    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: [] });
      await request;
    });
    expect(sends()).toHaveLength(2);
    expect(sends()[1]?.config.model).toBe('gemini-3.1-pro-preview');
    await expect(request).resolves.toMatchObject({ live: { ok: true }, parsed: { ok: true } });
  });

  test('a cancelled JSON format retry keeps phiCancelled instead of returning the first reply', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    let detectCount = 0;
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'detect_providers_cmd') {
        detectCount += 1;
        return [{ ...gemini, models: detectCount === 1 ? ['gemini-2.5-flash'] : ['gemini-3.1-pro-preview'] }];
      }
      if (cmd === 'send_llm_chat_cmd') {
        return { reply: '형식이 아닌 합성 응답', providerUsed: 'GeminiApi', phiMasked: true };
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: { ...baseConfig, provider: 'auto', model: '' },
      providerStatuses: [{ ...gemini, models: [] }],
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

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: [] });
    });

    await waitFor(() => expect(result.current.pendingPhiConfirm).not.toBeNull());
    expect(sends()).toHaveLength(1);
    await act(async () => {
      result.current.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await request;
    });

    expect(sends()).toHaveLength(1);
    await expect(request).resolves.toMatchObject({ live: { ok: false, phiCancelled: true }, parsed: null });
  });

  test('forwards the case id to the backend so multi-pass PHI tokens stay consistent', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'send_llm_chat_cmd') return okReply;
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: baseConfig,
      providerStatuses: [local],
    }));

    await act(async () => {
      const sent = await result.current.sendChatRequest({
        actionLabel: '채팅 요청',
        caseId: 'case_token_session',
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: [],
        injectStreamReviewBrief: false,
      });
      expect(sent?.ok).toBe(true);
    });

    expect(sends()).toHaveLength(1);
    expect(sends()[0].caseId).toBe('case_token_session');
  });

  test('does not fall back after a local 401', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [local, openAi];
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.config.provider).toBe('ollamaLocal');
        throw 'Ollama 오류 (401)';
      }
      return undefined;
    });
    const { result } = renderHook(() => usePhiGate({
      llmConfig: baseConfig,
      providerStatuses: [local, openAi],
    }));

    await act(async () => {
      await result.current.callAiWithAdrJsonRetry({
        systemPrompt: '합성 시스템',
        userPrompt: '합성 요청',
        patientNames: [],
        injectStreamReviewBrief: true,
      });
    });

    expect(sends()).toHaveLength(1);
    expect(result.current.pendingPhiConfirm).toBeNull();
  });
});
