import type { LlmConfig, ReasoningEffort } from '../types/adr';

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

const ANTIGRAVITY_TIER_SUFFIXES = ['-low', '-medium', '-high'] as const;

/**
 * Antigravity CLI 모델 ID의 추론 티어 접미사를 실제 호출되는 단계 강도로 바꾼다.
 * 설정된 모델 목록에 대상 티어가 없으면 CLI가 모델을 못 찾을 수 있으므로 원본을 유지한다.
 * Rust의 `antigravity_tier_model`과 같은 규칙을 화면 표시에도 적용한다.
 */
export function effectiveAntigravityModel(
  model: string,
  effort: ReasoningEffort | undefined,
  availableModels: string[] = [],
): string {
  const trimmed = model.trim();
  const suffix = ANTIGRAVITY_TIER_SUFFIXES.find((item) => trimmed.toLowerCase().endsWith(item));
  if (!suffix) return trimmed;
  if (effort !== 'low' && effort !== 'medium' && effort !== 'high') return trimmed;
  if (suffix.slice(1) === effort) return trimmed;
  const candidate = `${trimmed.slice(0, trimmed.length - suffix.length)}-${effort}`;
  if (availableModels.length === 0) return candidate;
  return availableModels.some((item) => item.trim().toLowerCase() === candidate.toLowerCase())
    ? candidate
    : trimmed;
}
