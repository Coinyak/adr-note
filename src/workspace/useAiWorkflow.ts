import { drugNameMatches } from './pairEvaluation';
import { useRef, useState } from 'react';
import type { MascotActivity } from '../components/Mascot';
import {
  auditCitationsSafe,
  fetchLiteratureSafe,
  sendLlmChatSafe,
  type LlmAttemptInfo,
} from '../services/tauriBridge';
import type { PersistedSettings } from '../services/tauriBridge';
import type {
  AdrCase,
  AdrRow,
  ChatChoiceId,
  ChatLiteratureRetry,
  ChatMessage,
  ChatProposalCardItem,
  ChatScope,
  ChatSendOptions,
  ChatThread,
  EditQuestionItem,
  FailedLiteratureTarget,
  FixSuggestion,
  LiteratureItem,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  StructuredProposal,
  UserRefItem,
  WorkflowStep,
  WritingSettings,
} from '../types/adr';
import type { WritingDraftResult } from '../utils/a4Writing';
import {
  deriveDateGapQuestions,
  mergeDerivedClarifications,
  mergeClarificationQuestions,
  normalizeClarificationQuestions,
} from './clarification';
import {
  buildAmbiguousChatChoice,
  hasExplicitEdgeQuestion,
  isChatOnlyRequest,
  isMeddraLookupRequest,
  isMeddraTopic,
  looksLikeLongClinicalPaste,
  parseChatRuleCommand,
  parseInProgressScopeNarrow,
  parseProposalFollowup,
  resolveLocalChatAction,
  resolveMeddraFollowUp,
} from '../domain/chatActions';
import {
  buildCasualSystemPrompt,
  buildQuestionSystemPrompt,
  buildReportSystemPrompt,
  classifyChatIntent,
  getPromptTruncationNotice,
  reasoningEffortNote,
} from '../utils/chatPrompt';
import {
  resolveAttemptBanner,
  resolveWorkBannerConfig,
  stageReasoningEffort,
  supportsNativeReasoningEffort,
  type AiStage,
} from '../utils/stageEffort';
import {
  buildTimelineFromCase,
  computeReviewHash,
  getDerivedDrug,
  getTodayIsoLocal,
  isConfirmOnlyProposal,
  parseAdrUpdateResponse,
} from '../domain/adrUpdate';
import {
  buildLiteratureTargetKey,
  collectCaseLiteratureTargets,
  collectCitationExpectedTerms,
  hasCitationIdentifier,
} from '../utils/drugQuery';
import {
  collectMedicalSourceTerms,
  isMedicalQuestion,
  prepareMedicalSources,
  verifyAnswerCitations,
} from '../utils/medicalSources';
import {
  collectPatientNames,
  collectStructuredPhiTerms,
  isCloudPhiConfirmNeeded,
  resolvePhiApprovalRecipient,
} from '../utils/phiMask';
import { createPhiAttemptGate } from './phiGate';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { shortNaranjoScore, shortWhoLabel } from '../domain/evalChecklist';
import { planChatHistory } from './chatHistory';
import { prepareChatReport } from './chatReport';
import {
  applyProposalTarget,
  markProposalCardApplied,
  type ChatProposalUndo,
} from './chatProposals';
import { runProofreading } from './proofreadingRun';
import {
  buildMeddraAiExpansionPrompt,
  buildMeddraPromptContext,
  enrichAdrRowsWithMeddra,
  enrichCaseMeddra,
  lookupMeddraForTerms,
  parseMeddraAiExpansion,
  resolveLocalMeddraChat,
} from './meddraLookup';
import { applyReviewResponse, prepareReviewedCase } from './reviewResult';
import {
  appliedClarificationAnswerIds,
  captureReviewSnapshot,
  clarificationBasis,
  reviewOpenQuestions,
} from './reviewSnapshot';
import type { EvidenceFetchResult } from './useCaseEvidence';
import type { ChatThreadCommitMeta } from './useChatThreads';
import type {
  AdrJsonRetryOptions,
  AdrJsonRetryResult,
  PhiConfirmationRequest,
  PhiDecision,
} from './usePhiGate';
import { generateWritingDraft } from './writingDraft';

/**
 * 네이티브 effort/thinking 파라미터를 이미 보내는 프로바이더에는 텍스트 부스터를 겹치지 않는다.
 * 폴백 경로에서만 `reasoningEffortNote`의 짧은 힌트를 유지한다(`auto`는 빈 문자열).
 */
function reasoningEffortHint(
  llmConfig: LlmConfig,
  providerStatuses: ProviderStatus[] = [],
  hasImages = false,
): string {
  if (supportsNativeReasoningEffort(llmConfig, providerStatuses, hasImages)) return '';
  return reasoningEffortNote(llmConfig.reasoningEffort);
}

type MascotWork = { activity: MascotActivity; controller: AbortController; lines?: string[]; stage?: AiStage; hasImages?: boolean } &
  ({ threadId: string; caseId?: string } | { caseId: string });
export type PendingMascotWork = MascotWork & { startedAt: number; model?: string; effort?: string };

export interface PendingStepConfirm {
  targetStep: WorkflowStep;
  label: string;
}

export interface ReviewGate {
  caseId: string;
  questions: EditQuestionItem[];
}

export interface UseAiWorkflowOptions {
  curCase: AdrCase;
  curCaseIdRef: { current: string };
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
    appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[]),
  ) => void;
  policy: PolicyMode;
  reportConfig: ReportConfig;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  customDict: string[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  latestSettingsRef: { current: PersistedSettings };
  writingSettings: WritingSettings;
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
  messages: ChatMessage[];
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[], meta?: ChatThreadCommitMeta) => void;
  activateThread: (id: string, nextMessages: ChatMessage[]) => void;
  pendingChoicePayloadsRef: {
    current: Map<string, { attachmentLabels: string[]; imagesBase64: string[]; attachedTexts: string[] }>;
  };
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  requestPhiConfirmationIfNeeded: (opts: PhiConfirmationRequest) => Promise<PhiDecision>;
  evaluationWorkSeq: { current: number };
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  applyCaseCausalityFromFacts: (
    targetCase: AdrCase,
    targetPolicy: PolicyMode,
    extraPatch?: Partial<AdrCase>,
    opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
  ) => Promise<AdrCase>;
  curStep: WorkflowStep;
  chatScope: ChatScope;
  changeStep: (nextStep: WorkflowStep) => void;
  setPendingStepConfirm: (value: PendingStepConfirm | null) => void;
  updateReportConfig: (next: ReportConfig) => void;
  showToast: (message: string) => void;
}

/**
 * Owns the AI execution flows (write draft, proofread, review, chat send, proposal apply/undo)
 * and the async guards that keep late responses from overwriting newer work.
 */
export function useAiWorkflow({
  curCase,
  curCaseIdRef,
  getCaseById,
  updateCaseById,
  policy,
  reportConfig,
  userRefs,
  pathBCases,
  customDict,
  llmConfig,
  providerStatuses,
  latestSettingsRef,
  writingSettings,
  fetchEvidenceForCase,
  isLatestEvidenceRequest,
  chatThreadsRef,
  activeThreadIdRef,
  messages,
  commitMessagesToThread,
  activateThread,
  pendingChoicePayloadsRef,
  reportScopedRulesRef,
  setReportScopedRules,
  callAiWithAdrJsonRetry,
  requestPhiConfirmationIfNeeded,
  evaluationWorkSeq,
  trackBackgroundWork,
  applyCaseCausalityFromFacts,
  curStep,
  chatScope,
  changeStep,
  setPendingStepConfirm,
  updateReportConfig,
  showToast,
}: UseAiWorkflowOptions) {
  const reviewRequestSeq = useRef(0);
  const editRequestSeq = useRef(0);
  const [editBusy, setEditBusy] = useState(false);
  const [editStatusMsg, setEditStatusMsg] = useState<string>('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string>('');
  const [reviewGate, setReviewGate] = useState<ReviewGate | null>(null);
  const reviewGateResolve = useRef<((proceed: boolean) => void) | null>(null);
  const [pendingMascotWork, setPendingMascotWork] = useState<PendingMascotWork[]>([]);
  const pendingMascotWorkRef = useRef<PendingMascotWork[]>(pendingMascotWork);
  pendingMascotWorkRef.current = pendingMascotWork;
  const lastChatProposalUndoRef = useRef<ChatProposalUndo | null>(null);
  const activeReviewScopeControlRef = useRef<{
    caseId: string;
    threadId: string;
    skipLiterature: boolean;
    abortLiterature: () => void;
  } | null>(null);

  const startMascotWork = (work: MascotWork) => {
    const stage: AiStage = work.stage ?? (
      work.activity === 'answer'
        ? (chatScope === 'ask' ? 'write' : chatScope)
        : work.activity === 'review'
          ? 'review'
          : work.activity === 'edit' ? 'edit' : 'write'
    );
    const snapshot = resolveWorkBannerConfig({ llmConfig, providerStatuses, stage, hasImages: work.hasImages });
    const startedWork: PendingMascotWork = {
      ...work,
      startedAt: Date.now(),
      model: snapshot.model,
      effort: snapshot.effort,
    };
    setPendingMascotWork((pending) => [...pending, startedWork]);
    return () => setPendingMascotWork((pending) => pending.filter((item) => item.controller !== work.controller));
  };

  const updateMascotWorkBanner = (controller: AbortController, attempt: LlmAttemptInfo) => {
    if (controller.signal.aborted) return;
    const banner = resolveAttemptBanner({
      provider: attempt.provider,
      model: attempt.model,
      reasoningEffort: attempt.reasoningEffort,
      providerStatuses,
      visibleAntigravityModels: llmConfig.visibleModels?.antigravityCli,
    });
    setPendingMascotWork((pending) => pending.map((work) => (
      work.controller === controller
        ? { ...work, model: banner.model, effort: banner.effort }
        : work
    )));
  };

  const showReviewProgress = (controller: AbortController, message: string) => {
    if (controller.signal.aborted) return;
    setPendingMascotWork((pending) => pending.map((work) => {
      if (work.controller !== controller) return work;
      const lines = work.lines || [];
      if (lines[lines.length - 1] === message) return work;
      return { ...work, lines: [...lines.slice(-5), message] };
    }));
  };

  const buildProposalCardItems = (
    fixes: FixSuggestion[],
    proposals: StructuredProposal[],
  ): ChatProposalCardItem[] => {
    const items: ChatProposalCardItem[] = [];
    fixes
      .filter((fix) => !fix.applied && !fix.dictAdded)
      .forEach((fix) => {
        items.push({
          targetId: fix.id,
          targetKind: 'fix',
          order: items.length + 1,
          title: `${fix.orig} → ${fix.sugg}`,
          detail: fix.desc || fix.typeLabel || '문장 수정 제안',
        });
      });
    proposals
      .filter((proposal) => !proposal.applied && !proposal.rejected && !isConfirmOnlyProposal(proposal.kind))
      .forEach((proposal) => {
        items.push({
          targetId: proposal.id,
          targetKind: 'structured',
          order: items.length + 1,
          title: proposal.label,
          detail: proposal.summary || '구조화 반영 제안',
        });
      });
    return items;
  };

  const runEditProofread = async (userPrompt?: string, parentSignal?: AbortSignal): Promise<{
    ok: boolean;
    fixCount: number;
    proposalCount: number;
    cleanReply: string;
    meta: string;
    proposalCards?: ChatProposalCardItem[];
    formatError?: boolean;
    error?: string;
    offlinePreview?: boolean;
  }> => {
    if (!parentSignal && editBusy) {
      const msg = '맞춤법·임상 표현 첨삭을 이미 진행하고 있습니다.';
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 진행 중', error: msg };
    }
    const snap = getCaseById(curCase.id) || curCase;
    const todayIso = getTodayIsoLocal();
    const sourceText = snap.detail.trim() || snap.rawEmr.trim();
    const editId = ++editRequestSeq.current;
    const changed = captureReviewSnapshot(snap);
    const fixesSnapshot = JSON.stringify(snap.fixes);
    if (!sourceText) {
      const msg = '첨삭할 본문이나 EMR 내용이 없습니다.';
      setEditStatusMsg(msg);
      return { ok: false, fixCount: 0, proposalCount: 0, cleanReply: msg, meta: '첨삭 안내', error: msg };
    }

    const controller = new AbortController();
    const signal = parentSignal || controller.signal;
    const stopMascotWork = !parentSignal
      ? startMascotWork({ caseId: snap.id, activity: 'edit', controller })
      : undefined;
    setEditBusy(true);
    setEditStatusMsg('맞춤법·임상 표현 첨삭 제안을 생성하는 중입니다…');
    try {
      const sys = buildReportSystemPrompt({
        history: '',
        scope: 'edit',
        reportConfig,
        userRefs,
        pathBCases,
        curCase: snap,
        reportRules: reportScopedRulesRef.current[snap.id] ?? [],
        confirmedAnswers: normalizeClarificationQuestions(snap.editQuestionItems, snap.editQuestions),
      });
      const effortNote = reasoningEffortHint(llmConfig, providerStatuses);
      const result = await runProofreading({
        snapshot: snap,
        dictionary: customDict,
        systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
        userPrompt,
        signal,
        todayIso,
      }, (request) => callAiWithAdrJsonRetry({
        ...request,
        structuredMaskTerms: collectStructuredPhiTerms(snap),
        reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'edit'),
        injectStreamReviewBrief: true,
        effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
        onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
      }));
      const patch = result.patch;
      let isLatestEdit =
        !signal.aborted && editId === editRequestSeq.current && curCaseIdRef.current === snap.id;
      // 로컬 MedDRA 인덱스가 로드되어 있으면 첨삭 결과의 이상반응 용어를 자동 조회한다.
      // 웹 미리보기·인덱스 미로드에서는 null을 받아 그대로 no-op 된다.
      let meddraMap = new Map<string, { term: string; code: string }>();
      if (patch && isLatestEdit) {
        const proposedAdrTerms = patch.proposals.flatMap((proposal) => {
          if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return [];
          return (proposal.payload.adrRows as AdrRow[]).map((row) => row.term);
        });
        meddraMap = await lookupMeddraForTerms(
          [...snap.adrRows.map((row) => row.term), ...proposedAdrTerms],
          signal,
        );
        isLatestEdit = !signal.aborted && editId === editRequestSeq.current && curCaseIdRef.current === snap.id;
      }
      if (patch && isLatestEdit) {
        updateCaseById(snap.id, (prev) => {
          if (changed(prev) || JSON.stringify(prev.fixes) !== fixesSnapshot) return prev;
          const derived = deriveDateGapQuestions(prev, todayIso);
          const questions = mergeDerivedClarifications(
            normalizeClarificationQuestions(prev.editQuestionItems, prev.editQuestions),
            patch.questions,
            derived
          );
          const proposals = patch.proposals.map((proposal) => {
            if (proposal.kind !== 'adr' || !Array.isArray(proposal.payload.adrRows)) return proposal;
            return {
              ...proposal,
              payload: {
                ...proposal.payload,
                adrRows: enrichAdrRowsWithMeddra(proposal.payload.adrRows as AdrRow[], meddraMap),
              },
            };
          });
          return enrichCaseMeddra({
          ...prev,
          originalDetail: prev.originalDetail ?? prev.detail,
          fixes: patch.fixes,
          editQuestions: questions.map((q) => q.question),
          editQuestionItems: questions,
          clarificationCoverage: { ...prev.clarificationCoverage, edit: { basis: clarificationBasis(snap), status: result.offlinePreview ? 'offline' : result.error || result.formatError ? 'failed' : result.questionsStatus || 'omitted' } },
          pendingProposals: proposals,
          lastStep: 2,
        }, meddraMap); });
      }
      if (isLatestEdit) setEditStatusMsg(result.cleanReply);
      const includeCards = patch && (result.cards === 'always' || (result.cards === 'if-fixes' && patch.fixes.length > 0));
      return {
        ok: result.ok,
        fixCount: patch?.fixes.length ?? 0,
        proposalCount: patch?.proposals.length ?? 0,
        cleanReply: result.cleanReply,
        meta: result.meta,
        ...(includeCards ? { proposalCards: buildProposalCardItems(patch.fixes, patch.proposals) } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(result.formatError ? { formatError: true } : {}),
        ...(result.offlinePreview ? { offlinePreview: true } : {}),
      };
    } finally {
      stopMascotWork?.();
      if (editId === editRequestSeq.current) setEditBusy(false);
    }
  };

  const runReview = async (opts?: { userPrompt?: string; skipAi?: boolean; controller?: AbortController }): Promise<{
    ok: boolean;
    summary: string;
    meta: string;
    failedTargets?: FailedLiteratureTarget[];
    formatError?: boolean;
    error?: string;
    offlinePreview?: boolean;
    superseded?: boolean;
  }> => {
    const requestedCaseId = curCase.id;
    const initial = getCaseById(requestedCaseId) || curCase;
    const todayIso = getTodayIsoLocal();
    const openQuestions = reviewOpenQuestions(normalizeClarificationQuestions(initial.editQuestionItems, initial.editQuestions));
    if (openQuestions.length) {
      cancelReviewGate();
      const proceed = await new Promise<boolean>((resolve) => {
        const signal = opts?.controller?.signal;
        const finish = (value: boolean) => { signal?.removeEventListener('abort', onAbort); resolve(value); };
        const onAbort = () => cancelReviewGate();
        reviewGateResolve.current = finish;
        if (signal?.aborted) { cancelReviewGate(); return; }
        signal?.addEventListener('abort', onAbort, { once: true });
        setReviewGate({ caseId: requestedCaseId, questions: openQuestions });
      });
      if (!proceed || curCaseIdRef.current !== requestedCaseId || opts?.controller?.signal.aborted) {
        return { ok: false, summary: '리뷰 요청을 중단했습니다.', meta: '중단됨', superseded: true };
      }
    }
    const snap = getCaseById(requestedCaseId) || curCase;
    if (!opts?.userPrompt) changeStep(3);
    const reviewRequestId = ++reviewRequestSeq.current;
    const evaluationWorkId = ++evaluationWorkSeq.current;
    const hasReviewSnapshotChanged = captureReviewSnapshot(snap);
    const isLatestReviewRequest = () => (
      reviewRequestId === reviewRequestSeq.current &&
      evaluationWorkId === evaluationWorkSeq.current &&
      curCaseIdRef.current === snap.id
    );
    const supersededResult = () => ({
      ok: false,
      summary: '새 평가·리뷰 요청으로 이전 결과를 반영하지 않았습니다.',
      meta: '이전 요청 무시',
      superseded: true,
    });
    const reviewThread = activeThreadIdRef.current;
    const controller = opts?.controller ?? new AbortController();
    const signal = controller.signal;
    const litAbortController = new AbortController();
    const scopeControl = {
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
      let aiFormatError = false;
      let aiOfflinePreview = false;
      let aiConnError = '';
      let reviewQuestionsStatus: import('../types/adr').QuestionsStatus | 'offline' | 'failed' = opts?.skipAi ? 'offline' : 'failed';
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
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime('문헌 조회', literatureStarted);
          for (const key of preEvidence.queriedKeys) queriedTargetKeys.add(key);
          for (const failed of preEvidence.failedTargets) failedMap.set(failed.key, failed);
          if (isLatestEvidenceRequest(preEvidence) && preEvidence.items.length > 0) {
            preFetchedItems = preEvidence.items;
            working = { ...working, evidence: preEvidence.items };
            changedCount += 1;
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
          history: '',
          scope: 'review',
          reportConfig,
          userRefs,
          pathBCases,
          curCase: working,
          reportRules: reportScopedRulesRef.current[snap.id] ?? [],
          evidence: preFetchedItems,
          confirmedAnswers: normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions),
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
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();

        if (live.ok) {
          aiMeta = `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`;
          if (parsed && parsed.ok) {
            const opinionLine = parsed.data.opinion?.trim().split(/\r?\n/, 1)[0];
            if (opinionLine) reportProgress(`AI 검토의견 수신 · ${opinionLine}`);
            reviewQuestionsStatus = parsed.data.questionsStatus || 'omitted';
            const questions = mergeClarificationQuestions(normalizeClarificationQuestions(working.editQuestionItems, working.editQuestions), parsed.data.questionItems || []);
            const boundedSource = [snap.detail.slice(0, 12000), snap.rawEmr.slice(0, 12000)].join('\n');
            working = { ...working, editQuestionItems: questions, editQuestions: questions.map(q => q.question), clarificationFacts: [...(working.clarificationFacts || []), ...(parsed.data.facts || [])].filter(f => !!f.evidence && boundedSource.includes(f.evidence)) };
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
            : '';
          setReviewError(
            `AI 리뷰에 실패했습니다(${live.error}). 규칙 평가와 문헌 조회만 반영했습니다.${limitHint}`
          );
        }
      }

      // 리뷰가 확정한 이상반응 용어를 로컬 MedDRA 인덱스와 자동 대조한다(인덱스 미로드 시 no-op).
      if (working.adrRows.length > 0) {
        reportProgress('MedDRA 표준 용어 대조 중');
        const meddraMap = await lookupMeddraForTerms(working.adrRows.map((row) => row.term), signal);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        working = enrichCaseMeddra(working, meddraMap);
      }

      // Path B (빈 표에서 AI가 의심약을 추출한 경우) 또는 Path A에서 새 의심약이 추가된 경우 차집합 조회
      const postTargets = collectCaseLiteratureTargets(working, getDerivedDrug(working));
      const remainingTargets = postTargets.filter((t) => !queriedTargetKeys.has(buildLiteratureTargetKey(t)));
      if (!scopeControl.skipLiterature && remainingTargets.length > 0) {
        const postLitStarted = performance.now();
        const postEvidence = await runLiteratureFetch(working, preFetchAttempted ? queriedTargetKeys : undefined);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (scopeControl.skipLiterature || litAbortController.signal.aborted) {
          scopeControl.skipLiterature = true;
          timings.push('추가 문헌 제외됨');
          reportProgress('요청에 따라 남은 문헌 조회를 건너뛰고 검토를 계속합니다.');
        } else {
          recordTime(preFetchAttempted ? '추가 문헌 조회' : '문헌 조회', postLitStarted);
          for (const failed of postEvidence.failedTargets) failedMap.set(failed.key, failed);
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
      // Quantitative causality via Rust engine (or local fallback)
      const aiPairsBeforeRules = hasNewAiPairs ? working.evalSummary.pairEvals || [] : [];
      const prevWho = working.evalSummary.who;
      const ruleStarted = performance.now();
      working = await applyCaseCausalityFromFacts(working, policy, undefined, {
        recomputePairs: !hasNewAiPairs,
        onProgress: reportProgress,
      });
      recordTime('규칙 판정', ruleStarted);
      for (const pair of working.evalSummary.pairEvals || []) {
        // AI가 등록명의 일부만 돌려주거나 반대로 더 긴 표기를 돌려줘도 같은 쌍으로 본다.
        const candidates = aiPairsBeforeRules.filter(item =>
          item.term === pair.term &&
          (drugNameMatches(pair.drug, item.drug) || drugNameMatches(item.drug, pair.drug)));
        const aiPair = candidates.length === 1 ? candidates[0] : undefined;
        if (aiPair?.who && shortWhoLabel(aiPair.who) !== shortWhoLabel(pair.who)) {
          guardrailWarnings.add(`${pair.drug} — ${pair.term}의 AI 인과성(${shortWhoLabel(aiPair.who)})과 최종 평가표(${shortWhoLabel(pair.who)})가 다릅니다. 검토의견의 등급을 확인하세요.`);
        }
      }
      if (working.evalSummary.who !== prevWho && working.evalSummary.who !== '미평가') {
        changedCount += 1;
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
        const audits = await auditCitationsSafe(auditText, collectCitationExpectedTerms(working)).catch(() => null);
        if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
        if (!isLatestReviewRequest()) return supersededResult();
        if (audits) {
          working = { ...working, citationAudits: audits };
        }
      } else if (working.citationAudits?.length) {
        working = { ...working, citationAudits: undefined };
      }

      if (signal.aborted) return { ok: false, summary: '작업을 중단했습니다.', meta: '중단됨', error: '작업을 중단했습니다.' };
      const finalCase = prepareReviewedCase(working, confirmProposals, new Date().toISOString(), todayIso);
      if (finalCase.timeline.length !== working.timeline.length) changedCount += 1;
      if (!isLatestReviewRequest()) return supersededResult();
      const latestCase = getCaseById(snap.id);
      if (!latestCase || hasReviewSnapshotChanged(latestCase)) {
        const message = '리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.';
        setReviewError(message);
        showToast(message);
        return { ok: false, summary: message, meta: '변경 감지로 반영 중단' };
      }
      finalCase.reviewedHash = computeReviewHash(finalCase);
      finalCase.clarificationCoverage = { ...finalCase.clarificationCoverage, review: { basis: clarificationBasis(finalCase), requestBasis: clarificationBasis(snap), status: reviewQuestionsStatus } };
      finalCase.clarificationEnding = undefined;
      // 리뷰가 실제로 반영한 답변만 변경 감지에서 면제한다. 완료된 답변 전체가 아니라
      // 리뷰 결과로 대상 행·본문이 달라진 답변을 비교해 충돌 시 다시 연다.
      updateCaseById(snap.id, (current) => (
        isLatestReviewRequest() && !hasReviewSnapshotChanged(current)
          ? { ...finalCase, writingNotes: current.writingNotes }
          : current
      ), false, appliedClarificationAnswerIds);

      const pairEvals = finalCase.evalSummary.pairEvals || [];
      const pairLines = pairEvals.map((p, i) =>
        `(${i + 1}) ${[p.drug, p.term].filter(Boolean).join(' — ')}: WHO-UMC ${shortWhoLabel(p.who)}, 한국형 ${p.kor}, Naranjo ${shortNaranjoScore(p.naranjo)}, ${p.sae}${p.outcome ? ` · ${p.outcome}` : ''}${p.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}${p.gradeConflict ? ' · AI 상향 근거 불일치, 규칙 등급 유지' : ''}`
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
      const guardrailNote = guardrailWarnings.size > 0
        ? `⚠ 원문 근거 확인 · ${Array.from(guardrailWarnings).join(' / ')}`
        : '';
      const reviewSummary = [summary, ...pairLines, guardrailNote, truncationNotice, partialFailureNote, scopeNarrowNote, finalCase.opinion]
        .filter(Boolean)
        .join('\n\n');
      const reviewMeta = [aiMeta, ...timings].join(' · ');
      const literatureRetry: ChatLiteratureRetry | undefined =
        failedTargets.length > 0 ? { caseId: finalCase.id, failedTargets } : undefined;
      if (!opts?.userPrompt) {
        const messages = chatThreadsRef.current.find(t => t.id === reviewThread)?.messages || [];
        commitMessagesToThread(reviewThread, [
          ...messages,
          {
            id: `review_${Date.now()}`,
            sender: 'ai',
            text: reviewSummary,
            meta: reviewMeta,
            ...(literatureRetry ? { literatureRetry } : {}),
          },
        ]);
      }
      showToast(guardrailWarnings.size > 0 ? `${summary} · 원문 근거 확인 ${guardrailWarnings.size}건` : summary);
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

  const revertLastChatProposal = (
    threadId: string,
    targetCase: AdrCase,
    baseMessages: ChatMessage[],
    undoButtonMessageId?: string,
  ) => {
    const reply = (message: string, meta = '제안 조작', msgs = baseMessages) => {
      commitMessagesToThread(threadId, [
        ...msgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta },
      ]);
    };
    const undo = lastChatProposalUndoRef.current;
    if (!undo || undo.caseId !== targetCase.id) {
      reply('되돌릴 대화형 제안 적용 기록이 없어요. 오른쪽 제안 카드의 되돌리기 버튼을 사용해 주세요.');
      return;
    }
    const changedAfterApply = Object.entries(undo.expected).some(([field, expected]) =>
      JSON.stringify(targetCase[field as keyof AdrCase]) !== JSON.stringify(expected)
    );
    if (changedAfterApply) {
      lastChatProposalUndoRef.current = null;
      reply('적용 뒤 해당 항목이 바뀌어 자동으로 되돌리지 않았어요. 현재 값을 확인하고 오른쪽 제안 카드에서 직접 되돌려 주세요.');
      return;
    }
    updateCaseById(targetCase.id, (prev) => ({ ...prev, ...undo.before }), true);
    lastChatProposalUndoRef.current = null;
    let updatedMsgs = undo.targetId
      ? markProposalCardApplied(baseMessages, undo.targetId, false)
      : baseMessages;
    updatedMsgs = updatedMsgs.map((msg) =>
      msg.undoAction && (undoButtonMessageId ? msg.id === undoButtonMessageId : true)
        ? { ...msg, undoAction: { ...msg.undoAction, reverted: true } }
        : msg
    );
    reply(`방금 적용한 ‘${undo.label}’ 한 건을 되돌렸어요.`, '제안 되돌리기', updatedMsgs);
    showToast('방금 적용한 제안 한 건을 되돌렸습니다.');
  };

  const handleApplyProposalCard = (messageId: string, card: ChatProposalCardItem) => {
    const threadId = activeThreadIdRef.current;
    const thread = chatThreadsRef.current.find((t) => t.id === threadId);
    const currentMsgs = thread?.messages ?? messages;
    if (!currentMsgs.some((msg) => msg.id === messageId)) return;
    const targetCase = getCaseById(curCaseIdRef.current) || curCase;
    if (thread?.caseId && thread.caseId !== targetCase.id) {
      showToast('다른 문서가 열려 있어 해당 문서로 전환한 뒤 적용해 주세요.');
      return;
    }
    const result = applyProposalTarget(targetCase, {
      kind: card.targetKind,
      id: card.targetId,
      label: card.title,
    });
    if (!result.ok) {
      const nextMsgs = result.alreadyApplied
        ? markProposalCardApplied(currentMsgs, card.targetId, true)
        : currentMsgs;
      commitMessagesToThread(threadId, [
        ...nextMsgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: result.message, meta: '제안 조작' },
      ]);
      return;
    }
    lastChatProposalUndoRef.current = result.undo;
    updateCaseById(targetCase.id, () => result.next, true);
    const updatedMsgs = markProposalCardApplied(currentMsgs, card.targetId, true);
    commitMessagesToThread(threadId, [
      ...updatedMsgs,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
        meta: '제안 적용',
        undoAction: { caseId: targetCase.id, label: result.label },
      },
    ]);
    showToast(`제안(${result.label})을 적용했습니다.`);
  };

  const handleUndoChatProposal = (messageId: string) => {
    const threadId = activeThreadIdRef.current;
    const currentMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? messages;
    const targetCase = getCaseById(curCaseIdRef.current) || curCase;
    revertLastChatProposal(threadId, targetCase, currentMsgs, messageId);
  };

  const handleProposalFollowup = (
    targetCase: AdrCase,
    threadId: string,
    afterUser: ChatMessage[],
    text: string,
  ): boolean => {
    const action = parseProposalFollowup(text);
    if (!action) return false;

    const reply = (
      message: string,
      meta = '제안 조작',
      msgs = afterUser,
      undoAction?: ChatMessage['undoAction']
    ) => {
      commitMessagesToThread(threadId, [
        ...msgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta, ...(undoAction ? { undoAction } : {}) },
      ]);
    };

    if (action.kind === 'undo') {
      revertLastChatProposal(threadId, targetCase, afterUser);
      return true;
    }

    const latestPinnedMsg = [...afterUser]
      .reverse()
      .find((msg) => msg.sender === 'ai' && (msg.proposalCards?.length ?? 0) > 0);
    if (latestPinnedMsg?.proposalCards?.length) {
      const pinnedCard = latestPinnedMsg.proposalCards[action.index];
      if (!pinnedCard) {
        reply(`생성된 제안 카드는 ${latestPinnedMsg.proposalCards.length}건이에요. 번호를 다시 확인해 주세요.`);
        return true;
      }
      const result = applyProposalTarget(targetCase, {
        kind: pinnedCard.targetKind,
        id: pinnedCard.targetId,
        label: pinnedCard.title,
      });
      if (!result.ok) {
        const nextMsgs = result.alreadyApplied
          ? markProposalCardApplied(afterUser, pinnedCard.targetId, true)
          : afterUser;
        reply(result.message, '제안 조작', nextMsgs);
        return true;
      }
      lastChatProposalUndoRef.current = result.undo;
      updateCaseById(targetCase.id, () => result.next, true);
      const updatedMsgs = markProposalCardApplied(afterUser, pinnedCard.targetId, true);
      reply(
        `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
        '제안 적용',
        updatedMsgs,
        { caseId: targetCase.id, label: result.label }
      );
      showToast('대화에서 선택한 제안 한 건을 적용했습니다.');
      return true;
    }

    type Candidate =
      | { kind: 'fix'; id: string; label: string }
      | { kind: 'structured'; id: string; label: string };
    const fixes = targetCase.fixes.filter((fix) => !fix.applied && !fix.dictAdded);
    const proposals = (targetCase.pendingProposals || []).filter((proposal) => !proposal.applied && !proposal.rejected);
    const candidates: Candidate[] = [
      ...fixes.map((fix) => ({ kind: 'fix' as const, id: fix.id, label: `${fix.orig} → ${fix.sugg}` })),
      ...proposals.map((proposal) => ({ kind: 'structured' as const, id: proposal.id, label: proposal.label })),
    ];
    const candidate = candidates[action.index];
    if (!candidate) {
      reply(`현재 적용할 수 있는 제안은 ${candidates.length}건이에요. 번호를 다시 확인해 주세요.`);
      return true;
    }
    const result = applyProposalTarget(targetCase, candidate);
    if (!result.ok) {
      reply(result.message);
      return true;
    }
    lastChatProposalUndoRef.current = result.undo;
    updateCaseById(targetCase.id, () => result.next, true);
    reply(
      `‘${result.label}’ 한 건을 적용했어요. 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
      '제안 적용',
      afterUser,
      { caseId: targetCase.id, label: result.label }
    );
    showToast(
      candidate.kind === 'fix'
        ? '대화에서 선택한 제안 한 건을 적용했습니다.'
        : '대화에서 선택한 구조화 제안 한 건을 적용했습니다.'
    );
    return true;
  };

  const handleSendChat = async (
    text: string,
    attachments: string[],
    imagesBase64: string[] = [],
    attachedTexts: string[] = [],
    options?: ChatSendOptions,
  ) => {
    const effectiveScope: ChatScope = options?.choiceId === 'draft' ? 'write' : chatScope;
    const isAskScope = effectiveScope === 'ask';
    const medicalTerms = collectMedicalSourceTerms(text);
    const medicalQuestion = isMedicalQuestion(text);
    const quotesReportExcerpt = /["“”「」][^"“”「」\n]{2,}["“”「」]/.test(text);
    const refersToCurrentReport =
      /(?:이|현재|지금)\s*(?:보고서|문서|사례|본문|검토의견|표)|(?:본문|검토의견|표)에\s*(?:있는|적힌|나온|기록된)|(?:처방|투약)\s*이력/.test(text);
    // 인용문이나 현재 보고서의 본문·검토의견·표를 가리키는 질문은 일반 의학 질문이 아니라
    // 현재 문서 맥락(EMR 원문·본문·표)을 유지한 읽기 전용 질문으로 처리한다.
    const refersToCase =
      /EMR|경과기록|이\s*(?:사례|케이스|환자|보고서)/i.test(text) ||
      quotesReportExcerpt ||
      refersToCurrentReport;
    const targetCaseId = curCase.id;
    const targetCaseSnap = curCase;
    const explicitChatOnly =
      options?.choiceId === 'summary' || options?.choiceId === 'draft' || isChatOnlyRequest(text);
    // 첫 보고서 쓰기에서 긴 EMR을 붙여넣으면 본문에 섞인 질문형 표현과 무관하게
    // 반드시 보고서 작성 경로로 보낸다. 단, 질문 모드 또는 명시적 채팅 전용 지시는 존중한다.
    const forceLongPasteWrite =
      !isAskScope &&
      !explicitChatOnly &&
      !isMeddraLookupRequest(text) &&
      !hasExplicitEdgeQuestion(text) &&
      effectiveScope === 'write' &&
      !targetCaseSnap.detail.trim() &&
      looksLikeLongClinicalPaste(text);
    const readOnlyRequest = isAskScope || explicitChatOnly;
    let threadId = activeThreadIdRef.current;
    const selectedThread = chatThreadsRef.current.find((thread) => thread.id === threadId);
    const historyPlan = planChatHistory(selectedThread, targetCaseId, options?.editedMessageId);

    if (options?.editedMessageId) {
      if (historyPlan.kind === 'invalid-edit') {
        showToast('편집할 원래 메시지를 찾지 못했습니다.');
        return;
      }
      const previousWork = pendingMascotWorkRef.current.filter((work) =>
        ('threadId' in work && work.threadId === selectedThread?.id) || work.caseId === targetCaseId);
      if (previousWork.length > 0) {
        previousWork.forEach((work) => work.controller.abort());
        const remainingWork = pendingMascotWorkRef.current.filter((work) => !previousWork.includes(work));
        pendingMascotWorkRef.current = remainingWork;
        setPendingMascotWork(remainingWork);
        showToast('이전 작업을 중단하고 수정한 요청으로 새로 시작합니다.');
      }
    }

    // Old conversations have no reliable document association. Keep them in history,
    // but never carry their contents into a request for another or unknown document.
    let currentMessages: ChatMessage[];
    let commitMeta: ChatThreadCommitMeta = {};
    if (historyPlan.kind === 'edited') {
      threadId = `thread_${crypto.randomUUID()}`;
      currentMessages = historyPlan.messages;
      commitMeta = {
        parentThreadId: historyPlan.parentThreadId,
        sourceMessageId: options?.editedMessageId,
        title: `수정본 · ${text.slice(0, 34) || '첨부 요청'}`,
      };
      activateThread(threadId, currentMessages);
    } else if (historyPlan.kind === 'new') {
      threadId = `thread_${crypto.randomUUID()}`;
      currentMessages = [];
      activateThread(threadId, []);
    } else {
      currentMessages = historyPlan.kind === 'existing' ? historyPlan.messages : [];
    }

    const userMsg: ChatMessage = {
      id: `m_${crypto.randomUUID()}`,
      sender: 'user',
      text,
      meta: '나 · 방금',
      ...(attachments.length > 0 ? { attachmentLabels: [...attachments] } : {}),
    };
    const afterUser = [...currentMessages, userMsg];
    commitMessagesToThread(threadId, afterUser, commitMeta);

    const scopeNarrow =
      !isAskScope && !options?.choiceMessageId && attachments.length === 0 && imagesBase64.length === 0
        ? parseInProgressScopeNarrow(text)
        : null;
    if (
      scopeNarrow?.action === 'skip_literature' &&
      activeReviewScopeControlRef.current &&
      (activeReviewScopeControlRef.current.caseId === targetCaseId ||
        activeReviewScopeControlRef.current.threadId === threadId)
    ) {
      activeReviewScopeControlRef.current.skipLiterature = true;
      activeReviewScopeControlRef.current.abortLiterature();
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: '진행 중인 리뷰에서 남은 문헌 조회를 제외하고 AI·규칙 검토를 계속합니다.',
          meta: '범위 조정',
        },
      ]);
      showToast('문헌 조회를 제외하고 리뷰를 이어갑니다.');
      return;
    }

    if (!isAskScope && !options?.choiceMessageId) {
      const choicePrompt = buildAmbiguousChatChoice(text, attachments);
      if (choicePrompt) {
        const choiceMessageId = `choice_${crypto.randomUUID()}`;
        pendingChoicePayloadsRef.current.set(choiceMessageId, {
          attachmentLabels: [...attachments],
          imagesBase64: [...imagesBase64],
          attachedTexts: [...attachedTexts],
        });
        commitMessagesToThread(threadId, [
          ...afterUser,
          {
            id: choiceMessageId,
            sender: 'ai',
            text: choicePrompt.question,
            meta: '선택 필요',
            choicePrompt,
          },
        ], commitMeta);
        return;
      }
    }

    if (
      !isAskScope &&
      attachments.length === 0 &&
      imagesBase64.length === 0 &&
      handleProposalFollowup(targetCaseSnap, threadId, afterUser, text)
    ) {
      return;
    }

    const meddraFollowUp =
      attachments.length === 0 && imagesBase64.length === 0
        ? resolveMeddraFollowUp(text, currentMessages, {
            sameCase: Boolean(selectedThread?.caseId && selectedThread.caseId === targetCaseId) && historyPlan.kind === 'existing',
            edited: Boolean(options?.editedMessageId),
          })
        : null;
    if (meddraFollowUp?.kind === 'explain') {
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: 'meddra_explain_' + Date.now(),
          sender: 'ai',
          text: meddraFollowUp.reply,
          meta: meddraFollowUp.meta,
          // 설명 메시지도 원래 실행 결과를 함께 보관해야 다음 질문이 성공 기록으로 오해하지 않는다.
          ...(meddraFollowUp.record ? { meddraLookup: meddraFollowUp.record } : {}),
        },
      ]);
      return;
    }

    // Questions about app-owned data are answered before rule-save or AI
    // routing. They must not change settings or send the report to a model.
    const caseReportRules = reportScopedRulesRef.current[targetCaseSnap.id] ?? [];
    const localAction =
      !options?.clarificationJudgment && attachments.length === 0 && imagesBase64.length === 0
        ? resolveLocalChatAction(text, reportConfig.customRules, targetCaseSnap, caseReportRules)
        : null;
    if (localAction) {
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: 'read_' + Date.now(),
          sender: 'ai',
          text: localAction.reply,
          meta: localAction.meta,
          ...(localAction.fieldJumps?.length ? { fieldJumps: localAction.fieldJumps } : {}),
        },
      ]);
      return;
    }

    if (attachments.length === 0 && imagesBase64.length === 0 && (isMeddraLookupRequest(text) || meddraFollowUp?.kind === 'lookup')) {
      const controller = new AbortController();
      const stopMascotWork = startMascotWork({
        threadId,
        caseId: targetCaseId,
        activity: 'answer',
        stage: 'write',
        controller,
      });
      try {
        const meddraPatientNames = collectPatientNames(targetCaseSnap, text);
        let phiCancelled = false;
        const meddraAction = await resolveLocalMeddraChat(text, targetCaseSnap, {
          signal: controller.signal,
          ...(meddraFollowUp?.kind === 'lookup'
            ? { terms: meddraFollowUp.terms, fromCurrentCase: false }
            : {}),
          expandUnmatchedWithAi: async (items, status, signal) => {
            const { systemPrompt, userPrompt } = buildMeddraAiExpansionPrompt(items, status);
            const attemptSignal = signal ?? controller.signal;
            const structuredMaskTerms = collectStructuredPhiTerms(targetCaseSnap);
            const preSendNeedsConfirmation = isCloudPhiConfirmNeeded(llmConfig, providerStatuses, false);
            const phiDecision = preSendNeedsConfirmation
              ? await requestPhiConfirmationIfNeeded({
                  actionLabel: 'MedDRA 용어 해석',
                  previewText: `${userPrompt}\n\n${systemPrompt}`,
                  patientNames: meddraPatientNames,
                  imagesBase64: [],
                  structuredMaskTerms,
                  signal: attemptSignal,
                })
              : { proceed: true as const, extraMaskTerms: [] as string[] };
            if (!phiDecision.proceed || attemptSignal.aborted) {
              phiCancelled = true;
              return null;
            }
            const approvedRecipient = preSendNeedsConfirmation
              ? resolvePhiApprovalRecipient(llmConfig, providerStatuses, false)
              : { provider: undefined, model: '' };
            const authorizeAttempt = createPhiAttemptGate({
              llmConfig,
              requestPhiConfirmation: requestPhiConfirmationIfNeeded,
              actionLabel: 'MedDRA 용어 해석',
              patientNames: meddraPatientNames,
              structuredMaskTerms,
              signal: attemptSignal,
              seed: approvedRecipient.provider
                ? { provider: approvedRecipient.provider, model: approvedRecipient.model, decision: phiDecision }
                : undefined,
              initialExtraMaskTerms: phiDecision.extraMaskTerms,
              initialImagesBase64: [],
              initialAllowCloudImages: Boolean(phiDecision.allowCloudImages),
            });
            const live = await sendLlmChatSafe({
              config: { ...llmConfig, reasoningEffort: 'low' },
              systemPrompt,
              userPrompt,
              patientNames: meddraPatientNames,
              extraMaskTerms: phiDecision.extraMaskTerms,
              structuredMaskTerms,
              imagesBase64: [],
              allowCloudImages: Boolean(phiDecision.allowCloudImages),
              authorizeAttempt,
              injectStreamReviewBrief: false,
              onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
              signal: attemptSignal,
            });
            if (!live.ok) {
              if (!live.offlinePreview && live.phiCancelled) phiCancelled = true;
              return null;
            }
            return parseMeddraAiExpansion(live.data.reply);
          },
        });
        if (controller.signal.aborted) {
          showToast('작업을 중단했습니다.');
          return;
        }
        if (phiCancelled) {
          showToast('외부 AI 전송을 취소했습니다.');
        }
        const latestMsgs =
          chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        commitMessagesToThread(threadId, [
          ...latestMsgs,
          {
            id: `meddra_${Date.now()}`,
            sender: 'ai',
            text: meddraAction.reply,
            meta: meddraAction.meta,
            ...(meddraAction.meddra ? { meddraLookup: meddraAction.meddra } : {}),
          },
        ]);
      } finally {
        stopMascotWork();
      }
      return;
    }

    // EMR 원문 붙여넣기처럼 긴 문서와 확인 질문의 판단 요청은 규칙으로 오인하지 않는다.
    const ruleCommand =
      !isAskScope &&
      !readOnlyRequest &&
      !options?.clarificationJudgment &&
      !options?.choiceMessageId &&
      attachments.length === 0 &&
      imagesBase64.length === 0
        ? parseChatRuleCommand(text, caseReportRules[caseReportRules.length - 1])
        : null;
    if (ruleCommand?.scope === 'report') {
      const nextCaseRules = caseReportRules.includes(ruleCommand.text)
        ? caseReportRules
        : [...caseReportRules, ruleCommand.text];
      setReportScopedRules(targetCaseSnap.id, nextCaseRules);
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `이 보고서에 한해 다음 작성부터 적용할게요. 공통 작성 규칙은 그대로 두었어요.\n> ${ruleCommand.text}`,
          meta: '이번 보고서 규칙',
        },
      ]);
      showToast('이 보고서에만 임시 규칙을 적용했습니다.');
      return;
    }
    if (ruleCommand?.scope === 'global') {
      const existingRule = reportConfig.customRules.find((r) => r.text.trim() === ruleCommand.text);
      const nextCustomRules = existingRule
        ? reportConfig.customRules.map((r) => (r.id === existingRule.id ? { ...r, enabled: true } : r))
        : [{ id: `cr_${Date.now()}`, text: ruleCommand.text, enabled: true }, ...reportConfig.customRules];
      const nextCfg: ReportConfig = {
        ...reportConfig,
        customRules: nextCustomRules,
      };
      updateReportConfig(nextCfg);
      commitMessagesToThread(threadId, [
        ...afterUser,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `작성 규칙에 추가했습니다. 저장된 규칙은 총 ${nextCfg.customRules.filter((r) => r.enabled).length}건이고, 아래 [규칙] 버튼으로 확인·수정할 수 있습니다.\n> ${ruleCommand.text}`,
          meta: '규칙',
        },
      ]);
      showToast('작성 규칙에 추가했습니다.');
      return;
    }

    const attachedBlock = attachedTexts.length ? `\n\n${attachedTexts.join('\n\n')}` : '';
    const askNeedsReportContext =
      isAskScope &&
      (refersToCase ||
        looksLikeLongClinicalPaste(text) ||
        attachments.length > 0 ||
        attachedTexts.length > 0 ||
        imagesBase64.length > 0);
    const intent = forceLongPasteWrite
      ? 'report'
      : isAskScope
        ? (medicalQuestion && !askNeedsReportContext
          ? 'question'
          : askNeedsReportContext
            ? 'report'
            : classifyChatIntent(text, attachments))
        : medicalQuestion
          ? 'question'
          : readOnlyRequest
            ? 'report'
            : classifyChatIntent(text, attachments);
    // 인용문·현재 보고서를 가리키는 질문은 의학 용어 포함 여부와 무관하게 문서 맥락을 유지한다.
    const caseContextQuestion = intent === 'question' && refersToCase;
    const activity = intent !== 'report' || readOnlyRequest ? 'answer' : effectiveScope === 'write' ? 'draft' : effectiveScope;
    const mascotStage: AiStage = intent === 'report' && !readOnlyRequest ? effectiveScope : 'write';
    const controller = new AbortController();
    const stopMascotWork = startMascotWork({
      threadId,
      caseId: targetCaseId,
      activity,
      stage: mascotStage,
      hasImages: imagesBase64.length > 0,
      controller,
    });
    try {
      const fullUserPrompt = `${text}${attachedBlock}`;

      if (intent === 'report' && effectiveScope === 'edit' && !readOnlyRequest) {
        const res = await runEditProofread(fullUserPrompt, controller.signal);
        if (controller.signal.aborted) return;
        const latestMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        commitMessagesToThread(threadId, [
          ...latestMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: res.cleanReply,
            meta: res.meta,
            ...(res.proposalCards?.length ? { proposalCards: res.proposalCards } : {}),
          },
        ]);
        if (curStep !== 2) setPendingStepConfirm({ targetStep: 2, label: '첨삭' });
        return;
      }

      if (intent === 'report' && effectiveScope === 'review' && !readOnlyRequest) {
        const res = await runReview({ userPrompt: fullUserPrompt, controller });
        if (controller.signal.aborted || res.superseded) return;
        const latestMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        const replyText = res.offlinePreview
          ? '웹 미리보기 모드에서는 규칙 엔진으로 인과성을 판정했습니다. AI 검토의견은 데스크톱 앱에서 연결 후 생성됩니다.'
          : res.formatError
            ? 'AI가 보고서 형식(JSON)으로 응답하지 않아 규칙 엔진으로만 판정했습니다. 다시 시도를 눌러 재실행할 수 있습니다.'
            : res.error
              ? `AI 리뷰에 실패해(${res.error}) 규칙 엔진 평가와 문헌 조회만 반영했습니다.${/\b429\b/.test(res.error) ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.' : ' 원인을 확인한 후 [다시 리뷰]로 재시도해 주세요.'}`
              : res.summary;
        commitMessagesToThread(threadId, [
          ...latestMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: replyText,
            meta: res.meta,
            ...(res.failedTargets?.length
              ? { literatureRetry: { caseId: targetCaseId, failedTargets: res.failedTargets } }
              : {}),
          },
        ]);
        if (curStep !== 3) setPendingStepConfirm({ targetStep: 3, label: '리뷰' });
        return;
      }

      const historyBlock = currentMessages
        .slice(-6)
        .map((m) => `${m.sender === 'user' ? '사용자' : 'AI'}: ${m.text.slice(0, 600)}`)
        .join('\n');
      const clinicalRequest = intent === 'report' && !readOnlyRequest;
      const activeRules = reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
      const activeReportRules = caseReportRules.map((r) => `- ${r}`).join('\n');

      const basePrompt =
        intent === 'casual'
          ? buildCasualSystemPrompt(historyBlock)
          : intent === 'question' && !caseContextQuestion
            ? buildQuestionSystemPrompt(historyBlock, activeRules, activeReportRules)
            : buildReportSystemPrompt({
                history: historyBlock,
                scope: effectiveScope === 'ask' ? 'write' : effectiveScope,
                reportConfig,
                userRefs,
                pathBCases,
                curCase: targetCaseSnap,
                readOnly: readOnlyRequest || caseContextQuestion,
                reportRules: caseReportRules,
              });
      const meddraTopic = isMeddraTopic(text);
      const sourceRequest = (intent === 'question' || readOnlyRequest) && medicalTerms.medical && !meddraTopic;
      const sourceResult = sourceRequest
        ? await prepareMedicalSources(medicalTerms, fetchLiteratureSafe, controller.signal)
        : null;
      if (controller.signal.aborted) return;
      const meddraContext =
        (intent === 'question' || readOnlyRequest) && meddraTopic
          ? await buildMeddraPromptContext(text, targetCaseSnap, controller.signal)
          : '';
      if (controller.signal.aborted) return;
      const effortNote = reasoningEffortHint(llmConfig, providerStatuses, imagesBase64.length > 0);
      const systemPrompt = [basePrompt, sourceResult?.prompt, meddraContext, effortNote].filter(Boolean).join('\n\n');

      const chatPatientNames = collectPatientNames(targetCaseSnap, fullUserPrompt);
      const structuredMaskTerms = collectStructuredPhiTerms(targetCaseSnap);
      let live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
      let parsed: ReturnType<typeof parseAdrUpdateResponse> | null = null;
      if (clinicalRequest) {
        const res = await callAiWithAdrJsonRetry({
          actionLabel: '채팅 요청',
          systemPrompt,
          userPrompt: fullUserPrompt,
          patientNames: chatPatientNames,
          imagesBase64,
          structuredMaskTerms,
          signal: controller.signal,
          onProgress: (message) => showReviewProgress(controller, message),
          reasoningEffort: stageReasoningEffort(
            llmConfig.reasoningEffort,
            chatScope === 'review' ? 'review' : chatScope === 'edit' ? 'edit' : 'write',
          ),
          injectStreamReviewBrief: true,
          effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
        });
        live = res.live;
        parsed = res.parsed;
      } else {
        const preSendNeedsConfirmation = isCloudPhiConfirmNeeded(
          llmConfig,
          providerStatuses,
          imagesBase64.length > 0,
        );
        const phiDecision = preSendNeedsConfirmation
          ? await requestPhiConfirmationIfNeeded({
              actionLabel: '채팅 요청',
              previewText: `${fullUserPrompt}\n\n${systemPrompt}`,
              patientNames: chatPatientNames,
              imagesBase64,
              structuredMaskTerms,
              signal: controller.signal,
            })
          : { proceed: true as const, extraMaskTerms: [] as string[] };
        if (!phiDecision.proceed || controller.signal.aborted) {
          showToast(controller.signal.aborted ? '작업을 중단했습니다.' : '외부 AI 전송을 취소했습니다.');
          return;
        }
        const finalImages = phiDecision.imagesBase64 ?? imagesBase64;
        const allowCloudImages = Boolean(phiDecision.allowCloudImages);
        const approvedRecipient = preSendNeedsConfirmation
          ? resolvePhiApprovalRecipient(llmConfig, providerStatuses, finalImages.length > 0)
          : { provider: undefined, model: '' };
        const authorizeAttempt = createPhiAttemptGate({
          llmConfig,
          requestPhiConfirmation: requestPhiConfirmationIfNeeded,
          actionLabel: '채팅 요청',
          patientNames: chatPatientNames,
          structuredMaskTerms,
          signal: controller.signal,
          seed: approvedRecipient.provider
            ? { provider: approvedRecipient.provider, model: approvedRecipient.model, decision: phiDecision }
            : undefined,
          initialExtraMaskTerms: phiDecision.extraMaskTerms,
          initialImagesBase64: finalImages,
          initialAllowCloudImages: allowCloudImages,
        });
        live = await sendLlmChatSafe({
          config: {
            ...llmConfig,
            reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'write'),
          },
          systemPrompt,
          userPrompt: fullUserPrompt,
          patientNames: chatPatientNames,
          extraMaskTerms: phiDecision.extraMaskTerms,
          structuredMaskTerms,
          imagesBase64: finalImages,
          allowCloudImages,
          authorizeAttempt,
          injectStreamReviewBrief: false,
          effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
          signal: controller.signal,
        });
      }

      if (controller.signal.aborted) { showToast('작업을 중단했습니다.'); return; }
      let latestThreadMsgs =
        chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;

      if (live.ok) {
        const citationSources = sourceRequest
          ? await verifyAnswerCitations(live.data.reply, [medicalTerms.drug, medicalTerms.reaction].filter((term): term is string => Boolean(term)), auditCitationsSafe, controller.signal)
          : [];
        if (controller.signal.aborted) return;
        latestThreadMsgs = chatThreadsRef.current.find((thread) => thread.id === threadId)?.messages ?? latestThreadMsgs;
        const medicalSources = sourceResult
          ? [...sourceResult.sources, ...citationSources]
          : undefined;
        if (readOnlyRequest || caseContextQuestion) {
          const readOnlyReply = parseAdrUpdateResponse(live.data.reply).cleanReply || '응답을 확인했습니다.';
          commitMessagesToThread(threadId, [
            ...latestThreadMsgs,
            {
              id: `a_${crypto.randomUUID()}`,
              sender: 'ai',
              text: readOnlyReply,
              ...(medicalSources ? { medicalSources } : {}),
              meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''} · ${isAskScope ? '질문 · 채팅에만 표시' : '채팅에만 표시'}`,
            },
          ]);
          return;
        }
        let cleanReply = live.data.reply;
        const appliedFields: string[] = [];
        if (clinicalRequest) {
          if (!parsed || !parsed.ok) {
            commitMessagesToThread(threadId, [
              ...latestThreadMsgs,
              {
                id: `a_${Date.now()}`,
                sender: 'ai',
                text: 'AI가 문서에 반영할 변경을 만들지 못했습니다(형식 오류). 아래 내용을 확인하거나 다시 시도해 주세요.',
                meta: `${live.data.providerUsed} · 형식 오류`,
              },
            ]);
            showToast('AI 응답 형식 오류로 문서에 반영되지 않았습니다.');
            return;
          }
          cleanReply = parsed.cleanReply;
          let reportSource = getCaseById(targetCaseId) || targetCaseSnap;
          let report = prepareChatReport(reportSource, effectiveScope, parsed);
          const looksLikeWriteRequest =
            effectiveScope === 'write' &&
            (forceLongPasteWrite ||
              fullUserPrompt.length >= 300 ||
              /(?:보고서|상세내용|초안|작성|정리|EMR|경과기록|원문)/.test(text));
          // 쓰기에서 본문(detail) 없이 채팅 답변만 돌아오면 문서는 빈 채로 "완료"처럼 보인다.
          // 한 번만 자동 재요청하고, 그래도 비면 명시적으로 미반영을 알린다.
          if (looksLikeWriteRequest && !report.working.detail.trim() && !controller.signal.aborted) {
            const retryPrompt = `${fullUserPrompt}\n\n[본문 반영 재요청]\n직전 응답에 보고서 상세내용(detail)이 없어 문서에 반영되지 않았습니다. 원문의 제목과 상세내용을 \`\`\`adr-update JSON 블록의 "title"과 "detail" 필드에 반드시 포함해 다시 작성하세요.`;
            const retry = await callAiWithAdrJsonRetry({
              actionLabel: '본문 반영 재요청',
              systemPrompt,
              userPrompt: retryPrompt,
              patientNames: chatPatientNames,
              imagesBase64,
              structuredMaskTerms,
              signal: controller.signal,
              onProgress: (message) => showReviewProgress(controller, message),
              reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'write'),
              injectStreamReviewBrief: true,
              effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
              onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
            });
            if (controller.signal.aborted) return;
            if (retry.live.ok && retry.parsed?.ok && retry.parsed.data.detail?.trim()) {
              live = retry.live;
              parsed = retry.parsed;
              cleanReply = retry.parsed.cleanReply;
              reportSource = getCaseById(targetCaseId) || targetCaseSnap;
              report = prepareChatReport(reportSource, effectiveScope, parsed);
            }
          }
          let workingCase = report.working;
          appliedFields.push(...report.appliedFields);
          if (effectiveScope === 'write' && !workingCase.detail.trim() && looksLikeWriteRequest) {
            latestThreadMsgs = chatThreadsRef.current.find((thread) => thread.id === threadId)?.messages ?? latestThreadMsgs;
            commitMessagesToThread(threadId, [
              ...latestThreadMsgs,
              {
                id: `a_${Date.now()}`,
                sender: 'ai',
                text: 'AI가 채팅 답변만 만들고 보고서 본문(상세내용)에는 반영하지 않았습니다. 같은 요청을 다시 보내거나 본문을 직접 붙여넣어 주세요. 문제가 계속되면 [모델 관리…]에서 AI 연결을 확인하세요.',
                meta: `${live.data.providerUsed} · 본문 미반영`,
              },
            ]);
            showToast('AI 응답에 보고서 본문이 없어 문서에 반영되지 않았습니다.');
            return;
          }
          if (effectiveScope !== 'write') {
            workingCase = await applyCaseCausalityFromFacts(workingCase, policy, undefined, { recomputePairs: !parsed.data.causality?.pairs?.length });
            if (controller.signal.aborted) return;
            workingCase.timeline = buildTimelineFromCase(workingCase);
          }
          updateCaseById(targetCaseId, (current) => ({ ...workingCase, writingNotes: current.writingNotes }), true);

          if (appliedFields.length > 0) {
            showToast(`A4 보고서(${appliedFields.join(', ')})에 반영했습니다.`);
          }
        }
        latestThreadMsgs = chatThreadsRef.current.find((thread) => thread.id === threadId)?.messages ?? latestThreadMsgs;
        commitMessagesToThread(threadId, [
          ...latestThreadMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text:
              appliedFields.length > 0
                ? `${appliedFields.join(', ')} 항목을 보고서에 반영했습니다.${cleanReply ? `\n\n${cleanReply}` : ''}`
                : cleanReply || '응답을 확인했습니다.',
            ...(medicalSources ? { medicalSources } : {}),
            meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`,
          },
        ]);
        return;
      }

      if (!live.offlinePreview) {
        if (live.phiCancelled) {
          showToast('외부 AI 전송을 취소했습니다.');
          return;
        }
        commitMessagesToThread(threadId, [
          ...latestThreadMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: `AI 호출에 실패했습니다: ${live.error}\n하단 모델 선택 → [모델 관리…]에서 AI 연결을 확인하세요.`,
            meta: 'AI 연결 오류',
          },
        ]);
        showToast(`AI 호출 실패: ${live.error}`);
        return;
      }

      if (intent === 'casual') {
        commitMessagesToThread(threadId, [
          ...latestThreadMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: '안녕하세요. 무엇을 도와드릴까요?',
            meta: 'AI 도우미',
          },
        ]);
        return;
      }

      if (intent === 'question' || isAskScope) {
        commitMessagesToThread(threadId, [
          ...latestThreadMsgs,
          {
            id: `a_${Date.now()}`,
            sender: 'ai',
            text: '웹 미리보기 모드입니다. 데스크톱 앱에서 AI를 연결하면 답변합니다.',
            meta: 'AI 도우미',
          },
        ]);
        return;
      }

      const offlineReply =
        effectiveScope === 'write'
          ? '웹 미리보기 모드여서 AI 초안 생성은 실행되지 않습니다. 데스크톱 앱에서 AI를 연결해 사용해 주세요.'
          : '리뷰 단계로 전환하려면 아래 [리뷰로 이동]을 누르거나 데스크톱 앱에서 AI를 연결해 주세요.';
      if (curStep !== 1) setPendingStepConfirm({ targetStep: 1, label: '쓰기' });
      commitMessagesToThread(threadId, [
        ...latestThreadMsgs,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: offlineReply,
          meta: '웹 미리보기 안내',
        },
      ]);
    } finally {
      stopMascotWork();
    }
  };

  const handleResolveChatChoice = (messageId: string, optionId: ChatChoiceId, request: string) => {
    const owner = chatThreadsRef.current.find((thread) =>
      thread.messages.some((message) => message.id === messageId));
    const choiceMessage = owner?.messages.find((message) => message.id === messageId);
    if (!owner || !choiceMessage?.choicePrompt || choiceMessage.choicePrompt.resolvedOptionId) return;

    const nextMessages = owner.messages.map((message) =>
      message.id === messageId
        ? {
            ...message,
            choicePrompt: {
              ...choiceMessage.choicePrompt!,
              resolvedOptionId: optionId,
              resolvedRequest: request,
            },
          }
        : message);
    commitMessagesToThread(owner.id, nextMessages);

    const payload = pendingChoicePayloadsRef.current.get(messageId);
    pendingChoicePayloadsRef.current.delete(messageId);
    const attachmentLabels = payload?.attachmentLabels ?? choiceMessage.choicePrompt.attachmentLabels;
    void handleSendChat(
      request,
      attachmentLabels,
      payload?.imagesBase64 ?? [],
      payload?.attachedTexts ?? [],
      { choiceMessageId: messageId, choiceId: optionId },
    );
  };

  const cancelReviewGate = () => { reviewGateResolve.current?.(false); reviewGateResolve.current = null; setReviewGate(null); };
  const resolveReviewGate = (proceed: boolean) => { reviewGateResolve.current?.(proceed); reviewGateResolve.current = null; setReviewGate(null); };

  /**
   * `■ 중단`은 화면에 보이는 작업뿐 아니라 같은 문서·스레드에서 진행 중인 모든 요청,
   * 재시도, 마스코트 작업을 즉시 취소해 다음 입력을 바로 받을 수 있게 한다.
   */
  const cancelAllWork = () => {
    const threadId = activeThreadIdRef.current;
    const caseId = curCaseIdRef.current;
    const remaining: PendingMascotWork[] = [];
    pendingMascotWorkRef.current.forEach((work) => {
      const belongsToActive =
        ('threadId' in work && work.threadId === threadId) || work.caseId === caseId;
      if (belongsToActive) work.controller.abort();
      else remaining.push(work);
    });
    pendingMascotWorkRef.current = remaining;
    setPendingMascotWork(remaining);
    cancelReviewGate();
  };

  const generateA4WritingDraft = async (body: string, memo: string, signal: AbortSignal): Promise<WritingDraftResult> => {
    const currentSettings = latestSettingsRef.current.writingSettings ?? writingSettings;
    const workController = new AbortController();
    const onExternalAbort = () => workController.abort();
    signal.addEventListener('abort', onExternalAbort, { once: true });
    if (signal.aborted) workController.abort();
    const stopWork = startMascotWork({ caseId: curCaseIdRef.current, activity: 'draft', controller: workController });
    try {
      const res = await trackBackgroundWork(() =>
        generateWritingDraft(body, memo, currentSettings, curCase, workController.signal, (request) => callAiWithAdrJsonRetry({
          ...request,
          structuredMaskTerms: collectStructuredPhiTerms(curCase),
          reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'write'),
          injectStreamReviewBrief: true,
          onAttempt: (attempt) => updateMascotWorkBanner(workController, attempt),
        })),
      );
      if (workController.signal.aborted && !signal.aborted) {
        return { ok: false, message: '작업을 중단했습니다.' };
      }
      return res;
    } finally {
      signal.removeEventListener('abort', onExternalAbort);
      stopWork();
    }
  };

  return {
    editBusy,
    editStatusMsg,
    setEditStatusMsg,
    reviewBusy,
    reviewError,
    setReviewError,
    reviewGate,
    cancelReviewGate,
    cancelAllWork,
    resolveReviewGate,
    pendingMascotWork,
    startMascotWork,
    showReviewProgress,
    generateA4WritingDraft,
    runEditProofread,
    runReview,
    handleApplyProposalCard,
    handleUndoChatProposal,
    handleSendChat,
    handleResolveChatChoice,
  };
}
