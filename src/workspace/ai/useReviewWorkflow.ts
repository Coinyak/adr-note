import { gradeStatusLabel } from '../../domain/gradeStatus';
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
import { formatModelNotFoundHint, isModelNotFoundError } from '../../utils/llmModels';
import { shortNaranjoScore, shortWhoLabel } from '../../domain/evalChecklist';
import { getPromptTruncationNotice } from '../../utils/chatPrompt';
import { DEFAULT_REVIEW_REQUEST } from '../../utils/clearedCells';
import { REWRITTEN_EXCLUDED_SENT } from './singleReviewPrompt';
import { resolveAutoDistilledDetail, withDistilledDetail } from '../../utils/detailDistill';
import { finalizeEvaluationMetadata } from '../evaluationHistory';
import { fetchReviewEvidence } from './reviewLiterature';
import { applyReviewCausalityGuardrails } from './reviewCausalityGuard';
import { analyzeRuleApplicationPlan } from '../../utils/ruleApplication';
import {
  buildLiteratureTargetKey,
  collectCaseLiteratureTargets,
} from '../../utils/drugQuery';
import { buildLocalProseOpinion } from '../../utils/ruleEngine';
import { resolveEvalToolSelection, selectedPairGradeParts } from '../../utils/evalToolSelection';
import { normalizeClarificationQuestions } from '../clarification';
import { enrichCaseMeddra, lookupMeddraForTerms } from '../meddraLookup';
import { applyParsedReview, buildReviewReplyMessage, createReviewRunResults, prepareReviewedCase } from '../reviewResult';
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
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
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
      let reviewQuestionsStatus: QuestionsStatus | 'offline' | 'failed' = opts?.skipAi ? 'offline' : 'failed';
      let changedCount = 0;
      let reviewMeddraExtraction: ReviewMeddraExtractionPayload | undefined;
      let hasNewAiPairs = false;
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
            for (const key of preEvidence.queriedKeys) queriedTargetKeys.add(key);
            for (const failed of preEvidence.failedTargets) failedMap.set(failed.key, failed);
            if (preEvidence.items.length > 0) {
              preFetchedItems = preEvidence.items;
              working = { ...working, evidence: preEvidence.items };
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
          confirmedAnswers: normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
          llmConfig,
          providerStatuses,
          signal,
          reportProgress,
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
          callAiWithAdrJsonRetry,
          sendChatRequest,
          prepareChatSession,
          fetchEvidenceForCase,
        });
        const { live, parsed, verification, meddraExtraction } = reviewAiResult;
        verificationSummary = verification;
        reviewMeddraExtraction = meddraExtraction;
        if (live.ok || !live.offlinePreview) recordTime('AI', aiStarted);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();

        if (live.ok) {
          actualModel = resolveReviewModel(live.data.providerUsed, live.data.modelUsed, {
            provider: llmConfig.provider || 'unknown', model: llmConfig.model || 'default',
          });
          aiMeta = `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`;
          if (parsed && parsed.ok) {
            const applied = applyParsedReview({
              working, parsed, sourceDetail: snap.detail, sourceRawEmr: snap.rawEmr, reportProgress,
            });
            working = applied.working;
            reviewQuestionsStatus = applied.questionsStatus;
            applied.guardrailWarnings.forEach((warning) => guardrailWarnings.add(warning));
            // 검증 카드는 앱을 다시 열면 사라진다. 표에 남긴 행의 확인 안내는 저장되는 리뷰 대화에도 적는다.
            if (reviewAiResult.rewrittenExcluded?.length) guardrailWarnings.add(REWRITTEN_EXCLUDED_SENT);
            verification?.violations.forEach((item) => item.code === 'V1' && item.severity === 'warning' && guardrailWarnings.add(item.message));
            changedCount += applied.changedCount;
            reviewDetailCandidate = applied.detailCandidate;
            confirmProposals = applied.confirmProposals;
            hasNewAiPairs = applied.hasNewAiPairs;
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
            : isModelNotFoundError(live.error)
              ? formatModelNotFoundHint()
              : '';
          setReviewError(
            `AI 리뷰에 실패했습니다(${live.error}). 규칙 평가와 문헌 조회만 반영했습니다.${limitHint}`,
          );
        }
      }

      // 리뷰가 확정한 이상반응 용어를 로컬 MedDRA 인덱스와 자동 대조한다(인덱스 미로드 시 no-op).
      if (working.adrRows.length > 0) {
        reportProgress('MedDRA 표준 용어 대조 중');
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
      const postTargets = collectCaseLiteratureTargets(working, getDerivedDrug(working));
      const remainingTargets = postTargets.filter((t) => !queriedTargetKeys.has(buildLiteratureTargetKey(t)));
      if (!scopeControl.skipLiterature && remainingTargets.length > 0) {
        const postLitStarted = performance.now();
        const postEvidence = await runLiteratureFetch(working, queriedTargetKeys.size > 0 ? queriedTargetKeys : undefined);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('추가 문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime(queriedTargetKeys.size > 0 ? '추가 문헌 조회' : '문헌 조회', postLitStarted);
          const remainingKeySet = new Set(remainingTargets.map((t) => buildLiteratureTargetKey(t)));
          for (const failed of postEvidence.failedTargets) {
            if (isLatestEvidenceRequest(postEvidence) || remainingKeySet.has(failed.key)) {
              failedMap.set(failed.key, failed);
            }
          }
          if (isLatestEvidenceRequest(postEvidence) && postEvidence.items.length > 0) {
            const mergedEvidence =
              preFetchAttempted && preFetchedItems.length > 0
                ? [...preFetchedItems, ...postEvidence.items]
                : postEvidence.items;
            working = { ...working, evidence: mergedEvidence };
            changedCount += 1;
          }
        }
      }

      reportProgress('규칙으로 인과성 평가 중');
      const aiPairsBeforeRules = hasNewAiPairs ? working.evalSummary.pairEvals || [] : [];
      const prevWho = working.evalSummary.who;
      const ruleStarted = performance.now();
      working = await applyCaseCausalityFromFacts(working, policy, undefined, {
        recomputePairs: !hasNewAiPairs,
        onProgress: reportProgress,
      });
      if (signal.aborted) return abortedResult();
      if (!isLatestReviewRequest()) return supersededResult();
      recordTime('규칙 판정', ruleStarted);
      if (working.evalSummary.who !== prevWho && working.evalSummary.who !== '미평가') {
        changedCount += 1;
      }
      ({ working, conflicts: reviewCausalityConflicts } = applyReviewCausalityGuardrails(
        working, aiPairsBeforeRules, guardrailWarnings,
      ));
      if (!working.opinion.trim() && !working.customOpinionEdited && working.evalSummary.who !== '미평가') {
        const localOpinion = buildLocalProseOpinion(working, reportConfig, {
          caseRules: reviewCaseRulesSnapshot,
          writingSettings,
          policy: reviewPolicy,
        });
        if (localOpinion) {
          working = { ...working, opinion: localOpinion, showOpinion: true };
          changedCount += 1;
        }
      }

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
      const preparedReview = finalizeReviewHash(prepareReviewedCase(preparedWorking, confirmProposals, new Date().toISOString(), todayIso));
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
      finalCase.clarificationEnding = undefined;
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

      const pairEvals = finalCase.evalSummary.pairEvals || [];
      const toolSelection = resolveEvalToolSelection(reportConfig);
      const toolFormat = { who: shortWhoLabel, naranjo: shortNaranjoScore };
      const gradePartsOf = (pair: Parameters<typeof selectedPairGradeParts>[0]) =>
        selectedPairGradeParts(pair, toolSelection, toolFormat);
      const primaryGradeOf = (pair: Parameters<typeof selectedPairGradeParts>[0]) =>
        gradePartsOf(pair)[0] ?? '평가 결과';
      const pairLines = pairEvals.map((p, i) => {
        const gradeParts = gradePartsOf(p);
        return `(${i + 1}) ${[p.drug, p.term].filter(Boolean).join(' — ')}: ${gradeParts.length ? `${gradeParts.join(', ')}, ` : ''}${p.sae}${p.outcome ? ` · ${p.outcome}` : ''}${p.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}${gradeStatusLabel(p) && ` · ${gradeStatusLabel(p)}`}`;
      });
      const summaryParts = [
        toolSelection.who && finalCase.evalSummary.who !== '미평가' ? `WHO-UMC ${finalCase.evalSummary.who}` : '',
        toolSelection.kor && finalCase.evalSummary.kor !== '미평가' ? `한국형 ${finalCase.evalSummary.kor}` : '',
        toolSelection.naranjo && finalCase.evalSummary.naranjo !== '미평가' ? `Naranjo ${finalCase.evalSummary.naranjo}` : '',
        toolSelection.ctcae && finalCase.evalSummary.ctcae !== '미평가' ? `CTCAE ${finalCase.evalSummary.ctcae}` : '',
      ].filter(Boolean);
      const summary =
        changedCount > 0 || finalCase.evalSummary.who !== '미평가'
          ? pairEvals.length > 1
            ? `리뷰 완료: 이상반응 ${pairEvals.length}건 쌍별 등급 ${pairEvals.map(primaryGradeOf).join(' / ')} (총 ${Math.max(1, changedCount)}개 항목 반영)`
            : summaryParts.length > 0
              ? `리뷰 완료: ${summaryParts.join(', ')} (총 ${Math.max(1, changedCount)}개 항목 반영)`
              : `리뷰 완료 (총 ${Math.max(1, changedCount)}개 항목 반영)`
          : '리뷰 완료 (변경 사항 없음 — 의심약 또는 이상반응 행을 입력하면 정량 인과성이 계산됩니다)';
      const failedTargets = scopeControl.skipLiterature ? [] : Array.from(failedMap.values());
      const partialFailureNote =
        failedTargets.length > 0
          ? `⚠ 문헌 일부 조회 실패 (${failedTargets.map((item) => item.displayDrug).join(', ')}). 아래 버튼으로 실패한 항목만 다시 조회할 수 있습니다.`
          : '';
      const scopeNarrowNote = scopeControl.skipLiterature
        ? '사용자 요청에 따라 남은 문헌 조회를 제외하고 AI·규칙 검토를 완료했습니다.'
        : '';
      const guardrailNote =
        guardrailWarnings.size > 0
          ? `⚠ 원문 근거 확인 · ${Array.from(guardrailWarnings).join(' / ')}`
          : '';
      const reviewSummary = [
        summary,
        ...pairLines,
        guardrailNote,
        truncationNotice,
        partialFailureNote,
        scopeNarrowNote,
        finalCase.opinion,
      ]
        .filter(Boolean)
        .join('\n\n');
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
      showToast(
        guardrailWarnings.size > 0
          ? `${summary} · 원문 근거 확인 ${guardrailWarnings.size}건`
          : summary,
      );
      return {
        ok: !aiConnError && !aiFormatError,
        summary: reviewSummary,
        meta: reviewMeta,
        failedTargets: failedTargets.length > 0 ? failedTargets : undefined,
        formatError: aiFormatError,
        error: aiConnError || undefined,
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
