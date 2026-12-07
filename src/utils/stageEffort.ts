import type { LlmConfig, ProviderStatus, ReasoningEffort } from '../types/adr';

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

/** 작업 시작 시점에 A4 상태 배너에 표시할 실제 모델명과 실제 적용 강도를 계산한다. */
export function resolveWorkBannerConfig(params: {
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  stage: AiStage;
}): { model: string; effort: string } {
  const { llmConfig, providerStatuses, stage } = params;
  const stageEffort = stageReasoningEffort(llmConfig.reasoningEffort, stage);
  const directModel = llmConfig.model?.trim() ?? '';
  const detectedForProvider =
    llmConfig.provider !== 'auto'
      ? providerStatuses.find((status) => status.id === llmConfig.provider)?.models ?? []
      : [];
  const configuredModel =
    directModel ||
    (llmConfig.provider !== 'auto'
      ? [...(llmConfig.visibleModels?.[llmConfig.provider] ?? []), ...detectedForProvider]
          .map((model) => model.trim())
          .find(Boolean) ?? ''
      : '');

  if (llmConfig.provider !== 'antigravityCli' && llmConfig.provider !== 'auto') {
    return { model: configuredModel, effort: stageEffort };
  }

  const detectedAgy = providerStatuses.find((status) => status.id === 'antigravityCli')?.models ?? [];
  const availableAgy = Array.from(
    new Set([...(llmConfig.visibleModels?.antigravityCli ?? []), ...detectedAgy]),
  );
  const effectiveModel = effectiveAntigravityModel(configuredModel, stageEffort, availableAgy);
  const effectiveSuffix = findAntigravitySuffix(effectiveModel);
  return {
    model: effectiveModel,
    effort: effectiveSuffix ? effectiveSuffix.slice(1) : stageEffort,
  };
}
