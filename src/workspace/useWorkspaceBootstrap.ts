import { useEffect, useRef, useState } from 'react';
import type { AdrCase, ChatThread, CustomRule, PolicyMode, ReportConfig, WorkflowStep } from '../types/adr';
import type { PersistedSettings } from '../services/tauri/settings';
import { loadCasesSafe } from '../services/tauri/save';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import {
  readSettingsBundle,
  type ApplyLoadedSettingsArgs,
  type SettingsBundle,
  type SettingsReadFailure,
} from './useAppSettings';
import { buildWorkspaceLoadError, getSavedWorkflowStep, parseSavedCases } from './workspaceBootstrap';

export interface WorkspaceBootstrapOptions {
  reportConfig: ReportConfig;
  chatThreads: ChatThread[];
  latestSettingsRef: { current: PersistedSettings };
  viewRef: { current: 'home' | 'editor' };
  showPrismIntroRef: { current: boolean };
  loadWorkspacePath: (isCancelled: () => boolean) => void;
  loadMeddraStatus: (isCancelled: () => boolean) => void;
  applyLoadedSettings: (args: ApplyLoadedSettingsArgs) => { loadedCfg: ReportConfig; shouldOpenOnboarding: boolean };
  applyLoadedReferences: (bundle: SettingsBundle, failures: readonly SettingsReadFailure[]) => CustomRule[] | null;
  probeInitialProviders: (isCancelled: () => boolean) => void;
  clearUrlProbeTimer: () => void;
  loadThreads: (threads: ChatThread[]) => void;
  setReportConfig: (config: ReportConfig) => void;
  setPolicy: (policy: PolicyMode) => void;
  setPendingOnboardingAfterIntro: (pending: boolean) => void;
  setSettingsMode: (mode: 'card' | 'detailed') => void;
  setActiveModal: (updater: (prev: string | null) => string | null) => void;
  showToast: (message: string) => void;
  mergeLoadedCasesLocal: (cases: AdrCase[]) => void;
  hasLocalCases: () => boolean;
  rewriteCasesLocal: (rewrite: (item: AdrCase) => AdrCase) => void;
  setCurCaseId: (id: string) => void;
  setCurStep: (step: WorkflowStep) => void;
}

/**
 * Owns the startup load of documents and persisted settings. The update prompt
 * stays disabled until both sources loaded without errors, and a retry applies
 * only the parts that have not been loaded yet so local work is preserved.
 */
export function useWorkspaceBootstrap(options: WorkspaceBootstrapOptions) {
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [workspaceLoadError, setWorkspaceLoadError] = useState<string | null>(null);
  const [retryingWorkspaceLoad, setRetryingWorkspaceLoad] = useState(false);
  const workspaceReadyRef = useRef(false);
  const retryingWorkspaceLoadRef = useRef(false);
  const casesLoadedRef = useRef(false);
  const settingsCoreLoadedRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const applyLoadedCases = (current: WorkspaceBootstrapOptions, savedJsons: string[] | null, activeCfg: ReportConfig) => {
    const parsedCases = parseSavedCases(savedJsons, activeCfg);
    if (parsedCases.length > 0) {
      const shouldSelectLoaded = !current.hasLocalCases() && current.viewRef.current === 'home';
      current.mergeLoadedCasesLocal(parsedCases);
      if (shouldSelectLoaded) {
        current.setCurCaseId(parsedCases[0].id);
        current.setCurStep(getSavedWorkflowStep(parsedCases[0]));
      }
    } else if (activeCfg !== current.reportConfig) {
      current.rewriteCasesLocal((c) => rebuildCaseTexts(c, activeCfg, false));
    }
  };

  const applyReferencePart = (
    current: WorkspaceBootstrapOptions,
    bundle: SettingsBundle,
    failures: SettingsReadFailure[],
    loadedCfg: ReportConfig,
  ): ReportConfig => {
    const loadedRules = current.applyLoadedReferences(bundle, failures);
    if (!loadedRules) return loadedCfg;
    const next = { ...loadedCfg, customRules: loadedRules };
    current.setReportConfig(next);
    return next;
  };

  useEffect(() => {
    const cancelled = { value: false };
    const current = optionsRef.current;
    current.loadWorkspacePath(() => cancelled.value);
    current.loadMeddraStatus(() => cancelled.value);
    void Promise.allSettled([loadCasesSafe(), readSettingsBundle()])
      .then(([casesResult, settingsResult]) => {
        if (cancelled.value) return;
        let loadedCfg = current.reportConfig;
        let settingsFailures: SettingsReadFailure[] = ['settings'];
        if (settingsResult.status === 'fulfilled') {
          const { bundle: saved, failures } = settingsResult.value;
          settingsFailures = failures;
          if (!failures.includes('settings')) {
            settingsCoreLoadedRef.current = true;
            const applied = current.applyLoadedSettings({
              saved,
              failures,
              currentReportConfig: current.reportConfig,
              currentChatThreads: current.chatThreads,
              loadThreads: current.loadThreads,
              setReportConfig: current.setReportConfig,
              setPolicy: current.setPolicy,
              isCancelled: () => cancelled.value,
            });
            loadedCfg = applied.loadedCfg;
            if (!saved.savedSettings?.llmConfig) {
              current.probeInitialProviders(() => cancelled.value);
            }
            if (applied.shouldOpenOnboarding) {
              if (current.showPrismIntroRef.current && current.viewRef.current === 'home') {
                current.setPendingOnboardingAfterIntro(true);
              } else {
                current.setSettingsMode('card');
                current.setActiveModal((prev) => prev ?? 'settings');
              }
            }
          } else {
            loadedCfg = applyReferencePart(current, saved, failures, loadedCfg);
            current.probeInitialProviders(() => cancelled.value);
          }
        } else {
          current.probeInitialProviders(() => cancelled.value);
        }

        let casesOk = false;
        if (casesResult.status === 'fulfilled') {
          casesOk = true;
          casesLoadedRef.current = true;
          applyLoadedCases(current, casesResult.value, loadedCfg);
        }

        const ready = casesOk && settingsFailures.length === 0;
        workspaceReadyRef.current = ready;
        setWorkspaceReady(ready);
        setWorkspaceLoadError(buildWorkspaceLoadError(casesOk, settingsFailures));
      });
    return () => {
      cancelled.value = true;
      current.clearUrlProbeTimer();
    };
  }, []);

  const retryWorkspaceLoad = async () => {
    if (retryingWorkspaceLoadRef.current) return;
    retryingWorkspaceLoadRef.current = true;
    setRetryingWorkspaceLoad(true);
    try {
      const current = optionsRef.current;
      const [casesResult, settingsResult] = await Promise.allSettled([loadCasesSafe(), readSettingsBundle()]);
      let casesOk = casesLoadedRef.current;
      let settingsFailures: SettingsReadFailure[] = settingsCoreLoadedRef.current ? [] : ['settings'];
      if (settingsResult.status === 'fulfilled') {
        const { bundle, failures } = settingsResult.value;
        settingsFailures = failures;
        if (!failures.includes('settings') && !settingsCoreLoadedRef.current) {
          settingsCoreLoadedRef.current = true;
          const applied = current.applyLoadedSettings({
            saved: bundle,
            failures,
            currentReportConfig: current.reportConfig,
            currentChatThreads: current.chatThreads,
            loadThreads: current.loadThreads,
            setReportConfig: current.setReportConfig,
            setPolicy: current.setPolicy,
            isCancelled: () => false,
          });
          if (applied.shouldOpenOnboarding && current.viewRef.current === 'home' && !current.showPrismIntroRef.current) {
            current.setSettingsMode('card');
            current.setActiveModal((prev) => prev ?? 'settings');
          }
        } else if (failures.includes('settings')) {
          applyReferencePart(current, bundle, failures, current.latestSettingsRef.current.reportConfig || current.reportConfig);
        } else {
          current.applyLoadedReferences(bundle, failures);
        }
      }
      if (casesResult.status === 'fulfilled') {
        casesOk = true;
        if (!casesLoadedRef.current) {
          casesLoadedRef.current = true;
          applyLoadedCases(current, casesResult.value, current.latestSettingsRef.current.reportConfig || current.reportConfig);
        }
      }
      const ready = casesOk && settingsFailures.length === 0;
      workspaceReadyRef.current = ready;
      setWorkspaceReady(ready);
      setWorkspaceLoadError(buildWorkspaceLoadError(casesOk, settingsFailures));
      if (ready) current.showToast('저장된 문서와 설정을 다시 불러왔습니다.');
      if (!ready && settingsFailures.includes('settings') && current.viewRef.current === 'home') {
        current.setSettingsMode('card');
        current.setActiveModal((prev) => prev ?? 'settings');
      }
    } catch {
      setWorkspaceLoadError('저장된 문서와 설정을 불러오지 못했습니다. 업데이트 전에 다시 불러와 주세요.');
    } finally {
      retryingWorkspaceLoadRef.current = false;
      setRetryingWorkspaceLoad(false);
    }
  };

  return {
    workspaceReady,
    workspaceReadyRef,
    workspaceLoadError,
    retryingWorkspaceLoad,
    retryWorkspaceLoad,
  };
}
