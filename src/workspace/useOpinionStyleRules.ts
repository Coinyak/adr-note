import { useRef, useState } from 'react';

import { sendLlmChatSafe } from '../services/tauri/ai';
import { type PersistedSettings } from '../services/tauri/settings';
import type {
  AdrCase,
  EvaluationProfile,
  LlmConfig,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  StructuredPhiTerm,
  StyleRuleScope,
} from '../types/adr';
import { computeReviewHash, parseAdrUpdateResponse } from '../domain/adrUpdate';
import {
  applyDeterministicOpinionStyle,
  buildOpinionStyleSystemPrompt,
  validateStyleOnlyRewrite,
  type OpinionStylePreviewResult,
  type StyleInvarianceCheck,
} from '../utils/opinionStyle';
import {
  collectPatientNames,
  collectStructuredPhiTerms,
  isCloudPhiConfirmNeeded,
  resolvePhiApprovalRecipient,
} from '../utils/phiMask';
import { createPhiAttemptGate } from './phiGate';
import {
  buildLongTextRuleExtractionPrompt,
  buildRuleSuggestionPrompt,
  parseLongTextRuleExtractionResponse,
  parseRuleSuggestionsResponse,
  type LongTextRuleExtractionResult,
  type RuleSuggestionCandidate,
  type SuggestedRuleKind,
} from '../utils/ruleSuggestion';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { buildEvaluationHistoryEntry } from './evaluationHistory';
import { stageReasoningEffort } from '../utils/stageEffort';
import type { PhiConfirmationRequest, PhiDecision } from './usePhiGate';

type LiveChatResult = Awaited<ReturnType<typeof sendLlmChatSafe>>;
type ParsedAdrUpdate = ReturnType<typeof parseAdrUpdateResponse>;

export interface AdrJsonRetryResult {
  live: LiveChatResult;
  parsed: ParsedAdrUpdate | null;
}

export type EvaluationProfileDraft = Pick<
  EvaluationProfile,
  'policy' | 'evalTools' | 'opinionParts' | 'ending'
> & {
  criteria: string;
  styleRules?: string[];
  profileId?: string | null;
  profileName?: string;
  evaluationProfiles?: EvaluationProfile[];
};

export interface StyleRuleUndo {
  caseId: string;
  prevOpinion: string;
  prevCustomOpinionEdited?: boolean;
  scope: StyleRuleScope;
  ruleKind?: SuggestedRuleKind;
  savedRuleText?: string;
  addedToScope: boolean;
  profileId?: string;
  prevProfileCriteria?: string;
  prevActiveCriteria?: string;
}

export interface UseOpinionStyleRulesOptions {
  reportConfig: ReportConfig;
  setPolicy: (policy: PolicyMode) => void;
  setReportConfig: (config: ReportConfig) => void;
  latestSettingsRef: { current: PersistedSettings };
  persistSettings: (patch?: Partial<PersistedSettings>) => void;
  curCase: AdrCase;
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (targetId: string, updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  rewriteCasesLocal: (rewrite: (item: AdrCase) => AdrCase) => void;
  evaluationWorkSeq: { current: number };
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  applyCaseCausalityFromFacts: (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
  ) => Promise<AdrCase>;
  callAiWithAdrJsonRetry: (opts: {
    actionLabel?: string;
    systemPrompt: string;
    userPrompt: string;
    patientNames: string[];
    imagesBase64?: string[];
    structuredMaskTerms?: StructuredPhiTerm[];
    proofread?: boolean;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
    injectStreamReviewBrief: boolean;
  }) => Promise<AdrJsonRetryResult>;
  requestPhiConfirmationIfNeeded: (opts: PhiConfirmationRequest) => Promise<PhiDecision>;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  showToast: (message: string) => void;
}

/**
 * Owns evaluation-profile commands, per-report rules, and opinion-style preview/apply/undo.
 * Policy and report config state stay in App so every mutation keeps using persistSettings.
 */
export function useOpinionStyleRules({
  reportConfig,
  setPolicy,
  setReportConfig,
  latestSettingsRef,
  persistSettings,
  curCase,
  getCaseById,
  updateCaseById,
  rewriteCasesLocal,
  evaluationWorkSeq,
  trackBackgroundWork,
  applyCaseCausalityFromFacts,
  callAiWithAdrJsonRetry,
  requestPhiConfirmationIfNeeded,
  llmConfig,
  providerStatuses,
  showToast,
}: UseOpinionStyleRulesOptions) {
  const [reportScopedRulesByCase, setReportScopedRulesByCase] = useState<Record<string, string[]>>({});
  const reportScopedRulesRef = useRef<Record<string, string[]>>({});
  reportScopedRulesRef.current = reportScopedRulesByCase;
  const [opinionStyleBusy, setOpinionStyleBusy] = useState(false);
  const [ruleSuggestBusy, setRuleSuggestBusy] = useState(false);
  const [styleRuleUndo, setStyleRuleUndo] = useState<StyleRuleUndo | null>(null);
  const policyRequestSeq = useRef(0);

  /** Replaces one report's scoped rules and keeps the ref in lockstep with state. */
  const setReportScopedRules = (caseId: string, rules: string[]) => {
    const nextMap = { ...reportScopedRulesRef.current, [caseId]: rules };
    reportScopedRulesRef.current = nextMap;
    setReportScopedRulesByCase(nextMap);
  };

  const handleApplyEvaluationConfig = async (draft: EvaluationProfileDraft) => {
    const targetId = curCase.id;
    const targetCase = getCaseById(targetId) || curCase;
    const nextStyleRules = draft.profileId ? (draft.styleRules ?? []) : [];
    const nextConfig: ReportConfig = {
      ...(latestSettingsRef.current.reportConfig ?? reportConfig),
      ...(draft.evaluationProfiles ? { evaluationProfiles: draft.evaluationProfiles } : {}),
      evalTools: { ...draft.evalTools },
      opinionParts: { ...draft.opinionParts },
      ending: draft.ending,
      activeEvaluationProfileId: draft.profileId ?? null,
      activeEvaluationCriteria: draft.profileId ? draft.criteria.trim() : '',
      activeEvaluationProfileName: draft.profileId ? (draft.profileName || '') : '',
      activeEvaluationStyleRules: nextStyleRules.length > 0 ? [...nextStyleRules] : undefined,
    };
    const rewrittenTarget = rebuildCaseTexts(targetCase, nextConfig, false);

    setPolicy(draft.policy);
    setReportConfig(nextConfig);
    rewriteCasesLocal((item) => rebuildCaseTexts(item, nextConfig, false));
    persistSettings({ policy: draft.policy, reportConfig: nextConfig });

    const requestSeq = ++policyRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const snapshotHash = computeReviewHash(rewrittenTarget);
    const snapshotEval = JSON.stringify(rewrittenTarget.evalSummary);
    const snapshotEvidence = JSON.stringify(rewrittenTarget.evidence);
    const nextCase = await trackBackgroundWork(() => applyCaseCausalityFromFacts(
      rewrittenTarget,
      draft.policy,
      undefined,
      { recomputePairs: true },
    ));
    if (requestSeq !== policyRequestSeq.current || evaluationWorkId !== evaluationWorkSeq.current) return;

    const latestCase = getCaseById(targetId);
    if (!latestCase) return;
    if (
      computeReviewHash(latestCase) !== snapshotHash ||
      JSON.stringify(latestCase.evalSummary) !== snapshotEval ||
      JSON.stringify(latestCase.evidence) !== snapshotEvidence
    ) {
      showToast('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.');
      return;
    }
    updateCaseById(targetId, (current) => {
      if (
        evaluationWorkId !== evaluationWorkSeq.current ||
        computeReviewHash(current) !== snapshotHash ||
        JSON.stringify(current.evalSummary) !== snapshotEval ||
        JSON.stringify(current.evidence) !== snapshotEvidence
      ) return current;
      const rebuilt = rebuildCaseTexts({ ...current, adrRows: nextCase.adrRows, evalSummary: nextCase.evalSummary, aiCausalityNote: undefined }, nextConfig, false);
      const historyEntry = buildEvaluationHistoryEntry({
        curCase: rebuilt,
        reportConfig: nextConfig,
        caseRules: reportScopedRulesRef.current[targetId] ?? [],
        policy: draft.policy,
        provider: 'rules',
        model: 'local',
      });
      return {
        ...rebuilt,
        evaluationHistory: [...(rebuilt.evaluationHistory || []), historyEntry],
      };
    });
  };

  const handleSelectEvaluationProfile = async (profileId: string) => {
    const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
    const profile = (latestConfig.evaluationProfiles || []).find((item) => item.id === profileId);
    if (!profile) return;
    await handleApplyEvaluationConfig({
      policy: profile.policy,
      criteria: profile.criteria || '',
      styleRules: profile.styleRules ? [...profile.styleRules] : [],
      evalTools: { ...profile.evalTools },
      opinionParts: { ...profile.opinionParts },
      ending: profile.ending,
      profileId: profile.id,
      profileName: profile.name,
    });
    showToast(`평가 방식 '${profile.name}'을 적용했습니다.`);
  };

  const handleChangePolicy = async (p: PolicyMode) => {
    const currentConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
    const nextConfig: ReportConfig = currentConfig.activeEvaluationProfileId
      ? {
          ...currentConfig,
          activeEvaluationProfileId: null,
          activeEvaluationCriteria: '',
          activeEvaluationProfileName: '',
          activeEvaluationStyleRules: undefined,
        }
      : currentConfig;
    setPolicy(p);
    if (nextConfig !== currentConfig) {
      setReportConfig(nextConfig);
      persistSettings({ policy: p, reportConfig: nextConfig });
    } else {
      persistSettings({ policy: p });
    }
    const targetId = curCase.id;
    const requestSeq = ++policyRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const snapshotHash = computeReviewHash(curCase);
    const snapshotEval = JSON.stringify(curCase.evalSummary);
    const snapshotEvidence = JSON.stringify(curCase.evidence);
    const nextCase = await trackBackgroundWork(() => applyCaseCausalityFromFacts(curCase, p, undefined, { recomputePairs: true }));
    if (requestSeq !== policyRequestSeq.current || evaluationWorkId !== evaluationWorkSeq.current) return;
    const latestCase = getCaseById(targetId);
    if (!latestCase) return;
    if (
      computeReviewHash(latestCase) !== snapshotHash ||
      JSON.stringify(latestCase.evalSummary) !== snapshotEval ||
      JSON.stringify(latestCase.evidence) !== snapshotEvidence
    ) {
      showToast('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.');
      return;
    }
    const commitConfig = latestSettingsRef.current.reportConfig ?? nextConfig;
    updateCaseById(targetId, (current) => {
      if (
        evaluationWorkId !== evaluationWorkSeq.current ||
        computeReviewHash(current) !== snapshotHash ||
        JSON.stringify(current.evalSummary) !== snapshotEval ||
        JSON.stringify(current.evidence) !== snapshotEvidence
      ) return current;
      const rebuilt = rebuildCaseTexts({ ...current, adrRows: nextCase.adrRows, evalSummary: nextCase.evalSummary, aiCausalityNote: undefined }, commitConfig, false);
      const historyEntry = buildEvaluationHistoryEntry({
        curCase: rebuilt,
        reportConfig: commitConfig,
        caseRules: reportScopedRulesRef.current[targetId] ?? [],
        policy: p,
        provider: 'rules',
        model: 'local',
      });
      return {
        ...rebuilt,
        evaluationHistory: [...(rebuilt.evaluationHistory || []), historyEntry],
      };
    });
  };

  /** 표·약물별 등급·근거를 다시 계산하지 않고 검토의견 표현만 미리보기 한다. */
  const handlePreviewOpinionStyle = async (
    ruleText: string,
    baseOpinion: string,
  ): Promise<OpinionStylePreviewResult> => {
    const snap = getCaseById(curCase.id) || curCase;
    const cleanBase = baseOpinion.trim();
    const local = applyDeterministicOpinionStyle(cleanBase, ruleText);
    if (!local.needsAi || !cleanBase) {
      return {
        ok: true,
        beforeOpinion: cleanBase,
        afterOpinion: local.text,
        source: 'local',
        check: validateStyleOnlyRewrite({
          beforeCase: snap,
          beforeOpinion: cleanBase,
          afterOpinion: local.text,
          ruleText,
        }),
      };
    }

    setOpinionStyleBusy(true);
    try {
      const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
      const sys = buildOpinionStyleSystemPrompt({
        curCase: snap,
        baseOpinion: cleanBase,
        ruleText,
        reportConfig: latestConfig,
        reportRules: reportScopedRulesRef.current[snap.id] ?? [],
      });
      const userPrompt = `원본 검토의견의 사실·약물별 등급·미상 표현을 유지한 채 다음 표현 규칙만 적용해 주세요.\n- ${ruleText.trim()}`;
      const { live, parsed } = await callAiWithAdrJsonRetry({
        actionLabel: '표현 다듬기',
        systemPrompt: sys,
        userPrompt,
        patientNames: collectPatientNames(snap, `${cleanBase}\n${ruleText}`),
        structuredMaskTerms: collectStructuredPhiTerms(snap),
        injectStreamReviewBrief: false,
      });
      if (live.ok && parsed?.ok && parsed.data.opinion?.trim()) {
        const after = parsed.data.opinion.trim();
        return {
          ok: true,
          beforeOpinion: cleanBase,
          afterOpinion: after,
          source: 'ai',
          check: validateStyleOnlyRewrite({
            beforeCase: snap,
            beforeOpinion: cleanBase,
            afterOpinion: after,
            ruleText,
          }),
        };
      }
      const fallbackText = local.text || cleanBase;
      return {
        ok: true,
        beforeOpinion: cleanBase,
        afterOpinion: fallbackText,
        source: 'local',
        check: validateStyleOnlyRewrite({
          beforeCase: snap,
          beforeOpinion: cleanBase,
          afterOpinion: fallbackText,
          ruleText,
        }),
        error: live.ok
          ? 'AI 응답 형식을 읽지 못해 로컬 표현 검사 결과를 표시합니다.'
          : live.offlinePreview
            ? '오프라인 미리보기 모드에서는 로컬 표현 검사 결과를 표시합니다.'
            : live.error,
      };
    } finally {
      setOpinionStyleBusy(false);
    }
  };

  /** 검토의견 수정 차이에서 일반화 가능한 표현/평가 확인 질문 규칙 후보를 추출한다(특정 등급 고정·개인정보 제외). */
  const handleSuggestRulesFromDiff = async (
    beforeOpinion: string,
    afterOpinion: string,
  ): Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }> => {
    const snap = getCaseById(curCase.id) || curCase;
    const patientNames = collectPatientNames(snap, `${beforeOpinion}\n${afterOpinion}`);
    setRuleSuggestBusy(true);
    try {
      const prompt = buildRuleSuggestionPrompt({
        beforeOpinion,
        afterOpinion,
        drugNames: snap.suspectRows.map((r) => r.drug).filter(Boolean),
      });
      const structuredMaskTerms = collectStructuredPhiTerms(snap);
      const preSendNeedsConfirmation = isCloudPhiConfirmNeeded(llmConfig, providerStatuses, false);
      const phiDecision = preSendNeedsConfirmation
        ? await requestPhiConfirmationIfNeeded({
            actionLabel: '규칙 후보 AI 제안',
            previewText: `${prompt.user}\n\n${prompt.system}`,
            patientNames,
            imagesBase64: [],
            structuredMaskTerms,
          })
        : { proceed: true as const, extraMaskTerms: [] as string[] };
      if (!phiDecision.proceed) {
        return { candidates: [], error: '사용자가 외부 전송을 취소했습니다.' };
      }
      const approvedRecipient = preSendNeedsConfirmation
        ? resolvePhiApprovalRecipient(llmConfig, providerStatuses, false)
        : { provider: undefined, model: '' };
      const authorizeAttempt = createPhiAttemptGate({
        llmConfig,
        requestPhiConfirmation: requestPhiConfirmationIfNeeded,
        actionLabel: '규칙 후보 AI 제안',
        patientNames,
        structuredMaskTerms,
        seed: approvedRecipient.provider
          ? { provider: approvedRecipient.provider, model: approvedRecipient.model, decision: phiDecision }
          : undefined,
        initialExtraMaskTerms: phiDecision.extraMaskTerms,
        initialImagesBase64: [],
        initialAllowCloudImages: Boolean(phiDecision.allowCloudImages),
      });
      const live = await sendLlmChatSafe({
        config: llmConfig,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
        patientNames,
        extraMaskTerms: phiDecision.extraMaskTerms,
        structuredMaskTerms,
        imagesBase64: [],
        allowCloudImages: Boolean(phiDecision.allowCloudImages),
        authorizeAttempt,
        injectStreamReviewBrief: false,
      });
      if (!live.ok) {
        return {
          candidates: [],
          error: live.offlinePreview
            ? '오프라인 미리보기 모드에서는 AI 규칙 제안을 호출할 수 없습니다.'
            : live.error,
        };
      }
      const candidates = parseRuleSuggestionsResponse(live.data.reply, patientNames);
      if (candidates.length === 0) {
        return {
          candidates: [],
          error: '안전하게 재사용할 수 있는 규칙 후보를 찾지 못했습니다(특정 등급 고정·개인정보 제외).',
        };
      }
      return { candidates };
    } finally {
      setRuleSuggestBusy(false);
    }
  };

  /** 긴 글에서 평가 기준·표현 규칙 후보를 추출한다. 폼 입력은 건드리지 않고 후보만 돌려준다. */
  const handleExtractRulesFromLongText = async (params: {
    sourceText: string;
    existingCriteria?: string;
    existingStyleRules?: string[];
    signal?: AbortSignal;
  }): Promise<LongTextRuleExtractionResult & { error?: string }> => {
    const sourceText = params.sourceText.trim();
    if (!sourceText) {
      return { candidates: [], excludedCount: 0, excludedReasons: [], error: '긴 글을 먼저 붙여넣어 주세요.' };
    }
    if (params.signal?.aborted) {
      return { candidates: [], excludedCount: 0, excludedReasons: [], error: '사용자가 작업을 중단했습니다.' };
    }
    const snap = getCaseById(curCase.id) || curCase;
    const patientNames = collectPatientNames(snap, sourceText);
    setRuleSuggestBusy(true);
    try {
      const prompt = buildLongTextRuleExtractionPrompt({
        sourceText,
        existingCriteria: params.existingCriteria,
        existingStyleRules: params.existingStyleRules,
      });
      const structuredMaskTerms = collectStructuredPhiTerms(snap);
      const preSendNeedsConfirmation = isCloudPhiConfirmNeeded(llmConfig, providerStatuses, false);
      const phiDecision = preSendNeedsConfirmation
        ? await requestPhiConfirmationIfNeeded({
            actionLabel: '긴 글 규칙 후보 추출',
            previewText: `${prompt.user}\n\n${prompt.system}`,
            patientNames,
            imagesBase64: [],
            structuredMaskTerms,
            signal: params.signal,
          })
        : { proceed: true as const, extraMaskTerms: [] as string[] };
      if (!phiDecision.proceed || params.signal?.aborted) {
        return { candidates: [], excludedCount: 0, excludedReasons: [], error: '사용자가 외부 전송을 취소했습니다.' };
      }
      const approvedRecipient = preSendNeedsConfirmation
        ? resolvePhiApprovalRecipient(llmConfig, providerStatuses, false)
        : { provider: undefined, model: '' };
      const authorizeAttempt = createPhiAttemptGate({
        llmConfig,
        requestPhiConfirmation: requestPhiConfirmationIfNeeded,
        actionLabel: '긴 글 규칙 후보 추출',
        patientNames,
        structuredMaskTerms,
        signal: params.signal,
        seed: approvedRecipient.provider
          ? { provider: approvedRecipient.provider, model: approvedRecipient.model, decision: phiDecision }
          : undefined,
        initialExtraMaskTerms: phiDecision.extraMaskTerms,
        initialImagesBase64: [],
        initialAllowCloudImages: Boolean(phiDecision.allowCloudImages),
      });
      const live = await sendLlmChatSafe({
        config: { ...llmConfig, reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'edit') },
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
        patientNames,
        extraMaskTerms: phiDecision.extraMaskTerms,
        structuredMaskTerms,
        imagesBase64: [],
        allowCloudImages: Boolean(phiDecision.allowCloudImages),
        authorizeAttempt,
        injectStreamReviewBrief: false,
        signal: params.signal,
      });
      if (!live.ok) {
        return {
          candidates: [],
          excludedCount: 0,
          excludedReasons: [],
          error: live.offlinePreview
            ? '오프라인 미리보기 모드에서는 AI 규칙 후보 추출을 호출할 수 없습니다.'
            : live.error || 'AI 규칙 후보 추출에 실패했습니다.',
        };
      }
      const result = parseLongTextRuleExtractionResponse(live.data.reply, patientNames);
      if (result.candidates.length === 0 && !result.ending) {
        return {
          ...result,
          error: result.excludedCount > 0
            ? `안전 기준(등급 고정·개인정보·날짜 포함)으로 ${result.excludedCount}건이 제외되어 적용할 후보가 없습니다.`
            : '원문에서 적용할 만한 규칙 후보를 찾지 못했습니다.',
        };
      }
      return result;
    } finally {
      setRuleSuggestBusy(false);
    }
  };

  /** 검증을 통과한 검토의견 표현만 적용하고, 선택한 범위에 규칙을 저장한다(표·등급 불변). */
  const handleApplyOpinionStyle = (params: {
    nextOpinion: string;
    prevOpinion: string;
    expectedCaseId?: string;
    expectedCurrentOpinion?: string;
    ruleText: string;
    scope: StyleRuleScope;
    ruleKind?: SuggestedRuleKind;
    check: StyleInvarianceCheck;
  }): boolean => {
    if (!params.check.ok) {
      showToast(params.check.violations[0] || '사실 또는 인과성 등급이 달라져 적용할 수 없습니다.');
      return false;
    }
    const snap = getCaseById(curCase.id) || curCase;
    if (params.expectedCaseId && snap.id !== params.expectedCaseId) {
      showToast('보고서가 전환되어 미리보기와 규칙을 적용하지 않았습니다.');
      return false;
    }
    if (
      params.expectedCurrentOpinion !== undefined &&
      snap.opinion !== params.expectedCurrentOpinion
    ) {
      showToast('검토의견이 변경되어 미리보기와 규칙을 적용하지 않았습니다. 다시 미리보기를 실행해 주세요.');
      return false;
    }
    const cleanRule = params.ruleText.trim();
    const ruleKind: SuggestedRuleKind = params.ruleKind ?? 'style';
    const nextOpinion = params.nextOpinion.trim();
    const prevOpinion = params.prevOpinion;

    if (nextOpinion && nextOpinion !== snap.opinion) {
      updateCaseById(snap.id, (current) => ({
        ...current,
        opinion: nextOpinion,
        showOpinion: true,
        customOpinionEdited: true,
      }));
    }

    let addedToScope = false;
    let savedProfileId: string | undefined;
    let prevProfileCriteria: string | undefined;
    let prevActiveCriteria: string | undefined;
    let savedRuleTextForUndo = cleanRule || undefined;
    const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;

    if (cleanRule) {
      if (ruleKind === 'criteria' && params.scope === 'profile') {
        const activeId = latestConfig.activeEvaluationProfileId;
        const targetProfile = activeId
          ? (latestConfig.evaluationProfiles || []).find((p) => p.id === activeId)
          : undefined;
        if (targetProfile) {
          savedProfileId = targetProfile.id;
          prevProfileCriteria = targetProfile.criteria ?? '';
          prevActiveCriteria = latestConfig.activeEvaluationCriteria;
          const line = cleanRule.startsWith('- ') ? cleanRule : `- ${cleanRule}`;
          const alreadyInProfile = prevProfileCriteria.includes(cleanRule);
          const nextProfileCriteria = alreadyInProfile
            ? prevProfileCriteria
            : prevProfileCriteria.trim()
              ? `${prevProfileCriteria.trim()}\n${line}`
              : line;
          const baseActive = (latestConfig.activeEvaluationCriteria ?? prevProfileCriteria).trim();
          const alreadyInActive = baseActive.includes(cleanRule);
          const nextActiveCriteria = alreadyInActive
            ? baseActive
            : baseActive
              ? `${baseActive}\n${line}`
              : line;
          addedToScope = !alreadyInProfile || !alreadyInActive;
          const nextConfig: ReportConfig = {
            ...latestConfig,
            evaluationProfiles: latestConfig.evaluationProfiles.map((p) =>
              p.id === targetProfile.id ? { ...p, criteria: nextProfileCriteria } : p,
            ),
            activeEvaluationCriteria: nextActiveCriteria,
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
        } else {
          showToast('현재 적용 중인 사용자 정의 평가 방식이 없어 평가 질문을 저장할 수 없습니다.');
        }
      } else if (params.scope === 'case' && ruleKind === 'style') {
        const existing = reportScopedRulesRef.current[snap.id] ?? [];
        if (!existing.includes(cleanRule)) {
          const nextScoped = [...existing, cleanRule];
          const nextMap = { ...reportScopedRulesRef.current, [snap.id]: nextScoped };
          reportScopedRulesRef.current = nextMap;
          setReportScopedRulesByCase(nextMap);
          addedToScope = true;
        }
      } else if (params.scope === 'profile') {
        const activeId = latestConfig.activeEvaluationProfileId;
        const targetProfile = activeId
          ? (latestConfig.evaluationProfiles || []).find((p) => p.id === activeId)
          : undefined;
        if (targetProfile) {
          savedProfileId = targetProfile.id;
          const prevRules = targetProfile.styleRules ?? [];
          const nextProfileRules = prevRules.includes(cleanRule) ? prevRules : [...prevRules, cleanRule];
          const prevAppliedRules = latestConfig.activeEvaluationStyleRules ?? prevRules;
          const nextAppliedRules = prevAppliedRules.includes(cleanRule)
            ? prevAppliedRules
            : [...prevAppliedRules, cleanRule];
          addedToScope = !prevRules.includes(cleanRule) || !prevAppliedRules.includes(cleanRule);
          const nextConfig: ReportConfig = {
            ...latestConfig,
            evaluationProfiles: latestConfig.evaluationProfiles.map((p) =>
              p.id === targetProfile.id ? { ...p, styleRules: nextProfileRules } : p,
            ),
            activeEvaluationStyleRules: nextAppliedRules,
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
        } else {
          showToast('현재 적용 중인 사용자 정의 평가 방식이 없어 규칙을 평가 방식에 저장할 수 없습니다.');
        }
      } else if (params.scope === 'global' || ruleKind === 'criteria') {
        const storedText = ruleKind === 'criteria' ? `[평가 확인] ${cleanRule}` : cleanRule;
        savedRuleTextForUndo = storedText;
        const already = latestConfig.customRules.some((r) => r.text.trim() === storedText && r.enabled);
        if (!already) {
          const nextConfig: ReportConfig = {
            ...latestConfig,
            customRules: [
              ...latestConfig.customRules,
              { id: `cr_${Date.now()}`, text: storedText, enabled: true },
            ],
          };
          setReportConfig(nextConfig);
          persistSettings({ reportConfig: nextConfig });
          addedToScope = true;
        }
      }
    }

    setStyleRuleUndo({
      caseId: snap.id,
      prevOpinion,
      prevCustomOpinionEdited: snap.customOpinionEdited,
      scope: params.scope,
      ruleKind,
      savedRuleText: savedRuleTextForUndo,
      addedToScope,
      profileId: savedProfileId,
      prevProfileCriteria,
      prevActiveCriteria,
    });
    showToast(
      ruleKind === 'criteria'
        ? '평가 확인 질문 규칙과 검토의견을 적용했습니다.'
        : '검토의견 표현과 규칙을 적용했습니다.',
    );
    return true;
  };

  /** 방금 적용한 표현 수정과 해당 범위에 저장된 규칙을 함께 되돌린다. */
  const handleUndoOpinionStyle = () => {
    if (!styleRuleUndo) return;
    const undo = styleRuleUndo;
    updateCaseById(undo.caseId, (current) => ({
      ...current,
      opinion: undo.prevOpinion,
      customOpinionEdited: undo.prevCustomOpinionEdited,
    }));

    if (undo.addedToScope && undo.savedRuleText) {
      const ruleText = undo.savedRuleText;
      const latestConfig = latestSettingsRef.current.reportConfig ?? reportConfig;
      if (undo.ruleKind === 'criteria' && undo.scope === 'profile' && undo.profileId) {
        const nextProfiles = latestConfig.evaluationProfiles.map((p) =>
          p.id === undo.profileId ? { ...p, criteria: undo.prevProfileCriteria ?? '' } : p,
        );
        const nextConfig: ReportConfig = {
          ...latestConfig,
          evaluationProfiles: nextProfiles,
          activeEvaluationCriteria: undo.prevActiveCriteria,
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      } else if (undo.scope === 'case') {
        const existing = reportScopedRulesRef.current[undo.caseId] ?? [];
        const nextScoped = existing.filter((item) => item !== ruleText);
        const nextMap = { ...reportScopedRulesRef.current, [undo.caseId]: nextScoped };
        reportScopedRulesRef.current = nextMap;
        setReportScopedRulesByCase(nextMap);
      } else if (undo.scope === 'profile' && undo.profileId) {
        const nextProfiles = latestConfig.evaluationProfiles.map((p) => {
          if (p.id !== undo.profileId) return p;
          const filtered = (p.styleRules ?? []).filter((item) => item !== ruleText);
          return { ...p, ...(filtered.length > 0 ? { styleRules: filtered } : { styleRules: undefined }) };
        });
        const nextApplied =
          latestConfig.activeEvaluationProfileId === undo.profileId
            ? (latestConfig.activeEvaluationStyleRules ?? []).filter((item) => item !== ruleText)
            : latestConfig.activeEvaluationStyleRules;
        const nextConfig: ReportConfig = {
          ...latestConfig,
          evaluationProfiles: nextProfiles,
          activeEvaluationStyleRules: nextApplied && nextApplied.length > 0 ? nextApplied : undefined,
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      } else if (undo.scope === 'global' || undo.ruleKind === 'criteria') {
        const nextConfig: ReportConfig = {
          ...latestConfig,
          customRules: latestConfig.customRules.filter((r) => r.text.trim() !== ruleText),
        };
        setReportConfig(nextConfig);
        persistSettings({ reportConfig: nextConfig });
      }
    }

    setStyleRuleUndo(null);
    showToast('적용한 표현과 규칙을 되돌렸습니다.');
  };

  return {
    reportScopedRulesByCase,
    reportScopedRulesRef,
    setReportScopedRules,
    opinionStyleBusy,
    ruleSuggestBusy,
    styleRuleUndo,
    handleApplyEvaluationConfig,
    handleSelectEvaluationProfile,
    handleChangePolicy,
    handlePreviewOpinionStyle,
    handleSuggestRulesFromDiff,
    handleExtractRulesFromLongText,
    handleApplyOpinionStyle,
    handleUndoOpinionStyle,
  };
}
