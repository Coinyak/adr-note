import { useEffect, useRef, useState } from 'react';
import type { AdrCase, EvaluationProfile, ReportConfig } from '../../../types/adr';
import { collectPatientNames } from '../../../utils/phiMask';
import {
  filterUnsafeRuleSuggestions,
  LONG_TEXT_RULE_MAX_CHARS,
  LONG_TEXT_RULE_MIN_CHARS,
  type LongTextRuleExtractionResult,
  type RuleSuggestionCandidate,
} from '../../../utils/ruleSuggestion';
import type { EvaluationProfileDraft } from './settingsUtils';

interface UseEvaluationSettingsStateOptions {
  activeModal: string | null;
  isReportPanelVisible: boolean;
  curCase: AdrCase;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  onApplyEvaluationConfig: (draft: EvaluationProfileDraft) => void;
  onExtractRulesFromLongText?: (params: {
    sourceText: string;
    existingCriteria?: string;
    existingStyleRules?: string[];
    signal?: AbortSignal;
  }) => Promise<LongTextRuleExtractionResult & { error?: string }>;
  onToast: (message: string) => void;
}

/**
 * Owns evaluation-profile draft editing, long-text rule extraction, and common-rule
 * editing state across Settings tab switches while resetting drafts when the modal
 * or active case changes.
 */
export function useEvaluationSettingsState({
  activeModal,
  isReportPanelVisible,
  curCase,
  reportConfig,
  setReportConfig,
  onApplyEvaluationConfig,
  onExtractRulesFromLongText,
  onToast,
}: UseEvaluationSettingsStateOptions) {
  const [ruleInput, setRuleInput] = useState('');
  const ruleEditInputRef = useRef<HTMLInputElement | null>(null);
  const ruleEditButtonRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const ruleEditReturnFocusRef = useRef<string | null>(null);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingRuleText, setEditingRuleText] = useState('');

  const [evaluationProfileName, setEvaluationProfileName] = useState('');
  const [showEvaluationProfileForm, setShowEvaluationProfileForm] = useState(false);
  const [editingEvaluationProfileId, setEditingEvaluationProfileId] = useState<string | null>(null);
  const [evaluationProfileDraft, setEvaluationProfileDraft] = useState<EvaluationProfileDraft | null>(null);

  const [longTextSource, setLongTextSource] = useState('');
  const [longTextCandidates, setLongTextCandidates] = useState<Array<RuleSuggestionCandidate & { selected: boolean }>>([]);
  const [longTextBusy, setLongTextBusy] = useState(false);
  const [longTextError, setLongTextError] = useState('');
  const [longTextExcluded, setLongTextExcluded] = useState<{ count: number; reasons: string[] }>({
    count: 0,
    reasons: [],
  });
  const [longTextEnding, setLongTextEnding] = useState<'concise' | 'polite' | undefined>(undefined);
  const [longTextApplyEnding, setLongTextApplyEnding] = useState(false);
  const longTextAbortRef = useRef<AbortController | null>(null);

  const evaluationProfileNameInputRef = useRef<HTMLInputElement | null>(null);
  const saveEvaluationProfileButtonRef = useRef<HTMLButtonElement | null>(null);
  const evaluationProfileEditButtonRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const restoreSaveEvaluationProfileFocusRef = useRef(false);
  const restoreEvaluationProfileEditFocusRef = useRef<string | null>(null);

  useEffect(() => {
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

  useEffect(() => () => {
    longTextAbortRef.current?.abort();
  }, []);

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

  const applyEvaluationProfile = (profile: EvaluationProfile) => {
    onApplyEvaluationConfig({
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
      ? evaluationProfiles.map((item) => (item.id === existing.id ? profile : item))
      : [profile, ...evaluationProfiles];
    if (applyAfterSave) {
      onApplyEvaluationConfig({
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

  const openNewProfileForm = () => {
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
  };

  const openEditProfileForm = (profile: EvaluationProfile) => {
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

  const abortLongTextExtraction = () => {
    longTextAbortRef.current?.abort();
  };

  const clearLongTextCandidates = () => {
    setLongTextCandidates([]);
    setLongTextEnding(undefined);
    setLongTextApplyEnding(false);
  };

  return {
    ruleInput,
    setRuleInput,
    ruleEditInputRef,
    ruleEditButtonRefs,
    ruleEditReturnFocusRef,
    editingRuleId,
    setEditingRuleId,
    editingRuleText,
    setEditingRuleText,
    evaluationProfiles,
    evaluationProfileName,
    setEvaluationProfileName,
    showEvaluationProfileForm,
    setShowEvaluationProfileForm,
    editingEvaluationProfileId,
    evaluationProfileDraft,
    setEvaluationProfileDraft,
    evaluationProfileNameInputRef,
    saveEvaluationProfileButtonRef,
    evaluationProfileEditButtonRefs,
    longTextSource,
    setLongTextSource,
    longTextCandidates,
    longTextBusy,
    longTextError,
    setLongTextError,
    longTextExcluded,
    longTextEnding,
    longTextApplyEnding,
    setLongTextApplyEnding,
    addCustomRule,
    updateLongTextCandidate,
    extractLongTextRules,
    applyLongTextCandidates,
    applyEvaluationProfile,
    saveEvaluationProfile,
    deleteEvaluationProfile,
    openNewProfileForm,
    openEditProfileForm,
    cancelProfileEdit,
    cancelNewProfile,
    abortLongTextExtraction,
    clearLongTextCandidates,
  };
}

export type EvaluationSettingsState = ReturnType<typeof useEvaluationSettingsState>;
