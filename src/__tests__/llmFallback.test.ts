import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { sendLlmChatSafe } from '../services/tauri/ai';
import type { LlmConfig } from '../types/adr';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
  Channel: class {
    constructor(readonly onmessage: (message: string) => void) {}
  },
}));

import { resolveAttemptBanner } from '../utils/stageEffort';

const config: LlmConfig = {
  provider: 'ollamaCloud', model: 'old-model', ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true,
};
const request = { config, systemPrompt: '합성 시스템', userPrompt: '합성 요청', patientNames: [], imagesBase64: [], injectStreamReviewBrief: false };
const openai = { id: 'openAiApi', label: 'OpenAI', category: 'api_key', available: true, models: ['gpt-6.2-sol'] };

describe('AI 자동 전환', () => {
  test('브리지 호출부가 검토 요지 삽입 의도를 명시한다', () => {
    expectTypeOf<Parameters<typeof sendLlmChatSafe>[0]['injectStreamReviewBrief']>().toEqualTypeOf<boolean>();
  });

  afterEach(() => { mockInvoke.mockReset(); delete (window as any).__TAURI_INTERNALS__; });

  test('구조화 식별값을 수동 추가 단어와 별도 필드로 Tauri 요청에 전달한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const structuredMaskTerms = [{ category: 'reg' as const, value: 'AB123456' }];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.extraMaskTerms).toEqual(['수동단어']);
        expect(args.request.structuredMaskTerms).toEqual(structuredMaskTerms);
        return { reply: '응답', providerUsed: 'OpenAiApi', phiMasked: true };
      }
      return undefined;
    });
    const result = await sendLlmChatSafe({
      ...request,
      extraMaskTerms: ['수동단어'],
      structuredMaskTerms,
    });
    expect(result.ok).toBe(true);
  });

  test('자동 선택 시 이전 제공자의 모델 대신 감지된 모델을 사용한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [{ id: 'ollamaLocal', available: true, models: ['local-model'] }];
      expect(args.request.config.model).toBe('local-model');
      return { reply: '응답', providerUsed: 'OllamaLocal', phiMasked: false };
    });
    expect((await sendLlmChatSafe({ ...request, config: { ...config, provider: 'auto', model: 'old-api-model' } })).ok).toBe(true);
  });

  test('429를 재시도한 뒤 연결된 다른 제공자로 같은 요청을 보낸다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [
        { id: 'ollamaCloud', label: 'Ollama', category: 'ollama', available: true, models: ['old-model', 'another-model'] },
        openai,
      ];
      expect(args.request.injectStreamReviewBrief).toBe(false);
      if (args.request.config.provider === 'ollamaCloud') throw 'Ollama 오류 (429): usage limit reached';
      expect(args.request.userPrompt).toBe('합성 요청');
      expect(args.request.config.maskPhiForCloud).toBe(true);
      return { reply: '응답', providerUsed: 'OpenAiApi', phiMasked: true };
    });
    const onProgress = vi.fn();
    const result = await sendLlmChatSafe({ ...request, onProgress });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toMatchObject({ providerUsed: 'OpenAiApi', modelUsed: 'gpt-6.2-sol' });
    expect(onProgress.mock.calls.flat()).toEqual([
      'AI 응답 대기 중 · Ollama Cloud · old-model',
      'AI 재시도 · Ollama Cloud · old-model',
      '연결된 AI와 모델 확인 중',
      'AI 재시도 · OpenAI · gpt-6.2-sol',
    ]);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'send_llm_chat_cmd')).toHaveLength(3);
  });

  test('설정 모델이 비어 있으면 표시 목록의 실제 모델을 배너와 승인 게이트에 전달한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const seen: Array<{ model: string; reasoningEffort: string }> = [];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'send_llm_chat_cmd') {
        expect(args.request.config.model).toBe('');
        return { reply: '응답', providerUsed: 'GeminiApi', phiMasked: true };
      }
      return undefined;
    });
    const result = await sendLlmChatSafe({
      ...request,
      config: {
        ...config,
        provider: 'geminiApi',
        model: '',
        visibleModels: { geminiApi: ['gemini-3-pro-preview'] },
        reasoningEffort: 'medium',
      },
      onAttempt: (attempt) => seen.push({
        model: attempt.model,
        reasoningEffort: attempt.reasoningEffort,
      }),
    });

    expect(result.ok).toBe(true);
    expect(seen).toEqual([{ model: 'gemini-3-pro-preview', reasoningEffort: 'medium' }]);
    expect(resolveAttemptBanner({
      provider: 'geminiApi',
      model: seen[0].model,
      reasoningEffort: seen[0].reasoningEffort,
    })).toEqual({ model: 'gemini-3-pro-preview', effort: 'high' });
  });

  test('Codex의 이전 기본 모델이 현재 목록에 없으면 검색된 모델을 사용한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [{ id: 'codexCli', available: true, models: ['gpt-6-astra'] }];
      expect(args.request.config.model).toBe('gpt-6-astra');
      return { reply: '응답', providerUsed: 'CodexCli', phiMasked: true };
    });
    const result = await sendLlmChatSafe({ ...request, config: { ...config, provider: 'codexCli', model: '', visibleModels: { codexCli: ['gpt-6.2-sol'] } } });
    expect(result.ok).toBe(true);
  });

  test('Antigravity CLI 기본 모델 선택 시 감지된 모델을 사용한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [{ id: 'antigravityCli', available: true, models: ['gemini-4-hydrogen-medium', 'gemini-4-neon-high'] }];
      expect(args.request.config.model).toBe('gemini-4-hydrogen-medium');
      return { reply: '응답', providerUsed: 'AntigravityCli', phiMasked: true };
    });
    const result = await sendLlmChatSafe({ ...request, config: { ...config, provider: 'antigravityCli', model: '' } });
    expect(result.ok).toBe(true);
  });

  test('중단하면 백엔드에 해당 작업 취소를 전달하고 재시도하지 않는다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const controller = new AbortController();
    let rejectRequest: (error: string) => void = () => {};
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'send_llm_chat_cmd') return new Promise((_, reject) => { rejectRequest = reject; });
      if (cmd === 'cancel_llm_work_cmd') rejectRequest('사용자가 작업을 중단했습니다.');
      return undefined;
    });
    const pending = sendLlmChatSafe({ ...request, signal: controller.signal });
    await vi.waitFor(() => expect(mockInvoke.mock.calls.some(([cmd]) => cmd === 'send_llm_chat_cmd')).toBe(true));
    controller.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    const sent = mockInvoke.mock.calls.find(([cmd]) => cmd === 'send_llm_chat_cmd')![1].workId;
    expect(mockInvoke.mock.calls.find(([cmd]) => cmd === 'cancel_llm_work_cmd')![1].id).toBe(sent);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'send_llm_chat_cmd')).toHaveLength(1);
    expect(mockInvoke.mock.calls.find(([cmd]) => cmd === 'finish_llm_work_cmd')![1].id).toBe(sent);
  });

  test('중단 후 늦게 성공한 응답은 취소로 반환하고 작업을 정리한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const controller = new AbortController();
    let finishResponse!: (value: { reply: string; providerUsed: string; phiMasked: boolean }) => void;
    mockInvoke.mockImplementation((cmd) => {
      if (cmd === 'send_llm_chat_cmd') return new Promise((resolve) => { finishResponse = resolve; });
      return Promise.resolve();
    });

    const pending = sendLlmChatSafe({ ...request, signal: controller.signal });
    await vi.waitFor(() => expect(mockInvoke.mock.calls.some(([cmd]) => cmd === 'send_llm_chat_cmd')).toBe(true));
    const sentId = mockInvoke.mock.calls.find(([cmd]) => cmd === 'send_llm_chat_cmd')![1].workId;
    controller.abort();
    await vi.waitFor(() => expect(mockInvoke.mock.calls.some(([cmd]) => cmd === 'cancel_llm_work_cmd')).toBe(true));
    finishResponse({ reply: '```adr-update\n{"detail":"늦은 합성 응답"}\n```', providerUsed: 'OllamaCloud', phiMasked: false });

    expect(await pending).toEqual({ ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' });
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'send_llm_chat_cmd')).toHaveLength(1);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'detect_providers_cmd')).toHaveLength(0);
    expect(mockInvoke.mock.calls.find(([cmd]) => cmd === 'cancel_llm_work_cmd')![1].id).toBe(sentId);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'finish_llm_work_cmd')).toHaveLength(1);
    expect(mockInvoke.mock.calls.find(([cmd]) => cmd === 'finish_llm_work_cmd')![1].id).toBe(sentId);
  });

  test.each([400, 401])('%i 응답은 재시도와 전환을 하지 않는다', async (status) => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockRejectedValue(`API 오류 (${status})`);
    const result = await sendLlmChatSafe(request);
    expect(result.ok).toBe(false);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  test('allowCloudImages가 켜지면 자동 선택에서 Antigravity CLI 및 클라우드 제공자로 이미지를 전달한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [
          { id: 'codexCli', available: true, models: ['gpt-6.2-sol'] },
          { id: 'antigravityCli', available: true, models: ['gemini-4-hydrogen-medium'] },
        ];
      }
      expect(args.request.config.provider).toBe('antigravityCli');
      expect(args.request.allowCloudImages).toBe(true);
      expect(args.request.imagesBase64).toEqual(['data:image/png;base64,iVBORw0KGgo=']);
      return { reply: '이미지 응답', providerUsed: 'AntigravityCli', phiMasked: true };
    });
    const result = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'auto', model: '', maskPhiForCloud: true },
      imagesBase64: ['data:image/png;base64,iVBORw0KGgo='],
      allowCloudImages: true,
    });
    expect(result.ok).toBe(true);
  });

  test('Ollama 로컬 임베딩 모델은 건너뛰고, 이미지 요청 시 텍스트 전용 Ollama는 선택하지 않는다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [
          { id: 'ollamaLocal', available: true, models: ['nomic-embed-text:latest', 'qwen3-vl:235b-cloud', 'qwen2.5:14b'] },
          { id: 'geminiApi', available: true, models: ['gemini-2.5-flash'] },
        ];
      }
      if (args.request.imagesBase64.length > 0) {
        expect(args.request.config.provider).toBe('geminiApi');
        expect(args.request.config.model).toBe('gemini-2.5-flash');
      } else {
        expect(args.request.config.provider).toBe('ollamaLocal');
        expect(args.request.config.model).toBe('qwen2.5:14b');
      }
      return { reply: '응답', providerUsed: args.request.config.provider, phiMasked: false };
    });

    expect((await sendLlmChatSafe({ ...request, config: { ...config, provider: 'auto', model: '' } })).ok).toBe(true);
    expect((await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'auto', model: '' },
      imagesBase64: ['data:image/png;base64,iVBORw0KGgo='],
      allowCloudImages: true,
    })).ok).toBe(true);
  });

  test('로컬 503 두 번 뒤 외부 전환은 실제 수신처 승인 전에 호출하지 않는다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const gate = vi.fn(async (attempt: { provider: string }) => ({
      proceed: attempt.provider !== 'openAiApi',
    }));
    let externalCalls = 0;
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [
          { id: 'ollamaLocal', label: 'Ollama Local', category: 'local', available: true, models: ['local-model'] },
          openai,
        ];
      }
      if (cmd === 'send_llm_chat_cmd') {
        if (args.request.config.provider === 'ollamaLocal') throw 'Ollama 오류 (503)';
        externalCalls += 1;
        return { reply: '응답', providerUsed: 'OpenAiApi', phiMasked: true };
      }
      return undefined;
    });

    const result = await sendLlmChatSafe({
      ...request,
      config: {
        ...config,
        provider: 'ollamaLocal',
        model: 'local-model',
        confirmPhiBeforeSend: true,
      },
      authorizeAttempt: gate,
    });

    expect(result).toMatchObject({ ok: false, phiCancelled: true });
    expect(externalCalls).toBe(0);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'send_llm_chat_cmd')).toHaveLength(2);
    expect(gate.mock.calls.map(([value]) => value.provider)).toEqual([
      'ollamaLocal',
      'ollamaLocal',
      'openAiApi',
    ]);
  });

  test('자동 선택 재탐지에서도 첫 외부 호출 전에 실제 수신처를 확인한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    let sends = 0;
    const onAttempt = vi.fn();
    const gate = vi.fn(async (attempt: { provider: string }) => {
      expect(sends).toBe(0);
      expect(attempt.provider).toBe('geminiApi');
      return { proceed: true };
    });
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [{ id: 'geminiApi', label: 'Gemini', category: 'api_key', available: true, models: ['gemini-2.5-flash'] }];
      }
      expect(args.request.config.provider).toBe('geminiApi');
      sends += 1;
      return { reply: '응답', providerUsed: 'GeminiApi', phiMasked: true };
    });

    const result = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'auto', model: '', confirmPhiBeforeSend: true },
      authorizeAttempt: gate,
      onAttempt,
    });

    expect(result.ok).toBe(true);
    expect(sends).toBe(1);
    expect(onAttempt).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'geminiApi',
      model: 'gemini-2.5-flash',
      external: true,
      reason: 'initial',
    }));
  });

  test('자동 전환 시 실제 수신처를 onAttempt로 알린다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const seen: string[] = [];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [
          { id: 'ollamaLocal', label: 'Ollama Local', category: 'local', available: true, models: ['local-model'] },
          openai,
        ];
      }
      if (args.request.config.provider === 'ollamaLocal') throw 'Ollama 오류 (503)';
      return { reply: '응답', providerUsed: 'OpenAiApi', phiMasked: true };
    });

    const result = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'ollamaLocal', model: 'local-model' },
      authorizeAttempt: async () => ({ proceed: true }),
      onAttempt: (value) => seen.push(`${value.provider}:${value.model}:${value.reason}`),
    });

    expect(result.ok).toBe(true);
    expect(seen).toEqual([
      'ollamaLocal:local-model:initial',
      'ollamaLocal:local-model:retry',
      'openAiApi:gpt-6.2-sol:fallback',
    ]);
  });

  test('자동 폴백 전환 시 실제 공급자에 맞춰 추론 강도 텍스트 힌트를 다시 동기화하고 injectStreamReviewBrief를 전달한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const promptsByAttempt: Array<{ provider: string; systemPrompt: string; inject?: boolean }> = [];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [
          openai,
          { id: 'geminiCli', label: 'Gemini CLI', category: 'subscription', available: true, models: ['gemini-3-flash'] },
        ];
      }
      promptsByAttempt.push({
        provider: args.request.config.provider,
        systemPrompt: args.request.systemPrompt,
        inject: args.request.injectStreamReviewBrief,
      });
      if (args.request.config.provider === 'openAiApi') throw 'OpenAI 오류 (429): quota exceeded';
      return { reply: '응답', providerUsed: 'GeminiCli', phiMasked: true };
    });

    const appHint = '[추론 강도: 높음]\n시간적 선후관계, 병용약 감별, 문헌 근거를 단계별로 충분히 검토한 뒤 답한다.';
    const res = await sendLlmChatSafe({
      ...request,
      systemPrompt: '시스템\n[현재 보고서]\n[추론 강도: 높음]\n발진 없음',
      config: { ...config, provider: 'auto', model: '', reasoningEffort: 'high' },
      effortHint: appHint,
      injectStreamReviewBrief: true,
    });
    expect(res.ok).toBe(true);
    const openAiAttempt = promptsByAttempt.find((p) => p.provider === 'openAiApi');
    expect(openAiAttempt?.systemPrompt).toContain('[현재 보고서]\n[추론 강도: 높음]\n발진 없음');
    expect(openAiAttempt?.systemPrompt).not.toContain(appHint);
    const geminiAttempt = promptsByAttempt.find((p) => p.provider === 'geminiCli');
    expect(geminiAttempt?.systemPrompt).toContain('[현재 보고서]\n[추론 강도: 높음]\n발진 없음');
    expect(geminiAttempt?.systemPrompt).toContain(appHint);
    expect(geminiAttempt?.inject).toBe(true);
  });

  test('저장된 의사결정 전용 모델(clef:27b)은 다른 공급자로 몰래 전환하지 않고 안내와 함께 즉시 중단한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const gate = vi.fn(async () => ({ proceed: true }));
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'detect_providers_cmd') return [openai];
      throw new Error(`unexpected invoke: ${cmd}`);
    });

    for (const provider of ['ollamaCloud', 'ollamaLocal'] as const) {
      const result = await sendLlmChatSafe({
        ...request,
        config: { ...config, provider, model: 'clef:27b' },
        authorizeAttempt: gate,
      });
      expect(result.ok).toBe(false);
      if (!result.ok && !result.offlinePreview) {
        expect(result.error).toContain('의사결정 전용');
        expect(result.error).toContain('clef:27b');
        expect(result.error).toContain('400');
      }
    }
    expect(gate).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('이름으로 못 거른 의사결정 전용 모델의 HTTP 400은 재시도·전환하지 않고, auto는 이를 건너뛴다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return [
        { id: 'ollamaCloud', available: true, models: ['clef:27b'] },
        openai,
      ];
      if (args.request.config.provider === 'ollamaCloud') {
        throw 'Ollama 오류 (400): router-x:latest is a decision model and only supports /v1/systemone';
      }
      return { reply: '응답', providerUsed: 'OpenAiApi', phiMasked: true };
    });

    const explicit = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'ollamaCloud', model: 'router-x:latest' },
    });
    expect(explicit.ok).toBe(false);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'send_llm_chat_cmd')).toHaveLength(1);

    mockInvoke.mockClear();
    const auto = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'auto', model: 'old-api-model' },
    });
    expect(auto.ok).toBe(true);
    expect(mockInvoke.mock.calls.find(([cmd]) => cmd === 'send_llm_chat_cmd')?.[1].request.config).toMatchObject({
      provider: 'openAiApi',
      model: 'gpt-6.2-sol',
    });
  });

  test('DeepSeek가 두 번 일시 실패하면 후보의 clef:27b와 clef-2를 건너뛰고 지원되는 채팅 모델로 재시도한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const attemptedModels: string[] = [];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') {
        return [{
          id: 'ollamaCloud',
          available: true,
          models: ['deepseek-v3.2', 'clef:27b', 'clef-2:35b-a3b', 'gemma4:31b'],
        }];
      }
      const model = args.request.config.model as string;
      attemptedModels.push(model);
      if (model === 'deepseek-v3.2') {
        throw 'Ollama 오류 (503): service unavailable';
      }
      return { reply: '폴백 채팅 응답', providerUsed: 'OllamaCloud', modelUsed: model, phiMasked: true };
    });

    const res = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'ollamaCloud', model: 'deepseek-v3.2' },
    });
    expect(res.ok).toBe(true);
    expect(attemptedModels).toEqual(['deepseek-v3.2', 'deepseek-v3.2', 'gemma4:31b']);
    if (res.ok) expect(res.data.modelUsed).toBe('gemma4:31b');
  });

  test('명시적 로컬 :cloud 태그 선택과 클라우드 외부 판정을 유지한다', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const attempts: Array<{ provider: string; model: string; external: boolean }> = [];
    mockInvoke.mockResolvedValue({ reply: '클라우드 응답', providerUsed: 'OllamaLocal', phiMasked: true });

    const res = await sendLlmChatSafe({
      ...request,
      config: { ...config, provider: 'ollamaLocal', model: 'gemma4:31b:cloud' },
      onAttempt: (attempt) => attempts.push({ provider: attempt.provider, model: attempt.model, external: attempt.external }),
    });
    expect(res.ok).toBe(true);
    expect(attempts).toEqual([{ provider: 'ollamaLocal', model: 'gemma4:31b:cloud', external: true }]);
  });
});
