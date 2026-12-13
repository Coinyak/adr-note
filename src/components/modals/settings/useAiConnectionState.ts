import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loginCodexSafe } from '../../../services/tauri/ai';
import type { LlmConfig, ProviderStatus } from '../../../types/adr';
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
  const setLlmConfigRef = useRef(setLlmConfig);
  const onToggleEnabledProviderRef = useRef(onToggleEnabledProvider);
  const onRefreshProvidersRef = useRef(onRefreshProviders);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    llmConfigRef.current = llmConfig;
    setLlmConfigRef.current = setLlmConfig;
    onToggleEnabledProviderRef.current = onToggleEnabledProvider;
    onRefreshProvidersRef.current = onRefreshProviders;
  }, [llmConfig, setLlmConfig, onToggleEnabledProvider, onRefreshProviders]);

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
      if (mountedRef.current) onToast('ChatGPT 연결을 완료했습니다.');
    } catch (error) {
      if (mountedRef.current) onToast(`ChatGPT 로그인 실패: ${String(error)}`);
    } finally {
      codexLoginBusyRef.current = false;
      if (mountedRef.current) setCodexLoginBusy(false);
    }
  }, [onToast]);

  const setProviderVisibleModels = useCallback((providerId: string, nextModels: string[]) => {
    const current = llmConfigRef.current;
    const resetModel =
      current.provider === providerId && current.model && !nextModels.includes(current.model);
    setLlmConfigRef.current({
      ...current,
      ...(resetModel ? { model: '' } : {}),
      visibleModels: {
        ...(current.visibleModels || {}),
        [providerId]: Array.from(new Set(nextModels)),
      },
      visibleModelModes: { ...(current.visibleModelModes || {}), [providerId]: 'manual' },
    });
  }, []);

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
  };
}

export type AiConnectionState = ReturnType<typeof useAiConnectionState>;
