import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import * as tauriMeddra from '../services/tauri/meddra';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import * as tauriAi from '../services/tauri/ai';
import { type PersistedSettings } from '../services/tauri/settings';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';


import type {
  ChatThread,
  DocStyle,
  LlmConfig,
  PatientInfoSet,
  PathBCase,
  ProviderStatus,
  UserRefItem,
  WritingSettings,
} from '../types/adr';
import { readSettingsBundle, useAppSettings } from '../workspace/useAppSettings';

const baseLlmConfig: LlmConfig = {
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
};

const providerStatus: ProviderStatus = {
  id: 'ollamaLocal',
  label: 'Ollama 로컬',
  category: 'ollama',
  installed: true,
  available: true,
  detail: '합성 연결',
  models: ['synthetic-model'],
};

const syntheticDocStyle: DocStyle = {
  font: 'gothic',
  size: 11,
  lineHeight: 2,
  align: 'justify',
};

const syntheticWritingSettings: WritingSettings = {
  format: 'prose',
  length: 'short',
  instructions: '  합성 지시  ',
};

const syntheticThreads: ChatThread[] = [{
  id: 'thread_synthetic',
  caseId: 'case_synthetic',
  title: '합성 대화',
  updatedAt: '2026-12-05',
  messages: [],
}];

const syntheticPatientSets: PatientInfoSet[] = [{
  id: 'set_synthetic',
  name: '합성 세트',
  fields: ['성명', '등록번호'],
}];

const syntheticPathB: PathBCase[] = [{
  id: 'pathb_synthetic',
  title: '합성 사례',
  emr: '합성 EMR',
  detail: '합성 본문',
  evalText: '합성 평가',
}];

const syntheticRefs: UserRefItem[] = [{
  id: 'ref_synthetic',
  name: '합성 참고자료',
  role: '지침',
  summary: '합성 요약',
}];

function syntheticSettings(overrides: Partial<PersistedSettings> = {}): PersistedSettings {
  return {
    onboardingDone: false,
    policy: 'academic',
    llmConfig: { ...baseLlmConfig, ollamaLocalUrl: 'http://127.0.0.1:9999' },
    reportConfig: { ...DEFAULT_REPORT_CONFIG, ending: 'polite' },
    docStyle: syntheticDocStyle,
    writingSettings: syntheticWritingSettings,
    chatThreads: syntheticThreads,
    patientInfoSets: syntheticPatientSets,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.documentElement.removeAttribute('data-theme');
});

describe('useAppSettings', () => {
  test('reads every persisted settings source as one bootstrap bundle', async () => {
    const rules = vi.spyOn(tauriSave, 'readStyleRulesSafe').mockResolvedValue('# rules');
    const dictionary = vi.spyOn(tauriSettings, 'readDictionarySafe').mockResolvedValue(['합성어']);
    const pathB = vi.spyOn(tauriSettings, 'readPathBCasesSafe').mockResolvedValue(syntheticPathB);
    const refs = vi.spyOn(tauriSettings, 'readWikiRefsSafe').mockResolvedValue(syntheticRefs);
    const settings = vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(syntheticSettings());

    await expect(readSettingsBundle()).resolves.toEqual({
      bundle: {
        savedRulesMd: '# rules',
        savedDict: ['합성어'],
        savedPathB: syntheticPathB,
        savedRefs: syntheticRefs,
        savedSettings: syntheticSettings(),
      },
      failures: [],
    });
    expect(rules).toHaveBeenCalledTimes(1);
    expect(dictionary).toHaveBeenCalledTimes(1);
    expect(pathB).toHaveBeenCalledTimes(1);
    expect(refs).toHaveBeenCalledTimes(1);
    expect(settings).toHaveBeenCalledTimes(1);
  });

  test('keeps the readable settings when a reference source fails', async () => {
    vi.spyOn(tauriSave, 'readStyleRulesSafe').mockResolvedValue('# rules');
    vi.spyOn(tauriSettings, 'readDictionarySafe').mockRejectedValue(new Error('사전 읽기 실패'));
    vi.spyOn(tauriSettings, 'readPathBCasesSafe').mockResolvedValue(syntheticPathB);
    vi.spyOn(tauriSettings, 'readWikiRefsSafe').mockResolvedValue(syntheticRefs);
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockResolvedValue(syntheticSettings());

    await expect(readSettingsBundle()).resolves.toEqual({
      bundle: {
        savedRulesMd: '# rules',
        savedDict: null,
        savedPathB: syntheticPathB,
        savedRefs: syntheticRefs,
        savedSettings: syntheticSettings(),
      },
      failures: ['dictionary'],
    });
  });

  test('reports a settings JSON read failure without substituting defaults', async () => {
    vi.spyOn(tauriSave, 'readStyleRulesSafe').mockResolvedValue(null);
    vi.spyOn(tauriSettings, 'readDictionarySafe').mockResolvedValue(null);
    vi.spyOn(tauriSettings, 'readPathBCasesSafe').mockResolvedValue(null);
    vi.spyOn(tauriSettings, 'readWikiRefsSafe').mockResolvedValue(null);
    vi.spyOn(tauriSettings, 'readSettingsSafe').mockRejectedValue(new Error('설정 읽기 실패'));

    const result = await readSettingsBundle();
    expect(result.bundle.savedSettings).toBeNull();
    expect(result.failures).toEqual(['settings']);
  });

  test('applies loaded settings in order and reports that onboarding should open', async () => {
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([providerStatus]);
    const order: string[] = [];
    const setReportConfig = vi.fn(() => { order.push('reportConfig'); });
    const setPolicy = vi.fn(() => { order.push('policy'); });
    const loadThreads = vi.fn(() => { order.push('threads'); });
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    let outcome!: ReturnType<typeof result.current.applyLoadedSettings>;
    await act(async () => {
      outcome = result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: '# ADR Note 자유 작성 규칙\n- [x] 합성 규칙',
          savedDict: ['합성어'],
          savedPathB: syntheticPathB,
          savedRefs: syntheticRefs,
          savedSettings: syntheticSettings(),
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [],
        loadThreads,
        setReportConfig,
        setPolicy,
        isCancelled: () => false,
      });
      await Promise.resolve();
    });

    expect(outcome.references.customDict).toEqual(['합성어']);
    expect(outcome.references.pathBCases).toEqual(syntheticPathB);
    expect(outcome.references.userRefs).toEqual(syntheticRefs);
    expect(setPolicy).toHaveBeenCalledWith('clinical');
    expect(setReportConfig).toHaveBeenCalledWith(expect.objectContaining({ ending: 'polite' }));
    expect(setReportConfig).toHaveBeenLastCalledWith(expect.objectContaining({
      customRules: [{ id: 'cr_disk_0', enabled: true, text: '합성 규칙' }],
    }));
    expect(loadThreads).toHaveBeenCalledWith(syntheticThreads);
    expect(order).toEqual(['reportConfig', 'policy', 'threads', 'reportConfig']);
    expect(result.current.docStyle).toEqual(syntheticDocStyle);
    expect(result.current.writingSettings).toEqual({
      format: 'prose',
      length: 'short',
      instructions: '합성 지시',
    });
    expect(result.current.patientInfoSets).toEqual(syntheticPatientSets);
    expect(outcome.shouldOpenOnboarding).toBe(true);
    expect(result.current.onboardingDoneRef.current).toBe(false);
    expect(outcome.loadedCfg.customRules).toEqual([
      { id: 'cr_disk_0', enabled: true, text: '합성 규칙' },
    ]);
    expect(result.current.latestSettingsRef.current).toEqual(expect.objectContaining({
      onboardingDone: false,
      policy: 'clinical',
      chatThreads: syntheticThreads,
      patientInfoSets: syntheticPatientSets,
      docStyle: syntheticDocStyle,
    }));
    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      policy: 'clinical',
      reportConfig: expect.objectContaining({ ending: 'polite' }),
    }));
    await waitFor(() => expect(result.current.providerStatuses).toEqual([providerStatus]));
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({
      ollamaLocalUrl: 'http://127.0.0.1:9999',
    }), { probeCliModels: false });
  });

  test('keeps onboarding closed when the persisted flag is set', async () => {
    vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    let rendered!: ReturnType<typeof renderHook<ReturnType<typeof useAppSettings>, unknown>>;
    await act(async () => {
      rendered = renderHook(() => useAppSettings({
        initialPolicy: 'clinical',
        initialReportConfig: DEFAULT_REPORT_CONFIG,
      }));
      await Promise.resolve();
    });
    const { result } = rendered;

    let shouldOpenOnboarding = true;
    await act(async () => {
      shouldOpenOnboarding = result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: null,
          savedDict: null,
          savedPathB: null,
          savedRefs: null,
          savedSettings: syntheticSettings({ onboardingDone: true, policy: 'clinical' }),
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [],
        loadThreads: vi.fn(),
        setReportConfig: vi.fn(),
        setPolicy: vi.fn(),
        isCancelled: () => false,
      }).shouldOpenOnboarding;
      await Promise.resolve();
    });

    expect(shouldOpenOnboarding).toBe(false);
    expect(result.current.onboardingDoneRef.current).toBe(true);
    expect(result.current.latestSettingsRef.current.onboardingDone).toBe(true);
  });

  test('persists local assets and the latest settings snapshot through their handlers', () => {
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    const saveDictionary = vi.spyOn(tauriSettings, 'saveDictionarySafe').mockResolvedValue(undefined);
    const saveRefs = vi.spyOn(tauriSettings, 'saveWikiRefsSafe').mockResolvedValue(undefined);
    const savePathB = vi.spyOn(tauriSettings, 'savePathBCasesSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    act(() => result.current.updateCustomDict(['합성어']));
    act(() => result.current.updateUserRefs(syntheticRefs));
    act(() => result.current.updatePathBCases(syntheticPathB));
    act(() => result.current.updateDocStyle(syntheticDocStyle));
    act(() => result.current.saveWritingSettings(syntheticWritingSettings));
    act(() => result.current.updatePatientInfoSets(syntheticPatientSets));

    expect(result.current.customDict).toEqual(['합성어']);
    expect(result.current.userRefs).toEqual(syntheticRefs);
    expect(result.current.pathBCases).toEqual(syntheticPathB);
    expect(result.current.docStyle).toEqual(syntheticDocStyle);
    expect(result.current.writingSettings.instructions).toBe('합성 지시');
    expect(result.current.patientInfoSets).toEqual(syntheticPatientSets);
    expect(saveDictionary).toHaveBeenCalledWith(['합성어']);
    expect(saveRefs).toHaveBeenCalledWith(syntheticRefs);
    expect(savePathB).toHaveBeenCalledWith(syntheticPathB);
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      docStyle: syntheticDocStyle,
      writingSettings: {
        format: 'prose',
        length: 'short',
        instructions: '합성 지시',
      },
      patientInfoSets: syntheticPatientSets,
    }));

    act(() => { void result.current.saveSettingsSnapshot(); });
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      docStyle: syntheticDocStyle,
      writingSettings: expect.objectContaining({ instructions: '합성 지시' }),
      patientInfoSets: syntheticPatientSets,
    }));
  });

  test('refuses to save a settings snapshot before persisted settings load', async () => {
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      waitForPersistedSettings: true,
    }));

    await expect(result.current.saveSettingsSnapshot()).rejects.toThrow(/불러오지 못해/);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('defers settings writes until hydration and then saves saved data plus the pending change', async () => {
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      waitForPersistedSettings: true,
    }));

    act(() => result.current.updateDocStyle(syntheticDocStyle));
    expect(saveSettings).not.toHaveBeenCalled();

    await act(async () => {
      result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: null,
          savedDict: null,
          savedPathB: null,
          savedRefs: null,
          savedSettings: syntheticSettings({ onboardingDone: true, policy: 'clinical' }),
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [],
        loadThreads: vi.fn(),
        setReportConfig: vi.fn(),
        setPolicy: vi.fn(),
        isCancelled: () => false,
      });
      await Promise.resolve();
    });

    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      docStyle: syntheticDocStyle,
      chatThreads: syntheticThreads,
    }));
    expect(result.current.latestSettingsRef.current.chatThreads).toEqual(syntheticThreads);
    await act(async () => { await result.current.saveSettingsSnapshot(); });
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  test('merges conversations created before hydration with the saved conversations', async () => {
    vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const loadThreads = vi.fn();
    const newThread: ChatThread = {
      id: 'thread_new_synthetic',
      caseId: 'case_new_synthetic',
      title: '시작 중 새 대화',
      updatedAt: '2026-12-14',
      messages: [],
    };
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      waitForPersistedSettings: true,
    }));

    await act(async () => {
      result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: null,
          savedDict: null,
          savedPathB: null,
          savedRefs: null,
          savedSettings: syntheticSettings({ onboardingDone: true, policy: 'clinical' }),
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [newThread],
        loadThreads,
        setReportConfig: vi.fn(),
        setPolicy: vi.fn(),
        isCancelled: () => false,
      });
      await Promise.resolve();
    });

    expect(loadThreads).toHaveBeenCalledWith([newThread, ...syntheticThreads]);
    expect(result.current.latestSettingsRef.current.chatThreads).toEqual([newThread, ...syntheticThreads]);
  });

  test('refreshes provider status and available update from bridge events', async () => {
    let listener: (() => void) | undefined;
    const update = { version: '9.9.9', notes: '합성 업데이트' };
    vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({
      supported: true,
      configured: true,
      tokenSaved: true,
      available: update,
    });
    vi.spyOn(tauriAi, 'listenCodexRuntimeUpdated').mockImplementation(async (callback) => {
      listener = callback;
      return () => { listener = undefined; };
    });
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([providerStatus]);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    await waitFor(() => expect(result.current.availableUpdate).toEqual(update));
    await waitFor(() => expect(listener).toBeDefined());
    act(() => result.current.probeInitialProviders(() => false));
    await waitFor(() => expect(result.current.providerStatuses).toEqual([providerStatus]));
    expect(detect).toHaveBeenLastCalledWith(baseLlmConfig, { probeCliModels: false });

    await act(async () => { listener?.(); });
    await waitFor(() => expect(detect).toHaveBeenCalledTimes(2));
    expect(detect).toHaveBeenLastCalledWith(baseLlmConfig, { probeCliModels: false });

    await act(async () => { await result.current.refreshProviders(); });
    expect(detect).toHaveBeenCalledTimes(3);
    expect(detect).toHaveBeenLastCalledWith(baseLlmConfig);
  });

  test('defers startup provider probe and app update check while deferStartupProbes is true', async () => {
    const checkUpdate = vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockResolvedValue({
      supported: true,
      configured: true,
      tokenSaved: true,
      available: null,
    });
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([providerStatus]);
    let deferStartupProbes = true;
    const { result, rerender } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      deferStartupProbes,
    }));

    act(() => result.current.probeInitialProviders(() => false));
    await Promise.resolve();
    expect(detect).not.toHaveBeenCalled();
    expect(checkUpdate).not.toHaveBeenCalled();

    deferStartupProbes = false;
    rerender();
    await waitFor(() => expect(checkUpdate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(detect).toHaveBeenCalledTimes(1));
    expect(detect).toHaveBeenCalledWith(baseLlmConfig, { probeCliModels: false });
  });

  test('updates the document theme attribute', () => {
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    act(() => result.current.setTheme('sage'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('clean');
  });

  test('debounces URL changes and probes immediately when enabled providers change', async () => {
    vi.useFakeTimers();
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    let rendered!: ReturnType<typeof renderHook<ReturnType<typeof useAppSettings>, unknown>>;
    await act(async () => {
      rendered = renderHook(() => useAppSettings({
        initialPolicy: 'clinical',
        initialReportConfig: DEFAULT_REPORT_CONFIG,
      }));
      await Promise.resolve();
    });
    const { result } = rendered;

    act(() => {
      result.current.updateLlmConfig({ ...baseLlmConfig, ollamaLocalUrl: 'http://127.0.0.1:9999' });
    });
    expect(detect).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(449);
      await Promise.resolve();
    });
    expect(detect).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({
      ollamaLocalUrl: 'http://127.0.0.1:9999',
    }));

    detect.mockClear();
    await act(async () => {
      result.current.updateLlmConfig({ ...baseLlmConfig, enabledProviders: ['ollamaLocal'] });
      await Promise.resolve();
    });
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({
      enabledProviders: ['ollamaLocal'],
    }));
  });

  test('keeps local state and defaults when settings reads or bridge calls fail', async () => {
    vi.spyOn(tauriSettings, 'checkAppUpdateSafe').mockRejectedValue(new Error('offline'));
    vi.spyOn(tauriSettings, 'saveSettingsSafe').mockRejectedValue(new Error('disk'));
    vi.spyOn(tauriSettings, 'saveDictionarySafe').mockRejectedValue(new Error('disk'));
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockRejectedValue(new Error('offline'));
    const workspacePath = vi.spyOn(tauriSettings, 'getWorkspacePathSafe').mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    act(() => result.current.updateCustomDict(['합성어']));
    act(() => result.current.updateDocStyle(syntheticDocStyle));
    expect(result.current.customDict).toEqual(['합성어']);
    expect(result.current.docStyle).toEqual(syntheticDocStyle);

    act(() => result.current.probeInitialProviders(() => false));
    await waitFor(() => expect(detect).toHaveBeenCalled());
    expect(result.current.providerStatuses).toEqual([]);

    act(() => result.current.loadWorkspacePath(() => false));
    await waitFor(() => expect(workspacePath).toHaveBeenCalled());
    expect(result.current.workspacePath).toBe('~/Documents/ADR_Workspace');

    let shouldOpenOnboarding = false;
    act(() => {
      shouldOpenOnboarding = result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: null,
          savedDict: null,
          savedPathB: null,
          savedRefs: null,
          savedSettings: null,
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [],
        loadThreads: vi.fn(),
        setReportConfig: vi.fn(),
        setPolicy: vi.fn(),
        isCancelled: () => false,
      }).shouldOpenOnboarding;
    });
    expect(shouldOpenOnboarding).toBe(true);
    expect(result.current.docStyle).toEqual(syntheticDocStyle);
    expect(result.current.writingSettings).toEqual({
      format: 'timeline',
      length: 'standard',
      instructions: '',
    });
  });

  test('ignores a provider probe that resolves after cancellation or a newer probe', async () => {
    let resolveFirst!: (value: ProviderStatus[]) => void;
    let resolveSecond!: (value: ProviderStatus[]) => void;
    let resolveCancelled!: (value: ProviderStatus[]) => void;
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe')
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveCancelled = resolve; }));
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    act(() => {
      result.current.probeInitialProviders(() => false);
      result.current.probeInitialProviders(() => false);
    });
    await act(async () => { resolveFirst([{ ...providerStatus, id: 'stale' }]); });
    expect(result.current.providerStatuses).toEqual([]);
    await act(async () => { resolveSecond([providerStatus]); });
    expect(result.current.providerStatuses).toEqual([providerStatus]);
    expect(detect).toHaveBeenCalledTimes(2);

    act(() => result.current.probeInitialProviders(() => true));
    await act(async () => { resolveCancelled([{ ...providerStatus, id: 'cancelled' }]); });
    expect(result.current.providerStatuses).toEqual([providerStatus]);
  });

  test('loads persisted MedDRA status, guards stale responses, and keeps per-language counts on import', async () => {
    let resolveFirst!: (value: tauriMeddra.MeddraStatus | null) => void;
    let resolveSecond!: (value: tauriMeddra.MeddraStatus | null) => void;
    const statusSpy = vi.spyOn(tauriMeddra, 'getMeddraStatusSafe')
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    expect(result.current.meddraStatus).toEqual({ koCount: 0, enCount: 0, totalCount: 0 });
    expect(result.current.meddraCount).toBe(0);

    act(() => {
      result.current.loadMeddraStatus(() => false);
      void result.current.refreshMeddraStatus();
    });
    expect(statusSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFirst({ koCount: 10, enCount: 0, totalCount: 10 });
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 0, enCount: 0, totalCount: 0 });

    await act(async () => {
      resolveSecond({ koCount: 72731, enCount: 72731, totalCount: 145462 });
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 72731, enCount: 72731, totalCount: 145462 });
    expect(result.current.meddraCount).toBe(145462);

    act(() => {
      result.current.applyMeddraImportCount('ko', 500);
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 500, enCount: 72731, totalCount: 73231 });
    expect(result.current.meddraCount).toBe(73231);

    act(() => {
      result.current.applyMeddraImportCount('en', 800);
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 500, enCount: 800, totalCount: 1300 });
    expect(result.current.meddraCount).toBe(1300);
  });

  test('preserves other-language counts in the total when one language is re-imported', async () => {
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValueOnce({
      koCount: 10,
      enCount: 5,
      totalCount: 20,
    });

    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    await act(async () => {
      await result.current.refreshMeddraStatus();
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 10, enCount: 5, totalCount: 20 });

    act(() => {
      result.current.applyMeddraImportCount('ko', 3);
    });
    expect(result.current.meddraStatus).toEqual({ koCount: 3, enCount: 5, totalCount: 13 });
  });

  test('persists and restores uiSettings and desk theme across reloads', async () => {
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);

    let rendered!: ReturnType<typeof renderHook<ReturnType<typeof useAppSettings>, unknown>>;
    await act(async () => {
      rendered = renderHook(() => useAppSettings({
        initialPolicy: 'clinical',
        initialReportConfig: DEFAULT_REPORT_CONFIG,
      }));
      await Promise.resolve();
    });
    const { result, unmount } = rendered;

    expect(result.current.uiSettings).toEqual({
      aiAuraStyle: 'mist',
      aiAuraIntensity: 'subtle',
      originTransition: 'deck',
    });
    expect(result.current.theme).toBe('clean');

    act(() => {
      result.current.updateUiSettings({
        aiAuraStyle: 'shards',
        aiAuraIntensity: 'vivid',
        originTransition: 'peel',
      });
      result.current.setTheme('sage');
    });

    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      uiSettings: { aiAuraStyle: 'shards', aiAuraIntensity: 'vivid', originTransition: 'peel' },
      theme: 'clean',
    }));
    unmount();

    let reloadedRendered!: ReturnType<typeof renderHook<ReturnType<typeof useAppSettings>, unknown>>;
    await act(async () => {
      reloadedRendered = renderHook(() => useAppSettings({
        initialPolicy: 'clinical',
        initialReportConfig: DEFAULT_REPORT_CONFIG,
      }));
      await Promise.resolve();
    });
    const reloaded = reloadedRendered;

    await act(async () => {
      reloaded.result.current.applyLoadedSettings({
        failures: [],
        saved: {
          savedRulesMd: null,
          savedDict: null,
          savedPathB: null,
          savedRefs: null,
          savedSettings: syntheticSettings({
            onboardingDone: true,
            policy: 'clinical',
            uiSettings: { aiAuraStyle: 'wave', aiAuraIntensity: 'vivid' } as unknown as PersistedSettings['uiSettings'],
            theme: 'warm',
          }),
        },
        currentReportConfig: DEFAULT_REPORT_CONFIG,
        currentChatThreads: [],
        loadThreads: vi.fn(),
        setReportConfig: vi.fn(),
        setPolicy: vi.fn(),
        isCancelled: () => false,
      });
      await Promise.resolve();
    });

    expect(reloaded.result.current.uiSettings).toEqual({
      aiAuraStyle: 'wave',
      aiAuraIntensity: 'vivid',
      originTransition: 'deck',
    });
    expect(reloaded.result.current.theme).toBe('clean');
    expect(document.documentElement.getAttribute('data-theme')).toBe('clean');
  });

  test('toggleEnabledProvider captured before config updates still reads latest llmConfig', async () => {
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const saveSettings = vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
    }));

    const staleToggle = result.current.toggleEnabledProvider;

    act(() => {
      result.current.updateLlmConfig({
        ...result.current.llmConfig,
        enabledProviders: ['openAiApi'],
      });
    });

    await act(async () => {
      await staleToggle('ollamaCloud', true);
    });

    expect(result.current.llmConfig.enabledProviders).toEqual(['openAiApi', 'ollamaCloud']);
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      llmConfig: expect.objectContaining({
        enabledProviders: ['openAiApi', 'ollamaCloud'],
      }),
    }));
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({
      enabledProviders: ['openAiApi', 'ollamaCloud'],
    }));
  });

});
