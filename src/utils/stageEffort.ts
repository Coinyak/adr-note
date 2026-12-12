import type { LlmConfig, ProviderKind, ProviderStatus, ReasoningEffort } from '../types/adr';

export type AiStage = 'write' | 'edit' | 'review';

/**
 * 사용자가 추론 강도를 직접 고르지 않은 `auto` 상태에서는 단계 특성에 맞는 기본값을 쓴다.
 * 쓰기·첨삭은 빠르게, 인과성·문헌 검토는 더 정밀하게 추론한다.
 */
export function stageReasoningEffort(
  configured: LlmConfig['reasoningEffort'],
  stage: AiStage,
): ReasoningEffort {
  if (configured && configured !== 'auto') return configured;
  return stage === 'review' ? 'medium' : 'low';
}

/**
 * Rust `request.rs`가 `output_config.effort`를 보내는 Claude 모델 접두사와 같은 목록이다.
 * Sonnet 4.5·Haiku 4.5·3.x처럼 effort를 모르는 모델에 보내면 HTTP 400이 나므로 제외한다.
 */
export const ANTHROPIC_EFFORT_MODEL_PREFIXES = [
  'claude-opus-4-5',
  'claude-opus-4-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  'claude-haiku-5-5',
  'claude-fable-5',
  'claude-mythos-5',
] as const;

/** `request.rs`의 OpenAI 호환 분기와 같은 `reasoning_effort` 지원 접두사. */
export const OPENAI_EFFORT_MODEL_PREFIXES = ['gpt-6', 'o1', 'o3', 'o4', 'gpt-5'] as const;

/** `gemini_thinking_config`가 `thinkingConfig`를 보내는 모델 접두사. */
export const GEMINI_THINKING_MODEL_PREFIXES = ['gemini-2.5', 'gemini-3', 'gemini-4', 'gemini-5'] as const;

/** `src-tauri/src/llm/request.rs`에서 모델이 비어 있을 때 쓰는 API·클라우드 기본 모델. */
export const API_DEFAULT_MODELS: Partial<Record<ProviderKind, string>> = {
  ollamaCloud: 'gemma4:31b',
  openAiApi: 'gpt-6.2-sol',
  anthropicApi: 'claude-sonnet-4-20250514',
  geminiApi: 'gemini-2.5-flash',
  openRouterApi: 'openai/gpt-4o',
  customOpenAi: 'gpt-4o',
};

const AUTO_PROVIDER_DEFAULTS: readonly ProviderKind[] = [
  'ollamaLocal',
  'ollamaCloud',
  'openAiApi',
  'codexCli',
  'anthropicApi',
  'claudeCli',
  'antigravityCli',
  'geminiApi',
  'geminiCli',
  'openRouterApi',
  'customOpenAi',
];

/** Ollama 로컬 목록에 섞인 `:cloud`/`-cloud` 원격 태그를 판별한다. */
export function isOllamaCloudTag(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return lower.endsWith(':cloud') || lower.endsWith('-cloud');
}

/** Ollama 로컬 태그에서 임베딩 전용 모델을 걸러낸다. */
export function isOllamaEmbeddingModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  return (
    name.includes('embed') ||
    name.startsWith('bge-') ||
    name.startsWith('bge:') ||
    name.startsWith('all-minilm') ||
    name.startsWith('paraphrase-multilingual')
  );
}

/** Ollama 로컬 모델명이 이미지 입력을 처리할 수 있는 멀티모달 모델인지 판별한다. */
export function isOllamaVisionModel(model: string): boolean {
  if (!model.trim() || isOllamaEmbeddingModel(model)) return false;
  const lower = model.trim().toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  if (
    name === 'qwen2.5vl' ||
    [
      'vision',
      '-vl',
      '_vl',
      ':vl',
      'vl-',
      'vl:',
      'llava',
      'bakllava',
      'moondream',
      'minicpm-v',
      'pixtral',
      'internvl',
      'multimodal',
      'omni',
    ].some((token) => name.includes(token))
  ) {
    return true;
  }
  if (
    name.startsWith('llama4') ||
    name.startsWith('gemma4') ||
    name.startsWith('mistral-small3.1') ||
    name.startsWith('mistral-small3.2') ||
    name.startsWith('qwen3.5')
  ) {
    return true;
  }
  return name.startsWith('gemma3') && !name.startsWith('gemma3:1b') && !name.startsWith('gemma3:270m');
}

/** 프로바이더 목록에서 `:cloud` 태그·임베딩 전용 모델·(이미지 첨부 시) 텍스트 전용 Ollama 모델을 제외한다. */
export function filterSelectableProviderModels(
  providerId: string,
  models: readonly string[],
  hasImages = false,
): string[] {
  if (providerId !== 'ollamaLocal') return [...models];
  const localOnly = models.filter((model) => !isOllamaCloudTag(model) && !isOllamaEmbeddingModel(model));
  return hasImages ? localOnly.filter((model) => isOllamaVisionModel(model)) : localOnly;
}

/**
 * `provider === 'auto'`일 때 실제 호출될 후보 프로바이더와 기본 모델을 해석한다.
 * `services/tauri/ai.ts`의 자동 선택 순서·이미지 제약과 같은 규칙을 사용한다.
 */
export function resolveEffectiveProviderConfig(
  llmConfig: LlmConfig,
  providerStatuses: ProviderStatus[] = [],
  hasImages = false,
): LlmConfig {
  if (llmConfig.provider !== 'auto' || providerStatuses.length === 0) return llmConfig;
  const order = Array.from(new Set([...(llmConfig.fallbackOrder || []), ...AUTO_PROVIDER_DEFAULTS]));
  const supportsImages = (status: ProviderStatus) => {
    if (status.id !== 'ollamaLocal') return status.id === 'antigravityCli' || !status.id.endsWith('Cli');
    const explicitVision =
      Boolean(llmConfig.model?.trim()) &&
      !isOllamaCloudTag(llmConfig.model) &&
      isOllamaVisionModel(llmConfig.model);
    return explicitVision || filterSelectableProviderModels(status.id, status.models, true).length > 0;
  };
  const isSelectableProvider = (status: ProviderStatus) => {
    if (!status.available) return false;
    if (status.id === 'ollamaLocal' && status.models.length > 0 && !hasImages) {
      const explicitLocal =
        Boolean(llmConfig.model?.trim()) &&
        !isOllamaCloudTag(llmConfig.model) &&
        !isOllamaEmbeddingModel(llmConfig.model);
      if (!explicitLocal && filterSelectableProviderModels(status.id, status.models, false).length === 0) {
        return false;
      }
    }
    return !hasImages || supportsImages(status);
  };
  const selected = order
    .map((id) => providerStatuses.find((status) => status.id === id && isSelectableProvider(status)))
    .find(Boolean);
  if (!selected) return llmConfig;
  const provider = selected.id as ProviderKind;
  const candidateModels = filterSelectableProviderModels(provider, selected.models, hasImages);
  const preferredVisible = (llmConfig.visibleModels?.[provider] ?? [])
    .map((model) => model.trim())
    .find(Boolean);
  const defaultModel =
    provider === 'openAiApi' && candidateModels.includes('gpt-6.2-sol')
      ? 'gpt-6.2-sol'
      : candidateModels[0] || preferredVisible || '';
  const model =
    llmConfig.model && candidateModels.includes(llmConfig.model) ? llmConfig.model : defaultModel;
  return {
    ...llmConfig,
    provider,
    model,
  };
}

function modelStartsWithAny(model: string, prefixes: readonly string[]): boolean {
  const lower = model.trim().toLowerCase();
  return prefixes.some((prefix) => lower.startsWith(prefix));
}

function configuredModelFor(llmConfig: LlmConfig): string {
  const direct = llmConfig.model?.trim() ?? '';
  if (direct) return direct;
  const provider = llmConfig.provider;
  if (provider === 'auto') return '';
  // Rust `preferred_visible_model`은 visible_models만 보고, 비어 있으면 기본 모델을 쓴다.
  // 탐지된 provider statuses는 실제 요청 모델이 아니므로 판별에 쓰지 않는다.
  return (llmConfig.visibleModels?.[provider] ?? [])
    .map((model) => model.trim())
    .find(Boolean) ?? API_DEFAULT_MODELS[provider] ?? '';
}

/**
 * 선택된 프로바이더/모델이 이미 네이티브 추론 강도(effort·thinking) 파라미터를 받는지 판별한다.
 * 네이티브 신호가 있으면 `[추론 강도: ...]` 텍스트 부스터를 시스템 프롬프트에 겹쳐 넣지 않는다.
 * `auto`는 호출 시점에 실제 프로바이더가 정해지므로 중복 신호를 피하려고 폴백으로 취급한다.
 * `geminiCli`는 CLI에 effort 전달 경로가 없어 폴백이다.
 */
export function supportsNativeReasoningEffort(
  llmConfig: LlmConfig,
  providerStatuses: ProviderStatus[] = [],
  hasImages = false,
): boolean {
  const effective = resolveEffectiveProviderConfig(llmConfig, providerStatuses, hasImages);
  const provider = effective.provider;
  if (provider === 'auto' || provider === 'geminiCli') return false;
  if (
    provider === 'codexCli' ||
    provider === 'claudeCli' ||
    provider === 'antigravityCli' ||
    provider === 'ollamaLocal' ||
    provider === 'ollamaCloud'
  ) {
    return true;
  }
  const model = configuredModelFor(effective);
  if (!model) return false;
  if (provider === 'anthropicApi') return modelStartsWithAny(model, ANTHROPIC_EFFORT_MODEL_PREFIXES);
  if (provider === 'geminiApi') return modelStartsWithAny(model, GEMINI_THINKING_MODEL_PREFIXES);
  if (
    provider === 'openAiApi' ||
    provider === 'openRouterApi' ||
    provider === 'customOpenAi'
  ) {
    return modelStartsWithAny(model, OPENAI_EFFORT_MODEL_PREFIXES);
  }
  return false;
}

const ANTIGRAVITY_TIER_SUFFIXES = ['-low', '-medium', '-high', '-xhigh', '-max'] as const;

function findAntigravitySuffix(model: string): (typeof ANTIGRAVITY_TIER_SUFFIXES)[number] | undefined {
  const lower = model.trim().toLowerCase();
  return ANTIGRAVITY_TIER_SUFFIXES.find((item) => lower.endsWith(item));
}

/**
 * Antigravity CLI 모델 ID의 추론 티어 접미사를 실제 호출되는 단계 강도로 바꾼다.
 * 목록이 비어 있거나 대상 티어가 없으면 미확인 모델 호출을 막기 위해 원본을 유지한다.
 * Rust의 `antigravity_tier_model`과 같은 규칙을 화면 표시에도 적용한다.
 */
export function effectiveAntigravityModel(
  model: string,
  effort: ReasoningEffort | undefined,
  availableModels: string[] = [],
): string {
  const trimmed = model.trim();
  const suffix = findAntigravitySuffix(trimmed);
  if (!suffix) return trimmed;
  if (effort !== 'low' && effort !== 'medium' && effort !== 'high') return trimmed;
  if (suffix.slice(1) === effort) return trimmed;
  if (availableModels.length === 0) return trimmed;
  const candidate = `${trimmed.slice(0, trimmed.length - suffix.length)}-${effort}`;
  return availableModels.some((item) => item.trim().toLowerCase() === candidate.toLowerCase())
    ? candidate
    : trimmed;
}

/** Gemini 3 Pro(구형 ID)는 medium을 high로 전송한다. 3.1 Pro는 medium을 그대로 쓴다. */
export function isLegacyGemini3ProModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith('gemini-3-pro');
}

export function effectiveGeminiEffort(model: string, effort: string): string {
  return isLegacyGemini3ProModel(model) && effort.trim() === 'medium' ? 'high' : effort;
}

export interface AttemptBanner {
  model: string;
  effort: string;
}

/** 실제 전송 시도 하나를 배너에 표시할 모델·강도로 바꾼다. */
export function resolveAttemptBanner(params: {
  provider: LlmConfig['provider'];
  model: string;
  reasoningEffort: string;
  providerStatuses?: ProviderStatus[];
  visibleAntigravityModels?: string[];
}): AttemptBanner {
  const {
    provider,
    model,
    reasoningEffort,
    providerStatuses = [],
    visibleAntigravityModels = [],
  } = params;
  if (provider === 'geminiApi') {
    return { model, effort: effectiveGeminiEffort(model, reasoningEffort) };
  }
  if (provider === 'antigravityCli') {
    const visible = visibleAntigravityModels.map((item) => item.trim()).filter(Boolean);
    const available = visible.length > 0
      ? visible
      : (providerStatuses.find((status) => status.id === 'antigravityCli')?.models ?? [])
        .map((item) => item.trim())
        .filter(Boolean);
    const effectiveModel = effectiveAntigravityModel(model, reasoningEffort as ReasoningEffort, available);
    const suffix = findAntigravitySuffix(effectiveModel);
    return {
      model: effectiveModel,
      effort: suffix ? suffix.slice(1) : reasoningEffort,
    };
  }
  return { model, effort: reasoningEffort };
}

/** 작업 시작 시점에 A4 상태 배너에 표시할 실제 모델명과 실제 적용 강도를 계산한다. */
export function resolveWorkBannerConfig(params: {
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  stage: AiStage;
  hasImages?: boolean;
}): { model: string; effort: string } {
  const { llmConfig, providerStatuses, stage, hasImages = false } = params;
  const effectiveConfig = resolveEffectiveProviderConfig(llmConfig, providerStatuses, hasImages);
  const effectiveProvider = effectiveConfig.provider;
  const stageEffort = stageReasoningEffort(llmConfig.reasoningEffort, stage);
  const directModel = effectiveConfig.model?.trim() ?? '';
  const detectedForProvider =
    effectiveProvider !== 'auto'
      ? providerStatuses.find((status) => status.id === effectiveProvider)?.models ?? []
      : [];
  const configuredModel =
    directModel ||
    (effectiveProvider !== 'auto'
      ? [...(llmConfig.visibleModels?.[effectiveProvider] ?? []), ...detectedForProvider]
          .map((model) => model.trim())
          .find(Boolean) ??
        API_DEFAULT_MODELS[effectiveProvider] ??
        ''
      : '');

  if (effectiveProvider === 'geminiApi') {
    return { model: configuredModel, effort: effectiveGeminiEffort(configuredModel, stageEffort) };
  }
  if (effectiveProvider === 'auto') {
    return { model: '선택 중', effort: '' };
  }
  if (effectiveProvider !== 'antigravityCli') {
    return { model: configuredModel, effort: stageEffort };
  }

  const detectedAgy = providerStatuses.find((status) => status.id === 'antigravityCli')?.models ?? [];
  const visibleAgy = (llmConfig.visibleModels?.antigravityCli ?? [])
    .map((model) => model.trim())
    .filter(Boolean);
  const availableAgy = visibleAgy.length > 0 ? visibleAgy : detectedAgy;
  const effectiveModel = effectiveAntigravityModel(configuredModel, stageEffort, availableAgy);
  const effectiveSuffix = findAntigravitySuffix(effectiveModel);
  return {
    model: effectiveModel,
    effort: effectiveSuffix ? effectiveSuffix.slice(1) : stageEffort,
  };
}
