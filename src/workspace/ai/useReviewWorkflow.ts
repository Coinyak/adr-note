import { useRef, useState } from 'react';
import { auditCitationsSafe } from '../../services/tauri/literature';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type {
  AdrCase,
  ChatLiteratureRetry,
  ChatMessage,
  ChatThread,
  EditQuestionItem,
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
} from '../../types/adr';
import { computeReviewHash, getDerivedDrug, getTodayIsoLocal } from '../../domain/adrUpdate';
import { formatModelNotFoundHint, isModelNotFoundError } from '../../utils/llmModels';
import { reconcileOpinionCausality, shortNaranjoScore, shortWhoLabel } from '../../domain/evalChecklist';
import { buildReportSystemPrompt, getPromptTruncationNotice, reasoningEffortNote } from '../../utils/chatPrompt';
import { analyzeRuleApplicationPlan } from '../../utils/ruleApplication';
import { buildEvaluationHistoryEntry } from '../evaluationHistory';
import {
  buildLiteratureTargetKey,
  collectCaseLiteratureTargets,
  collectCitationExpectedTerms,
  hasCitationIdentifier,
} from '../../utils/drugQuery';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { buildLocalProseOpinion } from '../../utils/ruleEngine';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { mergeClarificationQuestions, normalizeClarificationQuestions } from '../clarification';
import { enrichCaseMeddra, lookupMeddraForTerms } from '../meddraLookup';
import { drugNameMatches } from '../pairEvaluation';
import { applyReviewResponse, prepareReviewedCase } from '../reviewResult';
import { appliedClarificationAnswerIds, captureReviewSnapshot, clarificationBasis, reviewOpenQuestions } from '../reviewSnapshot';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import type { ChatThreadCommitMeta } from '../useChatThreads';
import type { AdrJsonRetryOptions, AdrJsonRetryResult } from '../usePhiGate';
import { reasoningEffortHint } from './effortHint';
import type { MascotWork } from './useMascotWorkState';
import { isLatestScopedRequest } from './workCancellation';

export interface ReviewGate {
  caseId: string;
  questions: EditQuestionItem[];
}

export interface ReviewScopeControl {
  caseId: string;
  threadId: string;
  skipLiterature: boolean;
  abortLiterature: () => void;
}

export interface ReviewRunResult {
  ok: boolean;
  summary: string;
  meta: string;
  failedTargets?: FailedLiteratureTarget[];
  formatError?: boolean;
  error?: string;
  offlinePreview?: boolean;
  superseded?: boolean;
}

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
  createCheckpoint?: (targetId: string, reason: 'ai_full_review', label: string) => string | undefined;
  policy: PolicyMode;
  reportConfig: ReportConfig;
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
  const [reviewGate, setReviewGate] = useState<ReviewGate | null>(null);
  const reviewGateResolve = useRef<((proceed: boolean) => void) | null>(null);
  const activeReviewScopeControlRef = useRef<ReviewScopeControl | null>(null);

  const cancelReviewGate = () => {
    reviewGateResolve.current?.(false);
    reviewGateResolve.current = null;
    setReviewGate(null);
  };

  const resolveReviewGate = (proceed: boolean) => {
    reviewGateResolve.current?.(proceed);
    reviewGateResolve.current = null;
    setReviewGate(null);
  };

  const runReview = async (opts?: {
    userPrompt?: string;
    skipAi?: boolean;
    controller?: AbortController;
    expectedThreadId?: string;
    history?: string;
  }): Promise<ReviewRunResult> => {
    const requestedCaseId = curCase.id;
    const initial = getCaseById(requestedCaseId) || curCase;
    const todayIso = getTodayIsoLocal();
    const openQuestions = reviewOpenQuestions(
      normalizeClarificationQuestions(initial.editQuestionItems, initial.editQuestions),
    );
    if (openQuestions.length) {
      cancelReviewGate();
      const proceed = await new Promise<boolean>((resolve) => {
        const signal = opts?.controller?.signal;
        const finish = (value: boolean) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        };
        const onAbort = () => cancelReviewGate();
        reviewGateResolve.current = finish;
        if (signal?.aborted) {
          cancelReviewGate();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        setReviewGate({ caseId: requestedCaseId, questions: openQuestions });
      });
      if (
        !proceed ||
        curCaseIdRef.current !== requestedCaseId ||
        (opts?.expectedThreadId && activeThreadIdRef.current !== opts.expectedThreadId) ||
        opts?.controller?.signal.aborted
      ) {
        return { ok: false, summary: '리뷰 요청을 중단했습니다.', meta: '중단됨', superseded: true };
      }
    }

    const snap = getCaseById(requestedCaseId) || curCase;
    // Freeze the request-time settings. A style preview or settings change during
    // the AI call must not be recorded as if it were sent with this evaluation.
    const reviewConfigSnapshot: ReportConfig = {
      ...reportConfig,
      customRules: reportConfig.customRules.map((rule) => ({ ...rule })),
      evaluationProfiles: reportConfig.evaluationProfiles?.map((profile) => ({
        ...profile,
        styleRules: profile.styleRules ? [...profile.styleRules] : profile.styleRules,
      })),
      activeEvaluationStyleRules: reportConfig.activeEvaluationStyleRules
        ? [...reportConfig.activeEvaluationStyleRules]
        : reportConfig.activeEvaluationStyleRules,
    };
    const reviewPolicy = policy;
    const reviewCaseRulesSnapshot = [...(reportScopedRulesRef.current[snap.id] ?? [])];
    if (!opts?.userPrompt) changeStep(3);
    if (createCheckpoint) {
      const checkpointId = createCheckpoint(snap.id, 'ai_full_review', 'AI 전체 리뷰 반영 전');
      if (!checkpointId) {
        showToast('복원 지점을 저장하지 못해 리뷰를 시작하지 않았습니다.');
        return { ok: false, summary: '복원 지점 생성 실패', meta: '리뷰 중단', error: '복원 지점 생성 실패' };
      }
    }
    const reviewRequestId = ++reviewRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const hasReviewSnapshotChanged = captureReviewSnapshot(snap);
    const initialRawEmr = snap.rawEmr;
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
    const reviewBaseline = {
      hash: computeReviewHash(snap),
      evalSummary: JSON.stringify(snap.evalSummary),
      evidence: JSON.stringify(snap.evidence),
      proposals: JSON.stringify(snap.pendingProposals || []),
      questions: JSON.stringify([snap.editQuestionItems || [], snap.editQuestions || []]),
    };
    const onlyReviewMetadataChanged = (current: AdrCase): boolean =>
      current.rawEmr === initialRawEmr &&
      computeReviewHash(current) === reviewBaseline.hash &&
      JSON.stringify(current.evalSummary) === reviewBaseline.evalSummary &&
      JSON.stringify(current.evidence) === reviewBaseline.evidence &&
      JSON.stringify(current.pendingProposals || []) === reviewBaseline.proposals &&
      JSON.stringify([current.editQuestionItems || [], current.editQuestions || []]) === reviewBaseline.questions;

    const supersededResult = (): ReviewRunResult => ({
      ok: false,
      summary: '새 평가·리뷰 요청으로 이전 결과를 반영하지 않았습니다.',
      meta: '이전 요청 무시',
      superseded: true,
    });
    const abortedResult = (): ReviewRunResult => ({
      ok: false,
      summary: '작업을 중단했습니다.',
      meta: '중단됨',
      error: '작업을 중단했습니다.',
    });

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
    const recordTime = (stage: string, start: number) => {
      const elapsed = (performance.now() - start) / 1000;
      timings.push(`${stage} ${elapsed < 0.01 ? '<0.01' : elapsed.toFixed(2)}초`);
    };

    setReviewBusy(true);
    setReviewError('');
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
      let hasNewAiPairs = false;
      const guardrailWarnings = new Set<string>();
      // 분리·증상 묶기 제안은 사용자가 카드에서 수락할 때까지 반영하지 않는다.
      let confirmProposals: StructuredProposal[] = [];
      const failedMap = new Map<string, FailedLiteratureTarget>();

      const runLiteratureFetch = (targetCase: AdrCase, excludeKeys?: Set<string>) =>
        new Promise<EvidenceFetchResult>((resolve) => {
          const empty = (): EvidenceFetchResult => ({
            items: [],
            caseId: targetCase.id,
            requestId: -1,
            queriedKeys: [],
            failedTargets: [],
          });
          const litFetchController = new AbortController();
          const abort = () => {
            litFetchController.abort();
            done(empty());
          };
          const done = (result: EvidenceFetchResult) => {
            signal.removeEventListener('abort', abort);
            litAbortController.signal.removeEventListener('abort', abort);
            resolve(result);
          };
          signal.addEventListener('abort', abort, { once: true });
          litAbortController.signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted || litAbortController.signal.aborted) {
            abort();
            return;
          }
          void fetchEvidenceForCase(targetCase, litFetchController.signal, reportProgress, excludeKeys)
            .then(done, () => done(empty()));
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
        const promptText =
          opts?.userPrompt ||
          '현재 보고서 내용을 바탕으로 의심약/이상반응 표, 인과성 평가, 검토의견을 최종 리뷰해 주세요.';
        const sys = buildReportSystemPrompt({
          history: opts?.history?.trim() || '',
          scope: 'review',
          reportConfig: reviewConfigSnapshot,
          userRefs,
          pathBCases,
          curCase: working,
          reportRules: reviewCaseRulesSnapshot,
          evidence: preFetchedItems,
          confirmedAnswers: normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
          policy: reviewPolicy,
        });
        const effortNote = reasoningEffortHint(llmConfig, providerStatuses);
        const { live, parsed } = await callAiWithAdrJsonRetry({
          actionLabel: 'AI 리뷰',
          systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
          userPrompt: promptText,
          patientNames: collectPatientNames(snap, `${promptText}\n${snap.detail || snap.rawEmr}`),
          structuredMaskTerms: collectStructuredPhiTerms(working),
          signal,
          onProgress: reportProgress,
          reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'review'),
          injectStreamReviewBrief: true,
          effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
        });
        if (live.ok || !live.offlinePreview) recordTime('AI', aiStarted);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();

        if (live.ok) {
          actualModel = {
            provider: live.data.providerUsed || llmConfig.provider || 'unknown',
            model: live.data.modelUsed || llmConfig.model || 'default',
          };
          aiMeta = `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`;
          if (parsed && parsed.ok) {
            const opinionLine = parsed.data.opinion?.trim().split(/\r?\n/, 1)[0];
            if (opinionLine) reportProgress(`AI 검토의견 수신 · ${opinionLine}`);
            reviewQuestionsStatus = parsed.data.questionsStatus || 'omitted';
            const questions = mergeClarificationQuestions(
              normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
              parsed.data.questionItems || [],
            );
            const boundedSource = [snap.detail, snap.rawEmr].join('\n');
            working = {
              ...working,
              editQuestionItems: questions,
              editQuestions: questions.map((q) => q.question),
              clarificationFacts: [...(working.clarificationFacts || []), ...(parsed.data.facts || [])].filter(
                (f) => !!f.evidence && boundedSource.includes(f.evidence),
              ),
            };
            const review = applyReviewResponse(working, parsed);
            working = review.working;
            review.guardrailWarnings.forEach((warning) => guardrailWarnings.add(warning));
            changedCount += review.changedCount;
            confirmProposals = review.confirmProposals;
            hasNewAiPairs = review.hasNewAiPairs;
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
        if (meddraMap.size > 0) {
          const matchedPreview = Array.from(meddraMap.entries())
            .slice(0, 3)
            .map(([term, hit]) => `${term} → ${hit.term} (${hit.code})`)
            .join(', ');
          if (matchedPreview) {
            reportProgress(`MedDRA 매핑 · ${matchedPreview}`);
          }
        }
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
      for (const pair of working.evalSummary.pairEvals || []) {
        // AI가 등록명의 일부만 돌려주거나 반대로 더 긴 표기를 돌려줘도 같은 쌍으로 본다.
        const candidates = aiPairsBeforeRules.filter(
          (item) =>
            item.term === pair.term &&
            (drugNameMatches(pair.drug, item.drug) || drugNameMatches(item.drug, pair.drug)),
        );
        const aiPair = candidates.length === 1 ? candidates[0] : undefined;
        if (aiPair?.who && shortWhoLabel(aiPair.who) !== shortWhoLabel(pair.who)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI 인과성(${shortWhoLabel(aiPair.who)})과 최종 평가표(${shortWhoLabel(pair.who)})가 다릅니다. 검토의견의 등급을 확인하세요.`,
          );
        }
      }
      if (working.evalSummary.who !== prevWho && working.evalSummary.who !== '미평가') {
        changedCount += 1;
      }
      for (const pair of working.evalSummary.pairEvals || []) {
        const candidates = aiPairsBeforeRules.filter(
          (item) =>
            item.term === pair.term &&
            (drugNameMatches(pair.drug, item.drug) || drugNameMatches(item.drug, pair.drug)),
        );
        const aiPair = candidates.length === 1 ? candidates[0] : undefined;
        if (aiPair?.naranjo && aiPair.naranjo !== '미평가' && shortNaranjoScore(aiPair.naranjo) !== shortNaranjoScore(pair.naranjo)) {
          guardrailWarnings.add(
            `${pair.drug} — ${pair.term}의 AI Naranjo(${shortNaranjoScore(aiPair.naranjo)})와 최종 평가표(${shortNaranjoScore(pair.naranjo)})가 다릅니다.`,
          );
        }
      }

      if (working.opinion.trim()) {
        const pairList = working.evalSummary.pairEvals || [];
        const hasUniformWho =
          pairList.length <= 1 ||
          new Set(pairList.map((pair) => shortWhoLabel(pair.who))).size === 1;
        if (hasUniformWho || working.evalSummary.who.includes('Unassessable')) {
          const reconciled = reconcileOpinionCausality(working.opinion, working.evalSummary);
          if (reconciled.warnings.length > 0) {
            working = { ...working, opinion: reconciled.opinion };
            reconciled.warnings.forEach((warning) => guardrailWarnings.add(warning));
          }
        }
      }

      if (!working.opinion.trim() && !working.customOpinionEdited && working.evalSummary.who !== '미평가') {
        const localOpinion = buildLocalProseOpinion(working, reportConfig);
        if (localOpinion) {
          working = { ...working, opinion: localOpinion, showOpinion: true };
          changedCount += 1;
        }
      }

      const auditText = [working.opinion, working.detail].filter(Boolean).join('\n');
      if (hasCitationIdentifier(auditText)) {
        reportProgress('인용 문헌 실존 여부 확인 중');
        const audits = await auditCitationsSafe(auditText, collectCitationExpectedTerms(working)).catch(() => null);
        if (signal.aborted) return abortedResult();
        if (!isLatestReviewRequest()) return supersededResult();
        if (audits) {
          working = { ...working, citationAudits: audits };
          reportProgress(`인용 감사 완료 · ${audits.length}건 확인`);
        }
      } else if (working.citationAudits?.length) {
        working = { ...working, citationAudits: undefined };
      }

      if (signal.aborted) return abortedResult();
      const finalCase = prepareReviewedCase(working, confirmProposals, new Date().toISOString(), todayIso);
      if (finalCase.timeline.length !== working.timeline.length) changedCount += 1;
      if (!isLatestReviewRequest()) return supersededResult();
      const latestCase = getCaseById(snap.id);
      if (!latestCase || (!onlyReviewMetadataChanged(latestCase) && hasReviewSnapshotChanged(latestCase))) {
        const message = '리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.';
        setReviewError(message);
        showToast(message);
        return { ok: false, summary: message, meta: '변경 감지로 반영 중단' };
      }
      finalCase.reviewedHash = computeReviewHash(finalCase);
      finalCase.clarificationCoverage = {
        ...finalCase.clarificationCoverage,
        review: {
          basis: clarificationBasis(finalCase),
          requestBasis: clarificationBasis(snap),
          status: reviewQuestionsStatus,
        },
      };
      finalCase.clarificationEnding = undefined;
      const evaluationHistoryEntry = buildEvaluationHistoryEntry({
        curCase: finalCase,
        reportConfig: reviewConfigSnapshot,
        caseRules: reviewCaseRulesSnapshot,
        policy: reviewPolicy,
        provider: actualModel.provider,
        model: actualModel.model,
        reviewedAt: finalCase.reviewedAt,
        reviewedHash: finalCase.reviewedHash,
      });
      const ruleSummary = analyzeRuleApplicationPlan({
        reportConfig: reviewConfigSnapshot,
        caseRules: reviewCaseRulesSnapshot,
        policy: reviewPolicy,
      });
      finalCase.lastReviewModel = actualModel;
      finalCase.reviewRuleSetLabel = [
        reportConfig.activeEvaluationProfileName || '평가 방식 없음',
        `적용 ${ruleSummary.applied.length}건`,
        ...(ruleSummary.notApplied.length ? [`미적용 ${ruleSummary.notApplied.length}건`] : []),
      ].join(' · ');
      finalCase.evaluationHistory = [
        ...(finalCase.evaluationHistory || []),
        evaluationHistoryEntry,
      ];
      // 리뷰가 실제로 반영한 답변만 변경 감지에서 면제한다. 완료된 답변 전체가 아니라
      // 리뷰 결과로 대상 행·본문이 달라진 답변을 비교해 충돌 시 다시 연다.
      updateCaseById(
        snap.id,
        (current) =>
          isLatestReviewRequest() &&
            (onlyReviewMetadataChanged(current) || !hasReviewSnapshotChanged(current))
            ? {
                ...finalCase,
                writingNotes: current.writingNotes,
                // The review itself created a pre-review checkpoint. Keep it after
                // the result is committed so the user can still restore that state.
                checkpoints: current.checkpoints,
              }
            : current,
        false,
        appliedClarificationAnswerIds,
      );

      const pairEvals = finalCase.evalSummary.pairEvals || [];
      const pairLines = pairEvals.map(
        (p, i) =>
          `(${i + 1}) ${[p.drug, p.term].filter(Boolean).join(' — ')}: WHO-UMC ${shortWhoLabel(p.who)}, 한국형 ${p.kor}, Naranjo ${shortNaranjoScore(p.naranjo)}, ${p.sae}${p.outcome ? ` · ${p.outcome}` : ''}${p.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}${p.gradeConflict ? ' · AI 상향 근거 불일치, 규칙 등급 유지' : ''}`,
      );
      const summary =
        changedCount > 0 || finalCase.evalSummary.who !== '미평가'
          ? pairEvals.length > 1
            ? `리뷰 완료: 이상반응 ${pairEvals.length}건 쌍별 등급 ${pairEvals.map((p) => shortWhoLabel(p.who)).join(' / ')} (총 ${Math.max(1, changedCount)}개 항목 반영)`
            : `리뷰 완료: WHO-UMC ${finalCase.evalSummary.who}, 한국형 ${finalCase.evalSummary.kor} (총 ${Math.max(1, changedCount)}개 항목 반영)`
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
        const reviewReply: ChatMessage = {
          id: `review_${crypto.randomUUID()}`,
          sender: 'ai',
          text: reviewSummary,
          meta: reviewMeta,
          contextSnapshot: [
            analyzeRuleApplicationPlan({ reportConfig: reviewConfigSnapshot, caseRules: reviewCaseRulesSnapshot, policy: reviewPolicy }).modelContextLines.join('\n'),
            `모델: ${actualModel.provider} · ${actualModel.model}`,
          ].filter(Boolean).join('\n\n'),
          ...(literatureRetry ? { literatureRetry } : {}),
        };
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
    reviewGate,
    cancelReviewGate,
    resolveReviewGate,
    activeReviewScopeControlRef,
    runReview,
  };
}
