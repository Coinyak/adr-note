import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loginCodexSafe } from '../../../services/tauri/ai';
import type { LlmConfig, ProviderStatus } from '../../../types/adr';
import { getVisibleModelsForProvider } from '../../../utils/llmModels';
import { formatDecisionOnlyModelError, isOllamaDecisionModel, isOllamaProviderId } from '../../../utils/ollamaModels';
import { createSecretKeyHandlers } from './settingsUtils';

interface UseAiConnectionStateOptions {
  isAiPanelActive: boolean;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  onToggleEnabledProvider?: (id: string, enable: boolean) => Promise<void> | void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: (overrideCfg?: LlmConfig) => Promise<void>;
  onToast: (message: string) => void;
}

/**
 * Owns AI connection inputs (unsaved API key drafts, model filter, custom model
 * drafts) and async provider probing / Codex login across tab switches.
 */
export function useAiConnectionState({
  isAiPanelActive,
  llmConfig,
  setLlmConfig,
  onToggleEnabledProvider,
  providerStatuses,
  onRefreshProviders,
  onToast,
}: UseAiConnectionStateOptions) {
  const llmConfigRef = useRef(llmConfig);
  const providerStatusesRef = useRef(providerStatuses);
  const setLlmConfigRef = useRef(setLlmConfig);
  const onToggleEnabledProviderRef = useRef(onToggleEnabledProvider);
  const onRefreshProvidersRef = useRef(onRefreshProviders);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    llmConfigRef.current = llmConfig;
    providerStatusesRef.current = providerStatuses;
    setLlmConfigRef.current = setLlmConfig;
    onToggleEnabledProviderRef.current = onToggleEnabledProvider;
    onRefreshProvidersRef.current = onRefreshProviders;
  }, [llmConfig, providerStatuses, setLlmConfig, onToggleEnabledProvider, onRefreshProviders]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [codexLoginBusy, setCodexLoginBusy] = useState(false);
  const codexLoginBusyRef = useRef(false);
  const [openAiKey, setOpenAiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [openRouterKey, setOpenRouterKey] = useState('');
  const [ollamaCloudKey, setOllamaCloudKey] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [modelFilterQ, setModelFilterQ] = useState('');
  const [customModelDrafts, setCustomModelDrafts] = useState<Record<string, string>>({});
  const [busyProviderIds, setBusyProviderIds] = useState<Record<string, boolean>>({});
  const [refreshingProviders, setRefreshingProviders] = useState(false);

  useEffect(() => {
    if (isAiPanelActive) {
      onRefreshProvidersRef.current().catch(() => {});
    }
  }, [isAiPanelActive]);

  const { saveKeyWithToast, removeKeyWithToast } = createSecretKeyHandlers(
    onToast,
    () => mountedRef.current,
  );

  const toggleEnabledProvider = useCallback(async (id: string, enable: boolean) => {
    setBusyProviderIds((prev) => ({ ...prev, [id]: true }));
    try {
      if (onToggleEnabledProviderRef.current) {
        await onToggleEnabledProviderRef.current(id, enable);
        return;
      }
      const current = llmConfigRef.current;
      const cur = current.enabledProviders || [];
      const nextEnabled = enable
        ? Array.from(new Set([...cur, id]))
        : cur.filter((x) => x !== id);
      const resetActive = !enable && current.provider === id;
      const nextCfg: LlmConfig = {
        ...current,
        enabledProviders: nextEnabled,
        ...(resetActive ? { provider: 'auto', model: '' } : {}),
      };
      llmConfigRef.current = nextCfg;
      setLlmConfigRef.current(nextCfg);
      await onRefreshProvidersRef.current(nextCfg);
    } finally {
      if (mountedRef.current) {
        setBusyProviderIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, []);

  const refreshProvidersWithState = useCallback(async () => {
    if (refreshingProviders) return;
    setRefreshingProviders(true);
    try {
      await onRefreshProvidersRef.current();
    } finally {
      if (mountedRef.current) setRefreshingProviders(false);
    }
  }, [refreshingProviders]);

  const connectCodex = useCallback(async () => {
    if (codexLoginBusyRef.current) return;
    codexLoginBusyRef.current = true;
    setCodexLoginBusy(true);
    onToast('ChatGPT 로그인 준비 중입니다. 브라우저가 열리면 로그인을 완료해 주세요.');
    try {
      await loginCodexSafe();
      const current = llmConfigRef.current;
      const next: LlmConfig = {
        ...current,
        provider: 'codexCli',
        model: '',
        enabledProviders: Array.from(new Set([...(current.enabledProviders || []), 'codexCli'])),
      };
      setLlmConfigRef.current(next);
      await onRefreshProvidersRef.current(next);
      onToast('ChatGPT 연결을 완료했습니다.');
    } catch (error) {
      onToast(`ChatGPT 로그인 실패: ${String(error)}`);
    } finally {
      codexLoginBusyRef.current = false;
      if (mountedRef.current) setCodexLoginBusy(false);
    }
  }, [onToast]);

  const setProviderVisibleModels = useCallback((providerId: string, nextModels: string[], toggledModel?: string) => {
    const current = llmConfigRef.current;
    const uniqueNext = Array.from(new Set(nextModels.map((model) => model.trim()).filter(Boolean)));
    const resetModel =
      current.provider === providerId && current.model && !uniqueNext.includes(current.model);
    // 다른 라이브 모델을 해제하거나 자동 모드에서 토글할 때 직접 추가 모델이 함께 지워지지 않게 한다.
    const prevCustom = current.customModels?.[providerId] || [];
    const nextCustom = toggledModel
      ? prevCustom.filter((model) => model !== toggledModel || uniqueNext.includes(model))
      : prevCustom.filter((model) => uniqueNext.includes(model));
    setLlmConfigRef.current({
      ...current,
      ...(resetModel ? { model: '' } : {}),
      visibleModels: {
        ...(current.visibleModels || {}),
        [providerId]: uniqueNext,
      },
      customModels: {
        ...(current.customModels || {}),
        [providerId]: nextCustom,
      },
      visibleModelModes: { ...(current.visibleModelModes || {}), [providerId]: 'manual' },
    });
  }, []);

  /** 직접 입력한 모델명을 표시 목록과 별도 보존 목록에 함께 추가한다. */
  const addProviderCustomModel = useCallback((providerId: string, model: string) => {
    const trimmed = model.trim();
    if (!trimmed) return;
    if (isOllamaProviderId(providerId) && isOllamaDecisionModel(trimmed)) {
      onToast(formatDecisionOnlyModelError(trimmed));
      return;
    }
    const current = llmConfigRef.current;
    const hasExplicitVisible = Boolean(
      current.visibleModels && Object.prototype.hasOwnProperty.call(current.visibleModels, providerId),
    );
    const providerStatus = providerStatusesRef.current.find((p) => p.id === providerId);
    const currentVisible = hasExplicitVisible
      ? current.visibleModels?.[providerId] || []
      : providerStatus
        ? getVisibleModelsForProvider(providerStatus, current)
        : [];
    const nextVisible = Array.from(new Set([...currentVisible, trimmed]));
    const nextCustom = Array.from(new Set([...(current.customModels?.[providerId] || []), trimmed]));
    setLlmConfigRef.current({
      ...current,
      visibleModels: { ...(current.visibleModels || {}), [providerId]: nextVisible },
      customModels: { ...(current.customModels || {}), [providerId]: nextCustom },
      visibleModelModes: { ...(current.visibleModelModes || {}), [providerId]: 'manual' },
    });
  }, [onToast]);

  const connectedProviders = providerStatuses.filter((p) => p.available);
  const selectableProviders = providerStatuses.filter(
    (p) => p.available || p.id === llmConfig.provider,
  );

  return {
    codexLoginBusy,
    openAiKey,
    setOpenAiKey,
    anthropicKey,
    setAnthropicKey,
    geminiKey,
    setGeminiKey,
    openRouterKey,
    setOpenRouterKey,
    ollamaCloudKey,
    setOllamaCloudKey,
    customApiKey,
    setCustomApiKey,
    modelFilterQ,
    setModelFilterQ,
    customModelDrafts,
    setCustomModelDrafts,
    busyProviderIds,
    refreshingProviders,
    connectedProviders,
    selectableProviders,
    saveKeyWithToast,
    removeKeyWithToast,
    toggleEnabledProvider,
    refreshProvidersWithState,
    connectCodex,
    setProviderVisibleModels,
    addProviderCustomModel,
  };
}

export type AiConnectionState = ReturnType<typeof useAiConnectionState>;
