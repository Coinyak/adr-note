import type { LlmConfig, ProviderKind, ProviderStatus } from '../types/adr';
import {
  isDecisionOnlyModelError,
  isOllamaChatModel,
  isOllamaDecisionModel,
  isOllamaProviderId,
} from './ollamaModels';

export const PROVIDER_GROUP_META: Record<Exclude<ProviderKind, 'auto'>, { company: string; badge: string }> = {
  codexCli: { company: 'Codex', badge: '구독' },
  claudeCli: { company: 'Claude', badge: '구독' },
  antigravityCli: { company: 'Antigravity', badge: '구독' },
  geminiCli: { company: 'Gemini', badge: '구독' },
  ollamaLocal: { company: 'Ollama', badge: '로컬' },
  ollamaCloud: { company: 'Ollama Cloud', badge: '클라우드' },
  openAiApi: { company: 'OpenAI', badge: 'API' },
  anthropicApi: { company: 'Anthropic', badge: 'API' },
  geminiApi: { company: 'Google Gemini', badge: 'API' },
  openRouterApi: { company: 'OpenRouter', badge: 'API' },
  customOpenAi: { company: '사내 API', badge: '커스텀' },
};

function filterChatModelsForProvider(providerId: string, models: readonly string[]): string[] {
  const unique = Array.from(new Set(models));
  return isOllamaProviderId(providerId) ? unique.filter((model) => isOllamaChatModel(model)) : unique;
}

/** 사용자가 직접 입력해 추가한 모델 목록. 서버 감지 목록과 별도로 보존한다. */
export function getCustomModelsForProvider(llmConfig: LlmConfig, providerId: string): string[] {
  const trimmed = (llmConfig.customModels?.[providerId] || []).map((model) => model.trim()).filter(Boolean);
  return filterChatModelsForProvider(providerId, trimmed);
}

/** Returns user-selected visible models for a provider, intersecting with live available models when known. */
export function getVisibleModelsForProvider(p: ProviderStatus, llmConfig: LlmConfig): string[] {
  const vm = llmConfig.visibleModels;
  const mode = llmConfig.visibleModelModes?.[p.id];
  const liveModels = filterChatModelsForProvider(p.id, p.models || []);
  if (mode === 'auto' || (!mode && (p.id === 'codexCli' || p.id === 'antigravityCli'))) {
    return liveModels;
  }
  if (vm && Object.prototype.hasOwnProperty.call(vm, p.id)) {
    const selected = filterChatModelsForProvider(p.id, vm[p.id] || []);
    if (selected.length && liveModels.length) {
      const liveSet = new Set(liveModels);
      // 직접 추가한 모델은 서버 감지 목록에 없어도 사용자가 고른 모델이므로 유지한다.
      const custom = new Set(getCustomModelsForProvider(llmConfig, p.id));
      const validSelected = selected.filter((model) => liveSet.has(model) || custom.has(model));
      return validSelected.length > 0 ? validSelected : liveModels;
    }
    return selected.length > 0 || !isOllamaProviderId(p.id) || (vm[p.id] || []).length === 0
      ? selected
      : liveModels;
  }
  return liveModels;
}

/** Returns all selectable/filterable model candidates for the provider in settings. */
export function getAllCandidateModelsForProvider(p: ProviderStatus, llmConfig: LlmConfig): string[] {
  const saved = llmConfig.visibleModels?.[p.id] || [];
  const custom = getCustomModelsForProvider(llmConfig, p.id);
  return filterChatModelsForProvider(p.id, [...(p.models || []), ...saved, ...custom]);
}

/** Returns saved visible models that no longer exist in the provider's live model list. */
export function getUnavailableSavedModels(p: ProviderStatus, llmConfig: LlmConfig): string[] {
  if (!p.available || !p.models?.length) return [];
  const liveSet = new Set(p.models);
  const custom = new Set(getCustomModelsForProvider(llmConfig, p.id));
  const saved = filterChatModelsForProvider(p.id, llmConfig.visibleModels?.[p.id] || []);
  return Array.from(new Set(saved.filter((model) => !liveSet.has(model) && !custom.has(model))));
}

/** True when an explicitly selected Ollama model is a decision-only (/v1/systemone) model. */
export function isSelectedModelDecisionOnly(providerId: string, model: string): boolean {
  return isOllamaProviderId(providerId) && isOllamaDecisionModel(model);
}

/** True when an explicitly selected model is absent from the connected provider's live models and customModels. */
export function isSelectedModelUnavailable(
  p: ProviderStatus | undefined,
  model: string,
  customModels: string[] = [],
): boolean {
  const trimmed = (model || '').trim();
  if (!trimmed || !p?.available || !p.models?.length) return false;
  if (customModels.includes(trimmed)) return false;
  return !p.models.includes(trimmed);
}

export function isModelNotFoundError(error?: string): boolean {
  const text = (error || '').trim();
  if (!text) return false;
  return /\b404\b[^\n]{0,80}(?:model|모델)|model\s+["']?[^"'\s]+["']?\s+not\s+found|not_found_error|The model\s+[^\n]+\s+does not exist/i.test(text);
}

function formatModelNotFoundHint(): string {
  return ' 선택한 모델을 현재 공급자에서 찾을 수 없습니다(404). [모델 관리…]에서 모델 목록을 새로 고침하고 사용 가능한 모델로 다시 선택하세요.';
}

/** 모델 미존재(404) 또는 의사결정 전용 모델 오류에 대한 사용자 안내 문구를 반환한다. */
export function formatLlmSelectionHint(error?: string): string {
  const text = (error || '').trim();
  if (!text) return '';
  if (isDecisionOnlyModelError(text)) {
    return text.includes('모델 관리')
      ? ''
      : ' 의사결정 전용(/v1/systemone) 모델은 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요.';
  }
  return isModelNotFoundError(text) ? formatModelNotFoundHint() : '';
}
