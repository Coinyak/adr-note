import type { LlmChatTurn, LlmConfig, PhiMaskResult, ProviderStatus, StructuredPhiTerm } from '../../types/adr';
import { API_DEFAULT_MODELS, filterSelectableProviderModels, isOllamaCloudTag, isOllamaVisionModel, supportsNativeReasoningEffort } from '../../utils/stageEffort';
import {
  formatDecisionOnlyModelError,
  isDecisionOnlyModelError,
  isOllamaChatModel,
  isOllamaDecisionModel,
  isOllamaProviderId,
} from '../../utils/ollamaModels';
import { PROVIDER_GROUP_META } from '../../utils/llmModels';
import { previewPhiMaskLocal } from '../../utils/phiMask';
import { delay } from '../../utils/timing';
import { isTauriEnv, tauriInvoke, createProgressChannel } from './core';

export type LlmChatSafeResult =
  | { ok: true; data: { reply: string; providerUsed: string; phiMasked: boolean; modelUsed?: string } }
  | { ok: false; offlinePreview: true }
  | { ok: false; offlinePreview: false; error: string; phiCancelled?: boolean };

export type LlmAttemptReason = 'initial' | 'retry' | 'fallback';

/** One actual provider/model attempt, after detection has resolved `auto`. */
export interface LlmAttemptInfo {
  provider: LlmConfig['provider'];
  model: string;
  external: boolean;
  reason: LlmAttemptReason;
  systemPrompt: string;
  userPrompt: string;
  messages?: LlmChatTurn[];
  imagesBase64: string[];
  reasoningEffort: string;
}

/** The gate may update the mask terms and redacted images for this attempt. */
export interface LlmAttemptAuthorization {
  proceed: boolean;
  extraMaskTerms?: string[];
  imagesBase64?: string[];
  allowCloudImages?: boolean;
}

export type LlmAttemptGate = (attempt: LlmAttemptInfo) => Promise<LlmAttemptAuthorization>;

export async function listenCodexRuntimeUpdated(callback: () => void): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen('codex-runtime-updated', callback);
}

export async function detectProvidersSafe(
  config: LlmConfig,
  options?: { probeCliModels?: boolean },
): Promise<ProviderStatus[]> {
  if (!isTauriEnv()) {
    const enabled = config.enabledProviders ?? [];
    const isEnabled = (id: string) => enabled.includes(id);
    return [
      { id: 'codexCli', label: 'ChatGPT / Codex 구독 CLI', category: 'subscription_cli', installed: true, authenticated: isEnabled('codexCli'), available: isEnabled('codexCli'), detail: isEnabled('codexCli') ? 'ChatGPT 로그인됨 · 연결됨' : 'PC에 설치됨 (미연결)', models: isEnabled('codexCli') ? ['gpt-6.2-sol'] : [] },
      { id: 'claudeCli', label: 'Claude Code 구독 CLI', category: 'subscription_cli', installed: true, available: isEnabled('claudeCli'), detail: isEnabled('claudeCli') ? '연결됨' : 'PC에 설치됨 (미연결)', models: isEnabled('claudeCli') ? ['claude-sonnet-4-6'] : [] },
      { id: 'antigravityCli', label: 'Google Antigravity 구독 CLI (agy)', category: 'subscription_cli', installed: true, available: isEnabled('antigravityCli'), detail: isEnabled('antigravityCli') ? '연결됨 (2개 모델)' : 'PC에 설치됨 (미연결)', models: isEnabled('antigravityCli') ? ['gemini-4-hydrogen-medium', 'gemini-4-neon-high'] : [] },
      { id: 'geminiCli', label: 'Google Gemini 구독 CLI (레거시)', category: 'subscription_cli', installed: true, available: isEnabled('geminiCli'), detail: isEnabled('geminiCli') ? '연결됨' : 'PC에 설치됨 (미연결)', models: isEnabled('geminiCli') ? ['gemini-2.5-pro'] : [] },
      { id: 'ollamaLocal', label: 'Ollama 로컬 (127.0.0.1:11434)', category: 'ollama', installed: true, available: isEnabled('ollamaLocal'), detail: isEnabled('ollamaLocal') ? '연결됨 (2개 모델)' : '실행중 · 2개 모델 (미연결)', models: isEnabled('ollamaLocal') ? ['qwen3.5:4b', 'gemma4:12b'] : [] },
      { id: 'ollamaCloud', label: 'Ollama Cloud 구독 (ollama.com/api)', category: 'ollama', installed: isEnabled('ollamaCloud'), available: isEnabled('ollamaCloud'), detail: isEnabled('ollamaCloud') ? '연결됨 (키 저장됨)' : '키 미입력', models: isEnabled('ollamaCloud') ? ['gemma4:31b', 'qwen3:32b', 'deepseek-v3.2'] : [] },
      { id: 'openAiApi', label: 'OpenAI API', category: 'api_key', installed: false, available: false, detail: '키 미입력', models: [] },
      { id: 'anthropicApi', label: 'Anthropic Claude API', category: 'api_key', installed: false, available: false, detail: '키 미입력', models: [] },
      { id: 'geminiApi', label: 'Google Gemini API', category: 'api_key', installed: false, available: false, detail: '키 미입력', models: [] },
      { id: 'openRouterApi', label: 'OpenRouter API', category: 'api_key', installed: false, available: false, detail: '키 미입력', models: [] },
      { id: 'customOpenAi', label: '사내 · 사용자 지정 OpenAI 호환 API', category: 'api_key', installed: Boolean(config.customBaseUrl.trim()), available: Boolean(config.customBaseUrl.trim()), detail: config.customBaseUrl.trim() ? '연결됨 (사용자 지정 URL)' : '키 미입력', models: [] },
    ];
  }
  return tauriInvoke<ProviderStatus[]>(
    'detect_providers_cmd',
    options?.probeCliModels === false ? { config, probeCliModels: false } : { config },
  );
}

export async function loginCodexSafe(): Promise<void> {
  if (!isTauriEnv()) throw new Error('데스크톱 앱에서 로그인해 주세요.');
  await tauriInvoke<void>('login_codex_cmd');
}

const FORMAT_RETRY_MARKER = '\n\n[형식 재요청]\n';

function stripAppEffortHint(systemPrompt: string, hint: string): string {
  const suffix = `\n\n${hint}`;
  if (systemPrompt.endsWith(suffix)) {
    return systemPrompt.slice(0, -suffix.length);
  }
  const retryIdx = systemPrompt.lastIndexOf(FORMAT_RETRY_MARKER);
  if (retryIdx >= suffix.length && systemPrompt.slice(retryIdx - suffix.length, retryIdx) === suffix) {
    return `${systemPrompt.slice(0, retryIdx - suffix.length)}${systemPrompt.slice(retryIdx)}`;
  }
  if (systemPrompt === hint) return '';
  return systemPrompt;
}

/**
 * The model the bridge will actually expose to the attempt gate and banner.
 * Rust falls back to the first visible model when `config.model` is empty, so the
 * bridge must use the same value instead of showing an empty model to the UI.
 */
function resolveAttemptModel(config: LlmConfig): string {
  const configured = config.model?.trim() ?? '';
  if (configured) return configured;
  if (config.provider === 'auto') return '';
  const rawVisible = config.visibleModels?.[config.provider] ?? [];
  const visible = (isOllamaProviderId(config.provider) ? rawVisible.filter((model) => isOllamaChatModel(model)) : rawVisible)
    .map((model) => model.trim())
    .find(Boolean);
  return visible || API_DEFAULT_MODELS[config.provider] || '';
}

function syncEffortHintForAttempt(systemPrompt: string, config: LlmConfig, effortHint?: string): string {
  const hint = effortHint?.trim();
  if (!hint) return systemPrompt;
  const stripped = stripAppEffortHint(systemPrompt, hint);
  if (supportsNativeReasoningEffort(config)) return stripped;
  if (stripped === hint || stripped.endsWith(`\n\n${hint}`)) return stripped;
  const retryIdx = stripped.lastIndexOf(FORMAT_RETRY_MARKER);
  if (retryIdx >= 0) {
    const head = stripped.slice(0, retryIdx);
    const tail = stripped.slice(retryIdx);
    return head ? `${head}\n\n${hint}${tail}` : `${hint}${tail}`;
  }
  return stripped ? `${stripped}\n\n${hint}` : hint;
}

export async function sendLlmChatSafe(params: {
  config: LlmConfig;
  systemPrompt: string;
  userPrompt: string;
  messages?: LlmChatTurn[];
  patientNames: string[];
  extraMaskTerms?: string[];
  structuredMaskTerms?: StructuredPhiTerm[];
  imagesBase64: string[];
  allowCloudImages?: boolean;
  proofread?: boolean;
  caseId?: string;
  injectStreamReviewBrief: boolean;
  effortHint?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** Called with the resolved provider/model before each real send attempt. */
  authorizeAttempt?: LlmAttemptGate;
  /** Observes the actual provider/model used for the banner and progress UI. */
  onAttempt?: (attempt: LlmAttemptInfo) => void;
}): Promise<LlmChatSafeResult> {
  if (!isTauriEnv()) return { ok: false, offlinePreview: true };
  const cancelled = (): LlmChatSafeResult => ({ ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' });
  let extraMaskTerms = [...(params.extraMaskTerms ?? [])];
  let attemptImages = [...params.imagesBase64];
  let allowCloudImages = Boolean(params.allowCloudImages);
  const call = async (
    config: LlmConfig,
    retrying = false,
    reason: LlmAttemptReason = 'initial',
  ): Promise<LlmChatSafeResult> => {
    if (params.signal?.aborted) return cancelled();
    const workId = crypto.randomUUID();
    let registered = false;
    const cancel = () => { void tauriInvoke('cancel_llm_work_cmd', { id: workId }).catch(() => {}); };
    try {
      if (params.signal) {
        await tauriInvoke('register_llm_work_cmd', { id: workId });
        registered = true;
        params.signal.addEventListener('abort', cancel, { once: true });
      }
      if (params.signal?.aborted) { cancel(); return cancelled(); }
      const {
        signal: _signal,
        onProgress,
        extraMaskTerms: _initialExtraMaskTerms,
        structuredMaskTerms,
        imagesBase64: _initialImages,
        allowCloudImages: _initialAllowCloudImages,
        effortHint,
        authorizeAttempt: _authorizeAttempt,
        onAttempt: _onAttempt,
        ...request
      } = params;
      const model = resolveAttemptModel(config);
      const external = config.provider !== 'ollamaLocal' || isOllamaCloudTag(model);
      const attempt: LlmAttemptInfo = {
        provider: config.provider,
        model,
        external,
        reason,
        systemPrompt: request.systemPrompt,
        userPrompt: request.userPrompt,
        messages: request.messages,
        imagesBase64: attemptImages,
        reasoningEffort: config.reasoningEffort ?? '',
      };
      if (params.authorizeAttempt) {
        let authorization: LlmAttemptAuthorization;
        try {
          authorization = await params.authorizeAttempt(attempt);
        } catch {
          return {
            ok: false,
            offlinePreview: false,
            error: '전송 전 확인을 완료하지 못해 요청을 중단했습니다.',
            phiCancelled: true,
          };
        }
        if (!authorization.proceed) {
          return {
            ok: false,
            offlinePreview: false,
            error: '사용자가 외부 전송을 취소했습니다.',
            phiCancelled: true,
          };
        }
        if (authorization.extraMaskTerms) extraMaskTerms = authorization.extraMaskTerms;
        if (authorization.imagesBase64) attemptImages = authorization.imagesBase64;
        if (typeof authorization.allowCloudImages === 'boolean') {
          allowCloudImages = authorization.allowCloudImages;
        }
      }
      params.onAttempt?.(attempt);
      const effectivePrompt = syncEffortHintForAttempt(request.systemPrompt, config, effortHint);
      const providerLabel = config.provider === 'auto' ? '자동 선택' : (PROVIDER_GROUP_META[config.provider]?.company ?? config.provider);
      const modelLabel = model ? ` · ${model}` : '';
      onProgress?.(`${retrying ? 'AI 재시도' : 'AI 응답 대기 중'} · ${providerLabel}${modelLabel}`);
      const progress = onProgress
        ? await createProgressChannel((message) => {
            if (!params.signal?.aborted) onProgress(message);
          })
        : undefined;
      const data = await tauriInvoke<{ reply: string; providerUsed: string; phiMasked: boolean; modelUsed?: string }>('send_llm_chat_cmd', {
        request: {
          ...request,
          systemPrompt: effectivePrompt,
          messages: request.messages ?? [],
          config,
          extraMaskTerms,
          structuredMaskTerms: structuredMaskTerms ?? [],
          allowCloudImages,
          imagesBase64: attemptImages,
        },
        workId: registered ? workId : undefined,
        progress,
      });
      if (params.signal?.aborted) return cancelled();
      return { ok: true, data: { ...data, modelUsed: data.modelUsed || model || undefined } };
    } catch (err) {
      if (params.signal?.aborted) return cancelled();
      const error = typeof err === 'string' ? err : err instanceof Error ? err.message : '알 수 없는 LLM 연결 오류';
      return { ok: false, offlinePreview: false, error };
    } finally {
      params.signal?.removeEventListener('abort', cancel);
      if (registered) await tauriInvoke('finish_llm_work_cmd', { id: workId }).catch(() => {});
    }
  };

  const detect = async (): Promise<ProviderStatus[]> => {
    if (params.signal?.aborted) return [];
    params.onProgress?.('연결된 AI와 모델 확인 중');
    if (!params.signal) return detectProvidersSafe(params.config).catch(() => []);
    return new Promise((resolve) => {
      const signal = params.signal!;
      const done = (items: ProviderStatus[]) => { signal.removeEventListener('abort', abort); resolve(items); };
      const abort = () => done([]);
      signal.addEventListener('abort', abort, { once: true });
      void detectProvidersSafe(params.config).then(done, () => done([]));
      if (signal.aborted) abort();
    });
  };

  const isRetryable = (result: LlmChatSafeResult) => !result.ok && !result.offlinePreview &&
    !result.phiCancelled &&
    !isDecisionOnlyModelError(result.error) &&
    !/\b(?:400|401)\b/.test(result.error) &&
    (/\b(?:429|5\d\d)\b/.test(result.error) || /호출 실패|CLI 실행 오류|구독 CLI 오류.*(?:connection|network|timeout|timed out|연결)/i.test(result.error));
  const defaults = ['ollamaLocal', 'ollamaCloud', 'openAiApi', 'codexCli', 'anthropicApi', 'claudeCli', 'antigravityCli', 'geminiApi', 'geminiCli', 'openRouterApi', 'customOpenAi'];
  const order = Array.from(new Set([...(params.config.fallbackOrder || []), ...defaults]));
  let initialConfig = params.config;
  const hasImages = params.imagesBase64.length > 0;
  const supportsImages = (provider: ProviderStatus) => {
    if (provider.id === 'ollamaLocal') {
      const explicitVision =
        Boolean(params.config.model.trim()) &&
        !isOllamaCloudTag(params.config.model) &&
        isOllamaVisionModel(params.config.model);
      return explicitVision || filterSelectableProviderModels('ollamaLocal', provider.models, true).length > 0;
    }
    return provider.id === 'antigravityCli' || !provider.id.endsWith('Cli');
  };
  // When a gate is present, cloud image providers may be selected first because the
  // gate will either approve the redacted images or stop before the actual send.
  const allowsCloudImageSend = () =>
    !params.config.maskPhiForCloud ||
    Boolean(params.allowCloudImages) ||
    Boolean(params.authorizeAttempt);
  const canSendImages = (provider: ProviderStatus) => {
    if (isOllamaProviderId(provider.id) && provider.models.length > 0 && (!hasImages || provider.id === 'ollamaCloud')) {
      const explicitChat =
        params.config.provider === provider.id &&
        Boolean(params.config.model.trim()) &&
        (provider.id !== 'ollamaLocal' || !isOllamaCloudTag(params.config.model)) &&
        isOllamaChatModel(params.config.model);
      if (!explicitChat && filterSelectableProviderModels(provider.id, provider.models, hasImages).length === 0) {
        return false;
      }
    }
    return !hasImages || (supportsImages(provider) && (provider.id === 'ollamaLocal' || allowsCloudImageSend()));
  };
  if (params.config.provider === 'auto') {
    const detected = await detect();
    const provider = order.map((id) => detected.find((item) => item.id === id && item.available && canSendImages(item))).find(Boolean);
    if (provider) {
      const candidateModels = filterSelectableProviderModels(provider.id, provider.models, hasImages);
      const model = provider.id === 'openAiApi' && candidateModels.includes('gpt-6.2-sol')
        ? 'gpt-6.2-sol'
        : candidateModels[0] || '';
      initialConfig = {
        ...params.config,
        provider: provider.id as LlmConfig['provider'],
        model: candidateModels.includes(params.config.model) ? params.config.model : model,
      };
    }
  } else if ((params.config.provider === 'codexCli' || params.config.provider === 'antigravityCli') && !params.config.model) {
    const detected = await detect();
    const models = detected.find((provider) => provider.id === params.config.provider && provider.available)?.models || [];
    const preferred = params.config.visibleModels?.[params.config.provider]?.find((model) => models.includes(model));
    if (preferred || models[0]) initialConfig = { ...params.config, model: preferred || models[0] };
  }
  if (params.signal?.aborted) return cancelled();
  const initialModel = resolveAttemptModel(initialConfig);
  if (isOllamaProviderId(initialConfig.provider) && isOllamaDecisionModel(initialModel)) {
    return {
      ok: false,
      offlinePreview: false,
      error: formatDecisionOnlyModelError(initialModel),
    };
  }
  if (params.authorizeAttempt && initialConfig.provider === 'auto') {
    return {
      ok: false,
      offlinePreview: false,
      error: '자동 선택할 AI의 실제 수신처를 확정하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.',
    };
  }
  let result = await call(initialConfig);
  if (!isRetryable(result)) return result;
  await delay(700, params.signal);
  result = await call(initialConfig, true, 'retry');
  if (!isRetryable(result)) return result;
  const quotaExhausted = (value: LlmChatSafeResult) => !value.ok && !value.offlinePreview &&
    /\b429\b/.test(value.error) && /quota|usage[ _-]?limit|usage.+exceed|limit.+reached/i.test(value.error);
  const initialQuotaExhausted = quotaExhausted(result);

  const statuses = await detect();
  for (const id of order) {
    if (params.signal?.aborted) return cancelled();
    const provider = statuses.find((status) => status.id === id && status.available);
    if (!provider) continue;
    if (id === initialConfig.provider && initialQuotaExhausted) continue;
    if (!canSendImages(provider)) continue;
    const selectable = filterSelectableProviderModels(provider.id, provider.models, hasImages);
    const models = selectable.length ? selectable : (isOllamaProviderId(provider.id) && provider.models.length > 0 ? [] : ['']);
    for (const model of models) {
      if (id === initialConfig.provider && model === initialConfig.model) continue;
      const config = { ...params.config, provider: provider.id as LlmConfig['provider'], model };
      result = await call(config, true, 'fallback');
      if (!isRetryable(result)) return result;
      await delay(700, params.signal);
      result = await call(config, true, 'retry');
      if (!isRetryable(result)) return result;
      if (quotaExhausted(result)) break;
    }
  }
  return result;
}

export async function previewPhiMaskSafe(params: {
  text: string;
  patientNames: string[];
  extraTerms?: string[];
  structuredTerms?: StructuredPhiTerm[];
  /** 이미 마스킹된 토큰 세션의 케이스 ID. 세션 토큰을 읽기 전용으로 반영한다. */
  caseId?: string;
}): Promise<PhiMaskResult> {
  const extraTerms = params.extraTerms ?? [];
  const structuredTerms = params.structuredTerms ?? [];
  if (!isTauriEnv()) {
    return previewPhiMaskLocal(params.text, params.patientNames, extraTerms, structuredTerms);
  }
  try {
    return await tauriInvoke<PhiMaskResult>('preview_phi_mask_cmd', {
      caseId: params.caseId ?? null,
      text: params.text,
      patientNames: params.patientNames,
      extraTerms,
      structuredTerms,
    });
  } catch {
    return previewPhiMaskLocal(params.text, params.patientNames, extraTerms, structuredTerms);
  }
}
