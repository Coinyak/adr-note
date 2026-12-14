import { useCallback, useEffect, useRef, useState } from 'react';
import { checkAppUpdateSafe, getWorkspacePathSafe, readDictionarySafe, readPathBCasesSafe, readSettingsSafe, readWikiRefsSafe, saveDictionarySafe, savePathBCasesSafe, saveSettingsSafe, saveWikiRefsSafe, type AppUpdateInfo, type PersistedSettings } from '../services/tauri/settings';
import { detectProvidersSafe, listenCodexRuntimeUpdated } from '../services/tauri/ai';
import { getMeddraStatusSafe, type MeddraStatus } from '../services/tauri/meddra';
import { readStyleRulesSafe } from '../services/tauri/save';
import { DEFAULT_DOC_STYLE } from '../data/seedCases';

import type {
  ChatThread,
  CustomRule,
  DeskTheme,
  DocStyle,
  LlmConfig,
  PathBCase,
  PatientInfoSet,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  UiSettings,
  UserRefItem,
  WritingSettings,
} from '../types/adr';
import { DEFAULT_WRITING_SETTINGS, normalizeWritingSettings } from '../utils/a4Writing';
import { DEFAULT_UI_SETTINGS, normalizeDeskTheme, normalizeUiSettings } from '../utils/aiEffects';
import { normalizeStoredEvaluationSettings } from '../utils/reportConfig';

export interface SettingsBundle {
  savedRulesMd: string | null;
  savedDict: string[] | null;
  savedPathB: PathBCase[] | null;
  savedRefs: UserRefItem[] | null;
  savedSettings: PersistedSettings | null;
}

/** Reads every persisted app setting in the same order as the workspace bootstrap. */
export async function readSettingsBundle(): Promise<SettingsBundle> {
  const [savedRulesMd, savedDict, savedPathB, savedRefs, savedSettings] = await Promise.all([
    readStyleRulesSafe(),
    readDictionarySafe(),
    readPathBCasesSafe(),
    readWikiRefsSafe(),
    readSettingsSafe(),
  ]);
  return { savedRulesMd, savedDict, savedPathB, savedRefs, savedSettings };
}

function parseStyleRulesMd(md: string): CustomRule[] {
  const rules: CustomRule[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s+(.+?)\s*$/);
    if (m) {
      rules.push({
        id: `cr_disk_${rules.length}`,
        enabled: m[1].toLowerCase() === 'x',
        text: m[2],
      });
    }
  }
  return rules;
}

export interface ApplyLoadedSettingsArgs {
  saved: SettingsBundle;
  /** App-owned evaluation state, read only to normalize and migrate persisted settings. */
  currentReportConfig: ReportConfig;
  currentChatThreads: ChatThread[];
  loadThreads: (threads: ChatThread[]) => void;
  setReportConfig: (config: ReportConfig) => void;
  setPolicy: (policy: PolicyMode) => void;
  /** The bootstrap effect's cancellation flag, used to ignore a late provider probe. */
  isCancelled: () => boolean;
}

export interface UseAppSettingsOptions {
  initialPolicy: PolicyMode;
  initialReportConfig: ReportConfig;
  deferStartupProbes?: boolean;
}

const EMPTY_MEDDRA_STATUS: MeddraStatus = { koCount: 0, enCount: 0, totalCount: 0 };

/**
 * Owns persisted app settings, local reference assets, provider probing, and update checks.
 * Case/document storage stays in useCaseWorkspace; evaluation policy state stays in App.
 */
export function useAppSettings({ initialPolicy, initialReportConfig, deferStartupProbes = false }: UseAppSettingsOptions) {
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [patientInfoSets, setPatientInfoSets] = useState<PatientInfoSet[]>([]);
  const [docStyle, setDocStyle] = useState<DocStyle>(DEFAULT_DOC_STYLE);
  const [writingSettings, setWritingSettings] = useState<WritingSettings>(DEFAULT_WRITING_SETTINGS);
  const [uiSettings, setUiSettings] = useState<UiSettings>(DEFAULT_UI_SETTINGS);
  const [customDict, setCustomDict] = useState<string[]>([]);
  const [userRefs, setUserRefs] = useState<UserRefItem[]>([]);
  const [pathBCases, setPathBCases] = useState<PathBCase[]>([]);
  const [meddraStatus, setMeddraStatus] = useState<MeddraStatus>(EMPTY_MEDDRA_STATUS);
  const meddraCount = meddraStatus.totalCount;
  const [workspacePath, setWorkspacePath] = useState('~/Documents/ADR_Workspace');
  const [llmConfig, setLlmConfig] = useState<LlmConfig>({
    provider: 'auto',
    model: '',
    ollamaLocalUrl: 'http://127.0.0.1:11434',
    ollamaCloudUrl: 'https://ollama.com',
    customBaseUrl: '',
    maskPhiForCloud: true,
    confirmPhiBeforeSend: false,
    enabledProviders: [],
    visibleModels: {},
    reasoningEffort: 'auto',
  });
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatus[]>([]);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);

  const onboardingDoneRef = useRef(false);
  const latestSettingsRef = useRef<PersistedSettings>({
    onboardingDone: false,
    policy: initialPolicy,
    llmConfig,
    reportConfig: initialReportConfig,
    docStyle,
    writingSettings,
    uiSettings,
    theme,
    chatThreads: [],
  });
  const llmConfigRef = useRef(llmConfig);
  llmConfigRef.current = llmConfig;
  const providerProbeSeqRef = useRef(0);
  const meddraStatusSeqRef = useRef(0);
  const urlProbeTimerRef = useRef<number | null>(null);
  const deferStartupProbesRef = useRef(deferStartupProbes);
  deferStartupProbesRef.current = deferStartupProbes;
  const pendingStartupProbeRef = useRef<{ config: LlmConfig; isCancelled: () => boolean } | null>(null);

  const updateCustomDict = (next: string[]) => {
    setCustomDict(next);
    saveDictionarySafe(next).catch(() => {});
  };

  const updateUserRefs = (next: UserRefItem[]) => {
    setUserRefs(next);
    saveWikiRefsSafe(next).catch(() => {});
  };

  const updatePathBCases = (next: PathBCase[]) => {
    setPathBCases(next);
    savePathBCasesSafe(next).catch(() => {});
  };

  const persistSettings = (patch: Partial<PersistedSettings> = {}) => {
    const next: PersistedSettings = {
      ...latestSettingsRef.current,
      onboardingDone: onboardingDoneRef.current,
      ...patch,
    };
    latestSettingsRef.current = next;
    saveSettingsSafe(next).catch(() => {});
  };

  const clearUrlProbeTimer = () => {
    if (urlProbeTimerRef.current) {
      window.clearTimeout(urlProbeTimerRef.current);
      urlProbeTimerRef.current = null;
    }
  };

  const probeProviders = useCallback((
    config: LlmConfig,
    isCancelled: () => boolean,
    options?: { probeCliModels?: boolean },
  ) => {
    const seq = ++providerProbeSeqRef.current;
    detectProvidersSafe(config, options)
      .then((list) => {
        if (!isCancelled() && seq === providerProbeSeqRef.current) setProviderStatuses(list);
      })
      .catch(() => {});
  }, []);

  const scheduleInitialProbe = (config: LlmConfig, isCancelled: () => boolean) => {
    if (deferStartupProbesRef.current) {
      pendingStartupProbeRef.current = { config, isCancelled };
      return;
    }
    pendingStartupProbeRef.current = null;
    probeProviders(config, isCancelled, { probeCliModels: false });
  };

  const probeInitialProviders = (isCancelled: () => boolean) => {
    scheduleInitialProbe(llmConfigRef.current, isCancelled);
  };

  const loadWorkspacePath = (isCancelled: () => boolean) => {
    getWorkspacePathSafe()
      .then((p) => { if (!isCancelled()) setWorkspacePath(p); })
      .catch(() => {});
  };

  const refreshMeddraStatus = useCallback(async (isCancelled?: () => boolean): Promise<MeddraStatus | null> => {
    const seq = ++meddraStatusSeqRef.current;
    try {
      const next = await getMeddraStatusSafe();
      if (!isCancelled?.() && seq === meddraStatusSeqRef.current && next) {
        setMeddraStatus(next);
      }
      return next;
    } catch {
      return null;
    }
  }, []);

  const loadMeddraStatus = (isCancelled: () => boolean) => {
    void refreshMeddraStatus(isCancelled);
  };

  const applyMeddraImportCount = useCallback((lang: 'ko' | 'en', count: number) => {
    meddraStatusSeqRef.current += 1;
    setMeddraStatus((prev) => {
      const previousCount = lang === 'ko' ? prev.koCount : prev.enCount;
      const koCount = lang === 'ko' ? count : prev.koCount;
      const enCount = lang === 'en' ? count : prev.enCount;
      return {
        koCount,
        enCount,
        totalCount: Math.max(0, prev.totalCount - previousCount + count),
      };
    });
  }, []);

  const refreshProviders = useCallback(async (overrideCfg?: LlmConfig) => {
    const target = overrideCfg ?? llmConfigRef.current;
    const seq = ++providerProbeSeqRef.current;
    try {
      const next = await detectProvidersSafe(target);
      if (seq === providerProbeSeqRef.current) setProviderStatuses(next);
    } catch {
      // Keep the last status when the provider probe fails.
    }
  }, []);

  const updateLlmConfig = (nextLlm: LlmConfig) => {
    const prev = llmConfigRef.current;
    const enabledChanged =
      JSON.stringify(nextLlm.enabledProviders || []) !== JSON.stringify(prev.enabledProviders || []);
    const urlChanged =
      nextLlm.ollamaLocalUrl !== prev.ollamaLocalUrl ||
      nextLlm.ollamaCloudUrl !== prev.ollamaCloudUrl ||
      nextLlm.customBaseUrl !== prev.customBaseUrl;
    llmConfigRef.current = nextLlm;
    setLlmConfig(nextLlm);
    persistSettings({ llmConfig: nextLlm });
    if (enabledChanged) {
      clearUrlProbeTimer();
      void refreshProviders(nextLlm);
    } else if (urlChanged) {
      if (urlProbeTimerRef.current) window.clearTimeout(urlProbeTimerRef.current);
      urlProbeTimerRef.current = window.setTimeout(() => {
        urlProbeTimerRef.current = null;
        void refreshProviders(nextLlm);
      }, 450);
    }
  };

  const toggleEnabledProvider = useCallback(async (id: string, enable: boolean) => {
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
    setLlmConfig(nextCfg);
    persistSettings({ llmConfig: nextCfg });
    clearUrlProbeTimer();
    await refreshProviders(nextCfg);
  }, [refreshProviders]);

  const updateDocStyle = (next: DocStyle) => {
    setDocStyle(next);
    persistSettings({ docStyle: next });
  };

  const saveWritingSettings = (draft: WritingSettings) => {
    const next = normalizeWritingSettings(draft);
    setWritingSettings(next);
    persistSettings({ writingSettings: next });
  };

  const updateUiSettings = (next: UiSettings) => {
    const normalized = normalizeUiSettings(next);
    setUiSettings(normalized);
    persistSettings({ uiSettings: normalized });
  };

  const updateTheme = (next: DeskTheme) => {
    const normalized = normalizeDeskTheme(next) ?? 'clean';
    setTheme(normalized);
    persistSettings({ theme: normalized });
  };

  const updatePatientInfoSets = (next: PatientInfoSet[]) => {
    setPatientInfoSets(next);
    persistSettings({ patientInfoSets: next });
  };

  const saveSettingsSnapshot = () => saveSettingsSafe({
    ...latestSettingsRef.current,
    onboardingDone: onboardingDoneRef.current,
  });

  /**
   * Applies the persisted settings payload at the bootstrap effect's original position.
   * Returns whether App should open the onboarding modal; App owns that UI state.
   */
  const applyLoadedSettings = ({
    saved,
    currentReportConfig,
    currentChatThreads,
    loadThreads,
    setReportConfig,
    setPolicy,
    isCancelled,
  }: ApplyLoadedSettingsArgs): { loadedCfg: ReportConfig; shouldOpenOnboarding: boolean } => {
    if (saved.savedDict && saved.savedDict.length > 0) setCustomDict(saved.savedDict);
    if (saved.savedPathB && saved.savedPathB.length > 0) setPathBCases(saved.savedPathB);
    if (saved.savedRefs && saved.savedRefs.length > 0) setUserRefs(saved.savedRefs);

    const savedSettings = saved.savedSettings;
    const normalizedEvaluation = normalizeStoredEvaluationSettings(
      savedSettings?.policy,
      savedSettings?.reportConfig,
      currentReportConfig,
    );
    let loadedCfg = normalizedEvaluation.reportConfig;
    setReportConfig(loadedCfg);
    let loadedLlm = llmConfig;
    if (savedSettings?.llmConfig) {
      loadedLlm = { ...llmConfig, ...savedSettings.llmConfig };
      setLlmConfig(loadedLlm);
      scheduleInitialProbe(loadedLlm, isCancelled);
    }
    const loadedPolicy = normalizedEvaluation.policy;
    setPolicy(loadedPolicy);
    const loadedDocStyle = savedSettings?.docStyle ? { ...DEFAULT_DOC_STYLE, ...savedSettings.docStyle } : docStyle;
    if (savedSettings?.docStyle) {
      setDocStyle(loadedDocStyle);
    }
    const loadedWritingSettings = normalizeWritingSettings(savedSettings?.writingSettings);
    setWritingSettings(loadedWritingSettings);
    const loadedUiSettings = normalizeUiSettings(savedSettings?.uiSettings);
    setUiSettings(loadedUiSettings);
    const loadedTheme = normalizeDeskTheme(savedSettings?.theme);
    if (loadedTheme) {
      setTheme(loadedTheme);
    }
    const loadedThreads =
      savedSettings?.chatThreads && Array.isArray(savedSettings.chatThreads)
        ? savedSettings.chatThreads
        : currentChatThreads;
    if (savedSettings?.chatThreads && Array.isArray(savedSettings.chatThreads)) {
      loadThreads(savedSettings.chatThreads);
    }
    let shouldOpenOnboarding = false;
    if (savedSettings?.onboardingDone) {
      onboardingDoneRef.current = true;
    } else {
      shouldOpenOnboarding = true;
    }
    const loadedPatientInfoSets = Array.isArray(savedSettings?.patientInfoSets) ? savedSettings.patientInfoSets : [];
    setPatientInfoSets(loadedPatientInfoSets);
    latestSettingsRef.current = {
      patientInfoSets: loadedPatientInfoSets,
      onboardingDone: onboardingDoneRef.current,
      policy: loadedPolicy,
      llmConfig: loadedLlm,
      reportConfig: loadedCfg,
      docStyle: loadedDocStyle,
      writingSettings: loadedWritingSettings,
      uiSettings: loadedUiSettings,
      theme: loadedTheme ?? latestSettingsRef.current.theme ?? 'clean',
      chatThreads: loadedThreads,
    };

    if (saved.savedRulesMd) {
      const parsedRules = parseStyleRulesMd(saved.savedRulesMd);
      if (parsedRules.length > 0) {
        loadedCfg = { ...loadedCfg, customRules: parsedRules };
        latestSettingsRef.current = { ...latestSettingsRef.current, reportConfig: loadedCfg };
        setReportConfig(loadedCfg);
      }
    }
    if (normalizedEvaluation.migratedLegacyAcademic) {
      const normalizedSettings: PersistedSettings = {
        ...latestSettingsRef.current,
        policy: loadedPolicy,
        reportConfig: loadedCfg,
      };
      latestSettingsRef.current = normalizedSettings;
      saveSettingsSafe(normalizedSettings).catch(() => {});
    }
    return { loadedCfg, shouldOpenOnboarding };
  };

  useEffect(() => {
    if (deferStartupProbes) return;
    const pending = pendingStartupProbeRef.current;
    if (!pending) return;
    pendingStartupProbeRef.current = null;
    probeProviders(pending.config, pending.isCancelled, { probeCliModels: false });
  }, [deferStartupProbes, probeProviders]);

  useEffect(() => {
    if (deferStartupProbes) return;
    let cancelled = false;
    void checkAppUpdateSafe().then((status) => { if (!cancelled && status.available) setAvailableUpdate(status.available); }).catch(() => {});
    return () => { cancelled = true; };
  }, [deferStartupProbes]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenCodexRuntimeUpdated(() => {
      probeProviders(llmConfigRef.current, () => disposed, { probeCliModels: false });
    }).then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [probeProviders]);

  useEffect(() => {
    const timer = window.setInterval(() => { void refreshProviders(); }, 24 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [refreshProviders]);

  return {
    theme,
    setTheme: updateTheme,
    autosaveOn,
    setAutosaveOn,
    patientInfoSets,
    updatePatientInfoSets,
    docStyle,
    updateDocStyle,
    writingSettings,
    saveWritingSettings,
    uiSettings,
    updateUiSettings,
    customDict,
    updateCustomDict,
    userRefs,
    updateUserRefs,
    pathBCases,
    updatePathBCases,
    meddraCount,
    meddraStatus,
    loadMeddraStatus,
    refreshMeddraStatus,
    applyMeddraImportCount,
    workspacePath,
    loadWorkspacePath,
    llmConfig,
    updateLlmConfig,
    toggleEnabledProvider,
    providerStatuses,
    refreshProviders,
    workspaceLoaded,
    setWorkspaceLoaded,
    availableUpdate,
    setAvailableUpdate,
    onboardingDoneRef,
    latestSettingsRef,
    persistSettings,
    saveSettingsSnapshot,
    applyLoadedSettings,
    probeInitialProviders,
    clearUrlProbeTimer,
  };
}
