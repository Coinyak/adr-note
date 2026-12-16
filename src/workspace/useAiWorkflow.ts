import { sendLlmChatSafe } from '../services/tauri/ai';
import { type PersistedSettings } from '../services/tauri/settings';
import type {
  AdrCase,
  ChatMessage,
  ChatScope,
  ChatThread,
  FailedLiteratureTarget,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
  WorkflowStep,
  WritingSettings,
} from '../types/adr';
import type { EvidenceFetchResult } from './useCaseEvidence';
import type { ChatThreadCommitMeta } from './useChatThreads';
import type {
  AdrJsonRetryOptions,
  AdrJsonRetryResult,
  PhiConfirmationRequest,
  PhiDecision,
  PreparedChatSession,
  SendChatRequestOptions,
} from './usePhiGate';
import { useChatProposalActions } from './ai/useChatProposalActions';
import { useChatSendWorkflow, type PendingStepConfirm } from './ai/useChatSendWorkflow';
import { useMascotWorkState, type PendingMascotWork } from './ai/useMascotWorkState';
import { useProofreadingWorkflow } from './ai/useProofreadingWorkflow';
import { useReviewWorkflow, type ReviewGate } from './ai/useReviewWorkflow';

export type { PendingMascotWork, PendingStepConfirm, ReviewGate };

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
  createCheckpoint?: (targetId: string, reason: 'ai_detail_apply' | 'ai_full_review' | 'ai_large_write' | 'manual', label: string) => string | undefined;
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
    current: Map<string, { attachmentLabels: string[]; imagesBase64: string[]; attachedTexts: string[]; emrCandidateText?: string; caseId?: string }>;
  };
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  sendChatRequest: (opts: SendChatRequestOptions) => Promise<Awaited<ReturnType<typeof sendLlmChatSafe>> | null>;
  prepareChatSession?: (
    opts: SendChatRequestOptions,
  ) => Promise<PreparedChatSession | null> | PreparedChatSession | null;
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
  createCheckpoint,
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
  sendChatRequest,
  prepareChatSession,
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
  const {
    pendingMascotWork,
    completedMascotLines,
    startMascotWork,
    updateMascotWorkBanner,
    showReviewProgress,
    cancelScopedWork,
  } = useMascotWorkState({ chatScope, llmConfig, providerStatuses, activeThreadIdRef });

  const {
    editBusy,
    editStatusMsg,
    setEditStatusMsg,
    runEditProofread,
  } = useProofreadingWorkflow({
    curCase,
    curCaseIdRef,
    activeThreadIdRef,
    getCaseById,
    updateCaseById,
    reportConfig,
    writingSettings,
    userRefs,
    pathBCases,
    customDict,
    llmConfig,
    providerStatuses,
    reportScopedRulesRef,
    callAiWithAdrJsonRetry,
    startMascotWork,
    updateMascotWorkBanner,
    showReviewProgress,
  });

  const {
    reviewBusy,
    reviewError,
    setReviewError,
    reviewGate,
    cancelReviewGate,
    resolveReviewGate,
    activeReviewScopeControlRef,
    reviewVerification,
    applyReviewCausalityFix,
    runReview,
  } = useReviewWorkflow({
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
  });

  const {
    handleApplyProposalCard,
    handleUndoChatProposal,
    handleProposalFollowup,
    lastAppliedChange,
  } = useChatProposalActions({
    curCase,
    curCaseIdRef,
    getCaseById,
    updateCaseById,
    createCheckpoint,
    chatThreadsRef,
    activeThreadIdRef,
    messages,
    commitMessagesToThread,
    showToast,
  });

  const {
    generateA4WritingDraft,
    handleSendChat,
    handleResolveChatChoice,
  } = useChatSendWorkflow({
    curCase,
    curCaseIdRef,
    getCaseById,
    updateCaseById,
    reportConfig,
    userRefs,
    pathBCases,
    llmConfig,
    providerStatuses,
    latestSettingsRef,
    writingSettings,
    chatThreadsRef,
    activeThreadIdRef,
    commitMessagesToThread,
    activateThread,
    pendingChoicePayloadsRef,
    reportScopedRulesRef,
    setReportScopedRules,
    callAiWithAdrJsonRetry,
    sendChatRequest,
    trackBackgroundWork,
    curStep,
    chatScope,
    setPendingStepConfirm,
    updateReportConfig,
    showToast,
    startMascotWork,
    updateMascotWorkBanner,
    showReviewProgress,
    cancelScopedWork,
    activeReviewScopeControlRef,
    runEditProofread,
    runReview,
    handleProposalFollowup,
    lastAppliedChange,
  });

  /**
   * `■ 중단`은 화면에 보이는 작업뿐 아니라 같은 문서·스레드에서 진행 중인 모든 요청,
   * 재시도, 마스코트 작업을 즉시 취소해 다음 입력을 바로 받을 수 있게 한다.
   */
  const cancelAllWork = () => {
    cancelScopedWork(activeThreadIdRef.current, curCaseIdRef.current);
    cancelReviewGate();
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
    reviewVerification,
    applyReviewCausalityFix,
    pendingMascotWork,
    completedMascotLines,
    startMascotWork,
    showReviewProgress,
    generateA4WritingDraft,
    runEditProofread,
    runReview,
    handleApplyProposalCard,
    handleUndoChatProposal,
    lastAppliedChange,
    handleSendChat,
    handleResolveChatChoice,
  };
}
