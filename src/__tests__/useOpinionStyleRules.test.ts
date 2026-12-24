import { act, cleanup, renderHook } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { type PersistedSettings } from '../services/tauri/settings';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';


import type {
  AdrCase,
  LlmConfig,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
} from '../types/adr';
import type { OpinionStylePreviewResult, StyleInvarianceCheck } from '../utils/opinionStyle';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import {
  useOpinionStyleRules,
  type AdrJsonRetryResult,
  type EvaluationProfileDraft,
  type UseOpinionStyleRulesOptions,
} from '../workspace/useOpinionStyleRules';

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

const passingCheck: StyleInvarianceCheck = {
  ok: true,
  violations: [],
  warnings: [],
  metrics: { beforeChars: 12, afterChars: 12, beforeSentences: 1, afterSentences: 1 },
};

function makeCase(overrides: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_synthetic',
    patientName: '합성환자',
    opinion: '원래 검토의견입니다.',
    customOpinionEdited: true,
    showOpinion: true,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ReportConfig> = {}): ReportConfig {
  return { ...DEFAULT_REPORT_CONFIG, ...overrides };
}

function makeSettings(reportConfig: ReportConfig): PersistedSettings {
  return {
    onboardingDone: true,
    policy: 'clinical',
    llmConfig: baseLlmConfig,
    reportConfig,
    chatThreads: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function setup(overrides: Partial<UseOpinionStyleRulesOptions> = {}) {
  const currentCase = overrides.curCase ?? makeCase();
  const settingsRef = overrides.latestSettingsRef
    ?? { current: makeSettings(overrides.reportConfig ?? DEFAULT_REPORT_CONFIG) };
  const evaluationWorkSeq = overrides.evaluationWorkSeq ?? { current: 0 };
  const setPolicy = vi.fn((_policy: PolicyMode) => {});
  const setReportConfig = vi.fn((_next: ReportConfig) => {});
  const persistSettings = vi.fn((patch: Partial<PersistedSettings> = {}) => {
    settingsRef.current = { ...settingsRef.current, ...patch };
  });
  const updateCaseById = vi.fn((
    _id: string,
    _updater: (prev: AdrCase) => AdrCase,
    _pushUndo?: boolean,
  ) => {});
  const rewriteCasesLocal = vi.fn((_rewrite: (item: AdrCase) => AdrCase) => {});
  const showToast = vi.fn((_message: string) => {});
  const applyCaseCausalityFromFacts = vi.fn(async (
    target: AdrCase,
    _policy: PolicyMode,
    _extraPatch?: Partial<AdrCase>,
    _opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
  ) => target);
  const callAiWithAdrJsonRetry = vi.fn();
  const requestPhiConfirmationIfNeeded = vi.fn(async (
    _opts: { actionLabel: string; previewText: string; patientNames: string[]; signal?: AbortSignal },
  ) => ({ proceed: true, extraMaskTerms: [] as string[] }));

  const props: UseOpinionStyleRulesOptions = {
    reportConfig: DEFAULT_REPORT_CONFIG,
    setPolicy,
    setReportConfig,
    latestSettingsRef: settingsRef,
    persistSettings,
    curCase: currentCase,
    getCaseById: vi.fn((id: string) => (id === currentCase.id ? currentCase : undefined)),
    updateCaseById,
    rewriteCasesLocal,
    evaluationWorkSeq,
    trackBackgroundWork: async <T,>(work: () => Promise<T>) => work(),
    applyCaseCausalityFromFacts,
    callAiWithAdrJsonRetry,
    requestPhiConfirmationIfNeeded,
    llmConfig: baseLlmConfig,
    providerStatuses: [providerStatus],
    showToast,
    ...overrides,
  };

  const view = renderHook(() => useOpinionStyleRules(props));
  return {
    ...view,
    props,
    currentCase,
    settingsRef,
    evaluationWorkSeq,
    setPolicy,
    setReportConfig,
    persistSettings,
    updateCaseById,
    rewriteCasesLocal,
    showToast,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useOpinionStyleRules', () => {
  test('applies a case-scoped style rule and undo restores the opinion and scope', () => {
    const { result, currentCase, persistSettings, updateCaseById } = setup();

    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '수정된 검토의견입니다.',
        prevOpinion: currentCase.opinion,
        ruleText: '한 문단으로 씁니다.',
        scope: 'case',
        check: passingCheck,
      });
    });

    expect(updateCaseById).toHaveBeenCalledTimes(1);
    expect(result.current.reportScopedRulesByCase[currentCase.id]).toEqual(['한 문단으로 씁니다.']);
    expect(result.current.styleRuleUndo).toMatchObject({
      caseId: currentCase.id,
      scope: 'case',
      addedToScope: true,
    });
    expect(persistSettings).not.toHaveBeenCalled();

    act(() => {
      result.current.handleUndoOpinionStyle();
    });

    expect(updateCaseById).toHaveBeenCalledTimes(2);
    const restore = updateCaseById.mock.calls[1][1] as (prev: AdrCase) => AdrCase;
    const restored = restore(makeCase());
    expect(restored.opinion).toBe(currentCase.opinion);
    expect(restored.customOpinionEdited).toBe(true);
    expect(result.current.reportScopedRulesByCase[currentCase.id]).toEqual([]);
    expect(result.current.styleRuleUndo).toBeNull();
  });

  test('persists a global rule against the latest saved report config', () => {
    const latest = makeConfig({
      ending: 'polite',
      customRules: [{ id: 'cr_existing', text: '기존 규칙', enabled: true }],
    });
    const { result, persistSettings, setReportConfig } = setup({
      latestSettingsRef: { current: makeSettings(latest) },
    });

    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '원래 검토의견입니다.',
        prevOpinion: '원래 검토의견입니다.',
        ruleText: '새 규칙',
        scope: 'global',
        check: passingCheck,
      });
    });

    const patch = persistSettings.mock.calls[0][0] as Partial<PersistedSettings>;
    expect(patch.reportConfig).toBeDefined();
    expect(patch.reportConfig?.ending).toBe('polite');
    expect(patch.reportConfig?.customRules.map((rule) => rule.text)).toEqual(['새 규칙', '기존 규칙']);
    expect(setReportConfig).toHaveBeenCalledWith(patch.reportConfig);
  });

  test('undo removes a persisted global rule from the latest config', () => {
    const latest = makeConfig({
      customRules: [{ id: 'cr_existing', text: '기존 규칙', enabled: true }],
    });
    const { result, persistSettings } = setup({
      latestSettingsRef: { current: makeSettings(latest) },
    });

    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '원래 검토의견입니다.',
        prevOpinion: '원래 검토의견입니다.',
        ruleText: '새 규칙',
        scope: 'global',
        check: passingCheck,
      });
    });
    expect(
      (persistSettings.mock.calls[0][0] as Partial<PersistedSettings>).reportConfig?.customRules
        .map((rule) => rule.text),
    ).toEqual(['새 규칙', '기존 규칙']);

    act(() => {
      result.current.handleUndoOpinionStyle();
    });

    expect(
      (persistSettings.mock.calls[1][0] as Partial<PersistedSettings>).reportConfig?.customRules
        .map((rule) => rule.text),
    ).toEqual(['기존 규칙']);
  });

  test.each(['case', 'profile', 'global'] as const)('이미 있던 규칙을 %s 범위에 다시 저장하면 가장 최근 규칙이 되고, 되돌리면 원래 자리와 상태로 돌아간다', (scope) => {
    const again = '검토의견은 존댓말로 쓴다.';
    const newer = '검토의견은 간결 보고체로 쓴다.';
    const profile = {
      id: 'p1', name: '합성 방식', policy: 'clinical' as const, criteria: '', ending: 'concise' as const,
      evalTools: DEFAULT_REPORT_CONFIG.evalTools, opinionParts: DEFAULT_REPORT_CONFIG.opinionParts, styleRules: [again, newer],
    };
    const latest = makeConfig({
      customRules: [{ id: 'newer', text: newer, enabled: true }, { id: 'again', text: again, enabled: false }],
      evaluationProfiles: [profile], activeEvaluationProfileId: 'p1', activeEvaluationStyleRules: [again, newer],
    });
    const { result, currentCase, settingsRef } = setup({ latestSettingsRef: { current: makeSettings(latest) } });
    const settings = settingsRef.current;
    act(() => result.current.setReportScopedRules(currentCase.id, [again, newer]));
    const lists = () => {
      const config = settingsRef.current.reportConfig!;
      return {
        case: result.current.reportScopedRulesByCase[currentCase.id],
        profile: [config.evaluationProfiles[0].styleRules, config.activeEvaluationStyleRules],
        global: config.customRules,
      };
    };
    const before = lists();

    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '원래 검토의견입니다.', prevOpinion: '원래 검토의견입니다.', ruleText: again, scope, check: passingCheck,
      });
    });
    expect(lists()).toEqual({
      ...before,
      ...(scope === 'case' ? { case: [newer, again] } : {}),
      ...(scope === 'profile' ? { profile: [[newer, again], [newer, again]] } : {}),
      ...(scope === 'global' ? { global: [{ id: 'again', text: again, enabled: true }, { id: 'newer', text: newer, enabled: true }] } : {}),
    });

    act(() => result.current.handleUndoOpinionStyle());
    expect(lists()).toEqual(before);
    expect(settings.reportConfig).toEqual(latest);
  });

  test('이 보고서 범위로 넘어온 평가 확인 질문은 공통 규칙에 저장되고, 되돌리면 공통 규칙에서 빠진다', () => {
    const latest = makeConfig({ customRules: [{ id: 'cr_existing', text: '기존 규칙', enabled: true }] });
    const { result, currentCase, settingsRef } = setup({ latestSettingsRef: { current: makeSettings(latest) } });
    const stored = () => settingsRef.current.reportConfig!.customRules.map((rule) => rule.text);
    act(() => result.current.setReportScopedRules(currentCase.id, ['이 보고서 규칙']));

    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '원래 검토의견입니다.', prevOpinion: '원래 검토의견입니다.',
        ruleText: '재투여 여부를 확인했는지 묻는다.', scope: 'case', ruleKind: 'criteria', check: passingCheck,
      });
    });
    expect(stored()).toEqual(['[평가 확인] 재투여 여부를 확인했는지 묻는다.', '기존 규칙']);

    act(() => result.current.handleUndoOpinionStyle());
    expect(stored()).toEqual(['기존 규칙']);
    expect(result.current.reportScopedRulesByCase[currentCase.id]).toEqual(['이 보고서 규칙']);
  });

  test.each([
    ['지운', (rules: ReportConfig['customRules']) => rules.filter((rule) => rule.id !== 'again'), ['newer']],
    ['끈', (rules: ReportConfig['customRules']) => rules.map((rule) => (rule.id === 'again' ? { ...rule, enabled: false } : rule)), ['newer', 'again:꺼짐']],
    ['새 규칙을 더한', (rules: ReportConfig['customRules']) => [{ id: 'later', text: '투여 경로를 적는다.', enabled: true }, ...rules], ['later', 'newer', 'again']],
  ])('다시 저장한 뒤 설정에서 %s 것은 되돌리기가 덮어쓰지 않는다', (_label, change, expected) => {
    const latest = makeConfig({
      customRules: [{ id: 'newer', text: '검토의견은 간결 보고체로 쓴다.', enabled: true }, { id: 'again', text: '검토의견은 존댓말로 쓴다.', enabled: true }],
    });
    const settingsRef = { current: makeSettings(latest) };
    const { result } = setup({ latestSettingsRef: settingsRef });
    act(() => {
      result.current.handleApplyOpinionStyle({
        nextOpinion: '원래 검토의견입니다.', prevOpinion: '원래 검토의견입니다.', ruleText: '검토의견은 존댓말로 쓴다.', scope: 'global', check: passingCheck,
      });
    });
    const applied = settingsRef.current.reportConfig!;
    settingsRef.current = makeSettings({ ...applied, customRules: change(applied.customRules) });
    act(() => result.current.handleUndoOpinionStyle());
    expect(settingsRef.current.reportConfig!.customRules.map((rule) => `${rule.id}${rule.enabled ? '' : ':꺼짐'}`)).toEqual(expected);
  });

  test('the latest configured rule set replaces a removed global rule on the next evaluation', () => {
    const initial = makeConfig({ customRules: [{ id: 'cr_old', text: '해제할 규칙', enabled: true }] });
    const settingsRef = { current: makeSettings(initial) };
    const { result, props } = setup({ latestSettingsRef: settingsRef });
    const removed = makeConfig({ customRules: [{ id: 'cr_old', text: '해제할 규칙', enabled: false }] });
    settingsRef.current = makeSettings(removed);
    props.reportConfig = removed;

    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: removed,
      userRefs: [],
      pathBCases: [],
      curCase: makeCase(),
      reportRules: result.current.reportScopedRulesByCase['case_synthetic'] ?? [],
    });
    expect(prompt).not.toContain('- 해제할 규칙');
    expect(prompt).not.toContain('해제할 규칙 — 사용자 지정 해제');
  });

  test('falls back to the local preview when the AI reply is unusable', async () => {
    const ai = deferred<AdrJsonRetryResult>();
    const callAi = vi.fn(() => ai.promise);
    const { result } = setup({
      callAiWithAdrJsonRetry: callAi,
      curCase: makeCase({ regNo: 'AB123456' }),
    });
    const base = '첫 번째 문장입니다. 두 번째 문장입니다. 세 번째 문장입니다. 네 번째 문장입니다.';

    let previewPromise!: Promise<OpinionStylePreviewResult>;
    act(() => {
      previewPromise = result.current.handlePreviewOpinionStyle('3문장 이내로 줄입니다.', base);
    });
    expect(result.current.opinionStyleBusy).toBe(true);
    expect(callAi).toHaveBeenCalledWith(expect.objectContaining({
      injectStreamReviewBrief: false,
      structuredMaskTerms: [{ category: 'reg', value: 'AB123456' }],
    }));

    await act(async () => {
      ai.resolve({
        live: { ok: false, offlinePreview: true, error: '오프라인' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await previewPromise;
    });

    const preview = await previewPromise;
    expect(preview.source).toBe('local');
    expect(preview.ok).toBe(true);
    expect(preview.error).toContain('오프라인');
    expect(result.current.opinionStyleBusy).toBe(false);
  });

  test('reports a rule-suggestion send failure and clears the busy state', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: false,
      error: '연결 실패',
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup();

    let response: { candidates: unknown[]; error?: string } | undefined;
    await act(async () => {
      response = await result.current.handleSuggestRulesFromDiff('수정 전 의견입니다.', '수정 후 의견입니다.');
    });

    expect(response?.candidates).toEqual([]);
    expect(response?.error).toContain('연결 실패');
    expect(result.current.ruleSuggestBusy).toBe(false);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ injectStreamReviewBrief: false }));
  });

  test('persists policy and reportConfig together when applying an evaluation profile draft', async () => {
    const draft: EvaluationProfileDraft = {
      policy: 'strict',
      criteria: '새 평가 기준',
      styleRules: ['새 문체 규칙'],
      evalTools: { who: true, kor: true, naranjo: false, ctcae: true },
      opinionParts: { ...DEFAULT_REPORT_CONFIG.opinionParts },
      ending: 'polite',
      profileId: null,
    };
    const { result, setPolicy, setReportConfig, persistSettings } = setup();

    await act(async () => {
      await result.current.handleApplyEvaluationConfig(draft);
    });

    expect(setPolicy).toHaveBeenCalledWith('strict');
    expect(setReportConfig).toHaveBeenCalledTimes(1);
    const patch = persistSettings.mock.calls[0][0] as Partial<PersistedSettings>;
    expect(patch.policy).toBe('strict');
    expect(patch.reportConfig).toBe(setReportConfig.mock.calls[0][0]);
  });

  test('ignores an out-of-order async evaluation response', async () => {
    const first = deferred<AdrCase>();
    const second = deferred<AdrCase>();
    const apply = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result, currentCase, updateCaseById } = setup({ applyCaseCausalityFromFacts: apply });

    let firstCall!: Promise<void>;
    let secondCall!: Promise<void>;
    act(() => { firstCall = result.current.handleChangePolicy('clinical'); });
    act(() => { secondCall = result.current.handleChangePolicy('strict'); });

    await act(async () => {
      second.resolve(currentCase);
      await secondCall;
    });
    expect(updateCaseById).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(currentCase);
      await firstCall;
    });
    expect(updateCaseById).toHaveBeenCalledTimes(1);
  });

  test('ignores a policy evaluation superseded by a newer shared review work id', async () => {
    const pending = deferred<AdrCase>();
    const apply = vi.fn(() => pending.promise);
    const { result, currentCase, updateCaseById, evaluationWorkSeq } = setup({
      applyCaseCausalityFromFacts: apply,
    });

    let call!: Promise<void>;
    act(() => { call = result.current.handleChangePolicy('strict'); });
    act(() => { evaluationWorkSeq.current += 1; });

    await act(async () => {
      pending.resolve(currentCase);
      await call;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('unsafe ending suffix is flagged in preview and blocks applying drifted AI rewrite', async () => {
    const base = '합성약 A 투여 후 발진이 관찰되었다. 투약 중단으로 추정됩니다.';
    const drifted = '합성약 A 투여 후 발진이 관찰되었습니다. 투약 중단으로 확인되었습니다.';
    const rule = "검토의견의 마지막 문장을 '확인되었습니다'로 끝냅니다.";
    const curCase = makeCase({ opinion: base });
    const callAi = vi.fn().mockResolvedValue({
      live: {
        ok: true,
        data: { reply: `\`\`\`adr-update\n{"opinion":"${drifted}"}\n\`\`\``, providerUsed: 'synthetic', phiMasked: false },
      },
      parsed: { ok: true, cleanReply: '', warnings: [], data: { opinion: drifted } },
    } as unknown as AdrJsonRetryResult);
    const showToast = vi.fn();
    const { result, updateCaseById, persistSettings } = setup({
      curCase,
      getCaseById: (id) => (id === curCase.id ? curCase : undefined),
      callAiWithAdrJsonRetry: callAi,
      showToast,
    });

    let preview!: OpinionStylePreviewResult;
    await act(async () => {
      preview = await result.current.handlePreviewOpinionStyle(rule, base);
    });
    expect(preview.source).toBe('ai');
    expect(preview.afterOpinion).toBe(drifted);
    expect(preview.check.ok).toBe(false);
    expect(preview.check.violations.some((v) => v.includes('추정'))).toBe(true);

    let applied = true;
    act(() => {
      applied = result.current.handleApplyOpinionStyle({
        nextOpinion: preview.afterOpinion,
        prevOpinion: base,
        ruleText: rule,
        scope: 'case',
        check: preview.check,
      });
    });
    expect(applied).toBe(false);
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(persistSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('추정'));
  });

  test('offline local preview keeps the original sentence when ending suffix would change meaning', async () => {
    const base = '합성약 A 투여 후 발진이 관찰되었다. 재투여는 없었다.';
    const rule = "검토의견의 마지막 문장을 '확인되었습니다'로 끝냅니다.";
    const curCase = makeCase({ opinion: base });
    const callAi = vi.fn().mockResolvedValue({
      live: { ok: false, offlinePreview: true, error: '오프라인' },
      parsed: null,
    } as unknown as AdrJsonRetryResult);
    const { result } = setup({
      curCase,
      getCaseById: (id) => (id === curCase.id ? curCase : undefined),
      callAiWithAdrJsonRetry: callAi,
    });

    let preview!: OpinionStylePreviewResult;
    await act(async () => {
      preview = await result.current.handlePreviewOpinionStyle(rule, base);
    });
    expect(preview.source).toBe('local');
    expect(preview.afterOpinion).toBe(base);
    expect(preview.check.ok).toBe(true);
    expect(preview.check.warnings.some((w) => w.includes('확인되었습니다'))).toBe(true);
  });

  test('blocks applying stale preview and rule when opinion changed after previewing', () => {
    const showToast = vi.fn();
    let cur = makeCase({ id: 'case_stale_opinion', opinion: '최신 직접 수정 의견입니다.' });
    const persistSettings = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: cur,
      getCaseById: () => cur,
      persistSettings,
      showToast,
    });

    let applied: boolean | undefined;
    act(() => {
      applied = result.current.handleApplyOpinionStyle({
        nextOpinion: '미리보기로 바꾼 의견입니다.',
        prevOpinion: '초기 검토의견입니다.',
        expectedCurrentOpinion: '초기 검토의견입니다.',
        expectedCaseId: 'case_stale_opinion',
        ruleText: '마지막 문장은 평가합니다.로 끝냅니다.',
        scope: 'global',
        ruleKind: 'style',
        check: {
          ok: true,
          violations: [],
          warnings: [],
          metrics: { beforeChars: 10, afterChars: 12, beforeSentences: 1, afterSentences: 1 },
        },
      });
    });

    expect(applied).toBe(false);
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(persistSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('검토의견이 변경되어'));
  });
});
