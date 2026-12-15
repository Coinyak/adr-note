import type { LlmConfig, ProviderStatus } from '../types/adr';
import { getCustomModelsForProvider, getUnavailableSavedModels } from './llmModels';

export function createModelVisibilityLookup(provider: ProviderStatus, llmConfig: LlmConfig) {
  return {
    unavailableSet: new Set(getUnavailableSavedModels(provider, llmConfig)),
    customSet: new Set(getCustomModelsForProvider(llmConfig, provider.id)),
  };
}

export function resolveModelVisibilityItem(args: {
  provider: ProviderStatus;
  model: string;
  llmConfig: LlmConfig;
  selected: string[];
  unavailableSet: Set<string>;
  customSet: Set<string>;
}) {
  const { provider, model, llmConfig, selected, unavailableSet, customSet } = args;
  const savedChecked = (llmConfig.visibleModels?.[provider.id] || []).includes(model);
  const mode = llmConfig.visibleModelModes?.[provider.id];
  const isAutoMode = mode === 'auto' || (!mode && (provider.id === 'codexCli' || provider.id === 'antigravityCli'));
  const isCustom = customSet.has(model);
  const checked = selected.includes(model) || (!isAutoMode && savedChecked);
  const isMissingOnServer = !isCustom && (unavailableSet.has(model) || (provider.available && provider.models.length > 0 && !provider.models.includes(model)));
  return {
    checked,
    suffix: isCustom ? ' (직접 추가)' : isMissingOnServer ? ' (서버 미확인)' : '',
  };
}

export function selectAllVisibleModels(provider: ProviderStatus, customSet: Set<string>): string[] {
  return Array.from(new Set([...(provider.models || []), ...customSet]));
}

export function toggleVisibleModel(args: {
  model: string;
  checked: boolean;
  selected: string[];
  unavailableSet: Set<string>;
}): string[] {
  return args.checked
    ? [...args.selected.filter((item) => !args.unavailableSet.has(item)), args.model]
    : args.selected.filter((x) => x !== args.model);
}
