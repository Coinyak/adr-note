import { useRef, useState } from 'react';
import { auditCitationsSafe } from '../../services/tauri/literature';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type {
  AdrCase,
  ChatLiteratureRetry,
  ChatMessage,
  ChatThread,
  FailedLiteratureTarget,
  LiteratureItem,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  QuestionsStatus,
  ReportConfig,
  StructuredProposal,
  UserRefItem,
  WorkflowStep,
  WritingSettings,
} from '../../types/adr';
import { getDerivedDrug, getTodayIsoLocal } from '../../domain/adrUpdate';
import { formatLlmSelectionHint } from '../../utils/llmModels';
import { getPromptTruncationNotice } from '../../utils/chatPrompt';
import { DEFAULT_REVIEW_REQUEST } from '../../utils/clearedCells';
import { REWRITTEN_EXCLUDED_SENT } from './singleReviewPrompt';
import { resolveAutoDistilledDetail, withDistilledDetail } from '../../utils/detailDistill';
import { finalizeEvaluationMetadata } from '../evaluationHistory';
import { carryCaseReactionQuotes } from './labelQuotePick';
import { useLabelQuoteWork } from './useLabelQuoteWork';
import { fetchReviewEvidence, mergeLiteratureItems, recordFetchedEvidence, resolveStepBLiteraturePlan } from './reviewLiterature';
import { applyReviewCausalityGuardrails, applyReviewOpinionFallback } from './reviewCausalityGuard';
import { analyzeRuleApplicationPlan } from '../../utils/ruleApplication';
import { collectCaseLiteratureTargets } from '../../utils/drugQuery';
import type { ApplyCaseCausalityOptions } from '../caseCausality';
import { normalizeClarificationQuestions } from '../clarification';
import { enrichCaseMeddra, lookupMeddraForTerms } from '../meddraLookup';
import { nameTableTerms } from '../meddraTableNames';
import { applyParsedReview, buildReviewReplyMessage, createReviewRunResults, formatReviewOutcomeSummary, prepareReviewedCase } from '../reviewResult';
import {
  appliedClarificationAnswerIds,
  captureReviewSnapshot,
  clarificationBasis,
  cloneReviewConfig,
  createReviewBaseline,
  createReviewCheckpointGuard,
} from '../reviewSnapshot';
import { createTimingRecorder, finalizeReviewHash, formatMeddraMappingProgress, resolveReviewModel, runCitationAudit } from './reviewProgress';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import type { ChatThreadCommitMeta } from '../useChatThreads';
import type { AdrJsonRetryOptions, AdrJsonRetryResult, LiveChatResult, PreparedChatSession, SendChatRequestOptions } from '../usePhiGate';
import type { OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';
import { useReviewVerification } from './useReviewVerification';
import { withReviewCausalityConflicts, type ReviewVerificationSummary } from './reviewVerification';
import { callReviewAi } from './reviewAiCall';
import { applyReviewMeddraExtraction, type ReviewMeddraExtractionPayload } from './reviewMeddraApply';
import type { MascotWork } from './useMascotWorkState';
import { isLatestScopedRequest } from './workCancellation';
import type { ReviewRunResult, ReviewScopeControl } from './reviewWorkflowTypes';
export type { ReviewRunResult, ReviewScopeControl } from './reviewWorkflowTypes';

interface UseReviewWorkflowOptions {
  curCase: AdrCase;
  curCaseIdRef: { current: string };
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[]),
  ) => void;
  createCheckpoint?: (targetId: string, reason: 'ai_detail_apply' | 'ai_full_review', label: string) => string | undefined;
  policy: PolicyMode;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  fetchEvidenceForCase: (
    target: AdrCase,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
    excludeKeys?: Set<string>,
    explicitTargets?: FailedLiteratureTarget[],
  ) => Promise<EvidenceFetchResult>;
  isLatestEvidenceRequest: (result: EvidenceFetchResult) => boolean;
  chatThreadsRef: { current: ChatThread[] };
  activeThreadIdRef: { current: string };
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[], meta?: ChatThreadCommitMeta) => void;
  reportScopedRulesRef: { current: Record<string, string[]> };
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  sendChatRequest?: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
  prepareChatSession?: (
    opts: SendChatRequestOptions,
  ) => Promise<PreparedChatSession | null> | PreparedChatSession | null;
  evaluationWorkSeq: { current: number };
  applyCaseCausalityFromFacts: (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: ApplyCaseCausalityOptions,
  ) => Promise<AdrCase>;
  changeStep: (nextStep: WorkflowStep) => void;
  showToast: (message: string) => void;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress: (controller: AbortController, message: string) => void;
}

/**
 * Coordinates the multi-stage clinical review workflow (clarification gate,
 * literature pre/post fetch, AI review JSON, MedDRA tagging, Rust/local causality,
 * citation audit, and race/snapshot protection).
 */
export function useReviewWorkflow({
  curCase,
  curCaseIdRef,
  getCaseById,
  updateCaseById,
  createCheckpoint,
  policy,
  reportConfig,
  writingSettings,
  userRefs,
  pathBCases,
  llmConfig,
  providerStatuses,
  fetchEvidenceForCase,
  isLatestEvidenceRequest,
  chatThreadsRef,
  activeThreadIdRef,
  commitMessagesToThread,
  reportScopedRulesRef,
  callAiWithAdrJsonRetry,
  sendChatRequest,
  prepareChatSession,
  evaluationWorkSeq,
  applyCaseCausalityFromFacts,
  changeStep,
  showToast,
  startMascotWork,
  updateMascotWorkBanner,
  showReviewProgress,
}: UseReviewWorkflowOptions) {
  const reviewRequestSeq = useRef(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string>('');
  const activeReviewScopeControlRef = useRef<ReviewScopeControl | null>(null);
  const labelQuoteWork = useLabelQuoteWork();
  const { reviewVerification, setReviewVerification, applyReviewCausalityFix } = useReviewVerification({
    getCaseById, updateCaseById, showToast,
  });

  const runReview = async (opts?: {
    userPrompt?: string;
    skipAi?: boolean;
    controller?: AbortController;
    expectedThreadId?: string;
    history?: string;
    reportConfigOverride?: ReportConfig;
  }): Promise<ReviewRunResult> => {
    const requestedCaseId = curCase.id;
    const todayIso = getTodayIsoLocal();
    const snap = getCaseById(requestedCaseId) || curCase;
    // Freeze the request-time settings. A style preview or settings change during
    // the AI call must not be recorded as if it were sent with this evaluation.
    const reviewConfigSnapshot = cloneReviewConfig(opts?.reportConfigOverride ?? reportConfig);
    const reviewPolicy = policy;
    const reviewCaseRulesSnapshot = [...(reportScopedRulesRef.current[snap.id] ?? [])];
    if (!opts?.userPrompt) changeStep(3);
    if (!createReviewCheckpointGuard(createCheckpoint, snap.id, showToast)) {
      return { ok: false, summary: '복원 지점 생성 실패', meta: '리뷰 중단', error: '복원 지점 생성 실패' };
    }
    labelQuoteWork.stop();
    const reviewRequestId = ++reviewRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const hasReviewSnapshotChanged = captureReviewSnapshot(snap);
    const controller = opts?.controller ?? new AbortController();
    const signal = controller.signal;

    const isLatestReviewRequest = () =>
      isLatestScopedRequest({
        caseId: snap.id,
        curCaseIdRef,
        requestId: reviewRequestId,
        latestRequestSeqRef: reviewRequestSeq,
        evaluationWorkId,
        evaluationWorkSeqRef: evaluationWorkSeq,
        threadId: opts?.expectedThreadId,
        activeThreadIdRef,
      });
    const reviewBaseline = createReviewBaseline(snap);

    const { supersededResult, abortedResult } = createReviewRunResults();

    const reviewThread = activeThreadIdRef.current;
    const litAbortController = new AbortController();
    const scopeControl: ReviewScopeControl = {
      caseId: snap.id,
      threadId: reviewThread,
      skipLiterature: false,
      abortLiterature: () => litAbortController.abort(),
    };
    activeReviewScopeControlRef.current = scopeControl;
    const stopMascotWork = opts?.controller
      ? undefined
      : startMascotWork({ caseId: snap.id, activity: 'review', controller });
    const reportProgress = (message: string) => showReviewProgress(controller, message);
    const timings: string[] = [];
    const recordTime = createTimingRecorder(timings);

    setReviewBusy(true);
    setReviewError('');
    setReviewVerification(null);
    try {
      let working = snap;
      let aiMeta = '규칙 엔진';
      // Offline, failed, and parsed-out AI responses are rule-only evaluations.
      let actualModel: { provider: string; model: string } = {
        provider: 'rules',
        model: 'local',
      };
      let aiFormatError = false;
      let aiOfflinePreview = false;
      let aiConnError = '';
      let aiOpinionError = '';
      let reviewQuestionsStatus: QuestionsStatus | 'offline' | 'failed' = opts?.skipAi ? 'offline' : 'failed';
      let changedCount = 0;
      let reviewMeddraExtraction: ReviewMeddraExtractionPayload | undefined;
      let hasNewAiPairs = false, newAiReview = false; // 답을 읽어 반영한 때만 새 AI 리뷰다.
      let aiOpinionMissing = false;
      let aiCaseWho: string | undefined;
      let reviewDetailCandidate = '';
      let reviewCausalityConflicts: OpinionCausalityConflict[] = [];
      let verificationSummary: ReviewVerificationSummary | undefined;
      const guardrailWarnings = new Set<string>();
      // 분리·증상 묶기 제안은 사용자가 카드에서 수락할 때까지 반영하지 않는다.
      let confirmProposals: StructuredProposal[] = [];
      const failedMap = new Map<string, FailedLiteratureTarget>();

      const runLiteratureFetch = (targetCase: AdrCase, excludeKeys?: Set<string>) =>
        fetchReviewEvidence({
          targetCase, excludeKeys, signal, literatureSignal: litAbortController.signal,
          reportProgress, fetchEvidenceForCase,
        });

      const initialTargets = collectCaseLiteratureTargets(working, getDerivedDrug(working));
      const queriedTargetKeys = new Set<string>();
      let preFetchedItems: LiteratureItem[] = [];
      let preFetchAttempted = false;

      if (initialTargets.length > 0 && !scopeControl.skipLiterature) {
        preFetchAttempted = true;
        const literatureStarted = performance.now();
        const preEvidence = await runLiteratureFetch(working);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime('문헌 조회', literatureStarted);
          if (isLatestEvidenceRequest(preEvidence)) {
            const recorded = recordFetchedEvidence({
              result: preEvidence, queriedTargetKeys, failedMap, currentItems: preFetchedItems,
            });
            if (recorded.added) {
              preFetchedItems = recorded.items;
              working = { ...working, evidence: preFetchedItems };
              changedCount += 1;
            }
          }
        }
      }

      const truncationNotice = !opts?.skipAi ? getPromptTruncationNotice(working, 'review') : null;
      if (!opts?.skipAi) {
        const aiStarted = performance.now();
        reportProgress('보고서를 준비하고 AI에 검토 요청 중');
        if (truncationNotice) reportProgress(truncationNotice);
        const promptText = opts?.userPrompt || DEFAULT_REVIEW_REQUEST;
        const reviewAiResult = await callReviewAi({
          working,
          userPrompt: promptText,
          history: opts?.history,
          reportConfig: reviewConfigSnapshot,
          writingSettings,
          caseRules: reviewCaseRulesSnapshot,
          policy: reviewPolicy, skipLiterature: scopeControl.skipLiterature || litAbortController.signal.aborted,
          userRefs,
          pathBCases,
          evidence: preFetchedItems,
          queriedLiteratureKeys: queriedTargetKeys,
          confirmedAnswers: normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
          llmConfig,
          providerStatuses,
          signal,
          reportProgress,
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
          callAiWithAdrJsonRetry,
          sendChatRequest,
          prepareChatSession,
          fetchEvidenceForCase: (target, _s, _p, excludeKeys) => runLiteratureFetch(target, excludeKeys),
          isLatestEvidenceResult: isLatestEvidenceRequest,
        });
        const { live, parsed, verification, meddraExtraction } = reviewAiResult;
        verificationSummary = verification;
        reviewMeddraExtraction = meddraExtraction;
        if (live.ok || !live.offlinePreview) recordTime('AI', aiStarted);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        if (reviewAiResult.literatureFetch && isLatestEvidenceRequest(reviewAiResult.literatureFetch)) {
          const recorded = recordFetchedEvidence({
            result: reviewAiResult.literatureFetch, queriedTargetKeys, failedMap, currentItems: preFetchedItems,
          });
          preFetchAttempted = true;
          if (recorded.added) {
            preFetchedItems = recorded.items;
            working = { ...working, evidence: preFetchedItems };
            changedCount += 1;
          }
        }
        if (litAbortController.signal.aborted && !scopeControl.skipLiterature) {
          scopeControl.skipLiterature = true;
          timings.push('추가 문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        }

        if (live.ok) {
          actualModel = resolveReviewModel(live.data.providerUsed, live.data.modelUsed, {
            provider: llmConfig.provider || 'unknown', model: llmConfig.model || 'default',
          });
          aiMeta = `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`;
          if (parsed && parsed.ok) {
            if (reviewAiResult.opinionError) {
              aiOpinionError = reviewAiResult.opinionError;
              guardrailWarnings.add(`검토의견 생성 실패로 검증된 표와 기존 의견·평가만 유지했습니다: ${aiOpinionError}`);
              setReviewError(`표 추출·검증은 완료했지만 검토의견 생성에 실패했습니다(${aiOpinionError}). 기존 의견과 평가표는 유지했습니다.`);
            }
            const applied = applyParsedReview({
              working, parsed, sourceDetail: snap.detail, sourceRawEmr: snap.rawEmr, reportProgress,
              preserveOpinion: Boolean(reviewAiResult.opinionError),
            });
            working = applied.working;
            reviewQuestionsStatus = applied.questionsStatus;
            applied.guardrailWarnings.forEach((warning) => guardrailWarnings.add(warning));
            // 검증 카드는 앱을 다시 열면 사라진다. 표에 남긴 행의 확인 안내는 저장되는 리뷰 대화에도 적는다.
            if (reviewAiResult.rewrittenExcluded?.length) guardrailWarnings.add(REWRITTEN_EXCLUDED_SENT);
            verification?.violations.forEach((item) => {
              if (
                (item.severity === 'warning' && item.code === 'V1')
                || (item.severity === 'error' && item.code === 'V3')
                || (aiOpinionError && (item.code === 'V4' || item.code === 'V5') && (item.severity === 'warning' || item.severity === 'error'))
              ) {
                guardrailWarnings.add(item.message);
              }
            });
            changedCount += applied.changedCount;
            reviewDetailCandidate = applied.detailCandidate;
            confirmProposals = applied.confirmProposals;
            hasNewAiPairs = applied.hasNewAiPairs;
            aiOpinionMissing = !applied.hasIncomingOpinion;
            aiCaseWho = applied.aiCaseWho;
            newAiReview = true;
          } else {
            aiFormatError = true;
            reportProgress('AI 응답 형식 오류 · 규칙 평가로 계속');
            setReviewError('AI 응답에 올바른 보고서 JSON 형식이 없어 규칙 엔진으로만 판정했습니다.');
          }
        } else if (live.offlinePreview) {
          reviewQuestionsStatus = 'offline';
          aiOfflinePreview = true;
        } else {
          aiConnError = live.error;
          reportProgress(`AI 리뷰 실패 · ${live.error}`);
          const limitHint = /\b429\b/.test(live.error)
            ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.'
            : formatLlmSelectionHint(live.error);
          setReviewError(
            `AI 리뷰에 실패했습니다(${live.error}). 규칙 평가와 문헌 조회만 반영했습니다.${limitHint}`,
          );
        }
      }

      // 리뷰가 확정한 이상반응 용어를 로컬 MedDRA 인덱스와 자동 대조한다(인덱스 미로드 시 no-op).
      if (working.adrRows.length > 0) {
        reportProgress('MedDRA 표준 용어 대조 중');
        working = await nameTableTerms(working, reviewMeddraExtraction?.rawTerms ?? [], signal);
        const meddraMap = await lookupMeddraForTerms(
          working.adrRows.map((row) => row.term),
          signal,
        );
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        const meddraProgress = formatMeddraMappingProgress(meddraMap);
        if (meddraProgress) reportProgress(meddraProgress);
        working = enrichCaseMeddra(working, meddraMap);
      }

      // Path B (빈 표에서 AI가 의심약을 추출한 경우) 또는 Path A에서 새 의심약이 추가된 경우 차집합 조회
      const postLitPlan = resolveStepBLiteraturePlan(working.suspectRows, preFetchedItems, queriedTargetKeys, getDerivedDrug(working));
      if (!scopeControl.skipLiterature && postLitPlan.missingKeys.length > 0) {
        const postLitStarted = performance.now();
        const postEvidence = await runLiteratureFetch(working, postLitPlan.excludeKeys.size > 0 ? postLitPlan.excludeKeys : undefined);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('추가 문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime(queriedTargetKeys.size > 0 ? '추가 문헌 조회' : '문헌 조회', postLitStarted);
          const remainingKeySet = new Set(postLitPlan.missingKeys);
          for (const failed of postEvidence.failedTargets) {
            if (isLatestEvidenceRequest(postEvidence) || remainingKeySet.has(failed.key)) {
              failedMap.set(failed.key, failed);
            }
          }
          if (isLatestEvidenceRequest(postEvidence) && postEvidence.items.length > 0) {
            const mergedEvidence =
              preFetchAttempted && preFetchedItems.length > 0
                ? mergeLiteratureItems(preFetchedItems, postEvidence.items)
                : postEvidence.items;
            working = { ...working, evidence: mergedEvidence };
            changedCount += 1;
          }
        }
      }
      working = { ...working, evidence: await carryCaseReactionQuotes(working, snap.evidence) };
      if (signal.aborted || !isLatestReviewRequest()) return signal.aborted ? abortedResult() : supersededResult();
      reportProgress('규칙으로 인과성 평가 중');
      if (!aiOpinionError) {
        const aiPairsBeforeRules = hasNewAiPairs ? working.evalSummary.pairEvals || [] : [];
        const prevWho = working.evalSummary.who;
        const ruleStarted = performance.now();
        working = await applyCaseCausalityFromFacts(working, policy, undefined, {
          recomputePairs: !hasNewAiPairs,
          newAiReview, aiCaseWho,
          onProgress: reportProgress,
        });
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        recordTime('규칙 판정', ruleStarted);
        if (working.evalSummary.who !== prevWho && working.evalSummary.who !== '미평가') {
          changedCount += 1;
        }
        const preserveExistingOpinion = aiOpinionMissing || aiFormatError || aiOfflinePreview || Boolean(aiConnError);
        ({ working, conflicts: reviewCausalityConflicts } = applyReviewCausalityGuardrails(
          working, aiPairsBeforeRules, guardrailWarnings,
          { preserveOpinion: preserveExistingOpinion, aiCaseWho },
        ));
      }
      const opinionFallback = applyReviewOpinionFallback({
        working, newAiReview, opinionMissing: aiOpinionMissing, aiOpinionError, reportConfig,
        caseRules: reviewCaseRulesSnapshot, writingSettings, policy: reviewPolicy, guardrailWarnings,
      });
      working = opinionFallback.working;
      if (opinionFallback.changed) changedCount += 1;

      const citationAudit = await runCitationAudit({ caseItem: working, audit: auditCitationsSafe, reportProgress });
      if (signal.aborted) return abortedResult();
      if (!isLatestReviewRequest()) return supersededResult();
      if (citationAudit.audits) {
        working = { ...working, citationAudits: citationAudit.audits };
      } else if (!citationAudit.audited && working.citationAudits?.length) {
        working = { ...working, citationAudits: undefined };
      }

      if (signal.aborted) return abortedResult();
      working = await applyReviewMeddraExtraction({ working, extraction: reviewMeddraExtraction, signal });
      if (signal.aborted) return abortedResult();
      if (!isLatestReviewRequest()) return supersededResult();
      const autoDetail = resolveAutoDistilledDetail(snap, reviewDetailCandidate);
      const willDistillDetail = Boolean(autoDetail) && autoDetail !== working.detail.trim();
      const checkpointReady = !willDistillDetail || !createCheckpoint
        || Boolean(createCheckpoint(snap.id, 'ai_detail_apply', '상세내용 자동 정리 전'));
      const preparedWorking = willDistillDetail && checkpointReady
        ? withDistilledDetail(working, snap, autoDetail)
        : working;
      const baseReviewed = prepareReviewedCase(preparedWorking, confirmProposals, new Date().toISOString(), todayIso);
      const preparedReview = aiOpinionError
        ? { ...baseReviewed, reviewedAt: working.reviewedAt, reviewedHash: working.reviewedHash }
        : finalizeReviewHash(baseReviewed);
      const finalCase = finalizeEvaluationMetadata(
        preparedReview,
        {
          reportConfig: reviewConfigSnapshot,
          caseRules: reviewCaseRulesSnapshot,
          policy: reviewPolicy,
          writingSettings,
          provider: aiFormatError ? 'rules' : actualModel.provider, // 형식 오류면 의견은 규칙 엔진이 만든다.
          model: actualModel.model,
        },
      );
      if (finalCase.timeline.length !== working.timeline.length) changedCount += 1;
      if (!isLatestReviewRequest()) return supersededResult();
      const latestCase = getCaseById(snap.id);
      if (!latestCase || (!reviewBaseline.onlyMetadataChanged(latestCase) && hasReviewSnapshotChanged(latestCase))) {
        const message = '리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.';
        setReviewError(message);
        showToast(message);
        return { ok: false, summary: message, meta: '변경 감지로 반영 중단' };
      }
      finalCase.clarificationCoverage = {
        ...finalCase.clarificationCoverage,
        review: {
          basis: clarificationBasis(finalCase),
          requestBasis: clarificationBasis(snap),
          status: reviewQuestionsStatus,
        },
      };
      // 리뷰가 실제로 반영한 답변만 변경 감지에서 면제한다. 완료된 답변 전체가 아니라
      // 리뷰 결과로 대상 행·본문이 달라진 답변을 비교해 충돌 시 다시 연다.
      updateCaseById(
        snap.id,
        (current) =>
          isLatestReviewRequest() &&
            (reviewBaseline.onlyMetadataChanged(current) || !hasReviewSnapshotChanged(current))
            ? {
                ...finalCase,
                writingNotes: current.writingNotes,
                // The review itself created a pre-review checkpoint. Keep it after
                // the result is committed so the user can still restore that state.
                checkpoints: current.checkpoints,
              }
            : current,
        willDistillDetail && checkpointReady,
        appliedClarificationAnswerIds,
      );
      const finalVerification = withReviewCausalityConflicts(verificationSummary, snap.id, reviewCausalityConflicts);
      if (finalVerification) setReviewVerification(finalVerification);
      if (sendChatRequest && !opts?.skipAi && !aiConnError && !aiOfflinePreview) {
        labelQuoteWork.start({ caseItem: finalCase, llmConfig, updateCaseById, send: sendChatRequest });
      }

      const failedTargets = scopeControl.skipLiterature ? [] : Array.from(failedMap.values());
      const { reviewSummary, toastMessage } = formatReviewOutcomeSummary({
        finalCase,
        reportConfig,
        changedCount,
        failedTargets,
        skipLiterature: scopeControl.skipLiterature,
        guardrailWarnings,
        truncationNotice,
      });
      const reviewMeta = [aiMeta, ...timings].join(' · ');
      const literatureRetry: ChatLiteratureRetry | undefined =
        failedTargets.length > 0 ? { caseId: finalCase.id, failedTargets } : undefined;
      if (!opts?.userPrompt) {
        const threadMessages = chatThreadsRef.current.find((t) => t.id === reviewThread)?.messages || [];
        const reviewReply = buildReviewReplyMessage({
          summary: reviewSummary,
          meta: reviewMeta,
          context: [
            analyzeRuleApplicationPlan({ reportConfig: reviewConfigSnapshot, caseRules: reviewCaseRulesSnapshot, policy: reviewPolicy, requestScope: 'review' }).modelContextLines.join('\n'),
            `모델: ${actualModel.provider} · ${actualModel.model}`,
          ].filter(Boolean).join('\n\n'),
          literatureRetry,
        });
        commitMessagesToThread(
          reviewThread,
          [...threadMessages, reviewReply],
          { appendedMessages: [reviewReply] },
        );
      }
      showToast(toastMessage);
      return {
        ok: !aiConnError && !aiFormatError && !aiOpinionError,
        summary: reviewSummary,
        meta: reviewMeta,
        failedTargets: failedTargets.length > 0 ? failedTargets : undefined,
        formatError: aiFormatError,
        opinionError: aiOpinionError || undefined,
        error: aiConnError || aiOpinionError || undefined,
        offlinePreview: aiOfflinePreview,
        verification: finalVerification ?? verificationSummary,
      };
    } finally {
      if (activeReviewScopeControlRef.current === scopeControl) {
        activeReviewScopeControlRef.current = null;
      }
      stopMascotWork?.();
      if (reviewRequestId === reviewRequestSeq.current) setReviewBusy(false);
    }
  };

  return {
    reviewBusy,
    reviewError,
    setReviewError,
    activeReviewScopeControlRef,
    reviewVerification,
    applyReviewCausalityFix,
    runReview,
  };
}
