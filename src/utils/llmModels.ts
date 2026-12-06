import type { LlmConfig, ProviderKind, ProviderStatus } from '../types/adr';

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

/** Returns user-selected visible models for a provider, or all detected models if not explicitly filtered yet. */
export function getVisibleModelsForProvider(p: ProviderStatus, llmConfig: LlmConfig): string[] {
  const vm = llmConfig.visibleModels;
  const mode = llmConfig.visibleModelModes?.[p.id];
  if (mode === 'auto' || (!mode && (p.id === 'codexCli' || p.id === 'antigravityCli'))) {
    return Array.from(new Set(p.models || []));
  }
  if (vm && Object.prototype.hasOwnProperty.call(vm, p.id)) {
    const selected = Array.from(new Set(vm[p.id] || []));
    if (selected.length && p.models?.length) {
      return selected.some((model) => p.models.includes(model)) ? selected : Array.from(new Set([...selected, ...p.models]));
    }
    return selected;
  }
  return Array.from(new Set(p.models || []));
}

/** Returns all selectable/filterable model candidates for the provider in settings. */
export function getAllCandidateModelsForProvider(p: ProviderStatus, llmConfig: LlmConfig): string[] {
  const saved = llmConfig.visibleModels?.[p.id] || [];
  return Array.from(new Set([...(p.models || []), ...saved]));
}
