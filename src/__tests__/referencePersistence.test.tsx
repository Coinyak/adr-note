import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as tauriAi from '../services/tauri/ai';
import * as tauriSave from '../services/tauri/save';
import * as tauriSettings from '../services/tauri/settings';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { PathBCase, UserRefItem } from '../types/adr';
import type { PersistedSettings } from '../services/tauri/settings';
import { useAppSettings } from '../workspace/useAppSettings';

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

const savedSettings: PersistedSettings = {
  onboardingDone: true,
  policy: 'clinical',
  chatThreads: [],
};

function loadedArgs(failures: readonly ('dictionary' | 'refs' | 'pathB' | 'rules')[] = []) {
  return {
    saved: {
      savedRulesMd: '# ADR Note 자유 작성 규칙\n- [x] 기존 규칙',
      savedDict: ['기존 사전'],
      savedPathB: syntheticPathB,
      savedRefs: syntheticRefs,
      savedSettings,
    },
    failures,
    currentReportConfig: DEFAULT_REPORT_CONFIG,
    currentChatThreads: [],
    loadThreads: vi.fn(),
    setReportConfig: vi.fn(),
    setPolicy: vi.fn(),
    isCancelled: () => false,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('reference persistence loading guards', () => {
  test.each(['dictionary', 'refs', 'pathB', 'rules'] as const)(
    'does not overwrite a failed %s source and saves only after retry succeeds',
    async (source) => {
      const saveDictionary = vi.spyOn(tauriSettings, 'saveDictionarySafe').mockResolvedValue(undefined);
      const saveRefs = vi.spyOn(tauriSettings, 'saveWikiRefsSafe').mockResolvedValue(undefined);
      const savePathB = vi.spyOn(tauriSettings, 'savePathBCasesSafe').mockResolvedValue(undefined);
      const saveRules = vi.spyOn(tauriSave, 'saveStyleRulesSafe').mockResolvedValue(undefined);
      const { result } = renderHook(() => useAppSettings({
        initialPolicy: 'clinical',
        initialReportConfig: DEFAULT_REPORT_CONFIG,
        waitForPersistedSettings: true,
      }));

      await act(async () => {
        result.current.applyLoadedSettings(loadedArgs([source]));
      });

      act(() => {
        if (source === 'dictionary') result.current.updateCustomDict(['신규 사전']);
        if (source === 'refs') result.current.updateUserRefs([{ ...syntheticRefs[0], id: 'ref_new', name: '신규 참고' }]);
        if (source === 'pathB') result.current.updatePathBCases([{ ...syntheticPathB[0], id: 'pathb_new', title: '신규 PathB' }]);
        if (source === 'rules') result.current.persistSettings({
          reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'rule_new', enabled: true, text: '신규 규칙' }] },
        });
      });

      expect(saveDictionary).not.toHaveBeenCalled();
      expect(saveRefs).not.toHaveBeenCalled();
      expect(savePathB).not.toHaveBeenCalled();
      expect(saveRules).not.toHaveBeenCalled();

      await act(async () => {
        result.current.applyLoadedReferences(loadedArgs().saved, []);
      });

      if (source === 'dictionary') expect(saveDictionary).toHaveBeenCalledWith(['기존 사전', '신규 사전']);
      if (source === 'refs') expect(saveRefs).toHaveBeenCalledWith([syntheticRefs[0], expect.objectContaining({ id: 'ref_new' })]);
      if (source === 'pathB') expect(savePathB).toHaveBeenCalledWith([syntheticPathB[0], expect.objectContaining({ id: 'pathb_new' })]);
      if (source === 'rules') expect(saveRules).toHaveBeenCalledWith(expect.stringContaining('신규 규칙'));
      const successfulSaves = [saveDictionary, saveRefs, savePathB, saveRules].reduce((sum, save) => sum + save.mock.calls.length, 0);
      expect(successfulSaves).toBe(1);
    },
  );

  test('merges a dictionary edit made before hydration without replacing the saved words', async () => {
    const saveDictionary = vi.spyOn(tauriSettings, 'saveDictionarySafe').mockResolvedValue(undefined);
    vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      waitForPersistedSettings: true,
    }));

    act(() => result.current.updateCustomDict(['시작 중 편집']));
    expect(saveDictionary).not.toHaveBeenCalled();

    await act(async () => {
      result.current.applyLoadedSettings(loadedArgs());
    });

    expect(result.current.customDict).toEqual(['기존 사전', '시작 중 편집']);
    expect(saveDictionary).toHaveBeenCalledWith(['기존 사전', '시작 중 편집']);
  });

  test('읽지 못했다가 다시 읽으면 새로 읽은 내용을 쓰고, 다음 편집에서 저장된 항목을 지우지 않는다', async () => {
    const saveDictionary = vi.spyOn(tauriSettings, 'saveDictionarySafe').mockResolvedValue(undefined);
    const saveRefs = vi.spyOn(tauriSettings, 'saveWikiRefsSafe').mockResolvedValue(undefined);
    const savePathB = vi.spyOn(tauriSettings, 'savePathBCasesSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical', initialReportConfig: DEFAULT_REPORT_CONFIG, waitForPersistedSettings: true,
    }));
    const unread = loadedArgs(['dictionary', 'refs', 'pathB', 'rules']);
    await act(async () => {
      result.current.applyLoadedSettings({
        ...unread, saved: { savedRulesMd: null, savedDict: null, savedPathB: null, savedRefs: null, savedSettings },
      });
    });
    await act(async () => { result.current.applyLoadedReferences(loadedArgs().saved, []); });
    expect(result.current.latestSettingsRef.current.reportConfig!.customRules.map((rule) => rule.text)).toEqual(['기존 규칙']);

    act(() => result.current.updateCustomDict([...result.current.customDict, '신규 사전']));
    act(() => result.current.updateUserRefs([...result.current.userRefs, { ...syntheticRefs[0], id: 'ref_new' }]));
    act(() => result.current.updatePathBCases([...result.current.pathBCases, { ...syntheticPathB[0], id: 'pathb_new' }]));
    expect(saveDictionary).toHaveBeenLastCalledWith(['기존 사전', '신규 사전']);
    expect(saveRefs).toHaveBeenLastCalledWith([syntheticRefs[0], expect.objectContaining({ id: 'ref_new' })]);
    expect(savePathB).toHaveBeenLastCalledWith([syntheticPathB[0], expect.objectContaining({ id: 'pathb_new' })]);
  });

  test('규칙이 그대로인 설정 저장은 규칙 파일을 쓰지 않고, 읽기 전에 넣은 규칙도 지우지 않는다', async () => {
    const saveRules = vi.spyOn(tauriSave, 'saveStyleRulesSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriSettings, 'saveSettingsSafe').mockResolvedValue(undefined);
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical', initialReportConfig: DEFAULT_REPORT_CONFIG, waitForPersistedSettings: true,
    }));
    const switchEnding = (ending: 'polite' | 'concise') => act(() => result.current.persistSettings({
      reportConfig: { ...result.current.latestSettingsRef.current.reportConfig!, ending },
    }));

    act(() => result.current.persistSettings({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'early', enabled: true, text: '시작 중 규칙' }] },
    }));
    switchEnding('polite');
    await act(async () => { result.current.applyLoadedSettings(loadedArgs()); });
    expect(result.current.latestSettingsRef.current.reportConfig!.customRules.map((rule) => rule.text)).toEqual(['시작 중 규칙', '기존 규칙']);
    expect(saveRules).toHaveBeenCalledTimes(1);

    switchEnding('concise');
    expect(saveRules).toHaveBeenCalledTimes(1);
  });

  test('late hydration does not replace an already-applied reference after a retry', async () => {
    vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([]);
    const saveRefs = vi.spyOn(tauriSettings, 'saveWikiRefsSafe').mockResolvedValue(undefined);
    const { result } = renderHook(() => useAppSettings({
      initialPolicy: 'clinical',
      initialReportConfig: DEFAULT_REPORT_CONFIG,
      waitForPersistedSettings: true,
    }));

    await act(async () => {
      result.current.applyLoadedSettings(loadedArgs(['refs']));
      result.current.applyLoadedReferences(loadedArgs().saved, []);
    });
    act(() => result.current.updateUserRefs([{ ...syntheticRefs[0], name: '사용자 편집' }]));
    expect(saveRefs).toHaveBeenLastCalledWith([expect.objectContaining({ name: '사용자 편집' })]);

    act(() => result.current.applyLoadedReferences({
      ...loadedArgs().saved,
      savedRefs: [{ ...syntheticRefs[0], name: '오래된 디스크 값' }],
    }, []));
    expect(result.current.userRefs).toEqual([expect.objectContaining({ name: '사용자 편집' })]);
  });
});
