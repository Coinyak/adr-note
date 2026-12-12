import { groupTimelineEvents, parseTimelineTime, timelineForDisplay } from '../domain/adrUpdate';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CTCAE_MEDDRA_VERSION,
  CTCAE_VERSION,
  CTCAE_VERSION_LABEL,
  extractCtcaeGradeNumber,
} from '../constants/ctcaeGuideline';
import {
  BUILTIN_MEDICAL_TERMS,
  BUILTIN_TERM_PACKS,
  QUICK_RULE_CHIPS,
  WHO_OFFICIAL_CATS,
} from '../constants/kaers';
import {
  APP_FALLBACK_VERSION,
  checkAppUpdateSafe,
  checkMfdsApisSafe,
  hasSecretSafe,
  importMeddraTextSafe,
  loginCodexSafe,
  registerMcpClientSafe,
  saveSecretSafe,
  searchMeddraSafe,
  type AppUpdateInfo,
  type AppUpdateStatus,
  type MeddraSearchHit,
  type MeddraStatus,
} from '../services/tauriBridge';
import type {
  AdrCase,
  DeskTheme,
  EvalCheckState,
  EvalTab,
  EvaluationProfile,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderKind,
  ProviderStatus,
  ReasoningEffort,
  ReportConfig,
  UiSettings,
  UserRefItem,
} from '../types/adr';
import { DEFAULT_UI_SETTINGS } from '../utils/aiEffects';
import { UpdateSettings } from './AppUpdate';
import { CtcaeGuidelinePanel } from './CtcaeGuidelinePanel';
import { MedicalApiSettings } from './MedicalApiSettings';
import { OnboardingWizard } from './OnboardingWizard';
import { UiUxSettingsTab } from './UiUxSettingsTab';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';
import {
  getAllCandidateModelsForProvider,
  getVisibleModelsForProvider,
  PROVIDER_GROUP_META,
} from '../utils/llmModels';
import { collectPatientNames } from '../utils/phiMask';
import {
  filterUnsafeRuleSuggestions,
  LONG_TEXT_RULE_MAX_CHARS,
  LONG_TEXT_RULE_MIN_CHARS,
  type LongTextRuleExtractionResult,
  type RuleSuggestionCandidate,
} from '../utils/ruleSuggestion';
import {
  getActiveEvaluationProfile,
  getEvaluationSelectionValue,
  POLICY_MODE_LABELS,
  PROFILE_SELECT_PREFIX,
} from '../utils/reportConfig';
import {
  buildDefaultCtcaeGrades,
  buildDefaultSaeItems,
  buildDefaultWhoChecks,
  cycleCheckState,
  extractWhoKey,
  formatKorSummary,
  formatNaranjoSummary,
  formatWhoLabelFromKey,
  getCaseKorItems,
  getCaseNaranjoItems,
  normalizeWhoSelectValue,
  WHO_SELECT_OPTIONS,
} from '../domain/evalChecklist';

export type SettingsMode = 'card' | 'detailed';
export type SettingsTab = 'ai' | 'medicalApi' | 'report' | 'uiux' | 'ref' | 'mcp' | 'update';

export type EvaluationProfileDraft = Pick<EvaluationProfile, 'policy' | 'evalTools' | 'opinionParts' | 'ending'> & {
  criteria: string;
  styleRules?: string[];
  profileId?: string | null;
  profileName?: string;
  evaluationProfiles?: EvaluationProfile[];
};

const isImeComposing = (e: React.KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;

const EMPTY_MEDDRA_STATUS: MeddraStatus = { koCount: 0, enCount: 0, totalCount: 0 };

type MeddraImportState =
  | { kind: 'idle' }
  | { kind: 'loading'; fileName: string; lang: 'ko' | 'en' }
  | { kind: 'success'; fileName: string; lang: 'ko' | 'en'; count: number }
  | { kind: 'error'; fileName: string; lang: 'ko' | 'en'; message: string };

const formatMeddraLangLabel = (lang: 'ko' | 'en') => (lang === 'ko' ? '한국어 (ko)' : '영문 (en)');

/** 긴 판정 원칙을 처음에는 접어 두고, 펼치면 항목별로 읽을 수 있게 보여 준다. */
function CriteriaPreview({ text, emptyText, style }: { text: string; emptyText?: string; style?: React.CSSProperties }) {
  const clean = text.trim();
  if (!clean) return emptyText ? <p style={style}>{emptyText}</p> : null;
  const items = clean
    .split(/\n+/)
    .map((item) => item.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim())
    .filter(Boolean);
  if (items.length <= 2) return <div style={style}>{clean}</div>;
  return (
    <details className="criteria-preview">
      <summary>판정 원칙 {items.length}개 보기</summary>
      <ol>
        {items.map((item, index) => <li key={`${index}-${item.slice(0, 12)}`}>{item}</li>)}
      </ol>
    </details>
  );
}

interface ModalsProps {
  onUpdateAvailable: (update: AppUpdateInfo) => void;
  activeModal: string | null;
  evalTab: EvalTab;
  setEvalTab: (t: EvalTab) => void;
  settingsMode: SettingsMode;
  setSettingsMode: (m: SettingsMode) => void;
  settingsTab: SettingsTab;
  setSettingsTab: (t: SettingsTab) => void;
  subTab: string;
  setSubTab: (t: string) => void;
  closeModal: () => void;
  onFinishOnboarding: () => void;
  onSkipOnboarding: () => void;
  curCase: AdrCase;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  onApplyEvaluationConfig: (draft: EvaluationProfileDraft) => void;
  onExtractRulesFromLongText?: (params: {
    sourceText: string;
    existingCriteria?: string;
    existingStyleRules?: string[];
    signal?: AbortSignal;
  }) => Promise<LongTextRuleExtractionResult & { error?: string }>;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  llmConfig: LlmConfig;
  setLlmConfig: (next: LlmConfig) => void;
  providerStatuses: ProviderStatus[];
  onRefreshProviders: (overrideCfg?: LlmConfig) => Promise<void>;
  customDict: string[];
  setCustomDict: (next: string[]) => void;
  userRefs: UserRefItem[];
  setUserRefs: (next: UserRefItem[]) => void;
  pathBCases: PathBCase[];
  setPathBCases: (next: PathBCase[]) => void;
  meddraStatus?: MeddraStatus;
  onRefreshMeddraStatus?: () => Promise<MeddraStatus | null>;
  onImportMeddra: (lang: 'ko' | 'en', count: number) => void;
  onApplyMeddraTerm: (term: string, code: string) => void;
  onCopyText: (txt: string, msg: string) => void;
  onUpdateEvalSummary?: (patch: Partial<AdrCase['evalSummary']>, silent?: boolean) => void;
  onToast: (msg: string) => void;
  onOpenPhiPreview?: () => void;
  uiSettings?: UiSettings;
  onUpdateUiSettings?: (next: UiSettings) => void;
  theme?: DeskTheme;
  onUpdateTheme?: (next: DeskTheme) => void;
}

export const Modals: React.FC<ModalsProps> = ({
  onUpdateAvailable,
  activeModal,
  evalTab,
  setEvalTab,
  settingsMode,
  setSettingsMode,
  settingsTab,
  setSettingsTab,
  subTab,
  setSubTab,
  closeModal,
  onFinishOnboarding,
  onSkipOnboarding,
  curCase,
  policy,
  onChangePolicy,
  onApplyEvaluationConfig,
  onExtractRulesFromLongText,
  reportConfig,
  setReportConfig,
  llmConfig,
  setLlmConfig,
  providerStatuses,
  onRefreshProviders,
  customDict,
  setCustomDict,
  userRefs,
  setUserRefs,
  pathBCases,
  setPathBCases,
  meddraStatus = EMPTY_MEDDRA_STATUS,
  onRefreshMeddraStatus,
  onImportMeddra,
  onApplyMeddraTerm,
  onCopyText,
  onUpdateEvalSummary,
  onToast,
  onOpenPhiPreview,
  uiSettings = DEFAULT_UI_SETTINGS,
  onUpdateUiSettings,
  theme = 'clean',
  onUpdateTheme,
}) => {
  const llmConfigRef = useRef(llmConfig);
  const setLlmConfigRef = useRef(setLlmConfig);
  useLayoutEffect(() => {
    llmConfigRef.current = llmConfig;
    setLlmConfigRef.current = setLlmConfig;
  }, [llmConfig, setLlmConfig]);
  const [ruleInput, setRuleInput] = useState('');
  const ruleEditInputRef = useRef<HTMLInputElement | null>(null);
  const ruleEditButtonRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const ruleEditReturnFocusRef = useRef<string | null>(null);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingRuleText, setEditingRuleText] = useState('');
  const [codexLoginBusy, setCodexLoginBusy] = useState(false);
  const codexLoginBusyRef = useRef(false);

  useEffect(() => {
    if (!activeModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, closeModal]);
  const [openAiKey, setOpenAiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [openRouterKey, setOpenRouterKey] = useState('');
  const [ollamaCloudKey, setOllamaCloudKey] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [dataGoKrKey, setDataGoKrKey] = useState('');
  const [openFdaKey, setOpenFdaKey] = useState('');
  const [ncbiKey, setNcbiKey] = useState('');
  const [medApiStatus, setMedApiStatus] = useState({
    dataGoKr: false,
    openFda: false,
    ncbi: false,
  });
  const [modelFilterQ, setModelFilterQ] = useState('');
  const [customModelDrafts, setCustomModelDrafts] = useState<Record<string, string>>({});
  const [busyProviderIds, setBusyProviderIds] = useState<Record<string, boolean>>({});
  const [refreshingProviders, setRefreshingProviders] = useState(false);
  const [newDictWord, setNewDictWord] = useState('');
  const [newRefName, setNewRefName] = useState('');
  const [newRefRole, setNewRefRole] = useState('원내 기준(SOP)');
  const [newRefSummary, setNewRefSummary] = useState('');
  const [meddraLang, setMeddraLang] = useState<'ko' | 'en'>('ko');
  const [meddraQuery, setMeddraQuery] = useState('');
  const [meddraHits, setMeddraHits] = useState<MeddraSearchHit[]>([]);
  const [meddraShowAll, setMeddraShowAll] = useState(false);
  const [meddraImportState, setMeddraImportState] = useState<MeddraImportState>({ kind: 'idle' });
  const [meddraSearchedQuery, setMeddraSearchedQuery] = useState('');
  const meddraSearchSeqRef = useRef(0);
  const [mcpLog, setMcpLog] = useState('등록 상태는 이 화면에서 확인할 수 없습니다.');
  const [selectedTimelineIdx, setSelectedTimelineIdx] = useState<number | null>(null);
  const [evaluationProfileName, setEvaluationProfileName] = useState('');
  const [showEvaluationProfileForm, setShowEvaluationProfileForm] = useState(false);
  const [editingEvaluationProfileId, setEditingEvaluationProfileId] = useState<string | null>(null);
  const [appVersionStatus, setAppVersionStatus] = useState<AppUpdateStatus | null>(null);
  const [evaluationProfileDraft, setEvaluationProfileDraft] = useState<EvaluationProfileDraft | null>(null);
  const [longTextSource, setLongTextSource] = useState('');
  const [longTextCandidates, setLongTextCandidates] = useState<Array<RuleSuggestionCandidate & { selected: boolean }>>([]);
  const [longTextBusy, setLongTextBusy] = useState(false);
  const [longTextError, setLongTextError] = useState('');
  const [longTextExcluded, setLongTextExcluded] = useState<{ count: number; reasons: string[] }>({ count: 0, reasons: [] });
  const [longTextEnding, setLongTextEnding] = useState<'concise' | 'polite' | undefined>(undefined);
  const [longTextApplyEnding, setLongTextApplyEnding] = useState(false);
  const longTextAbortRef = useRef<AbortController | null>(null);
  const evaluationProfileNameInputRef = useRef<HTMLInputElement | null>(null);
  const saveEvaluationProfileButtonRef = useRef<HTMLButtonElement | null>(null);
  const evaluationProfileEditButtonRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const restoreSaveEvaluationProfileFocusRef = useRef(false);
  const restoreEvaluationProfileEditFocusRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedTimelineIdx(null);
    setEvaluationProfileName('');
    setShowEvaluationProfileForm(false);
    setEditingEvaluationProfileId(null);
    setEvaluationProfileDraft(null);
    longTextAbortRef.current?.abort();
    longTextAbortRef.current = null;
    setLongTextSource('');
    setLongTextCandidates([]);
    setLongTextBusy(false);
    setLongTextError('');
    setLongTextExcluded({ count: 0, reasons: [] });
    setLongTextEnding(undefined);
    setLongTextApplyEnding(false);
    restoreSaveEvaluationProfileFocusRef.current = false;
    restoreEvaluationProfileEditFocusRef.current = null;
  }, [activeModal, curCase.id]);

  useEffect(() => () => { longTextAbortRef.current?.abort(); }, []);

  useEffect(() => {
    if (editingEvaluationProfileId || showEvaluationProfileForm) {
      evaluationProfileNameInputRef.current?.focus();
      return;
    }
    const editIdToRestore = restoreEvaluationProfileEditFocusRef.current;
    if (editIdToRestore) {
      restoreEvaluationProfileEditFocusRef.current = null;
      evaluationProfileEditButtonRefs.current.get(editIdToRestore)?.focus();
      return;
    }
    if (restoreSaveEvaluationProfileFocusRef.current) {
      restoreSaveEvaluationProfileFocusRef.current = false;
      saveEvaluationProfileButtonRef.current?.focus();
    }
  }, [activeModal, editingEvaluationProfileId, showEvaluationProfileForm]);

  const isSettingsOpen = activeModal === 'settings' || activeModal === 'llm' || activeModal === 'quiz';
  const effectiveSettingsMode: SettingsMode =
    activeModal === 'quiz' ? 'card' : activeModal === 'llm' ? 'detailed' : settingsMode;

  useEffect(() => {
    if (!isSettingsOpen || effectiveSettingsMode !== 'detailed') return;
    let active = true;
    void checkAppUpdateSafe()
      .then((res) => {
        if (active) setAppVersionStatus(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isSettingsOpen, effectiveSettingsMode]);
  const isReportPanelVisible =
    activeModal === 'rules' ||
    activeModal === 'reportConfig' ||
    (isSettingsOpen && effectiveSettingsMode === 'detailed' && settingsTab === 'report');
  const isMeddraPanelVisible =
    (activeModal === 'ref' || (isSettingsOpen && effectiveSettingsMode === 'detailed' && settingsTab === 'ref')) &&
    subTab === 'meddra';

  useEffect(() => {
    if (!isMeddraPanelVisible) return;
    void onRefreshMeddraStatus?.();
  }, [isMeddraPanelVisible, onRefreshMeddraStatus]);

  useEffect(() => {
    setEditingRuleId(null);
    setEditingRuleText('');
    if (!isReportPanelVisible) {
      ruleEditReturnFocusRef.current = null;
    }
  }, [activeModal, isReportPanelVisible]);

  useEffect(() => {
    if (!isReportPanelVisible) return;
    if (editingRuleId) {
      ruleEditInputRef.current?.focus();
      return;
    }
    const returnFocusId = ruleEditReturnFocusRef.current;
    if (!returnFocusId) return;
    ruleEditReturnFocusRef.current = null;
    ruleEditButtonRefs.current.get(returnFocusId)?.focus();
  }, [isReportPanelVisible, editingRuleId]);

  const refreshMedApiStatus = useCallback(async () => {
    const [d, f, n] = await Promise.all([
      hasSecretSafe('data_go_kr_api_key').catch(() => false),
      hasSecretSafe('openfda_api_key').catch(() => false),
      hasSecretSafe('ncbi_pubmed_api_key').catch(() => false),
    ]);
    setMedApiStatus({ dataGoKr: d, openFda: f, ncbi: n });
  }, []);

  const saveKeyWithToast = async (
    secretName: string,
    rawValue: string,
    clearDraft: () => void,
    successMsg: string,
    afterSave: () => Promise<void>
  ) => {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      onToast('API 키를 먼저 입력하세요.');
      return;
    }
    try {
      await saveSecretSafe(secretName, trimmed);
      clearDraft();
      await afterSave();
      onToast(successMsg);
    } catch (err) {
      onToast(`저장 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const removeKeyWithToast = async (
    secretName: string,
    successMsg: string,
    afterRemove: () => Promise<void>
  ) => {
    try {
      await saveSecretSafe(secretName, '');
      await afterRemove();
      onToast(successMsg);
    } catch (err) {
      onToast(`해제 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const onRefreshProvidersRef = useRef(onRefreshProviders);
  useEffect(() => {
    onRefreshProvidersRef.current = onRefreshProviders;
  });
  useEffect(() => {
    if (isSettingsOpen && effectiveSettingsMode === 'detailed') {
      if (settingsTab === 'ai' || activeModal === 'llm') {
        onRefreshProvidersRef.current().catch(() => {});
      }
      if (settingsTab === 'medicalApi') {
        refreshMedApiStatus().catch(() => {});
      }
    }
  }, [activeModal, effectiveSettingsMode, isSettingsOpen, refreshMedApiStatus, settingsTab]);

  if (!activeModal) return null;

  const connectedProviders = providerStatuses.filter((p) => p.available);
  const selectableProviders = providerStatuses.filter(
    (p) => p.available || p.id === llmConfig.provider
  );
  const selectedProviderStatus = providerStatuses.find((p) => p.id === llmConfig.provider);
  const activeProviderModels = Array.from(
    new Set(
      selectedProviderStatus
        ? getVisibleModelsForProvider(selectedProviderStatus, llmConfig)
        : connectedProviders.flatMap((p) => getVisibleModelsForProvider(p, llmConfig))
    )
  );

  const toggleEnabledProvider = async (id: string, enable: boolean) => {
    setBusyProviderIds((prev) => ({ ...prev, [id]: true }));
    try {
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
      setLlmConfig(nextCfg);
      await onRefreshProviders(nextCfg);
    } finally {
      setBusyProviderIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const refreshProvidersWithState = async () => {
    if (refreshingProviders) return;
    setRefreshingProviders(true);
    try {
      await onRefreshProviders();
    } finally {
      setRefreshingProviders(false);
    }
  };

  const connectCodex = async () => {
    if (codexLoginBusyRef.current) return;
    codexLoginBusyRef.current = true;
    setCodexLoginBusy(true);
    onToast('ChatGPT 로그인 준비 중입니다. 브라우저가 열리면 로그인을 완료해 주세요.');
    try {
      await loginCodexSafe();
      const current = llmConfigRef.current;
      const next: LlmConfig = { ...current, provider: 'codexCli', model: '', enabledProviders: Array.from(new Set([...(current.enabledProviders || []), 'codexCli'])) };
      setLlmConfigRef.current(next);
      await onRefreshProviders(next);
      onToast('ChatGPT 연결을 완료했습니다.');
    } catch (error) {
      onToast(`ChatGPT 로그인 실패: ${String(error)}`);
    } finally {
      codexLoginBusyRef.current = false;
      setCodexLoginBusy(false);
    }
  };

  const setProviderVisibleModels = (providerId: string, nextModels: string[]) => {
    const resetModel =
      llmConfig.provider === providerId && llmConfig.model && !nextModels.includes(llmConfig.model);
    setLlmConfig({
      ...llmConfig,
      ...(resetModel ? { model: '' } : {}),
      visibleModels: {
        ...(llmConfig.visibleModels || {}),
        [providerId]: Array.from(new Set(nextModels)),
      },
      visibleModelModes: { ...(llmConfig.visibleModelModes || {}), [providerId]: 'manual' },
    });
  };

  const addCustomRule = (txt: string) => {
    const clean = txt.trim();
    if (!clean) return;
    const exist = reportConfig.customRules.find((r) => r.text === clean);
    const nextRules = exist
      ? reportConfig.customRules.map((r) => (r.text === clean ? { ...r, enabled: true } : r))
      : [{ id: `cr_${Date.now()}`, text: clean, enabled: true }, ...reportConfig.customRules];
    setReportConfig({ ...reportConfig, customRules: nextRules });
    setRuleInput('');
    onToast('작성 규칙을 반영했습니다.');
  };

  const evaluationProfiles = reportConfig.evaluationProfiles || [];

  const resetLongTextExtraction = () => {
    longTextAbortRef.current?.abort();
    longTextAbortRef.current = null;
    setLongTextSource('');
    setLongTextCandidates([]);
    setLongTextBusy(false);
    setLongTextError('');
    setLongTextExcluded({ count: 0, reasons: [] });
    setLongTextEnding(undefined);
    setLongTextApplyEnding(false);
  };

  const updateLongTextCandidate = (id: string, patch: Partial<RuleSuggestionCandidate & { selected: boolean }>) => {
    setLongTextCandidates((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const extractLongTextRules = async () => {
    if (!onExtractRulesFromLongText || !evaluationProfileDraft) return;
    const sourceText = longTextSource.trim();
    if (sourceText.length < LONG_TEXT_RULE_MIN_CHARS) {
      setLongTextError(`긴 글을 ${LONG_TEXT_RULE_MIN_CHARS}자 이상 붙여넣어 주세요.`);
      return;
    }
    if (sourceText.length > LONG_TEXT_RULE_MAX_CHARS) {
      setLongTextError(`긴 글은 ${LONG_TEXT_RULE_MAX_CHARS.toLocaleString()}자까지 분석할 수 있습니다.`);
      return;
    }

    longTextAbortRef.current?.abort();
    const controller = new AbortController();
    longTextAbortRef.current = controller;
    setLongTextBusy(true);
    setLongTextError('');
    setLongTextCandidates([]);
    setLongTextExcluded({ count: 0, reasons: [] });
    setLongTextEnding(undefined);
    setLongTextApplyEnding(false);
    try {
      const result = await onExtractRulesFromLongText({
        sourceText,
        existingCriteria: evaluationProfileDraft.criteria,
        existingStyleRules: evaluationProfileDraft.styleRules ?? [],
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setLongTextExcluded({ count: result.excludedCount, reasons: result.excludedReasons });
      setLongTextEnding(result.ending);
      setLongTextCandidates(result.candidates.map((item) => ({ ...item, selected: true })));
      if (result.error) setLongTextError(result.error);
    } catch {
      if (!controller.signal.aborted) {
        setLongTextError('AI 규칙 후보 추출에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      }
    } finally {
      if (longTextAbortRef.current === controller) {
        longTextAbortRef.current = null;
        setLongTextBusy(false);
      }
    }
  };

  const applyLongTextCandidates = () => {
    if (!evaluationProfileDraft) return;
    const selected = longTextCandidates.filter((item) => item.selected && item.rule.trim());
    if (selected.length === 0 && !(longTextApplyEnding && longTextEnding)) {
      setLongTextError('적용할 후보를 하나 이상 선택해 주세요.');
      return;
    }
    const accepted = filterUnsafeRuleSuggestions(
      selected.map(({ selected: _selected, ...candidate }) => candidate),
      collectPatientNames(curCase, longTextSource),
    );
    const blockedCount = selected.length - accepted.length;
    const applyEnding = longTextApplyEnding && Boolean(longTextEnding);
    if (accepted.length === 0 && !applyEnding) {
      setLongTextError(`안전 기준에 맞지 않는 ${blockedCount}건은 적용하지 않았습니다.`);
      return;
    }
    const criteriaRules = accepted.filter((item) => item.kind === 'criteria').map((item) => item.rule.trim());
    const styleRules = accepted.filter((item) => item.kind === 'style').map((item) => item.rule.trim());

    setEvaluationProfileDraft((current) => {
      if (!current) return current;
      const existingCriteria = current.criteria.trim();
      const additions = criteriaRules.filter((rule) => !existingCriteria.includes(rule));
      const nextCriteria = additions.length === 0
        ? current.criteria
        : existingCriteria
          ? `${current.criteria.trimEnd()}\n${additions.map((rule) => `- ${rule}`).join('\n')}`
          : additions.map((rule) => `- ${rule}`).join('\n');
      const nextStyleRules = [...(current.styleRules ?? [])];
      styleRules.forEach((rule) => {
        if (!nextStyleRules.includes(rule)) nextStyleRules.push(rule);
      });
      return {
        ...current,
        criteria: nextCriteria,
        ...(nextStyleRules.length > 0 ? { styleRules: nextStyleRules } : {}),
        ...(applyEnding && longTextEnding ? { ending: longTextEnding } : {}),
      };
    });
    setLongTextError(blockedCount > 0 ? `안전 기준에 맞지 않는 ${blockedCount}건은 적용하지 않았습니다.` : '');
    onToast(
      blockedCount > 0
        ? `선택한 후보 ${accepted.length}건을 채웠습니다. 안전 기준으로 ${blockedCount}건은 제외했습니다.`
        : accepted.length === 0 && applyEnding
          ? '추천 문장 어미를 폼에 반영했습니다. 저장을 눌러야 반영됩니다.'
          : `선택한 후보 ${accepted.length}건을 폼에 채웠습니다. 저장을 눌러야 반영됩니다.`,
    );
  };

  const applyEvaluationConfigDraft = (draft: EvaluationProfileDraft) => {
    onApplyEvaluationConfig(draft);
  };

  const applyEvaluationProfile = (profile: EvaluationProfile) => {
    applyEvaluationConfigDraft({
      policy: profile.policy,
      criteria: profile.criteria || '',
      styleRules: profile.styleRules ? [...profile.styleRules] : [],
      evalTools: { ...profile.evalTools },
      opinionParts: { ...profile.opinionParts },
      ending: profile.ending,
      profileId: profile.id,
      profileName: profile.name,
    });
  };

  const saveEvaluationProfile = (applyAfterSave = false) => {
    const name = evaluationProfileName.trim();
    if (!name) return;
    const nameKey = name.toLowerCase();
    const duplicate = evaluationProfiles.find((profile) => (
      profile.id !== editingEvaluationProfileId &&
      profile.name.trim().toLowerCase() === nameKey
    ));
    if (duplicate) {
      onToast('같은 이름의 평가 방식이 있습니다. 다른 이름을 입력하세요.');
      return;
    }
    const existing = editingEvaluationProfileId
      ? evaluationProfiles.find((profile) => profile.id === editingEvaluationProfileId)
      : undefined;
    const source = evaluationProfileDraft;
    if (!source) return;
    const nextStyleRules = source.styleRules ?? existing?.styleRules ?? [];
    const profile: EvaluationProfile = {
      id: existing?.id || `evaluation_profile_${Date.now()}`,
      name,
      criteria: source.criteria.trim(),
      ...(nextStyleRules.length > 0 ? { styleRules: [...nextStyleRules] } : {}),
      policy: existing?.policy ?? 'clinical',
      evalTools: { ...source.evalTools },
      opinionParts: { ...source.opinionParts },
      ending: source.ending,
    };
    const nextProfiles = existing
      ? evaluationProfiles.map((item) => item.id === existing.id ? profile : item)
      : [profile, ...evaluationProfiles];
    if (applyAfterSave) {
      applyEvaluationConfigDraft({
        policy: profile.policy,
        criteria: profile.criteria || '',
        styleRules: profile.styleRules ? [...profile.styleRules] : [],
        evalTools: { ...profile.evalTools },
        opinionParts: { ...profile.opinionParts },
        ending: profile.ending,
        profileId: profile.id,
        profileName: profile.name,
        evaluationProfiles: nextProfiles,
      });
    } else {
      setReportConfig({ ...reportConfig, evaluationProfiles: nextProfiles });
    }
    setShowEvaluationProfileForm(false);
    setEvaluationProfileName('');
    setEditingEvaluationProfileId(null);
    setEvaluationProfileDraft(null);
    resetLongTextExtraction();
    if (existing) {
      restoreEvaluationProfileEditFocusRef.current = existing.id;
    } else {
      restoreSaveEvaluationProfileFocusRef.current = true;
    }
    onToast(
      applyAfterSave
        ? '평가 방식을 저장하고 적용했습니다.'
        : existing
          ? '저장된 평가 방식을 수정했습니다.'
          : '현재 구성을 평가 방식으로 저장했습니다.',
    );
  };

  const deleteEvaluationProfile = (id: string) => {
    const deletingActive = reportConfig.activeEvaluationProfileId === id;
    setReportConfig({
      ...reportConfig,
      evaluationProfiles: evaluationProfiles.filter((profile) => profile.id !== id),
      activeEvaluationProfileId: deletingActive ? null : reportConfig.activeEvaluationProfileId,
      ...(deletingActive
        ? {
            activeEvaluationCriteria: '',
            activeEvaluationProfileName: '',
            activeEvaluationStyleRules: undefined,
          }
        : {}),
    });
    if (editingEvaluationProfileId === id) {
      setShowEvaluationProfileForm(false);
      setEditingEvaluationProfileId(null);
      setEvaluationProfileName('');
      setEvaluationProfileDraft(null);
      resetLongTextExtraction();
    }
    onToast('평가 방식을 삭제했습니다.');
  };

  const renderEvaluationProfileCard = () => {
    const tools = [
      ['who', 'WHO-UMC'],
      ['kor', '한국형 알고리즘'],
      ['naranjo', '나란조 (Naranjo)'],
      ['ctcae', 'CTCAE / SAE'],
    ] as const;
    const opinionParts = [
      ['clinical', '임상 경과'],
      ['concomDiff', '병용약·기저질환 감별'],
      ['literature', '허가사항·문헌 근거'],
      ['causality', '선택한 인과성 결과'],
      ['severity', '중증도 (CTCAE/SAE)'],
      ['rechallenge', '재투여·알레르기 라벨'],
    ] as const;
    const policyDescriptions: Record<PolicyMode, string> = {
      clinical: '시간 관계, 중단 후 경과, 대체 원인을 바탕으로 WHO-UMC 등급을 판정합니다.',
      strict: '대체 원인이 불명확하거나 중단 후 호전이 늦으면 더 보수적으로 판정하고, EMR 주의 경고 등록을 검토하도록 안내합니다.',
    };
    const activeProfile = getActiveEvaluationProfile(evaluationProfiles, reportConfig.activeEvaluationProfileId);
    const isEditingProfile = Boolean(editingEvaluationProfileId && evaluationProfileDraft);
    const profileCriteria = evaluationProfileDraft?.criteria ?? '';
    const profileEvalTools = evaluationProfileDraft?.evalTools ?? reportConfig.evalTools;
    const profileOpinionParts = evaluationProfileDraft?.opinionParts ?? reportConfig.opinionParts;
    const profileEnding = evaluationProfileDraft?.ending ?? reportConfig.ending;
    const updateProfileCriteria = (criteria: string) => {
      setEvaluationProfileDraft((current) => current ? { ...current, criteria } : current);
    };
    const updateProfileEvalTool = (key: keyof ReportConfig['evalTools'], checked: boolean) => {
      setEvaluationProfileDraft((current) => current
        ? { ...current, evalTools: { ...current.evalTools, [key]: checked } }
        : current);
    };
    const updateProfileOpinionPart = (key: keyof ReportConfig['opinionParts'], checked: boolean) => {
      setEvaluationProfileDraft((current) => current
        ? { ...current, opinionParts: { ...current.opinionParts, [key]: checked } }
        : current);
    };
    const updateProfileEnding = (ending: ReportConfig['ending']) => {
      setEvaluationProfileDraft((current) => current ? { ...current, ending } : current);
    };
    const cancelProfileEdit = () => {
      if (editingEvaluationProfileId) {
        restoreEvaluationProfileEditFocusRef.current = editingEvaluationProfileId;
      }
      setEditingEvaluationProfileId(null);
      setEvaluationProfileName('');
      setEvaluationProfileDraft(null);
      resetLongTextExtraction();
    };
    const cancelNewProfile = () => {
      restoreSaveEvaluationProfileFocusRef.current = true;
      setShowEvaluationProfileForm(false);
      setEvaluationProfileName('');
      setEvaluationProfileDraft(null);
      resetLongTextExtraction();
    };
    const descriptionStyle: React.CSSProperties = {
      fontSize: 11.5,
      color: 'var(--ink-soft)',
      lineHeight: 1.5,
      margin: 0,
    };
    const draftStyleRules = evaluationProfileDraft?.styleRules ?? [];
    const renderDraftStyleRules = () => (
      <div className="cfg-box" style={{ marginTop: 10 }}>
        <h4>표현 규칙</h4>
        <p style={{ ...descriptionStyle, marginBottom: 6 }}>
          검토의견의 문체·구성을 정합니다. 저장하면 이 평가 방식에 함께 저장됩니다.
        </p>
        {draftStyleRules.length === 0 ? (
          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>아직 저장된 표현 규칙이 없습니다.</div>
        ) : (
          <div role="list" aria-label="평가 방식 표현 규칙" style={{ display: 'grid', gap: 5 }}>
            {draftStyleRules.map((rule, index) => (
              <div key={`${index}-${rule.slice(0, 12)}`} role="listitem" className="custom-rule-row">
                <span className="custom-rule-text">{rule}</span>
                <button
                  type="button"
                  className="btn-xs"
                  aria-label={`표현 규칙 삭제 ${index + 1}`}
                  onClick={() => setEvaluationProfileDraft((current) => {
                    if (!current) return current;
                    const nextRules = (current.styleRules ?? []).filter((_, idx) => idx !== index);
                    return { ...current, styleRules: nextRules };
                  })}
                >
                  삭제
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
    const renderLongTextRuleSection = () => {
      if (!evaluationProfileDraft) return null;
      const charCount = longTextSource.trim().length;
      const tooShort = charCount > 0 && charCount < LONG_TEXT_RULE_MIN_CHARS;
      const tooLong = charCount > LONG_TEXT_RULE_MAX_CHARS;
      return (
        <section className="longtext-rule-section" aria-label="긴 글·예시에서 규칙 후보 뽑기">
          <h4>긴 글·예시에서 규칙 후보 뽑기</h4>
          <p style={{ ...descriptionStyle, marginBottom: 6 }}>
            과거 검토의견 모음, 약물안전센터 기준, 작성 가이드라인을 붙여넣으면 AI가 판정 원칙과 표현 규칙 후보를
            제안합니다. 후보를 골라 ‘선택한 후보 채우기’를 눌러야 폼에 들어가며, 저장 전에는 적용되지 않습니다.
          </p>
          <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
            긴 글 원문
            <textarea
              className="field-inp"
              aria-label="규칙 후보를 뽑을 긴 글"
              rows={6}
              maxLength={LONG_TEXT_RULE_MAX_CHARS}
              placeholder="예: 과거 검토의견 여러 건, 약물안전센터 판정 기준, 검토의견 작성 가이드라인을 붙여넣으세요. (합성 예시: 중단 후 호전 여부가 확인되지 않으면 미상으로 표시하고, 마지막 문장은 ‘평가합니다.’로 끝냅니다.)"
              value={longTextSource}
              onChange={(e) => {
                setLongTextSource(e.target.value);
                setLongTextError('');
              }}
            />
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 11, color: 'var(--ink-soft)' }}>
            <span>
              {charCount.toLocaleString()}자 · 최소 {LONG_TEXT_RULE_MIN_CHARS}자 · 최대 {LONG_TEXT_RULE_MAX_CHARS.toLocaleString()}자
            </span>
            {tooShort && <span style={{ color: 'var(--danger)' }}>최소 {LONG_TEXT_RULE_MIN_CHARS}자 이상 입력해 주세요.</span>}
            {tooLong && <span style={{ color: 'var(--danger)' }}>최대 {LONG_TEXT_RULE_MAX_CHARS.toLocaleString()}자까지 분석합니다.</span>}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary-sm"
              disabled={longTextBusy || charCount < LONG_TEXT_RULE_MIN_CHARS || tooLong}
              onClick={() => { void extractLongTextRules(); }}
            >
              {longTextBusy ? 'AI가 후보를 추출하는 중…' : 'AI로 규칙 후보 추출'}
            </button>
            {longTextBusy && (
              <button type="button" className="btn-xs" onClick={() => longTextAbortRef.current?.abort()}>
                중단
              </button>
            )}
          </div>
          {longTextError && (
            <p role="alert" style={{ ...descriptionStyle, color: 'var(--danger)' }}>
              {longTextError}
            </p>
          )}
          {longTextExcluded.count > 0 && (
            <p role="status" style={{ ...descriptionStyle, color: 'var(--ink)' }}>
              안전 기준(등급 고정·개인정보·날짜 포함)으로 {longTextExcluded.count}건 제외됨
              {longTextExcluded.reasons.length > 0 ? ` · ${longTextExcluded.reasons.join(', ')}` : ''}
            </p>
          )}
          {(longTextCandidates.length > 0 || Boolean(longTextEnding)) && (
            <div role="group" aria-label="추출된 규칙 후보 목록" style={{ display: 'grid', gap: 6, marginTop: 8 }}>
              {longTextCandidates.map((candidate, index) => (
                <div key={candidate.id} className="longtext-rule-candidate">
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={candidate.selected}
                        aria-label={`후보 선택 ${candidate.kind === 'criteria' ? '판정 원칙' : '표현 규칙'} ${index + 1}`}
                        onChange={(e) => updateLongTextCandidate(candidate.id, { selected: e.target.checked })}
                      />
                      <span className={`rule-kind-tag ${candidate.kind}`}>
                        {candidate.kind === 'criteria' ? '판정 원칙' : '표현 규칙'}
                      </span>
                    </label>
                    {candidate.rationale && (
                      <span style={{ fontSize: 11, color: 'var(--ink-soft)' }}>근거: {candidate.rationale}</span>
                    )}
                  </div>
                  <textarea
                    className="field-inp"
                    rows={2}
                    aria-label={`규칙 후보 내용 ${index + 1}`}
                    value={candidate.rule}
                    onChange={(e) => updateLongTextCandidate(candidate.id, { rule: e.target.value })}
                  />
                </div>
              ))}
              {longTextEnding && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                  <input
                    type="checkbox"
                    aria-label="추천 문장 어미 반영"
                    checked={longTextApplyEnding}
                    onChange={(e) => setLongTextApplyEnding(e.target.checked)}
                  />
                  추천 문장 어미: {longTextEnding === 'concise' ? '간결 보고체' : '정중한 존댓말'}도 함께 반영
                </label>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="btn-primary-sm" onClick={applyLongTextCandidates}>
                  선택한 후보 채우기
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    setLongTextCandidates([]);
                    setLongTextEnding(undefined);
                    setLongTextApplyEnding(false);
                  }}
                >
                  후보 지우기
                </button>
              </div>
              <p style={descriptionStyle}>
                기존 평가 기준이 있으면 덮어쓰지 않고 줄바꿈으로 추가합니다. 표현 규칙은 중복 없이 추가됩니다.
              </p>
            </div>
          )}
        </section>
      );
    };
    return (
      <>
        <section className="card" aria-label="현재 적용 중인 기존 설정">
          <div className="card-head" style={{ flexWrap: 'wrap' }}>
            <strong className="card-title" style={{ whiteSpace: 'normal' }}>
              현재 적용 중인 기존 설정
            </strong>
            <div className="evaluation-card-badges">
              <span className="rule-badge-pill evaluation-badge-existing">기존 설정 · 현재 적용 중</span>
            </div>
          </div>
          <p style={{ ...descriptionStyle, marginBottom: 8 }}>
            기본 방식은 인과성 판정 기준을, 세부 구성은 리뷰에서 사용할 도구와 검토의견을 정합니다.
          </p>
          <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: '0 0 6px' }}>세부 구성</h4>
          <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
            <div className="cfg-box">
              <h4>기본 방식</h4>
              <select
                aria-label="기본 방식"
                className="policy-select"
                value={getEvaluationSelectionValue(policy, evaluationProfiles, reportConfig.activeEvaluationProfileId)}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value.startsWith(PROFILE_SELECT_PREFIX)) {
                    const selected = evaluationProfiles.find((profile) => profile.id === value.slice(PROFILE_SELECT_PREFIX.length));
                    if (selected) {
                      applyEvaluationProfile(selected);
                      onToast('평가 방식을 적용했습니다.');
                    }
                    return;
                  }
                  onChangePolicy(value as PolicyMode);
                }}
              >
                <option value="clinical">{POLICY_MODE_LABELS.clinical}</option>
                <option value="strict">{POLICY_MODE_LABELS.strict}</option>
                {evaluationProfiles.map((profile) => (
                  <option key={profile.id} value={`${PROFILE_SELECT_PREFIX}${profile.id}`}>
                    {profile.name}
                  </option>
                ))}
              </select>
              <div style={{ display: 'grid', gap: 3, marginTop: 4 }}>
                {activeProfile ? (
                  <>
                    <strong style={{ fontSize: 11.5 }}>
                      {reportConfig.activeEvaluationProfileName?.trim() || activeProfile.name}
                    </strong>
                    <CriteriaPreview
                      text={(
                        reportConfig.activeEvaluationCriteria !== undefined
                          ? reportConfig.activeEvaluationCriteria
                          : (activeProfile.criteria || '')
                      ).trim()}
                      emptyText="직접 정의한 평가 기준과 구성으로 리뷰·검토의견을 작성합니다."
                      style={descriptionStyle}
                    />
                  </>
                ) : (
                  <>
                    <strong style={{ fontSize: 11.5 }}>{POLICY_MODE_LABELS[policy]}</strong>
                    <p style={descriptionStyle}>{policyDescriptions[policy]}</p>
                  </>
                )}
              </div>
            </div>
            <div className="cfg-box">
              <h4>평가 도구</h4>
              {tools.map(([key, label]) => (
                <label key={key} className="cfg-opt">
                  <input
                    type="checkbox"
                    aria-label={`평가 도구 ${label}`}
                    checked={reportConfig.evalTools[key]}
                    onChange={(e) => setReportConfig({
                      ...reportConfig,
                      evalTools: { ...reportConfig.evalTools, [key]: e.target.checked },
                    })}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <div className="cfg-box">
              <h4>검토의견 표현</h4>
              {opinionParts.map(([key, label]) => (
                <label key={key} className="cfg-opt">
                  <input
                    type="checkbox"
                    aria-label={`검토의견 표현 ${label}`}
                    checked={reportConfig.opinionParts[key]}
                    onChange={(e) => setReportConfig({
                      ...reportConfig,
                      opinionParts: { ...reportConfig.opinionParts, [key]: e.target.checked },
                    })}
                  />
                  <span>{label}</span>
                </label>
              ))}
              <label style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 11.5 }}>
                문장 어미
                <select
                  aria-label="검토의견 문장 어미"
                  className="policy-select"
                  value={reportConfig.ending}
                  onChange={(e) => setReportConfig({ ...reportConfig, ending: e.target.value as ReportConfig['ending'] })}
                >
                  <option value="concise">간결 보고체</option>
                  <option value="polite">정중한 존댓말</option>
                </select>
              </label>
            </div>
          </div>
        </section>

        <section className="card" aria-label="새 평가 방식 만들기">
          <div className="card-head">
            <strong className="card-title" style={{ whiteSpace: 'normal' }}>
              새 평가 방식 만들기
            </strong>
            <span className="rule-badge-pill">새로 만들기</span>
          </div>
          <p style={{ ...descriptionStyle, marginBottom: 8 }}>
            표준 보고나 엄격 규제에 매이지 않고 나만의 평가 기준·판정 원칙, 평가 도구, 검토의견 구성을 직접 만들어 저장합니다.
          </p>
          <button
            ref={saveEvaluationProfileButtonRef}
            type="button"
            className="btn-primary-sm"
            onClick={() => {
              restoreEvaluationProfileEditFocusRef.current = null;
              setEditingEvaluationProfileId(null);
              resetLongTextExtraction();
              setEvaluationProfileDraft({
                policy: 'clinical',
                criteria: '',
                styleRules: [],
                evalTools: { ...reportConfig.evalTools },
                opinionParts: { ...reportConfig.opinionParts },
                ending: reportConfig.ending,
              });
              setEvaluationProfileName('');
              setShowEvaluationProfileForm(true);
            }}
          >
            새 방식 만들기
          </button>
          {showEvaluationProfileForm && evaluationProfileDraft && (
            <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
                새 방식 이름
                <input
                  ref={evaluationProfileNameInputRef}
                  className="field-inp"
                  aria-label="새 방식 이름"
                  placeholder="예: 외래 표준 검토"
                  value={evaluationProfileName}
                  onChange={(e) => setEvaluationProfileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isImeComposing(e)) {
                      e.preventDefault();
                      saveEvaluationProfile();
                    }
                  }}
                />
              </label>
              <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
                평가 기준 · 판정 원칙
                <textarea
                  className="field-inp"
                  aria-label="새 방식 평가 기준"
                  rows={3}
                  placeholder="예: 병용약이 2종 이상이면 약물별 감별 근거를 구분하고, 첫 투여 주입관련반응은 전처치 권고를 우선 서술합니다."
                  value={profileCriteria}
                  onChange={(e) => updateProfileCriteria(e.target.value)}
                />
              </label>
              <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: 0 }}>세부 구성</h4>
              <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                <div className="cfg-box">
                  <h4>평가 도구</h4>
                  {tools.map(([key, label]) => (
                    <label key={key} className="cfg-opt">
                      <input
                        type="checkbox"
                        aria-label={`평가 도구 ${label}`}
                        checked={profileEvalTools[key]}
                        onChange={(e) => updateProfileEvalTool(key, e.target.checked)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <div className="cfg-box">
                  <h4>검토의견 표현</h4>
                  {opinionParts.map(([key, label]) => (
                    <label key={key} className="cfg-opt">
                      <input
                        type="checkbox"
                        aria-label={`검토의견 표현 ${label}`}
                        checked={profileOpinionParts[key]}
                        onChange={(e) => updateProfileOpinionPart(key, e.target.checked)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <div className="cfg-box">
                  <h4>문장 어미</h4>
                  <select
                    aria-label="검토의견 문장 어미"
                    className="policy-select"
                    value={profileEnding}
                    onChange={(e) => updateProfileEnding(e.target.value as ReportConfig['ending'])}
                  >
                    <option value="concise">간결 보고체</option>
                    <option value="polite">정중한 존댓말</option>
                  </select>
                </div>
              </div>
              {renderDraftStyleRules()}
              {renderLongTextRuleSection()}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="btn-primary-sm" disabled={!evaluationProfileName.trim()} onClick={() => saveEvaluationProfile(false)}>
                  저장
                </button>
                <button type="button" className="btn-xs" onClick={cancelNewProfile}>취소</button>
              </div>
            </div>
          )}
        </section>

        <div className="evaluation-profile-saved-group">
          <section className="card evaluation-profile-saved-card" aria-label="저장된 기존 방식">
            <div className="card-head">
              <strong className="card-title" style={{ whiteSpace: 'normal' }}>
                저장된 기존 방식
              </strong>
              <span className="rule-badge-pill evaluation-badge-existing">기존 저장 방식</span>
            </div>
            <p style={{ ...descriptionStyle, marginBottom: 8 }}>
              직접 만든 평가 방식이 여기에 저장되며, 상단과 리뷰 패널의 평가 방식 목록에서도 바로 선택할 수 있습니다.
            </p>
            <div role="list" aria-label="저장된 평가 방식" style={{ display: 'grid', gap: 6 }}>
              {evaluationProfiles.length === 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>아직 저장된 평가 방식이 없습니다.</div>
              )}
              {evaluationProfiles.map((profile) => {
                const selectedTools = tools.filter(([key]) => profile.evalTools[key]).map(([, label]) => label);
                const selectedOpinions = opinionParts.filter(([key]) => profile.opinionParts[key]).map(([, label]) => label);
                const isActive = reportConfig.activeEvaluationProfileId === profile.id;
                const appliedCriteria = (
                  reportConfig.activeEvaluationCriteria !== undefined
                    ? reportConfig.activeEvaluationCriteria
                    : (profile.criteria || '')
                ).trim();
                const hasUnappliedChanges =
                  isActive &&
                  (policy !== profile.policy ||
                    reportConfig.ending !== profile.ending ||
                    appliedCriteria !== (profile.criteria || '').trim() ||
                    JSON.stringify(reportConfig.evalTools) !== JSON.stringify(profile.evalTools) ||
                    JSON.stringify(reportConfig.opinionParts) !== JSON.stringify(profile.opinionParts));
                return (
                  <div
                    key={profile.id}
                    role="listitem"
                    aria-label={`저장된 평가 방식 ${profile.name}`}
                    style={{ display: 'grid', gap: 6, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-sub)' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <strong>{profile.name}</strong>
                      <div className="evaluation-card-badges">
                        <span className="rule-badge-pill evaluation-badge-existing">기존</span>
                        <span className="lit-role-tag">사용자 정의</span>
                        {isActive && <span className="rule-badge-pill">적용 중</span>}
                        {hasUnappliedChanges && <span className="lit-role-tag">수정됨 · 미적용</span>}
                      </div>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>
                      {profile.criteria?.trim() && (
                        <>
                          기준: <CriteriaPreview text={profile.criteria || ''} />
                        </>
                      )}
                      {profile.styleRules && profile.styleRules.length > 0 && (
                        <>
                          표현 규칙: {profile.styleRules.join(' · ')}<br />
                        </>
                      )}
                      도구: {selectedTools.join(' · ') || '없음'}<br />
                      검토의견: {selectedOpinions.join(' · ') || '없음'} · {profile.ending === 'polite' ? '정중한 존댓말' : '간결 보고체'}
                    </div>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn-xs primary"
                        aria-label={`평가 방식 적용 ${profile.name}`}
                        onClick={() => {
                          applyEvaluationProfile(profile);
                          cancelProfileEdit();
                          setShowEvaluationProfileForm(false);
                          onToast('평가 방식을 적용했습니다.');
                        }}
                      >
                        적용
                      </button>
                      <button
                        ref={(element) => {
                          if (element) evaluationProfileEditButtonRefs.current.set(profile.id, element);
                          else evaluationProfileEditButtonRefs.current.delete(profile.id);
                        }}
                        type="button"
                        className="btn-xs"
                        aria-label={`평가 방식 편집 ${profile.name}`}
                        onClick={() => {
                          restoreSaveEvaluationProfileFocusRef.current = false;
                          setShowEvaluationProfileForm(false);
                          resetLongTextExtraction();
                          setEvaluationProfileDraft({
                            policy: profile.policy,
                            criteria: profile.criteria || '',
                            styleRules: profile.styleRules ? [...profile.styleRules] : [],
                            evalTools: { ...profile.evalTools },
                            opinionParts: { ...profile.opinionParts },
                            ending: profile.ending,
                          });
                          setEvaluationProfileName(profile.name);
                          setEditingEvaluationProfileId(profile.id);
                          onToast('평가 방식을 편집 상태로 불러왔습니다.');
                        }}
                      >
                        편집
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        aria-label={`평가 방식 삭제 ${profile.name}`}
                        onClick={() => deleteEvaluationProfile(profile.id)}
                      >
                        삭제
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {isEditingProfile && evaluationProfileDraft && (
            <section className="card evaluation-profile-edit" aria-label="기존 방식 수정">
              <div className="card-head">
                <strong className="card-title">기존 방식 수정</strong>
                <span className="rule-badge-pill">기존 방식 수정</span>
              </div>
              <p role="status" style={{ ...descriptionStyle, marginBottom: 8, color: 'var(--ink)' }}>
                ‘저장만’은 저장된 방식만 고치고 현재 적용 중인 설정과 문서를 유지하며, ‘저장 후 적용’은 저장과 동시에 현재 설정에 반영합니다.
              </p>
              <label style={{ display: 'grid', gap: 4, fontSize: 11.5, marginBottom: 10 }}>
                평가 기준 · 판정 원칙
                <textarea
                  className="field-inp"
                  aria-label="수정할 평가 기준"
                  rows={3}
                  value={profileCriteria}
                  onChange={(e) => updateProfileCriteria(e.target.value)}
                />
              </label>
              <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: '0 0 6px' }}>수정할 세부 구성</h4>
              <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                <div className="cfg-box">
                  <h4>평가 도구</h4>
                  {tools.map(([key, label]) => (
                    <label key={key} className="cfg-opt">
                      <input
                        type="checkbox"
                        aria-label={`평가 도구 ${label}`}
                        checked={profileEvalTools[key]}
                        onChange={(e) => updateProfileEvalTool(key, e.target.checked)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <div className="cfg-box">
                  <h4>검토의견 표현</h4>
                  {opinionParts.map(([key, label]) => (
                    <label key={key} className="cfg-opt">
                      <input
                        type="checkbox"
                        aria-label={`검토의견 표현 ${label}`}
                        checked={profileOpinionParts[key]}
                        onChange={(e) => updateProfileOpinionPart(key, e.target.checked)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  <label style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 11.5 }}>
                    문장 어미
                    <select
                      aria-label="검토의견 문장 어미"
                      className="policy-select"
                      value={profileEnding}
                      onChange={(e) => updateProfileEnding(e.target.value as ReportConfig['ending'])}
                    >
                      <option value="concise">간결 보고체</option>
                      <option value="polite">정중한 존댓말</option>
                    </select>
                  </label>
                </div>
              </div>
              {renderDraftStyleRules()}
              {renderLongTextRuleSection()}
              <div className="cfg-box" style={{ marginTop: 10 }}>
                <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
                  평가 방식 이름
                  <input
                    ref={evaluationProfileNameInputRef}
                    className="field-inp"
                    aria-label="평가 방식 이름"
                    value={evaluationProfileName}
                    onChange={(e) => setEvaluationProfileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !isImeComposing(e)) {
                        e.preventDefault();
                        saveEvaluationProfile(false);
                      }
                    }}
                  />
                </label>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-primary-sm"
                    disabled={!evaluationProfileName.trim()}
                    onClick={() => saveEvaluationProfile(true)}
                  >
                    저장 후 적용
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={!evaluationProfileName.trim()}
                    onClick={() => saveEvaluationProfile(false)}
                  >
                    저장만
                  </button>
                  <button type="button" className="btn-xs" onClick={cancelProfileEdit}>취소</button>
                </div>
              </div>
            </section>
          )}
        </div>
      </>
    );
  };

  const renderReportPanel = () => (
    <>
      {renderEvaluationProfileCard()}
      <div className="cfg-grid">
        <div className="cfg-box">
          <h4>공통 표시 항목</h4>
          <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, margin: '0 0 4px' }}>
            평가 방식과 상관없이 현재 보고서에 적용됩니다.
          </p>
          {(
            [
              ['patient', '1. 환자 정보'],
              ['adr', '2. 이상반응 (KAERS 표)'],
              ['detail', '3. 상세내용'],
              ['opinion', '4. 검토의견'],
              ['suspect', '5. 의심의약품 (KAERS 표)'],
              ['concom', '6. 병용의약품 (KAERS 표)'],
              ['refs', '7. 참고 문헌'],
            ] as const
          ).map(([k, lbl]) => (
            <label key={k} className="cfg-opt">
              <input
                type="checkbox"
                checked={reportConfig.sections[k]}
                onChange={(e) => setReportConfig({ ...reportConfig, sections: { ...reportConfig.sections, [k]: e.target.checked } })}
              />
              <span>{lbl}</span>
            </label>
          ))}
          <label className="cfg-opt">
            <input
              type="checkbox"
              checked={reportConfig.showRegNo}
              onChange={(e) => setReportConfig({ ...reportConfig, showRegNo: e.target.checked })}
            />
            <span>등록번호 표시</span>
          </label>
        </div>
      </div>

      <div className="cfg-box" style={{ background: 'var(--accent-soft)' }}>
        <h4>공통 작성 규칙</h4>
        <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, margin: '0 0 6px' }}>
          평가 방식과 상관없이 모든 보고서에 적용됩니다.
        </p>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="field-inp"
            placeholder="예: 검토의견에 WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
            value={ruleInput}
            onChange={(e) => setRuleInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeComposing(e)) {
                e.preventDefault();
                addCustomRule(ruleInput);
              }
            }}
          />
          <button type="button" className="btn-primary-sm" onClick={() => addCustomRule(ruleInput)}>+ 규칙 추가</button>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {QUICK_RULE_CHIPS.map((q) => (
            <button key={q} type="button" className="custom-rule-chip" onClick={() => addCustomRule(q)}>
              + {q}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {reportConfig.customRules.map((r) => (
            <div key={r.id} className="custom-rule-row">
              <input
                type="checkbox"
                checked={r.enabled}
                onChange={(e) =>
                  setReportConfig({
                    ...reportConfig,
                    customRules: reportConfig.customRules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)),
                  })
                }
              />
              {editingRuleId === r.id ? (
                <>
                  <input ref={ruleEditInputRef} className="field-inp custom-rule-text" aria-label="작성 규칙 수정" value={editingRuleText} onChange={(e) => setEditingRuleText(e.target.value)} />
                  <button type="button" className="btn-xs primary" aria-label="규칙 수정 저장" disabled={!editingRuleText.trim()} onClick={() => {
                    setReportConfig({ ...reportConfig, customRules: reportConfig.customRules.map((item) => item.id === r.id ? { ...item, text: editingRuleText.trim() } : item) });
                    setEditingRuleId(null);
                    setEditingRuleText('');
                    onToast('작성 규칙을 수정했습니다.');
                  }}>저장</button>
                  <button type="button" className="btn-xs" aria-label="규칙 수정 취소" onClick={() => { setEditingRuleId(null); setEditingRuleText(''); }}>취소</button>
                </>
              ) : (
                <>
                  <span className="custom-rule-text">{r.text}</span>
                  <button
                    ref={(element) => { ruleEditButtonRefs.current.set(r.id, element); }}
                    type="button"
                    className="btn-xs"
                    aria-label={`${r.text} 수정`}
                    onClick={() => {
                      ruleEditReturnFocusRef.current = r.id;
                      setEditingRuleId(r.id);
                      setEditingRuleText(r.text);
                    }}
                  >수정</button>
                </>
              )}
              <span className={`lit-role-tag ${r.enabled ? '' : 'concom'}`}>{r.enabled ? '적용중' : '대기'}</span>
              <button
                type="button"
                className="tbl-del-btn"
                onClick={() =>
                  setReportConfig({
                    ...reportConfig,
                    customRules: reportConfig.customRules.filter((x) => x.id !== r.id),
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>

      <section className="card" aria-label="CTCAE v6.0 가이드라인" style={{ marginTop: 12 }}>
        <div className="card-head">
          <strong className="card-title">중증도 · 법정 중대성 가이드라인 ({CTCAE_VERSION_LABEL})</strong>
          <span className="rule-badge-pill">{CTCAE_MEDDRA_VERSION}</span>
        </div>
        <CtcaeGuidelinePanel />
      </section>
    </>
  );

  const renderAiPanel = () => (
    <>
      <div className="card" style={{ background: 'var(--accent-soft)' }}>
        <div className="card-head" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 8 }}>
          <strong>개인정보 보호 · 추론 강도</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label className="cfg-opt">
              <input
                type="checkbox"
                checked={llmConfig.maskPhiForCloud}
                onChange={(e) => setLlmConfig({ ...llmConfig, maskPhiForCloud: e.target.checked })}
              />
              <span>클라우드 전송 시 성명·등록번호 자동 마스킹</span>
            </label>
            {onOpenPhiPreview && (
              <button
                type="button"
                className="btn-xs"
                onClick={onOpenPhiPreview}
              >
                현재 보고서 마스킹 미리보기
              </button>
            )}
            <select
              aria-label="기본 추론 강도"
              className="policy-select"
              value={llmConfig.reasoningEffort || 'auto'}
              onChange={(e) => setLlmConfig({ ...llmConfig, reasoningEffort: e.target.value as ReasoningEffort })}
            >
              <option value="auto">추론 강도: 자동 (쓰기·첨삭 낮음, 리뷰 보통)</option>
              <option value="low">추론 강도: 낮음 (가장 빠름)</option>
              <option value="medium">추론 강도: 보통</option>
              <option value="high">추론 강도: 높음 (가장 느림)</option>
            </select>
          </div>
        </div>
        <p style={{ margin: '0 0 6px', fontSize: 11, color: 'var(--ink-soft)' }}>
          Gemini·Antigravity 모델은 추론 강도가 높을수록 첫 응답까지 오래 걸립니다. 쓰기·첨삭은 자동(낮음)을,
          인과성·문헌 검토는 보통 이상을 권장합니다.
        </p>
        <div style={{ marginBottom: 6 }}>
          <label className="cfg-opt" style={{ opacity: llmConfig.maskPhiForCloud ? 1 : 0.55 }}>
            <input
              type="checkbox"
              disabled={!llmConfig.maskPhiForCloud}
              checked={Boolean(llmConfig.maskPhiForCloud && llmConfig.confirmPhiBeforeSend)}
              onChange={(e) => setLlmConfig({ ...llmConfig, confirmPhiBeforeSend: e.target.checked })}
            />
            <span>외부 AI 전송 전 마스킹 대상 확인창 표시</span>
          </label>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
          환자·보고자 성명, 주민·외국인등록번호, 병록번호 변형, 생년월일, 연락처, 이메일을 외부 전송 전 로컬에서 가명 처리합니다. API 키는 작업 폴더와 분리해 보관됩니다.
        </div>
      </div>

      <div className="card">
        <div className="card-head"><strong>자동 전환 순서</strong></div>
        {(() => {
          const available = providerStatuses.filter((provider) => provider.available);
          const saved = llmConfig.fallbackOrder || ['ollamaLocal', 'ollamaCloud', 'openAiApi', 'codexCli', 'anthropicApi', 'claudeCli', 'antigravityCli', 'geminiApi', 'geminiCli', 'openRouterApi', 'customOpenAi'];
          const ordered = [...available].sort((a, b) => {
            const left = saved.indexOf(a.id);
            const right = saved.indexOf(b.id);
            return (left < 0 ? 999 : left) - (right < 0 ? 999 : right);
          });
          return ordered.map((provider, index) => (
            <div key={provider.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ flex: 1 }}>{provider.label}</span>
              <button type="button" className="btn-xs" aria-label={`${provider.label} 순서 올리기`} disabled={index === 0} onClick={() => {
                const ids = Array.from(new Set([...saved, ...ordered.map((item) => item.id)]));
                const a = ids.indexOf(ordered[index - 1].id);
                const b = ids.indexOf(provider.id);
                [ids[a], ids[b]] = [ids[b], ids[a]];
                setLlmConfig({ ...llmConfig, fallbackOrder: ids });
              }}>↑</button>
              <button type="button" className="btn-xs" aria-label={`${provider.label} 순서 내리기`} disabled={index === ordered.length - 1} onClick={() => {
                const ids = Array.from(new Set([...saved, ...ordered.map((item) => item.id)]));
                const a = ids.indexOf(provider.id);
                const b = ids.indexOf(ordered[index + 1].id);
                [ids[a], ids[b]] = [ids[b], ids[a]];
                setLlmConfig({ ...llmConfig, fallbackOrder: ids });
              }}>↓</button>
            </div>
          ));
        })()}
      </div>

      {providerStatuses.find((p) => p.detail.startsWith('API 키 보관')) && (
        <div role="alert" className="card" style={{ color: 'var(--ink)' }}>
          {providerStatuses.find((p) => p.detail.startsWith('API 키 보관'))?.detail}
        </div>
      )}
      <div className="two-col">
        <div className="card">
          <div className="card-head">
            <strong>1) 구독 CLI 연결 (선택)</strong>
            <button type="button" className="btn-xs" disabled={refreshingProviders} onClick={() => { void refreshProvidersWithState(); }}>
              {refreshingProviders ? '점검 중…' : '상태 재점검'}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {providerStatuses
              .filter((p) => p.category === 'subscription_cli')
              .map((p) => {
                const canConnect = Boolean(p.installed) || p.available;
                const isBusy = Boolean(busyProviderIds[p.id]);
                const installUrl = p.id === 'claudeCli'
                  ? 'https://code.claude.com/docs/en/setup'
                  : p.id === 'antigravityCli'
                    ? 'https://antigravity.google/docs/getting-started'
                    : 'https://geminicli.com/docs/get-started/installation/';
                const winInstallCmd = 'irm https://antigravity.google/cli/install.ps1 | iex';
                return (
                  <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ flex: '1 1 200px' }}><b>{p.label}</b><br /><span style={{ color: 'var(--ink-muted)', fontSize: 10.5 }}>{p.detail}</span></span>
                    {p.id === 'codexCli' && (
                      <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      {p.authenticated ? <span>ChatGPT 로그인됨 ✓</span> : <button type="button" className="btn-xs" disabled={codexLoginBusy} onClick={() => { void connectCodex(); }}>{codexLoginBusy ? '로그인 준비 중…' : 'ChatGPT 로그인'}</button>}
                      {!p.installed && <span>첫 로그인 시 공식 구성요소를 다운로드합니다.</span>}
                      </span>
                    )}
                    {!p.installed && p.id === 'antigravityCli' && (
                      <button
                        type="button"
                        className="btn-xs"
                        title={`PowerShell: ${winInstallCmd}`}
                        onClick={() => {
                          void navigator.clipboard?.writeText(winInstallCmd).then(
                            () => onToast('Antigravity CLI 설치 명령을 복사했습니다.'),
                            () => onToast('클립보드 복사에 실패했습니다.')
                          );
                        }}
                      >
                        설치 명령 복사
                      </button>
                    )}
                    {!p.installed && p.id !== 'codexCli' && (
                      <a className="btn-xs" href={installUrl} target="_blank" rel="noopener noreferrer">설치 안내 ↗</a>
                    )}
                    <button
                      type="button"
                      className={`btn-xs ${p.available ? '' : 'primary'}`}
                      disabled={!canConnect || isBusy}
                      onClick={() => { void toggleEnabledProvider(p.id, !p.available); }}
                    >
                      {isBusy
                        ? (p.available ? '해제 중…' : '연결 중…')
                        : (p.available ? (p.id === 'codexCli' ? '앱 연결 해제' : '연결 해제') : '연결')}
                    </button>
                  </div>
                );
              })}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <strong>2) Ollama 로컬 · Ollama Cloud</strong>
            {(() => {
              const localStatus = providerStatuses.find((p) => p.id === 'ollamaLocal');
              const isLocalOn = Boolean(localStatus?.available);
              const canLocal = Boolean(localStatus?.installed) || isLocalOn;
              return (
                <button
                  type="button"
                  className={`btn-xs ${isLocalOn ? '' : 'primary'}`}
                  disabled={!canLocal}
                  aria-label="Ollama 로컬 연결 토글"
                  onClick={() => { void toggleEnabledProvider('ollamaLocal', !isLocalOn); }}
                >
                  {isLocalOn ? '로컬 해제' : '로컬 연결'}
                </button>
              );
            })()}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>
                Ollama 로컬 URL ({providerStatuses.find((p) => p.id === 'ollamaLocal')?.detail || '127.0.0.1:11434'})
              </div>
              <input
                className="field-inp"
                value={llmConfig.ollamaLocalUrl}
                onChange={(e) => setLlmConfig({ ...llmConfig, ollamaLocalUrl: e.target.value })}
              />
            </div>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>Ollama Cloud 구독 API 키 (ollama.com/api)</div>
              <div className="key-row">
                <input
                  aria-label="Ollama Cloud API 키"
                  type="password"
                  className="field-inp"
                  placeholder="OLLAMA_API_KEY 입력"
                  value={ollamaCloudKey}
                  onChange={(e) => setOllamaCloudKey(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() =>
                    void saveKeyWithToast(
                      'ollama_cloud_key',
                      ollamaCloudKey,
                      () => setOllamaCloudKey(''),
                      'Ollama Cloud API 키를 저장했습니다.',
                      () => toggleEnabledProvider('ollamaCloud', true)
                    )
                  }
                >
                  저장
                </button>
                {providerStatuses.find((p) => p.id === 'ollamaCloud')?.available && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      void removeKeyWithToast(
                        'ollama_cloud_key',
                        'Ollama Cloud 연결을 해제했습니다.',
                        () => toggleEnabledProvider('ollamaCloud', false)
                      )
                    }
                  >
                    연결 해제
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <strong>3) 직접 API 키</strong>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              aria-label="기본 프로바이더 선택"
              className="policy-select"
              value={llmConfig.provider}
              onChange={(e) => setLlmConfig({ ...llmConfig, provider: e.target.value as ProviderKind, model: '' })}
            >
              <option value="auto">자동 선택</option>
              {selectableProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label.split('(')[0].trim()}
                  {p.available ? '' : ' (미연결)'}
                </option>
              ))}
            </select>
            <select
              aria-label="모델 선택"
              className="policy-select"
              value={activeProviderModels.includes(llmConfig.model) ? llmConfig.model : ''}
              onChange={(e) => setLlmConfig({ ...llmConfig, model: e.target.value })}
            >
              <option value="">기본 모델 (자동)</option>
              {activeProviderModels.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input
              aria-label="모델명"
              className="field-inp"
              style={{ width: 165 }}
              placeholder="직접 입력 (선택)"
              value={llmConfig.model}
              onChange={(e) => setLlmConfig({ ...llmConfig, model: e.target.value })}
            />
          </div>
        </div>
        <div className="two-col">
          <div className="key-row">
            <input aria-label="OpenAI API 키" type="password" className="field-inp" placeholder="OpenAI API Key (sk-...)" value={openAiKey} onChange={(e) => setOpenAiKey(e.target.value)} />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKeyWithToast(
                  'openai_api_key',
                  openAiKey,
                  () => setOpenAiKey(''),
                  'OpenAI 키 저장 완료',
                  () => onRefreshProviders()
                )
              }
            >저장</button>
            {providerStatuses.find((p) => p.id === 'openAiApi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKeyWithToast('openai_api_key', 'OpenAI 연결 해제', () => onRefreshProviders())
                }
              >해제</button>
            )}
          </div>
          <div className="key-row">
            <input aria-label="Anthropic API 키" type="password" className="field-inp" placeholder="Anthropic API Key (sk-ant-...)" value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKeyWithToast(
                  'anthropic_api_key',
                  anthropicKey,
                  () => setAnthropicKey(''),
                  'Anthropic 키 저장 완료',
                  () => onRefreshProviders()
                )
              }
            >저장</button>
            {providerStatuses.find((p) => p.id === 'anthropicApi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKeyWithToast('anthropic_api_key', 'Anthropic 연결 해제', () => onRefreshProviders())
                }
              >해제</button>
            )}
          </div>
          <div className="key-row">
            <input aria-label="Google Gemini API 키" type="password" className="field-inp" placeholder="Google Gemini API Key" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKeyWithToast(
                  'gemini_api_key',
                  geminiKey,
                  () => setGeminiKey(''),
                  'Gemini 키 저장 완료',
                  () => onRefreshProviders()
                )
              }
            >저장</button>
            {providerStatuses.find((p) => p.id === 'geminiApi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKeyWithToast('gemini_api_key', 'Gemini 연결 해제', () => onRefreshProviders())
                }
              >해제</button>
            )}
          </div>
          <div className="key-row">
            <input aria-label="OpenRouter API 키" type="password" className="field-inp" placeholder="OpenRouter API Key" value={openRouterKey} onChange={(e) => setOpenRouterKey(e.target.value)} />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKeyWithToast(
                  'openrouter_api_key',
                  openRouterKey,
                  () => setOpenRouterKey(''),
                  'OpenRouter 키 저장 완료',
                  () => onRefreshProviders()
                )
              }
            >저장</button>
            {providerStatuses.find((p) => p.id === 'openRouterApi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKeyWithToast('openrouter_api_key', 'OpenRouter 연결 해제', () => onRefreshProviders())
                }
              >해제</button>
            )}
          </div>
          <input
            className="field-inp"
            placeholder="사내/커스텀 Base URL (예: https://llm.hospital.local/v1)"
            value={llmConfig.customBaseUrl}
            onChange={(e) => setLlmConfig({ ...llmConfig, customBaseUrl: e.target.value })}
          />
          <div className="key-row">
            <input aria-label="사내 API 키" type="password" className="field-inp" placeholder="사내 API Key (선택)" value={customApiKey} onChange={(e) => setCustomApiKey(e.target.value)} />
            <button
              type="button"
              className="btn-xs"
              onClick={() =>
                void saveKeyWithToast(
                  'custom_api_key',
                  customApiKey,
                  () => setCustomApiKey(''),
                  '커스텀 키 저장 완료',
                  () => onRefreshProviders()
                )
              }
            >저장</button>
            {providerStatuses.find((p) => p.id === 'customOpenAi')?.available && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKeyWithToast('custom_api_key', '커스텀 키 연결 해제', () => onRefreshProviders())
                }
              >해제</button>
            )}
          </div>
        </div>
        <details style={{ marginTop: 10, fontSize: 11.5, color: 'var(--ink-soft)' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700, color: 'var(--accent)' }}>
            API 키 발급 · 입력 안내
          </summary>
          <ul style={{ marginTop: 6, paddingLeft: 18, lineHeight: 1.65 }}>
            <li><b>OpenAI</b>: platform.openai.com/api-keys → 새 키 생성 후 저장</li>
            <li><b>Anthropic Claude</b>: console.anthropic.com/settings/keys → 새 키 생성 후 저장</li>
            <li><b>Google Gemini</b>: aistudio.google.com/apikey → API 키 만들기 후 저장</li>
            <li><b>Ollama Cloud</b>: ollama.com/settings/keys → 키 발급 후 저장</li>
          </ul>
        </details>
      </div>

      <div className="card" data-testid="model-visibility-card">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <strong>4) 사용할 모델(LLM) 선택 (체크한 모델만 채팅창에 표시)</strong>
          {connectedProviders.some((p) => getAllCandidateModelsForProvider(p, llmConfig).length > 8) && (
            <input
              className="field-inp"
              style={{ width: 170, height: 26 }}
              placeholder="모델명 검색…"
              value={modelFilterQ}
              onChange={(e) => setModelFilterQ(e.target.value)}
            />
          )}
        </div>
        {connectedProviders.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            먼저 위에서 사용할 AI를 연결하세요.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {connectedProviders.map((p) => {
              const meta = PROVIDER_GROUP_META[p.id as Exclude<ProviderKind, 'auto'>];
              const allModels = getAllCandidateModelsForProvider(p, llmConfig);
              const selected = getVisibleModelsForProvider(p, llmConfig);
              const filteredModels = modelFilterQ.trim()
                ? allModels.filter((m) => m.toLowerCase().includes(modelFilterQ.trim().toLowerCase()))
                : allModels;
              const draft = customModelDrafts[p.id] || '';
              return (
                <div key={p.id} className="model-filter-group">
                  <div className="model-filter-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>{meta?.company ?? p.label}</strong>
                      {meta?.badge && <span className="llm-group-badge">{meta.badge}</span>}
                      <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>선택 {selected.length}개</span>
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {(p.id === 'codexCli' || p.id === 'antigravityCli') && <button type="button" className="btn-xs" onClick={() => setLlmConfig({ ...llmConfig, visibleModelModes: { ...(llmConfig.visibleModelModes || {}), [p.id]: 'auto' } })}>자동 선택</button>}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setProviderVisibleModels(p.id, allModels)}
                      >
                        전체 선택
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setProviderVisibleModels(p.id, [])}
                      >
                        전체 해제
                      </button>
                    </div>
                  </div>
                  {allModels.length === 0 && (
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      감지된 모델이 없습니다. 상단 ‘상태 재점검’을 누르거나 아래 입력칸에서 모델명을 직접 추가하세요.
                    </div>
                  )}
                  <div className="model-picker-list">
                    {filteredModels.map((m) => {
                      const checked = selected.includes(m);
                      return (
                        <label key={m} className={`model-check-chip ${checked ? 'checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...selected, m]
                                : selected.filter((x) => x !== m);
                              setProviderVisibleModels(p.id, next);
                            }}
                          />
                          <span>{m}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="field-inp"
                      style={{ height: 28, fontSize: 11.5 }}
                      placeholder="직접 모델명 추가"
                      value={draft}
                      onChange={(e) => setCustomModelDrafts({ ...customModelDrafts, [p.id]: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isImeComposing(e) && draft.trim()) {
                          e.preventDefault();
                          setProviderVisibleModels(p.id, [...selected, draft.trim()]);
                          setCustomModelDrafts({ ...customModelDrafts, [p.id]: '' });
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        if (!draft.trim()) return;
                        setProviderVisibleModels(p.id, [...selected, draft.trim()]);
                        setCustomModelDrafts({ ...customModelDrafts, [p.id]: '' });
                      }}
                    >
                      + 추가
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );

  const renderRefBody = () => (
    <>
      {subTab === 'wiki' && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input className="field-inp" placeholder="새 참고자료 이름 또는 문서 제목" value={newRefName} onChange={(e) => setNewRefName(e.target.value)} />
              <select className="policy-select" value={newRefRole} onChange={(e) => setNewRefRole(e.target.value)}>
                <option>원내 기준(SOP)</option>
                <option>임상 가이드라인</option>
                <option>보조 참고 (기준 아님)</option>
              </select>
              <label className="btn-xs" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                텍스트 파일 불러오기
                <input
                  type="file"
                  accept=".txt,.md"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const txt = await file.text();
                    if (!newRefName.trim()) setNewRefName(file.name);
                    setNewRefSummary(txt.slice(0, 1500));
                  }}
                />
              </label>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => {
                  if (!newRefName.trim()) return;
                  const summary = newRefSummary.trim() || '요약 미입력';
                  setUserRefs([{ id: `r_${Date.now()}`, name: newRefName.trim(), role: newRefRole, summary }, ...userRefs]);
                  setNewRefName('');
                  setNewRefSummary('');
                  onToast('참고자료를 저장했습니다.');
                }}
              >
                + 등록
              </button>
            </div>
            <textarea
              className="field-inp"
              rows={2}
              placeholder="원내 SOP 핵심 기준이나 요약을 입력하면 AI 검토에 반영됩니다 (선택)."
              value={newRefSummary}
              onChange={(e) => setNewRefSummary(e.target.value)}
            />
          </div>
          {userRefs.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 참고자료가 없습니다.</div>
          )}
          {userRefs.map((r) => (
            <div key={r.id} className="card">
              <div className="card-head">
                <strong>{r.name}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <span className="lit-role-tag">{r.role}</span>
                  <button type="button" className="btn-xs" onClick={() => setUserRefs(userRefs.filter((x) => x.id !== r.id))}>삭제</button>
                </div>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{r.summary}</div>
            </div>
          ))}
        </>
      )}

      {subTab === 'builtin' && (
        <>
          <div className="cfg-grid">
            {BUILTIN_TERM_PACKS.map((p) => (
              <div key={p.id} className="card">
                <div className="card-head"><strong>{p.name}</strong><a href={p.url} target="_blank" rel="noopener noreferrer">출처 ↗</a></div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{p.desc}</div>
              </div>
            ))}
          </div>
          <table className="wide-tbl">
            <thead><tr><th>약어</th><th>영문 원어</th><th>한글 의미</th><th>출처</th></tr></thead>
            <tbody>
              {BUILTIN_MEDICAL_TERMS.map((t) => (
                <tr key={t.term}><td><b>{t.term}</b></td><td>{t.full}</td><td>{t.ko}</td><td>{t.source}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {subTab === 'dict' && (
        <>
          <div style={{ display: 'flex', gap: 6 }}>
            <input className="field-inp" placeholder="예외 단어 입력" value={newDictWord} onChange={(e) => setNewDictWord(e.target.value)} />
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => {
                if (newDictWord.trim() && !customDict.includes(newDictWord.trim())) {
                  setCustomDict([...customDict, newDictWord.trim()]);
                  setNewDictWord('');
                }
              }}
            >
              + 추가
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {customDict.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 예외 단어가 없습니다.</div>
            )}
            {customDict.map((w) => (
              <span key={w} className="att-chip">
                <span>{w}</span>
                <button type="button" onClick={() => setCustomDict(customDict.filter((x) => x !== w))}>×</button>
              </span>
            ))}
          </div>
        </>
      )}

      {subTab === 'meddra' && (() => {
        const isImporting = meddraImportState.kind === 'loading';
        const runMeddraSearch = async () => {
          const q = meddraQuery.trim();
          const seq = ++meddraSearchSeqRef.current;
          if (!q) {
            setMeddraHits([]);
            setMeddraShowAll(false);
            setMeddraSearchedQuery('');
            return;
          }
          const hits = await searchMeddraSafe(q);
          if (seq !== meddraSearchSeqRef.current) return;
          setMeddraSearchedQuery(q);
          setMeddraShowAll(false);
          if (hits) {
            setMeddraHits(hits);
            return;
          }
          const fallback = curCase.meddra
            .filter((m) => m.ko.includes(q) || m.code.includes(q))
            .map((m) => ({ code: m.code, term: m.ko, ptCode: m.code, currency: 'Y', lang: meddraLang }));
          setMeddraHits(fallback);
        };
        return (
          <div className="card">
            <div className="card-head">
              <strong>공식 MedDRA `llt.asc` ($ 구분자 · Current 전용)</strong>
              <select
                aria-label="MedDRA 언어"
                className="policy-select"
                value={meddraLang}
                disabled={isImporting}
                onChange={(e) => setMeddraLang(e.target.value as 'ko' | 'en')}
              >
                <option value="ko">한국어 (ko)</option>
                <option value="en">영문 (en)</option>
              </select>
            </div>
            <div
              className={`meddra-status-bar ${meddraStatus.totalCount > 0 ? 'ready' : 'empty'}`}
              data-testid="meddra-status-bar"
            >
              {meddraStatus.totalCount > 0
                ? `로컬 인덱스 준비됨 · 총 ${meddraStatus.totalCount.toLocaleString()}건 (한국어 ${meddraStatus.koCount.toLocaleString()}건 · 영문 ${meddraStatus.enCount.toLocaleString()}건)`
                : '로컬 인덱스 미등록 · llt.asc 파일을 업로드하면 로컬 검색이 활성화됩니다.'}
            </div>
            <p style={{ fontSize: 12, color: 'var(--ink-soft)', marginBottom: 10 }}>
              언어를 선택한 뒤 공식 MedDRA <code>llt.asc</code> 파일을 업로드하면 유효 용어(<code>llt_currency='Y'</code>)만 로컬 인덱싱합니다.
            </p>
            <input
              type="file"
              accept=".asc,.csv,.txt"
              disabled={isImporting}
              onChange={async (e) => {
                const inputEl = e.currentTarget;
                const file = inputEl.files?.[0];
                if (!file) return;
                const targetLang = meddraLang;
                setMeddraImportState({ kind: 'loading', fileName: file.name, lang: targetLang });
                try {
                  const txt = await file.text();
                  const imported = await importMeddraTextSafe(txt, targetLang);
                  const count =
                    imported !== null
                      ? imported
                      : txt
                          .split(/\r?\n/)
                          .filter((line) => {
                            const cols = line.split('$');
                            return cols.length >= 10 && cols[0].trim().length > 0 && cols[9].trim() === 'Y';
                          }).length;
                  if (count > 0) {
                    onImportMeddra(targetLang, count);
                    meddraSearchSeqRef.current += 1;
                    setMeddraHits([]);
                    setMeddraSearchedQuery('');
                    if (imported !== null) {
                      await onRefreshMeddraStatus?.();
                    }
                    setMeddraImportState({ kind: 'success', fileName: file.name, lang: targetLang, count });
                    onToast(`MedDRA ${targetLang.toUpperCase()} ${count.toLocaleString()}건을 인덱싱했습니다.`);
                  } else {
                    setMeddraImportState({
                      kind: 'error',
                      fileName: file.name,
                      lang: targetLang,
                      message: '유효한 MedDRA Current(Y) 행을 찾지 못했습니다. ($ 구분 llt.asc 형식을 확인하세요.)',
                    });
                    onToast('유효한 MedDRA 행을 찾지 못했습니다.');
                  }
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setMeddraImportState({ kind: 'error', fileName: file.name, lang: targetLang, message });
                  onToast(`MedDRA 임포트 실패: ${message}`);
                } finally {
                  inputEl.value = '';
                }
              }}
            />
            {meddraImportState.kind === 'loading' && (
              <div className="meddra-import-feedback loading" role="status">
                &ldquo;{meddraImportState.fileName}&rdquo; ({formatMeddraLangLabel(meddraImportState.lang)}) 인덱싱 중… 대용량 파일은 수 초 걸릴 수 있습니다.
              </div>
            )}
            {meddraImportState.kind === 'success' && (
              <div className="meddra-import-feedback success" role="status">
                업로드 완료: &ldquo;{meddraImportState.fileName}&rdquo; · {formatMeddraLangLabel(meddraImportState.lang)} {meddraImportState.count.toLocaleString()}건 인덱싱됨
              </div>
            )}
            {meddraImportState.kind === 'error' && (
              <div className="meddra-import-feedback error" role="alert">
                업로드 실패 ({meddraImportState.fileName}): {meddraImportState.message}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
              <input
                aria-label="MedDRA 용어 검색"
                className="field-inp"
                placeholder="용어 또는 숫자 코드 검색"
                value={meddraQuery}
                onChange={(e) => {
                  setMeddraQuery(e.target.value);
                  setMeddraSearchedQuery('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void runMeddraSearch();
                  }
                }}
              />
              <button
                type="button"
                className="btn-xs primary"
                onClick={() => { void runMeddraSearch(); }}
              >
                검색
              </button>
            </div>
            {meddraHits.length > 0 && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {meddraHits.slice(0, meddraShowAll ? meddraHits.length : 8).map((h) => (
                  <div key={`${h.lang}-${h.code}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span><b>{h.term}({h.code})</b> <span style={{ color: 'var(--ink-muted)' }}>[{h.lang}]</span></span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        onApplyMeddraTerm(h.term, h.code);
                        closeModal();
                      }}
                    >
                      사례 적용
                    </button>
                  </div>
                ))}
                {!meddraShowAll && meddraHits.length > 8 && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setMeddraShowAll(true)}
                  >
                    더 보기 (+{meddraHits.length - 8}건)
                  </button>
                )}
              </div>
            )}
            {meddraSearchedQuery && meddraHits.length === 0 && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ink-muted)' }}>
                일치하는 MedDRA 용어가 없습니다.
              </div>
            )}
          </div>
        );
      })()}
    </>
  );

  const renderMcpPanel = () => (
    <>
      <div className="card">
        <div className="card-head"><strong>다른 앱에서 ADR Note 도구 사용하기</strong></div>
        <p>Codex·Claude 등에서 ADR Note 도구를 사용할 수 있습니다.</p>
        <ul style={{ margin: '6px 0 0', paddingLeft: 20 }}>
          <li>주의해야 할 의학 약어 검사</li>
          <li>약물 정보 사이트 링크 생성</li>
          <li>로컬 MedDRA 용어 검색</li>
        </ul>
      </div>
      <p style={{ color: 'var(--ink-soft)' }}>설정 저장 후 해당 앱에서 연결을 확인하세요.</p>
      <div className="two-col">
        {['ChatGPT Desktop (Codex)', 'Claude Desktop', 'Antigravity / Cursor'].map((cli) => (
          <div key={cli} className="card">
            <div className="card-head"><strong>{cli === 'ChatGPT Desktop (Codex)' ? 'Codex' : cli}</strong></div>
            <button
              type="button"
              className="btn-xs primary"
              onClick={async () => {
                try {
                  const res = await registerMcpClientSafe(cli);
                  const msg = res ? `${cli === 'ChatGPT Desktop (Codex)' ? 'Codex' : cli}에 ADR Note 도구 설정을 저장했습니다 (${res.configPath}). 해당 앱에서 실제 연결을 확인해 주세요.` : '데스크톱 앱에서 등록해 주세요.';
                  setMcpLog(msg);
                  onToast(msg);
                } catch (error) {
                  const msg = `다른 앱에 도구 설정 저장 실패: ${String(error)}`;
                  setMcpLog(msg);
                  onToast(msg);
                }
              }}
            >
              사용 설정 저장
            </button>
          </div>
        ))}
      </div>
      <div className="card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{mcpLog}</div>
    </>
  );

  return (
    <div
      className={`modal-backdrop open ${isSettingsOpen && effectiveSettingsMode === 'card' ? 'onboarding-backdrop' : ''}`}
      onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
    >
      {/* 통합 설정: 간편 설정(카드형) <-> 자세한 설정 */}
      {isSettingsOpen && effectiveSettingsMode === 'card' && (
        <OnboardingWizard
          onClose={closeModal}
          onFinish={onFinishOnboarding}
          onSkipAll={onSkipOnboarding}
          onSwitchToDetailed={() => setSettingsMode('detailed')}
          llmConfig={llmConfig}
          setLlmConfig={setLlmConfig}
          providerStatuses={providerStatuses}
          onRefreshProviders={onRefreshProviders}
          onLoginCodex={connectCodex}
          policy={policy}
          onChangePolicy={onChangePolicy}
          reportConfig={reportConfig}
          setReportConfig={setReportConfig}
          pathBCases={pathBCases}
          setPathBCases={setPathBCases}
          onToast={onToast}
        />
      )}

      {isSettingsOpen && effectiveSettingsMode === 'detailed' && (
        <div className="modal wide" data-testid="detailed-settings-modal">
          <div className="modal-head">
            <h3>설정</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="settings-mode-switch" role="tablist" aria-label="설정 보기 방식">
                <button
                  type="button"
                  className="settings-mode-btn"
                  onClick={() => setSettingsMode('card')}
                >
                  간편 설정 (카드형)
                </button>
                <button
                  type="button"
                  className="settings-mode-btn active"
                  onClick={() => setSettingsMode('detailed')}
                >
                  자세한 설정
                </button>
              </div>
              <button type="button" className="icon-xs" aria-label="설정 닫기" onClick={closeModal}>✕</button>
            </div>
          </div>

          <div className="modal-tabs">
            {(
              [
                ['ai', 'AI · 모델'],
                ['medicalApi', '공공데이터 · 의학 API'],
                ['report', '평가 방식 · 규칙'],
                ['uiux', '화면 · UI/UX'],
                ['ref', '참고자료 · MedDRA'],
                ['mcp', '다른 앱에서 사용 (MCP)'],
                ['update', '업데이트'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`m-tab ${settingsTab === k ? 'active' : ''}`}
                onClick={() => setSettingsTab(k)}
              >
                {lbl}
              </button>
            ))}
          </div>

          {settingsTab === 'ref' && (
            <div className="modal-tabs" style={{ background: 'var(--panel)' }}>
              {(
                [
                  ['wiki', '내 참고자료'],
                  ['builtin', '기본 의학용어 · 약어'],
                  ['dict', '예외 단어'],
                  ['meddra', '공식 MedDRA 임포트'],
                ] as const
              ).map(([k, lbl]) => (
                <button key={k} type="button" className={`m-tab ${subTab === k ? 'active' : ''}`} onClick={() => setSubTab(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          )}

          <div className="modal-body">
            {settingsTab === 'ai' && renderAiPanel()}
            {settingsTab === 'medicalApi' && (
              <MedicalApiSettings
                dataGoKr={{ value: dataGoKrKey, setValue: setDataGoKrKey, connected: medApiStatus.dataGoKr }}
                openFda={{ value: openFdaKey, setValue: setOpenFdaKey, connected: medApiStatus.openFda }}
                ncbi={{ value: ncbiKey, setValue: setNcbiKey, connected: medApiStatus.ncbi }}
                saveKey={saveKeyWithToast}
                removeKey={removeKeyWithToast}
                refreshStatus={refreshMedApiStatus}
                onCheckMfdsApis={checkMfdsApisSafe}
              />
            )}
            {settingsTab === 'report' && renderReportPanel()}
            {settingsTab === 'uiux' && (
              <UiUxSettingsTab
                uiSettings={uiSettings}
                onChangeUiSettings={(next) => onUpdateUiSettings?.(next)}
                theme={theme}
                onChangeTheme={(next) => onUpdateTheme?.(next)}
              />
            )}
            {settingsTab === 'ref' && renderRefBody()}
            {settingsTab === 'mcp' && renderMcpPanel()}
            {settingsTab === 'update' && <UpdateSettings onAvailable={onUpdateAvailable} />}
          </div>
          <div className="settings-version-footer" data-testid="settings-version-footer">
            <span>
              현재 버전: <b>ADR Note v{appVersionStatus?.currentVersion || APP_FALLBACK_VERSION}</b>
              {' · '}
              마지막 업데이트: {appVersionStatus?.installedAt || '설치 버전에서 확인 가능'}
            </span>
            {settingsTab !== 'update' && (
              <button type="button" className="btn-xs" onClick={() => setSettingsTab('update')}>
                업데이트 확인
              </button>
            )}
          </div>
        </div>
      )}

      {/* A4 양식 · 의견 빠른 설정 */}
      {(activeModal === 'reportConfig' || activeModal === 'rules') && (
        <div className="modal wide" id="modalReportConfig">
          <div className="modal-head">
            <h3>평가 방식 · 규칙</h3>
            <button type="button" className="icon-xs" aria-label="설정 닫기" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-body">{renderReportPanel()}</div>
        </div>
      )}

      {/* 참고자료 · 사전 · MedDRA 빠른 창 */}
      {activeModal === 'ref' && (
        <div className="modal wide">
          <div className="modal-head">
            <h3>참고자료 · 사전 · MedDRA</h3>
            <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
          </div>
          <div className="modal-tabs">
            {(
              [
                ['wiki', '내 참고자료'],
                ['builtin', '기본 의학용어 · 약어'],
                ['dict', '내 추가 예외 단어'],
                ['meddra', '공식 MedDRA 임포트'],
              ] as const
            ).map(([k, lbl]) => (
              <button key={k} type="button" className={`m-tab ${subTab === k ? 'active' : ''}`} onClick={() => setSubTab(k)}>
                {lbl}
              </button>
            ))}
          </div>
          <div className="modal-body">{renderRefBody()}</div>
        </div>
      )}

      {/* 평가 상세 체크리스트 & 수동 조정 */}
      {activeModal === 'eval' && (() => {
        const whoChecks = curCase.evalSummary.whoChecks || buildDefaultWhoChecks(curCase);
        const korItems = getCaseKorItems(curCase);
        const naranjoItems = getCaseNaranjoItems(curCase);
        const ctcaeGrades = curCase.evalSummary.ctcaeGrades || buildDefaultCtcaeGrades(curCase);
        const saeItems = curCase.evalSummary.saeItems || buildDefaultSaeItems(curCase);
        const matchedWhoKey = extractWhoKey(curCase.evalSummary.who);
        const normalizedWho = normalizeWhoSelectValue(curCase.evalSummary.who);

        const renderBadge = (
          state: EvalCheckState,
          onClick: () => void,
          ariaLabel: string
        ) => {
          const sym = state === 'ok' ? '✓' : state === 'no' ? '✕' : '—';
          return (
            <button
              type="button"
              className={`chk-badge ${state} editable`}
              onClick={onClick}
              title="클릭하여 판정(✓ / ✕ / —) 직접 변경"
              aria-label={ariaLabel}
            >
              {sym}
            </button>
          );
        };

        const toggleWhoCheck = (catKey: string, idx: number) => {
          const cloned: typeof whoChecks = { ...whoChecks };
          const list = [...(cloned[catKey] || [])];
          const curItem = list[idx];
          if (!curItem) return;
          list[idx] = { ...curItem, state: cycleCheckState(curItem.state) };
          cloned[catKey] = list;
          const fullOk = WHO_OFFICIAL_CATS.find((cat) => {
            const arr = cloned[cat.key] || [];
            return arr.length > 0 && arr.every((x) => x.state === 'ok');
          });
          onUpdateEvalSummary?.({
            whoChecks: cloned,
            ...(fullOk ? { who: formatWhoLabelFromKey(fullOk.key) } : {}),
          });
        };

        const updateWhoNote = (catKey: string, idx: number, note: string) => {
          const cloned: typeof whoChecks = { ...whoChecks };
          const list = [...(cloned[catKey] || [])];
          if (!list[idx]) return;
          list[idx] = { ...list[idx], note };
          cloned[catKey] = list;
          onUpdateEvalSummary?.({ whoChecks: cloned }, true);
        };

        const toggleScoreItem = (kind: 'kor' | 'naranjo', idx: number) => {
          const list = (kind === 'kor' ? korItems : naranjoItems).map((item) => ({ ...item }));
          const target = list[idx];
          if (!target) return;
          const nextState = cycleCheckState(target.state);
          const nextScore =
            nextState === 'ok'
              ? (target.okScore ?? 1)
              : nextState === 'no'
                ? (target.noScore ?? 0)
                : 0;
          list[idx] = { ...target, state: nextState, score: nextScore, locked: true };
          if (kind === 'kor') {
            onUpdateEvalSummary?.({ korItems: list, kor: formatKorSummary(list) });
          } else {
            onUpdateEvalSummary?.({ naranjoItems: list, naranjo: formatNaranjoSummary(list) });
          }
        };

        const updateScoreNote = (kind: 'kor' | 'naranjo', idx: number, note: string) => {
          const list = (kind === 'kor' ? korItems : naranjoItems).map((item) => ({ ...item }));
          if (!list[idx]) return;
          list[idx] = { ...list[idx], note, locked: true };
          if (kind === 'kor') {
            onUpdateEvalSummary?.({ korItems: list }, true);
          } else {
            onUpdateEvalSummary?.({ naranjoItems: list }, true);
          }
        };

        const toggleCtcaeGrade = (idx: number) => {
          const nextGrades = ctcaeGrades.map((g, i) => ({
            ...g,
            state: (i === idx ? 'ok' : 'no') as EvalCheckState,
          }));
          const picked = nextGrades[idx];
          const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
          const hasSae = saeItems.some((s) => s.state === 'ok');
          onUpdateEvalSummary?.({
            ctcaeGrades: nextGrades,
            ctcae: `CTCAE G${picked.grade} · ${hasSae ? '중대성(SAE) 검토' : '비중대'}`,
            ctcaeSource: 'manual',
            ...(prevGrade !== picked.grade ? { ctcaeReason: undefined } : {}),
          });
        };

        const toggleSaeItem = (idx: number) => {
          const nextSae = saeItems.map((s, i) =>
            i === idx ? { ...s, state: (s.state === 'ok' ? 'no' : 'ok') as EvalCheckState } : s
          );
          const activeGrade = ctcaeGrades.find((g) => g.state === 'ok')?.grade || 3;
          const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
          const hasSae = nextSae.some((s) => s.state === 'ok');
          onUpdateEvalSummary?.({
            saeItems: nextSae,
            ctcae: `CTCAE G${activeGrade} · ${hasSae ? '중대성(SAE) 검토' : '비중대'}`,
            ctcaeSource: 'manual',
            ...(prevGrade !== activeGrade ? { ctcaeReason: undefined } : {}),
          });
        };

        return (
          <div className="modal wide" data-testid="eval-checklist-modal">
            <div className="modal-head">
              <h3>인과성 · 중증도 판정</h3>
              <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
            </div>
            <div className="modal-tabs" role="tablist" aria-label="인과성 및 중증도 평가 도구">
              {(
                [
                  ['who', 'WHO-UMC'],
                  ['kor', '한국형 v2.0 (8항목)'],
                  ['naranjo', '나란조 (10항목)'],
                  ['ctcae', 'CTCAE / 법정 SAE'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={evalTab === k}
                  className={`m-tab ${evalTab === k ? 'active' : ''}`}
                  onClick={() => setEvalTab(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="modal-body">
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--ink-soft)',
                  background: 'var(--surface-sub)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '7px 10px',
                  marginBottom: 10,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                }}
              >
                <span>
                  각 <b style={{ color: 'var(--green)' }}>✓</b>/<b style={{ color: 'var(--red)' }}>✕</b>/<b>—</b> 배지를 눌러 직접 수정하고, 근거 문장도 바로 고칠 수 있습니다.
                </span>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    onUpdateEvalSummary?.({
                      whoChecks: undefined,
                      korItems: undefined,
                      naranjoItems: undefined,
                      ctcaeGrades: undefined,
                      saeItems: undefined,
                    });
                    onToast('체크리스트를 기본 판정 상태로 복원했습니다.');
                  }}
                >
                  ↺ 초기 판정 복원
                </button>
              </div>

              {evalTab === 'who' && (
                <>
                  {onUpdateEvalSummary && (
                    <div className="card" style={{ marginBottom: 12 }}>
                      <div className="card-head">
                        <strong>수동 판정 조정</strong>
                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>아래 표의 범주나 ✓/✕ 배지를 클릭해도 바로 반영됩니다</span>
                      </div>
                      <div className="two-col">
                        <label style={{ fontSize: 12 }}>
                          WHO-UMC 등급
                          <select
                            aria-label="WHO-UMC 수동 등급"
                            className="policy-select"
                            style={{ width: '100%', marginTop: 4 }}
                            value={normalizedWho}
                            onChange={(e) => {
                              const nextWho = e.target.value;
                              const nextKey = extractWhoKey(nextWho);
                              onUpdateEvalSummary({
                                who: nextWho,
                                whoChecks: buildDefaultWhoChecks(curCase, nextKey),
                              });
                            }}
                          >
                            {WHO_SELECT_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        </label>
                        <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                          <span style={{ color: 'var(--ink-muted)', marginBottom: 4 }}>현재 판정 상태</span>
                          <span className="lit-role-tag" style={{ alignSelf: 'flex-start' }}>
                            현재 판정: {curCase.evalSummary.who}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  <table className="wide-tbl">
                    <thead>
                      <tr>
                        <th style={{ width: '24%' }}>인과성 용어</th>
                        <th>공식 평가 기준 (✓/✕) · 본 사례 판정 사유 (옆 칸에서 바로 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {WHO_OFFICIAL_CATS.map((cat) => {
                        const matched = matchedWhoKey === cat.key;
                        const checks = whoChecks[cat.key] || [];
                        return (
                          <tr
                            key={cat.key}
                            className={matched ? 'eval-cat-row matched' : 'eval-cat-row'}
                          >
                            <td>
                              <b>{cat.title}</b>
                              <div style={{ marginTop: 6 }}>
                                {matched ? (
                                  <span className="lit-role-tag">현재 판정 ✓</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    onClick={() => {
                                      const nextWho = formatWhoLabelFromKey(cat.key);
                                      onUpdateEvalSummary?.({
                                        who: nextWho,
                                        whoChecks: buildDefaultWhoChecks(curCase, cat.key),
                                      });
                                    }}
                                  >
                                    이 범주로 판정
                                  </button>
                                )}
                              </div>
                            </td>
                            <td>
                              <div className="crit-list">
                                {cat.items.map((txt, idx) => {
                                  const ch = checks[idx] || { state: 'na' as EvalCheckState, note: '' };
                                  return (
                                    <div key={txt} className="crit-item">
                                      {renderBadge(
                                        ch.state,
                                        () => toggleWhoCheck(cat.key, idx),
                                        `${cat.key} 기준 ${idx + 1} 판정`
                                      )}
                                      <span className="crit-text">{txt}</span>
                                      <div className="crit-note-wrap" data-value={ch.note}>
                                      <textarea
                                        rows={1}
                                        className="crit-note crit-note-side"
                                        aria-label={`${cat.key} 기준 ${idx + 1} 근거`}
                                        value={ch.note}
                                        placeholder="판정 사유 직접 입력…"
                                        title="클릭해 판정 사유를 직접 수정할 수 있습니다"
                                        onChange={(e) => updateWhoNote(cat.key, idx, e.target.value)}
                                      />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </>
              )}

              {(evalTab === 'kor' || evalTab === 'naranjo') && (() => {
                const isKor = evalTab === 'kor';
                const items = isKor ? korItems : naranjoItems;
                const summary = isKor ? curCase.evalSummary.kor : curCase.evalSummary.naranjo;
                const guide = isKor
                  ? '한국형 v2.0 기준: 확실함 ≥12 · 상당히 확실함 6~11 · 가능함 2~5'
                  : 'Naranjo 기준: Definite ≥9 · Probable 5~8 · Possible 1~4';
                return (
                  <>
                    <div className="card" style={{ background: 'var(--accent-soft)', padding: '9px 12px', marginBottom: 10 }}>
                      <strong>{summary} ({guide})</strong>
                    </div>
                    <table className="wide-tbl">
                      <thead>
                        <tr>
                          <th style={{ width: '8%', textAlign: 'center' }}>판정</th>
                          <th style={{ width: '42%' }}>공식 평가 항목</th>
                          <th style={{ width: '12%' }}>점수</th>
                          <th>본 사례 임상 근거 (클릭 시 수정)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((item, idx) => (
                          <tr key={item.label}>
                            <td style={{ textAlign: 'center' }}>
                              {renderBadge(
                                item.state,
                                () => toggleScoreItem(evalTab, idx),
                                `${item.label} 판정`
                              )}
                            </td>
                            <td><b>{item.label}</b></td>
                            <td><b>{item.score > 0 ? `+${item.score}점` : `${item.score}점`}</b></td>
                            <td>
                              <input
                                type="text"
                                className="crit-note"
                                aria-label={`${item.label} 근거`}
                                style={{ fontSize: 12, color: 'var(--ink)' }}
                                value={item.note}
                                placeholder="임상 근거 입력…"
                                onChange={(e) => updateScoreNote(evalTab, idx, e.target.value)}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                );
              })()}

              {evalTab === 'ctcae' && (
                <>
                  {onUpdateEvalSummary && (
                    <div className="card" style={{ marginBottom: 12 }}>
                      <div className="card-head">
                        <strong>CTCAE / 중대성(SAE) 직접 입력</strong>
                        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>아래 ✓ 배지를 클릭해도 바로 반영됩니다</span>
                      </div>
                      <label style={{ fontSize: 12, display: 'block' }}>
                        CTCAE ({CTCAE_VERSION}) / 중대성(SAE)
                        <input
                          aria-label="CTCAE 수동 입력"
                          className="field-inp"
                          style={{ width: '100%', marginTop: 4 }}
                          value={curCase.evalSummary.ctcae}
                          onChange={(e) => {
                            const nextValue = e.target.value;
                            const prevGrade = extractCtcaeGradeNumber(curCase.evalSummary.ctcae);
                            const nextGrade = extractCtcaeGradeNumber(nextValue);
                            onUpdateEvalSummary({
                              ctcae: nextValue,
                              ctcaeSource: 'manual',
                              ...(prevGrade !== nextGrade ? { ctcaeReason: undefined } : {}),
                            });
                          }}
                        />
                      </label>
                      {curCase.evalSummary.ctcaeReason && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-soft)', marginTop: 6 }}>
                          <b>판정 근거:</b> {curCase.evalSummary.ctcaeReason}
                        </div>
                      )}
                    </div>
                  )}

                  <details className="ctcae-guide-details">
                    <summary>CTCAE {CTCAE_VERSION} · 법정 SAE 가이드라인 보기</summary>
                    <CtcaeGuidelinePanel compact />
                  </details>

                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', marginBottom: 6 }}>
                    1) CTCAE {CTCAE_VERSION} (2025.07 · {CTCAE_MEDDRA_VERSION}) 중증도 등급 비교 (✓ 클릭 시 해당 등급 선택)
                  </div>
                  <table className="wide-tbl" style={{ marginBottom: 12 }}>
                    <thead>
                      <tr>
                        <th style={{ width: '8%', textAlign: 'center' }}>해당</th>
                        <th style={{ width: '20%' }}>등급</th>
                        <th style={{ width: '36%' }}>공식 정의</th>
                        <th>본 사례 근거 (클릭 시 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ctcaeGrades.map((g, idx) => (
                        <tr key={g.grade} className={g.state === 'ok' ? 'eval-cat-row matched' : 'eval-cat-row'}>
                          <td style={{ textAlign: 'center' }}>
                            {renderBadge(g.state, () => toggleCtcaeGrade(idx), `${g.label} 선택`)}
                          </td>
                          <td><b>{g.label}</b></td>
                          <td>{g.definition}</td>
                          <td>
                            <input
                              type="text"
                              className="crit-note"
                              aria-label={`${g.label} 근거`}
                              style={{ fontSize: 12, color: 'var(--ink)' }}
                              value={g.note}
                              placeholder="근거 메모 입력…"
                              onChange={(e) => {
                                const nextGrades = ctcaeGrades.map((item, i) =>
                                  i === idx ? { ...item, note: e.target.value } : item
                                );
                                onUpdateEvalSummary?.({ ctcaeGrades: nextGrades }, true);
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)', marginBottom: 6 }}>
                    2) 약사법·식약처 법정 중대한 이상사례(SAE) 5대 기준
                  </div>
                  <table className="wide-tbl">
                    <thead>
                      <tr>
                        <th style={{ width: '8%', textAlign: 'center' }}>해당</th>
                        <th style={{ width: '35%' }}>법정 중대성 기준</th>
                        <th>본 사례 검토 결과 (클릭 시 수정)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {saeItems.map((s, idx) => (
                        <tr key={s.label}>
                          <td style={{ textAlign: 'center' }}>
                            {renderBadge(s.state, () => toggleSaeItem(idx), `${s.label} 해당 여부`)}
                          </td>
                          <td><b>{s.label}</b></td>
                          <td>
                            <input
                              type="text"
                              className="crit-note"
                              aria-label={`${s.label} 근거`}
                              style={{ fontSize: 12, color: 'var(--ink)' }}
                              value={s.note}
                              placeholder="검토 결과 입력…"
                              onChange={(e) => {
                                const nextSae = saeItems.map((item, i) =>
                                  i === idx ? { ...item, note: e.target.value } : item
                                );
                                onUpdateEvalSummary?.({ saeItems: nextSae }, true);
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        );
      })()}

      {/* MCP 연결 */}
      {activeModal === 'mcp' && (
        <div className="modal">
          <div className="modal-head"><h3>다른 앱에서 ADR Note 도구 사용 (MCP)</h3><button type="button" className="icon-xs" onClick={closeModal}>✕</button></div>
          <div className="modal-body">{renderMcpPanel()}</div>
        </div>
      )}

      {/* KAERS 8탭 도우미 (1~8탭 전체) */}
      {activeModal === 'kaers' && (() => {
        const patientTxt = curCase.meta.map((m) => `${m.k}: ${m.v}`).join(' / ') || `${curCase.patientName || '-'} / ${curCase.sexAge || '-'}`;
        const drugTxt =
          [
            ...curCase.suspectRows.map((s) => `[의심약] ${s.drug} | 용량:${s.dose} 횟수:${s.freq} 간격:${s.interval} | ${s.startDate}~${s.endDate} | 조치:${s.action} | 재투여:${s.rechallenge}`),
            ...curCase.concomRows.map((c) => `[병용약] ${c.drug} | ${c.startDate}~${c.endDate} | 조치:${c.action}`),
          ].join('\n') || '입력된 의약품 없음';
        const adrTxt =
          curCase.adrRows
            .map((a) => `${a.term}${a.meddra ? `(${a.meddra})` : ''} | 발현:${a.startDate} 종료:${a.endDate} | 결과:${a.outcome || '미선택'} | 중대성:${a.sae} | 조치:${a.action}`)
            .join('\n') || '입력된 이상반응 없음';
        const evalOpinionTxt = `WHO-UMC: ${curCase.evalSummary.who} / 한국형: ${curCase.evalSummary.kor} / Naranjo: ${curCase.evalSummary.naranjo}\n\n${curCase.opinion}`;
        const refsTxt = curCase.evidence.map((e) => `[${e.drug}] ${e.sourceLabel}: ${e.quote}`).join('\n') || '없음';
        const allText = [
          `[탭 1 · 기본정보] 제목: ${curCase.title || '-'} / 보고일: ${curCase.dateSort}`,
          `[탭 2 · 환자정보] ${patientTxt}`,
          `[탭 3 · 의약품]\n${drugTxt}`,
          `[탭 4 · 이상사례]\n${adrTxt}`,
          `[탭 5 · 상세내용]\n${curCase.detail}`,
          `[탭 6~8 · 인과성 및 검토의견]\n${evalOpinionTxt}`,
          `[참고문헌]\n${refsTxt}`,
        ].join('\n\n');
        return (
          <div className="modal wide" data-testid="kaers-8tab-modal">
            <div className="modal-head">
              <h3>KAERS 8탭 작성 · 복사용 도우미</h3>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button type="button" className="btn-xs primary" onClick={() => onCopyText(allText, 'KAERS 1~8탭 전체를 복사했습니다.')}>
                  전체 복사
                </button>
                <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
              </div>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="card">
                <div className="card-head"><strong>탭 1 · 기본 · 보고 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(`제목: ${curCase.title}\n보고일: ${curCase.dateSort}`, '탭 1 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12 }}>제목: {curCase.title || '-'} · 기준일: {curCase.dateSort}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 2 · 환자 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(patientTxt, '탭 2 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12 }}>{patientTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 3 · 의약품 정보 (의심약 · 병용약)</strong><button type="button" className="btn-xs" onClick={() => onCopyText(drugTxt, '탭 3 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{drugTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 4 · 이상사례 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(adrTxt, '탭 4 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{adrTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 5 · 상세내용</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(curCase.detail, '상세내용 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{curCase.detail || '-'}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 6~8 · 인과성 · 검토의견 · 참고문헌</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(evalOpinionTxt, '검토의견 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{evalOpinionTxt}</div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 투약 · 증상 타임라인 (가로 차트) */}
      {activeModal === 'timeline' && (() => {
        const events = timelineForDisplay(curCase);
        const simultaneous = new Map(groupTimelineEvents(events).filter((group) => group.items.length > 1)
          .map((group) => [group.items[0], group.items.length]));
        const defaultIdx = events.findIndex((t) => t.adr);
        const activeIdx =
          selectedTimelineIdx !== null && events[selectedTimelineIdx]
            ? selectedTimelineIdx
            : defaultIdx >= 0
              ? defaultIdx
              : events.length > 0
                ? 0
                : -1;
        const activeEvent = activeIdx >= 0 ? events[activeIdx] : null;
        const datedEvents = events.map((event) => {
          const parsed = parseTimelineTime(event.time);
          if (!parsed?.clock) return null;
          const timestamp = Date.parse(`${parsed.date}T${parsed.clock}:00Z`);
          return Number.isFinite(timestamp) ? timestamp : null;
        });
        // When the whole chart has dates only, use a day scale (not clock positions).
        const dayOnly = datedEvents.every((date) => date === null);
        const dayEvents = events.map((event) => {
          const parsed = parseTimelineTime(event.time);
          const day = parsed && !parsed.clock ? parsed.date : undefined;
          if (!day) return null;
          const value = Date.parse(`${day}T00:00:00Z`);
          return Number.isFinite(value) ? value : null;
        });
        const plotEvents = dayOnly ? dayEvents : datedEvents;
        const validDates = plotEvents.filter((date): date is number => date !== null);
        const firstDate = validDates.length ? Math.min(...validDates) : null;
        const lastDate = validDates.length ? Math.max(...validDates) : null;
        const span = firstDate !== null && lastDate !== null ? lastDate - firstDate : 0;
        const sameCalendarDay =
          firstDate !== null &&
          lastDate !== null &&
          new Date(firstDate).toISOString().slice(0, 10) === new Date(lastDate).toISOString().slice(0, 10);
        const chartDate = sameCalendarDay && !dayOnly && firstDate !== null ? new Date(firstDate).toISOString().slice(0, 10) : undefined;
        const positionForDate = (date: number) =>
          span > 0 && firstDate !== null ? 6 + ((date - firstDate) / span) * 88 : 50;
        const ticks =
          firstDate === null || lastDate === null
            ? []
            : span === 0
              ? [firstDate]
              : sameCalendarDay
                ? [firstDate, Math.round((firstDate + lastDate) / 2), lastDate].filter(
                    (ts, idx, all) => all.indexOf(ts) === idx
                  )
                : [firstDate, firstDate + Math.floor(span / 172800000) * 86400000, lastDate].filter(
                    (date, index, values) => values.indexOf(date) === index
                  );
        const formatTick = (date: number) =>
          sameCalendarDay && !dayOnly
            ? new Date(date).toISOString().slice(11, 16)
            : new Date(date).toISOString().slice(0, 10);
        const inferEventRole = (event: typeof events[number]): 'suspect' | 'concom' | 'adr' =>
          event.role ||
          (event.adr ? 'adr' : /의심약|투약 개시|투여중지|용량/.test(event.tag) ? 'suspect' : 'concom');
        const eventDetails = (event: typeof events[number]) => {
          const sameName = (name: string) => name.trim() === event.label.trim() || name.split('(')[0].trim() === event.label.trim();
          const adr = event.adr ? curCase.adrRows.find((row) => sameName(row.term)) : undefined;
          const drug = !event.adr ? [...curCase.suspectRows, ...curCase.concomRows].find((row) => sameName(row.drug)) : undefined;
          return [
            event.detail,
            drug && drug.drug !== event.label ? drug.drug : '',
            drug?.doseNote ? `용량 ${drug.doseNote}` : '',
            drug?.indication ? `투여 목적 ${drug.indication}` : '',
            adr?.timeNote ? `경과 ${adr.timeNote}` : '',
            adr?.sae ? `중대성 ${adr.sae}` : '',
            adr?.action ? `조치 ${adr.action}` : '',
            adr?.outcome ? `결과 ${adr.outcome}` : '',
          ].filter(Boolean).filter((text, index, all) => all.indexOf(text) === index);
        };
        return (
          <div className="modal wide" data-testid="timeline-horizontal-modal">
            <div className="modal-head">
              <h3>투약 · 증상 타임라인 (가로 차트)</h3>
              <button type="button" className="icon-xs" onClick={closeModal}>✕</button>
            </div>
            <div className="modal-body">
              {events.length === 0 ? (
                <div className="card" style={{ color: 'var(--ink-muted)', fontSize: 12.5 }}>
                  투약 시작/종료일 또는 이상반응 발현/종료일이 입력되면 가로 타임라인이 생성됩니다.
                </div>
              ) : (
                <>
                  {chartDate && (
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 6 }}>
                      기준일 {chartDate} · 시각별 정렬
                    </div>
                  )}
                  <div className="htl-wrap">
                    <div className="htl-axis">
                      <span>약물 / 이상반응</span>
                      <div className="htl-ticks">
                        {ticks.map((tick) => (
                          <span key={tick} style={{ left: `${positionForDate(tick)}%` }}>{formatTick(tick)}</span>
                        ))}
                      </div>
                    </div>
                    {events.map((t, idx) => {
                      const eventDate = plotEvents[idx];
                      const position = eventDate === null ? null : positionForDate(eventDate);
                      const details = eventDetails(t);
                      const isSelected = idx === activeIdx;
                      const role = inferEventRole(t);
                      const eventTime = parseTimelineTime(t.time);
                      const eventDateLabel = eventTime?.date || t.time;
                      return (
                        <div
                          key={`${t.time}_${t.label}_${idx}`}
                          className={`htl-row ${role} ${isSelected ? 'selected' : ''}`}
                          onClick={() => setSelectedTimelineIdx(idx)}
                        >
                          <div>
                            <div className="htl-lbl">
                              {t.label}
                              {simultaneous.has(t) && <span className="tl-simultaneous-badge">동시 투여 {simultaneous.get(t)}건</span>}
                              {role === 'suspect' && <span className="tl-badge suspect">의심약</span>}
                            </div>
                            <div className="htl-sub">
                              <strong className="htl-clock">{eventTime?.clock || '시각 미기록'}</strong>{' '}
                              <span>{eventDateLabel === chartDate ? t.tag : `${eventDateLabel} · ${t.tag}`}</span>
                            </div>
                            {details.map((detail, detailIndex) => <div key={detailIndex} className="htl-detail">{detail}</div>)}
                          </div>
                          <div className="htl-track">
                            {position !== null && <button
                              type="button"
                              className={`tl-pin ${dayOnly ? 'day-only' : ''} ${
                                t.tag === '회복됨'
                                  ? 'recovered'
                                  : t.adr
                                    ? ''
                                    : role === 'suspect'
                                      ? 'drug suspect'
                                      : 'drug concom'
                              }`}
                              style={{ left: `${position}%` }}
                              aria-label={`${t.label} ${t.time}${dayOnly ? ' 시각 미기록' : ''} 시점 상세`}
                              title={`${t.time}${dayOnly ? ' · 시각 미기록' : ''} ${t.detail}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedTimelineIdx(idx);
                              }}
                            />}
                            {position === null && <button type="button" className="btn-xs htl-undated" aria-label={`${t.label} ${t.time} 시점 상세`} onClick={() => setSelectedTimelineIdx(idx)}>{t.time.match(/^\d{4}-\d{2}-\d{2}/) ? '시각 미기록' : '날짜 확인 필요'}</button>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p style={{ fontSize: 11.5, color: 'var(--ink-muted)', margin: 0 }}>
                    ◆ 의심약 · ◇ 병용약 · ● 이상반응 · ● 회복됨 {dayOnly ? '(날짜별 배치 · 시각 미기록)' : '(같은 시각 사건은 세로로 같은 위치에 정렬됩니다)'}
                  </p>
                  {activeEvent && (
                    <div className="card" data-testid="timeline-selected-detail" style={{ background: 'var(--surface-sub)' }}>
                      <div className="card-head" style={{ marginBottom: 4 }}>
                        <strong>{activeEvent.label}</strong>
                        <span className={`tl-badge ${activeEvent.tag === '회복됨' ? 'recovered' : activeEvent.adr ? 'adr' : inferEventRole(activeEvent) === 'suspect' ? 'suspect' : 'concom'}`}>{activeEvent.time} · {activeEvent.tag}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ink-soft)' }}>{activeEvent.detail}</div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })()}

      {/* 상세 근거표 */}
      {activeModal === 'evidence' && (() => {
        const hasRealExcerpts = curCase.evidence.some((e) => !isLinkOnlyLiteratureItem(e));
        const visibleEvidence = hasRealExcerpts
          ? curCase.evidence.filter((e) => !isLinkOnlyLiteratureItem(e))
          : curCase.evidence;
        return (
        <div className="modal wide" data-testid="evidence-modal">
          <div className="modal-head"><h3>의심약 · 병용약 허가사항 및 문헌 근거 전체 표</h3><button type="button" className="icon-xs" onClick={closeModal}>✕</button></div>
          <div className="modal-body">
            <table className="wide-tbl">
              <thead><tr><th>약물명</th><th>기재 상태</th><th>원문 발췌</th><th>공식 링크</th></tr></thead>
              <tbody>
                {visibleEvidence.map((e, i) => {
                  const linkOnly = isLinkOnlyLiteratureItem(e);
                  return (
                    <tr key={i}>
                      <td><b>{e.drug}</b><br /><span style={{ fontSize: 11 }}>{e.role}</span></td>
                      <td style={{ color: linkOnly ? 'var(--ink-muted)' : 'var(--green)', fontWeight: 700 }}>{e.status}</td>
                      <td>{e.quote}</td>
                      <td><a href={e.url} target="_blank" rel="noopener noreferrer">{e.sourceLabel}</a></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}
    </div>
  );
};
