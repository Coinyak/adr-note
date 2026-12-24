import { useCallback, useEffect, useRef, useState } from 'react';
import { checkAppUpdateSafe, getWorkspacePathSafe, readDictionarySafe, readPathBCasesSafe, readSettingsSafe, readWikiRefsSafe, saveSettingsSafe, type AppUpdateInfo, type PersistedSettings } from '../services/tauri/settings';
import { detectProvidersSafe, listenCodexRuntimeUpdated } from '../services/tauri/ai';
import { getMeddraStatusSafe, type MeddraStatus } from '../services/tauri/meddra';
import { readStyleRulesSafe } from '../services/tauri/save';
import { useReferencePersistence } from './useReferencePersistence';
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

export type SettingsReadFailure = 'rules' | 'dictionary' | 'pathB' | 'refs' | 'settings';

export interface SettingsBundleReadResult {
  bundle: SettingsBundle;
  /** Persisted sources that could not be read. Empty means the bundle is complete. */
  failures: SettingsReadFailure[];
}

/**
 * Reads every persisted app setting in the same order as the workspace bootstrap.
 * A single failed source must not discard the values that were read successfully, so each
 * source is settled independently and callers decide whether a partial bundle is safe.
 */
export async function readSettingsBundle(): Promise<SettingsBundleReadResult> {
  const [rules, dictionary, pathB, refs, settings] = await Promise.allSettled([
    readStyleRulesSafe(),
    readDictionarySafe(),
    readPathBCasesSafe(),
    readWikiRefsSafe(),
    readSettingsSafe(),
  ]);
  const failures: SettingsReadFailure[] = [];
  const take = <T>(result: PromiseSettledResult<T>, label: SettingsReadFailure, fallback: T): T => {
    if (result.status === 'fulfilled') return result.value;
    failures.push(label);
    return fallback;
  };
  return {
    bundle: {
      savedRulesMd: take(rules, 'rules', null),
      savedDict: take(dictionary, 'dictionary', null),
      savedPathB: take(pathB, 'pathB', null),
      savedRefs: take(refs, 'refs', null),
      savedSettings: take(settings, 'settings', null),
    },
    failures,
  };
}

/** Keeps the newer copy of a thread/set and appends items that only exist in the other list. */
function mergeById<T extends { id: string }>(primary: T[], secondary: T[]): T[] {
  const seen = new Set(primary.map((item) => item.id));
  return [...primary, ...secondary.filter((item) => !seen.has(item.id))];
}


export interface ApplyLoadedSettingsArgs {
  saved: SettingsBundle;
  failures?: readonly SettingsReadFailure[];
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
  /**
   * The app bootstrap reads settings outside this hook. Until applyLoadedSettings
   * runs, user changes are queued instead of overwriting saved data with defaults.
   */
  waitForPersistedSettings?: boolean;
}

const EMPTY_MEDDRA_STATUS: MeddraStatus = { koCount: 0, enCount: 0, totalCount: 0 };

/**
 * Owns persisted app settings, local reference assets, provider probing, and update checks.
 * Case/document storage stays in useCaseWorkspace; evaluation policy state stays in App.
 */
export function useAppSettings({ initialPolicy, initialReportConfig, deferStartupProbes = false, waitForPersistedSettings = false }: UseAppSettingsOptions) {
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [patientInfoSets, setPatientInfoSets] = useState<PatientInfoSet[]>([]);
  const [docStyle, setDocStyle] = useState<DocStyle>(DEFAULT_DOC_STYLE);
  const [writingSettings, setWritingSettings] = useState<WritingSettings>(DEFAULT_WRITING_SETTINGS);
  const [uiSettings, setUiSettings] = useState<UiSettings>(DEFAULT_UI_SETTINGS);
  const {
    customDict,
    userRefs,
    pathBCases,
    loadedRulesRef,
    updateCustomDict,
    updateUserRefs,
    updatePathBCases,
    updateStyleRules,
    applyLoadedReferences: applyReferenceBundle,
  } = useReferencePersistence({ waitForPersistedSettings });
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
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);

  const onboardingDoneRef = useRef(false);
  /** Becomes true only after the persisted settings JSON was read (or confirmed absent). */
  const settingsLoadedRef = useRef(!waitForPersistedSettings);
  /** Settings changed before hydration are replayed instead of overwriting disk with defaults. */
  const pendingSettingsPatchesRef = useRef<Partial<PersistedSettings>>({});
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

  const persistSettings = useCallback((patch: Partial<PersistedSettings> = {}) => {
    // 앱을 열 때 규칙 파일이 설정의 공통 규칙보다 우선하므로, 바뀐 규칙 목록은 항상 두 곳에 함께 쓴다.
    const customRules = patch.reportConfig?.customRules;
    if (customRules && customRules !== latestSettingsRef.current.reportConfig?.customRules) updateStyleRules(customRules);
    if (!settingsLoadedRef.current) {
      // Keep the user's change in memory and replay it after the persisted settings load.
      // Writing now would replace saved conversations and preferences with bootstrap defaults.
      // The next edit builds on latestSettingsRef, so it must already include this one.
      pendingSettingsPatchesRef.current = { ...pendingSettingsPatchesRef.current, ...patch };
      latestSettingsRef.current = { ...latestSettingsRef.current, ...patch };
      return;
    }
    const next: PersistedSettings = {
      ...latestSettingsRef.current,
      onboardingDone: onboardingDoneRef.current,
      ...patch,
    };
    latestSettingsRef.current = next;
    saveSettingsSafe(next).catch(() => {});
  }, [updateStyleRules]);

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
  }, [persistSettings, refreshProviders]);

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

  const saveSettingsSnapshot = () => {
    if (!settingsLoadedRef.current) {
      return Promise.reject(new Error('설정을 아직 불러오지 못해 저장할 수 없습니다.'));
    }
    return saveSettingsSafe({
      ...latestSettingsRef.current,
      onboardingDone: onboardingDoneRef.current,
    });
  };

  /** Applies each successfully read reference source without overwriting local edits. */
  const applyLoadedReferences = useCallback((saved: SettingsBundle, failures: readonly SettingsReadFailure[]) => {
    const { loadedRules } = applyReferenceBundle(saved, failures ?? []);
    if (loadedRules) {
      const nextCfg = { ...(latestSettingsRef.current.reportConfig ?? initialReportConfig), customRules: loadedRules };
      latestSettingsRef.current = { ...latestSettingsRef.current, reportConfig: nextCfg };
    }
    return loadedRules;
  }, [applyReferenceBundle, initialReportConfig]);

  /**
   * Applies the persisted settings payload at the bootstrap effect's original position.
   * Returns whether App should open the onboarding modal; App owns that UI state.
   */
  const applyLoadedSettings = ({
    saved,
    failures,
    currentReportConfig,
    currentChatThreads,
    loadThreads,
    setReportConfig,
    setPolicy,
    isCancelled,
  }: ApplyLoadedSettingsArgs): {
    loadedCfg: ReportConfig;
    shouldOpenOnboarding: boolean;
    references: {
      customDict: string[];
      userRefs: UserRefItem[];
      pathBCases: PathBCase[];
      loadedRules: CustomRule[] | null;
    };
  } => {
    const savedSettings = saved.savedSettings;
    const pending = pendingSettingsPatchesRef.current;
    pendingSettingsPatchesRef.current = {};
    const patched = <K extends keyof PersistedSettings>(key: K, loaded: PersistedSettings[K]): PersistedSettings[K] =>
      Object.prototype.hasOwnProperty.call(pending, key) ? (pending[key] as PersistedSettings[K]) : loaded;

    const normalizedEvaluation = normalizeStoredEvaluationSettings(
      savedSettings?.policy,
      savedSettings?.reportConfig,
      currentReportConfig,
    );
    let loadedCfg = patched('reportConfig', normalizedEvaluation.reportConfig) ?? normalizedEvaluation.reportConfig;
    setReportConfig(loadedCfg);
    let loadedLlm = llmConfig;
    const settingsLlm = savedSettings?.llmConfig
      ? { ...llmConfig, ...savedSettings.llmConfig }
      : llmConfig;
    if (savedSettings?.llmConfig) {
      loadedLlm = settingsLlm;
      scheduleInitialProbe(loadedLlm, isCancelled);
    }
    if (savedSettings?.llmConfig || pending.llmConfig) {
      loadedLlm = patched('llmConfig', settingsLlm) ?? settingsLlm;
      setLlmConfig(loadedLlm);
    }
    const loadedPolicy = normalizedEvaluation.policy;
    setPolicy(loadedPolicy);
    const loadedDocStyle = patched('docStyle', savedSettings?.docStyle ? { ...DEFAULT_DOC_STYLE, ...savedSettings.docStyle } : docStyle) ?? docStyle;
    if (savedSettings?.docStyle || pending.docStyle) {
      setDocStyle(loadedDocStyle);
    }
    const loadedWritingSettings = normalizeWritingSettings(patched('writingSettings', savedSettings?.writingSettings));
    setWritingSettings(loadedWritingSettings);
    const loadedUiSettings = normalizeUiSettings(patched('uiSettings', savedSettings?.uiSettings));
    setUiSettings(loadedUiSettings);
    const loadedTheme = normalizeDeskTheme(patched('theme', savedSettings?.theme));
    if (loadedTheme) {
      setTheme(loadedTheme);
    }
    const savedThreads = savedSettings?.chatThreads && Array.isArray(savedSettings.chatThreads) ? savedSettings.chatThreads : [];
    const pendingThreads = Array.isArray(pending.chatThreads) ? pending.chatThreads : [];
    const threadsWereLoaded = Boolean(savedSettings?.chatThreads) || pendingThreads.length > 0;
    const loadedThreads = threadsWereLoaded
      ? mergeById(mergeById(pendingThreads, currentChatThreads), savedThreads)
      : currentChatThreads;
    if (threadsWereLoaded) {
      loadThreads(loadedThreads);
    }
    let shouldOpenOnboarding = false;
    if (patched('onboardingDone', Boolean(savedSettings?.onboardingDone))) {
      onboardingDoneRef.current = true;
    } else {
      shouldOpenOnboarding = true;
    }
    const savedPatientInfoSets = Array.isArray(savedSettings?.patientInfoSets) ? savedSettings.patientInfoSets : [];
    const loadedPatientInfoSets = Array.isArray(pending.patientInfoSets)
      ? mergeById(pending.patientInfoSets, savedPatientInfoSets)
      : savedPatientInfoSets;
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
    // From here on a user-visible settings change can be persisted without replacing saved data.
    settingsLoadedRef.current = true;
    const references = applyReferenceBundle(saved, failures ?? []);
    const loadedRules = references.loadedRules;
    if (loadedRules) {
      loadedCfg = { ...loadedCfg, customRules: loadedRules };
      latestSettingsRef.current = { ...latestSettingsRef.current, reportConfig: loadedCfg };
      setReportConfig(loadedCfg);
    }
    if (Object.keys(pending).length > 0 || normalizedEvaluation.migratedLegacyAcademic) {
      const normalizedSettings: PersistedSettings = {
        ...latestSettingsRef.current,
        onboardingDone: onboardingDoneRef.current,
      };
      latestSettingsRef.current = normalizedSettings;
      saveSettingsSafe(normalizedSettings).catch(() => {});
    }
    return { loadedCfg, shouldOpenOnboarding, references };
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
    applyLoadedReferences,
    loadedRulesRef,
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
