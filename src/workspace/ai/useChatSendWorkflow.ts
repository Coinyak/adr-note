import { useEffect, useRef, useState } from 'react';
import { auditCitationsSafe, fetchLiteratureSafe } from '../../services/tauri/literature';
import type { LlmAttemptInfo, sendLlmChatSafe } from '../../services/tauri/ai';
import type { PersistedSettings } from '../../services/tauri/settings';
import type {
  AdrCase,
  ChatChoiceId,
  ChatMessage,
  ChatScope,
  ChatSendOptions,
  ChatThread,
  LlmConfig,
  PathBCase,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
  WorkflowStep,
  WritingSettings,
} from '../../types/adr';
import type { WritingDraftResult } from '../../utils/a4Writing';
import {
  buildAmbiguousChatChoice,
  buildEmptyA4ProofreadChoice,
  extractChatEmrCandidate,
  isMeddraLookupRequest,
  isMeddraTopic,
  looksLikeLongClinicalPaste,
  parseChatRuleCommand,
  parseInProgressScopeNarrow,
  passiveLocalLookupKinds,
  resolveLocalChatAction,
  resolveMeddraFollowUp,
} from '../../domain/chatActions';
import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import {
  buildCasualSystemPrompt,
  buildQuestionSystemPrompt,
  buildReportSystemPrompt,
  classifyChatIntent,
  reasoningEffortNote,
} from '../../utils/chatPrompt';
import {
  formatChatContextBlock,
  withChatContext,
} from './chatContext';
import { prepareMedicalSources, verifyAnswerCitations, type MedicalSource } from '../../utils/medicalSources';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort, type AiStage } from '../../utils/stageEffort';
import type { MascotActivity } from '../../components/Mascot';
import {
  applyChatReportWithConflictGuard,
  formatChatWriteOutcome,
  reconcileCommittedChatWrite,
} from '../chatReport';
import {
  buildMeddraAiExpansionPrompt,
  buildMeddraPromptContext,
  formatMeddraVerificationNote,
  parseMeddraAiExpansion,
  resolveLocalMeddraChat,
  verifyMeddraCodesInReply,
} from '../meddraLookup';
import type { ChatThreadCommitMeta } from '../useChatThreads';
import type { AdrJsonRetryOptions, AdrJsonRetryResult, SendChatRequestOptions } from '../usePhiGate';
import { generateWritingDraft } from '../writingDraft';
import { prepareChatRequestContext } from './chatRequestContext';
import { buildChatWindow, formatRecentHistory } from './chatHistoryWindow';
import { hasRecentMeddraMessages, meddraTopicForRequest, refersToPreviousMeddraLookup } from '../../domain/meddraChatBoundary';
import { shouldRetryEmptyDetail } from './chatResult';
import { reasoningEffortHint } from './effortHint';
import type { MascotWork } from './useMascotWorkState';
import type { EditProofreadResult } from './useProofreadingWorkflow';
import type { ReviewRunResult, ReviewScopeControl } from './useReviewWorkflow';
import { formatModelNotFoundHint, isModelNotFoundError } from '../../utils/llmModels';
import { isLatestScopedRequest } from './workCancellation';

export interface PendingStepConfirm {
  targetStep: WorkflowStep;
  label: string;
}

interface UseChatSendWorkflowOptions {
  curCase: AdrCase;
  curCaseIdRef: { current: string };
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
  ) => void;
  reportConfig: ReportConfig;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  latestSettingsRef: { current: PersistedSettings };
  writingSettings: WritingSettings;
  chatThreadsRef: { current: ChatThread[] };
  activeThreadIdRef: { current: string };
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[], meta?: ChatThreadCommitMeta) => void;
  activateThread: (id: string, nextMessages: ChatMessage[]) => void;
  pendingChoicePayloadsRef: {
    current: Map<string, { attachmentLabels: string[]; imagesBase64: string[]; attachedTexts: string[]; emrCandidateText?: string }>;
  };
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  sendChatRequest: (opts: SendChatRequestOptions) => Promise<Awaited<ReturnType<typeof sendLlmChatSafe>> | null>;
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  curStep: WorkflowStep;
  chatScope: ChatScope;
  setPendingStepConfirm: (value: PendingStepConfirm | null) => void;
  updateReportConfig: (next: ReportConfig) => void;
  showToast: (message: string) => void;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress: (controller: AbortController, message: string) => void;
  cancelScopedWork: (threadId: string, caseId: string) => boolean;
  activeReviewScopeControlRef: { current: ReviewScopeControl | null };
  runEditProofread: (
    userPrompt?: string,
    parentSignal?: AbortSignal,
    opts?: { expectedThreadId?: string; controller?: AbortController; snapshotOverride?: AdrCase; history?: string },
  ) => Promise<EditProofreadResult>;
  runReview: (opts?: {
    userPrompt?: string;
    skipAi?: boolean;
    controller?: AbortController;
    expectedThreadId?: string;
    history?: string;
  }) => Promise<ReviewRunResult>;
  handleProposalFollowup: (
    targetCase: AdrCase,
    threadId: string,
    afterUser: ChatMessage[],
    text: string,
  ) => boolean;
  lastAppliedChange?: import('../../types/adr').ChatAppliedChangeContext | null;
}

/**
 * Orchestrates chat submission routing (history fork, scope narrowing, MedDRA lookup,
 * local rules, ask vs clinical AI requests with empty-detail 1x retry, and stale-case/
 * thread guards) plus A4 section-3 draft generation.
 */
export function useChatSendWorkflow({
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
}: UseChatSendWorkflowOptions) {
  const chatWriteSeqRef = useRef(0);
  interface PendingChatWriteNotice {
    id: string;
    targetCaseId: string;
    baseline: Pick<AdrCase, 'title' | 'detail'>;
    parsed: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;
    fallbackApplied: string[];
    fallbackConflicted: string[];
    cleanReply: string;
    live: Extract<Awaited<ReturnType<typeof sendLlmChatSafe>>, { ok: true }>;
    medicalSources?: MedicalSource[];
    threadId: string;
    writeRequestId: number;
    controller: AbortController;
    fallbackMessages: ChatMessage[];
    contextSnapshot?: string;
  }
  const [pendingWriteNotices, setPendingWriteNotices] = useState<PendingChatWriteNotice[]>([]);
  const processedWriteNoticeIdsRef = useRef(new Set<string>());
  const latestWriteDepsRef = useRef({
    getCaseById,
    showToast,
    commitMessagesToThread,
    curCaseIdRef,
    activeThreadIdRef,
    chatThreadsRef,
  });
  latestWriteDepsRef.current = {
    getCaseById,
    showToast,
    commitMessagesToThread,
    curCaseIdRef,
    activeThreadIdRef,
    chatThreadsRef,
  };

  useEffect(() => {
    if (pendingWriteNotices.length === 0) return;
    const batch = pendingWriteNotices.filter((item) => !processedWriteNoticeIdsRef.current.has(item.id));
    for (const item of batch) processedWriteNoticeIdsRef.current.add(item.id);
    const batchIds = new Set(pendingWriteNotices.map((item) => item.id));
    if (processedWriteNoticeIdsRef.current.size > 100) {
      for (const id of processedWriteNoticeIdsRef.current) {
        if (!batchIds.has(id)) processedWriteNoticeIdsRef.current.delete(id);
      }
    }
    setPendingWriteNotices((prev) => prev.filter((item) => !batchIds.has(item.id)));

    const deps = latestWriteDepsRef.current;
    for (const pending of batch) {
      if (
        !isLatestScopedRequest({
          signal: pending.controller.signal,
          caseId: pending.targetCaseId,
          curCaseIdRef: deps.curCaseIdRef,
          requestId: pending.writeRequestId,
          latestRequestSeqRef: chatWriteSeqRef,
          threadId: pending.threadId,
          activeThreadIdRef: deps.activeThreadIdRef,
        })
      ) {
        continue;
      }
      const committedCase = deps.getCaseById(pending.targetCaseId);
      const { appliedFields, conflictedFields } = reconcileCommittedChatWrite({
        committed: committedCase,
        baseline: pending.baseline,
        parsed: pending.parsed,
        fallbackApplied: pending.fallbackApplied,
        fallbackConflicted: pending.fallbackConflicted,
      });
      const outcome = formatChatWriteOutcome({
        appliedFields,
        conflictedFields,
        cleanReply: pending.cleanReply,
        providerUsed: pending.live.data.providerUsed,
        modelUsed: pending.live.data.modelUsed,
        phiMasked: pending.live.data.phiMasked,
      });
      if (outcome.toast) deps.showToast(outcome.toast);
      const replyMessage: ChatMessage = {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: outcome.text,
        ...(pending.medicalSources ? { medicalSources: pending.medicalSources } : {}),
        ...(pending.contextSnapshot ? { contextSnapshot: pending.contextSnapshot } : {}),
        meta: outcome.meta,
      };
      const latestThreadMsgs =
        deps.chatThreadsRef.current.find((thread) => thread.id === pending.threadId)?.messages ??
        pending.fallbackMessages;
      deps.commitMessagesToThread(
        pending.threadId,
        [...latestThreadMsgs, replyMessage],
        { appendedMessages: [replyMessage] },
      );
    }
  }, [pendingWriteNotices]);

  const appendReplyToThread = (
    targetThreadId: string,
    fallbackBase: ChatMessage[],
    replyMessage: ChatMessage,
  ) => {
    const latest = chatThreadsRef.current.find((t) => t.id === targetThreadId)?.messages ?? fallbackBase;
    commitMessagesToThread(targetThreadId, [...latest, replyMessage], {
      appendedMessages: [replyMessage],
    });
  };

  const sendClinicalChatWithRetry = async ({
    systemPrompt,
    fullUserPrompt,
    text,
    effectiveScope,
    forceLongPasteWrite,
    targetCaseId,
    targetCaseSnap,
    chatPatientNames,
    structuredMaskTerms,
    imagesBase64,
    threadId,
    writeRequestId,
    controller,
    fallbackMessages,
    messages,
  }: {
    systemPrompt: string;
    fullUserPrompt: string;
    text: string;
    effectiveScope: ChatScope;
    forceLongPasteWrite: boolean;
    targetCaseId: string;
    targetCaseSnap: AdrCase;
    chatPatientNames: string[];
    structuredMaskTerms: ReturnType<typeof collectStructuredPhiTerms>;
    imagesBase64: string[];
    threadId: string;
    messages: import('../../types/adr').LlmChatTurn[];
    writeRequestId: number;
    controller: AbortController;
    fallbackMessages: ChatMessage[];
  }): Promise<{
    handled: boolean;
    live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
    workingCase?: AdrCase;
    parsed?: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;
    cleanReply: string;
    appliedFields: string[];
    conflictedFields: string[];
  }> => {
    const isCurrentWrite = () =>
      isLatestScopedRequest({
        signal: controller.signal,
        caseId: targetCaseId,
        curCaseIdRef,
        requestId: writeRequestId,
        latestRequestSeqRef: chatWriteSeqRef,
        threadId,
        activeThreadIdRef,
      });

    const invokeJson = (prompt: string, actionLabel: string) =>
      callAiWithAdrJsonRetry({
        actionLabel,
        systemPrompt,
        userPrompt: prompt,
        messages,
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

    let { live, parsed } = await invokeJson(fullUserPrompt, '채팅 요청');

    if (!isCurrentWrite()) {
      return { handled: true, live, cleanReply: '', appliedFields: [], conflictedFields: [] };
    }
    if (!live.ok) {
      return { handled: false, live, cleanReply: '', appliedFields: [], conflictedFields: [] };
    }

    if (!parsed || !parsed.ok) {
      appendReplyToThread(threadId, fallbackMessages, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: 'AI가 문서에 반영할 변경을 만들지 못했습니다(형식 오류). 아래 내용을 확인하거나 다시 시도해 주세요.',
        meta: `${live.data.providerUsed} · 형식 오류`,
      });
      showToast('AI 응답 형식 오류로 문서에 반영되지 않았습니다.');
      return { handled: true, live, cleanReply: '', appliedFields: [], conflictedFields: [] };
    }

    let cleanReply = parsed.cleanReply;
    let latestCaseBeforeApply = getCaseById(targetCaseId) || targetCaseSnap;
    let report = applyChatReportWithConflictGuard(latestCaseBeforeApply, targetCaseSnap, parsed);

    // 쓰기에서 본문(detail) 없이 채팅 답변만 돌아오면 문서는 빈 채로 "완료"처럼 보인다.
    // 한 번만 자동 재요청하고, 그래도 비면 명시적으로 미반영을 알린다.
    if (
      !report.conflictedFields.includes('상세내용') &&
      shouldRetryEmptyDetail({
        scope: effectiveScope,
        forceLongPasteWrite,
        prompt: fullUserPrompt,
        text,
        detail: report.working.detail,
      }) &&
      !controller.signal.aborted
    ) {
      const retryPrompt = `${fullUserPrompt}\n\n[본문 반영 재요청]\n직전 응답에 보고서 상세내용(detail)이 없어 문서에 반영되지 않았습니다. 원문의 제목과 상세내용을 \`\`\`adr-update JSON 블록의 "title"과 "detail" 필드에 반드시 포함해 다시 작성하세요.`;
      const retry = await invokeJson(retryPrompt, '본문 반영 재요청');
      if (!isCurrentWrite()) {
        return { handled: true, live, cleanReply: '', appliedFields: [], conflictedFields: [] };
      }
      if (!retry.live.ok && !retry.live.offlinePreview && retry.live.phiCancelled) {
        showToast('외부 AI 전송을 취소했습니다.');
        return { handled: true, live: retry.live, cleanReply: '', appliedFields: [], conflictedFields: [] };
      }
      if (retry.live.ok && retry.parsed?.ok && retry.parsed.data.detail?.trim()) {
        live = retry.live;
        parsed = retry.parsed;
        cleanReply = retry.parsed.cleanReply;
        latestCaseBeforeApply = getCaseById(targetCaseId) || targetCaseSnap;
        report = applyChatReportWithConflictGuard(latestCaseBeforeApply, targetCaseSnap, parsed);
      }
    }

    const workingCase = report.working;
    if (
      !report.conflictedFields.includes('상세내용') &&
      shouldRetryEmptyDetail({
        scope: effectiveScope,
        forceLongPasteWrite,
        prompt: fullUserPrompt,
        text,
        detail: workingCase.detail,
      })
    ) {
      appendReplyToThread(threadId, fallbackMessages, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: 'AI가 채팅 답변만 만들고 보고서 본문(상세내용)에는 반영하지 않았습니다. 같은 요청을 다시 보내거나 본문을 직접 붙여넣어 주세요. 문제가 계속되면 [모델 관리…]에서 AI 연결을 확인하세요.',
        meta: `${live.data.providerUsed} · 본문 미반영`,
      });
      showToast('AI 응답에 보고서 본문이 없어 문서에 반영되지 않았습니다.');
      return { handled: true, live, cleanReply, appliedFields: [], conflictedFields: [] };
    }

    return {
      handled: false,
      live,
      ...(report.appliedFields.length > 0 ? { workingCase } : {}),
      parsed,
      cleanReply,
      appliedFields: [...report.appliedFields],
      conflictedFields: [...report.conflictedFields],
    };
  };

  const handleSendChat = async (
    text: string,
    attachments: string[],
    imagesBase64: string[] = [],
    attachedTexts: string[] = [],
    options?: ChatSendOptions,
  ) => {
    const targetCaseId = curCase.id;
    const targetCaseSnap = curCase;
    let threadId = activeThreadIdRef.current;
    const selectedThread = chatThreadsRef.current.find((thread) => thread.id === threadId);
    const { historyPlan, intent: requestIntent, structuredContext } = prepareChatRequestContext({
      text,
      options,
      chatScope,
      curCase,
      activeThreadId: threadId,
      selectedThread,
      fallbackAppliedChange: lastAppliedChange,
    });
    const {
      effectiveScope,
      isAskScope,
      medicalTerms,
      medicalQuestion,
      refersToCase,
      forceLongPasteWrite,
      readOnlyRequest,
      contextPlan,
    } = requestIntent;

    if (options?.editedMessageId) {
      if (historyPlan.kind === 'invalid-edit') {
        showToast('편집할 원래 메시지를 찾지 못했습니다.');
        return;
      }
      if (cancelScopedWork(selectedThread?.id ?? '', targetCaseId)) {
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

    const chatWindow = buildChatWindow(currentMessages);
    const recentHistory = formatRecentHistory(currentMessages);
    const userMsg: ChatMessage = {
      id: `m_${crypto.randomUUID()}`,
      sender: 'user',
      text,
      meta: '나 · 방금',
      ...(attachments.length > 0 ? { attachmentLabels: [...attachments] } : {}),
    };
    const afterUser = [...currentMessages, userMsg];
    commitMessagesToThread(threadId, afterUser, { ...commitMeta, appendedMessages: [userMsg] });
    // 복합 규칙 명령이면 규칙을 저장한 뒤 남은 본문·질문 요청으로 이어서 실행한다.
    let requestText = text;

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
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: '진행 중인 리뷰에서 남은 문헌 조회를 제외하고 AI·규칙 검토를 계속합니다.',
        meta: '범위 조정',
      });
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
        const choiceMessage: ChatMessage = {
          id: choiceMessageId,
          sender: 'ai',
          text: choicePrompt.question,
          meta: '선택 필요',
          choicePrompt,
        };
        commitMessagesToThread(
          threadId,
          [...afterUser, choiceMessage],
          { ...commitMeta, appendedMessages: [choiceMessage] },
        );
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
            sameCase:
              Boolean(selectedThread?.caseId && selectedThread.caseId === targetCaseId) &&
              historyPlan.kind === 'existing',
            edited: Boolean(options?.editedMessageId),
          })
        : null;
    if (meddraFollowUp?.kind === 'explain') {
      appendReplyToThread(threadId, afterUser, {
        id: `meddra_explain_${crypto.randomUUID()}`,
        sender: 'ai',
        text: meddraFollowUp.reply,
        meta: meddraFollowUp.meta,
        // 설명 메시지도 원래 실행 결과를 함께 보관해야 다음 질문이 성공 기록으로 오해하지 않는다.
        ...(meddraFollowUp.record ? { meddraLookup: meddraFollowUp.record } : {}),
      });
      return;
    }

    // 복합 규칙 명령은 같은 호출 안에서 저장한 규칙을 남은 요청에도 즉시 적용한다.
    // React 상태 갱신을 기다리면 아래 프롬프트·로컬 조회가 이전 규칙을 보게 된다.
    let activeReportConfig = reportConfig;
    let activeCaseReportRules = reportScopedRulesRef.current[targetCaseSnap.id] ?? [];
    // Questions about app-owned data are answered before rule-save or AI
    // routing. They must not change settings or send the report to a model.
    const localAction =
      !options?.clarificationJudgment && attachments.length === 0 && imagesBase64.length === 0
        ? resolveLocalChatAction(text, activeReportConfig.customRules, targetCaseSnap, activeCaseReportRules)
        : null;
    if (localAction) {
      appendReplyToThread(threadId, afterUser, {
        id: `read_${crypto.randomUUID()}`,
        sender: 'ai',
        text: localAction.reply,
        meta: localAction.meta,
        ...(localAction.fieldJumps?.length ? { fieldJumps: localAction.fieldJumps } : {}),
      });
      return;
    }

    if (
      attachments.length === 0 &&
      imagesBase64.length === 0 &&
      (isMeddraLookupRequest(text) || meddraFollowUp?.kind === 'lookup')
    ) {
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
            const sent = await sendChatRequest({
              actionLabel: 'MedDRA 용어 해석',
              systemPrompt,
              userPrompt,
              patientNames: meddraPatientNames,
              imagesBase64: [],
              structuredMaskTerms,
              signal: attemptSignal,
              reasoningEffort: 'low',
              injectStreamReviewBrief: false,
              onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
              onProgress: (message) => showReviewProgress(controller, message),
            });
            if (!sent) {
              phiCancelled = true;
              return null;
            }
            if (!sent.ok) {
              if (!sent.offlinePreview && sent.phiCancelled) phiCancelled = true;
              return null;
            }
            return parseMeddraAiExpansion(sent.data.reply);
          },
        });
        if (controller.signal.aborted) {
          showToast('작업을 중단했습니다.');
          return;
        }
        if (phiCancelled) {
          showToast('외부 AI 전송을 취소했습니다.');
        }
        appendReplyToThread(threadId, afterUser, {
          id: `meddra_${crypto.randomUUID()}`,
          sender: 'ai',
          text: meddraAction.reply,
          meta: meddraAction.meta,
          ...(meddraAction.meddra ? { meddraLookup: meddraAction.meddra } : {}),
        });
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
        ? parseChatRuleCommand(text, activeCaseReportRules[activeCaseReportRules.length - 1])
        : null;
    if (ruleCommand?.scope === 'report') {
      const nextCaseRules = activeCaseReportRules.includes(ruleCommand.text)
        ? activeCaseReportRules
        : [...activeCaseReportRules, ruleCommand.text];
      activeCaseReportRules = nextCaseRules;
      reportScopedRulesRef.current = {
        ...reportScopedRulesRef.current,
        [targetCaseSnap.id]: nextCaseRules,
      };
      setReportScopedRules(targetCaseSnap.id, nextCaseRules);
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: `이 보고서에 한해 다음 작성부터 적용할게요. 공통 작성 규칙은 그대로 두었어요.\n> ${ruleCommand.text}`,
        meta: '이번 보고서 규칙',
      });
      showToast('이 보고서에만 임시 규칙을 적용했습니다.');
      if (!ruleCommand.remainingRequest) return;
      requestText = ruleCommand.remainingRequest;
    }
    if (ruleCommand?.scope === 'global') {
      const existingRule = activeReportConfig.customRules.find((r) => r.text.trim() === ruleCommand.text);
      const nextCustomRules = existingRule
        ? activeReportConfig.customRules.map((r) => (r.id === existingRule.id ? { ...r, enabled: true } : r))
        : [{ id: `cr_${Date.now()}`, text: ruleCommand.text, enabled: true }, ...activeReportConfig.customRules];
      const nextCfg: ReportConfig = {
        ...activeReportConfig,
        customRules: nextCustomRules,
      };
      activeReportConfig = nextCfg;
      updateReportConfig(nextCfg);
      if (ruleCommand.reportText) {
        const nextReportRules = activeCaseReportRules.includes(ruleCommand.reportText)
          ? activeCaseReportRules
          : [...activeCaseReportRules, ruleCommand.reportText];
        activeCaseReportRules = nextReportRules;
        reportScopedRulesRef.current = {
          ...reportScopedRulesRef.current,
          [targetCaseSnap.id]: nextReportRules,
        };
        setReportScopedRules(targetCaseSnap.id, nextReportRules);
      }
      const compoundNote = ruleCommand.reportText
        ? `\n> 이번 보고서에만: ${ruleCommand.reportText}`
        : '';
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: `작성 규칙에 추가했습니다. 저장된 규칙은 총 ${nextCfg.customRules.filter((r) => r.enabled).length}건이고, 아래 [규칙] 버튼으로 확인·수정할 수 있습니다.\n> ${ruleCommand.text}${compoundNote}`,
        meta: '규칙',
      });
      showToast(
        ruleCommand.reportText
          ? '공통 작성 규칙과 이번 보고서 임시 규칙을 함께 저장했습니다.'
          : '작성 규칙에 추가했습니다.',
      );
      if (!ruleCommand.remainingRequest) return;
      requestText = ruleCommand.remainingRequest;
    }

    const attachedBlock = attachedTexts.length ? `\n\n${attachedTexts.join('\n\n')}` : '';
    const hasConversationHistory = currentMessages.length > 0;
    const askNeedsReportContext =
      isAskScope &&
      (refersToCase ||
        looksLikeLongClinicalPaste(requestText) ||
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
            : classifyChatIntent(requestText, attachments, { hasHistory: hasConversationHistory }))
        : medicalQuestion
          ? 'question'
          : readOnlyRequest
            ? 'report'
            : classifyChatIntent(requestText, attachments, { hasHistory: hasConversationHistory });
    // 인용문·현재 보고서를 가리키는 질문은 의학 용어 포함 여부와 무관하게 문서 맥락을 유지한다.
    const caseContextQuestion = intent === 'question' && refersToCase;
    const activity: MascotActivity =
      intent !== 'report' || readOnlyRequest
        ? 'answer'
        : effectiveScope === 'write'
          ? 'draft'
          : effectiveScope === 'edit'
            ? 'edit'
            : 'review';
    const mascotStage: AiStage =
      intent === 'report' && !readOnlyRequest && effectiveScope !== 'ask' ? effectiveScope : 'write';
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
      const candidateBlock =
        options?.emrCandidateText?.trim() && options.choiceId !== 'adopt_emr_edit'
          ? `\n\n${options.emrCandidateText.trim()}`
          : '';
      const fullUserPrompt = `${requestText}${attachedBlock}${candidateBlock}`;
      // The same structured selection/change context that accompanies report
      // requests must reach proofreading and review branches too; they return
      // before the common prompt assembly below. 일반 약리 질문에는 현재 문서
      // 제목·선택 영역 같은 보고서 맥락을 주입하지 않는다.
      // 순수 일반 약리 질문에는 현재 문서 제목·선택 영역을 주입하지 않는다.
      // 선택 범위·직전 수정을 가리키는 후속 지시와 보고서 작업은 기존대로 포함한다.
      const generalPharmacologyQuestion =
        intent === 'question' && medicalTerms.medical && !refersToCase;
      const includeStructuredContext =
        !generalPharmacologyQuestion ||
        readOnlyRequest ||
        caseContextQuestion ||
        contextPlan.usesSelection ||
        contextPlan.usesAppliedChange;
      const contextPrompt = includeStructuredContext
        ? formatChatContextBlock(structuredContext, contextPlan)
        : '';
      const contextualUserPrompt = includeStructuredContext
        ? withChatContext(fullUserPrompt, structuredContext, contextPlan)
        : fullUserPrompt;
      // 별도 칩 없이도 빈칸·날짜 조회가 필요한 임상 질문에는 로컬 조회 결과를
      // 문맥으로 자동 첨부(passive RAG)해 LLM이 근거와 함께 답하게 한다.
      const passiveRagBlocks: string[] = [];
      const passiveKinds = passiveLocalLookupKinds(requestText);
      if (passiveKinds.blanks) {
        const action = resolveLocalChatAction(
          '이 보고서에서 빈칸만 알려줘.',
          activeReportConfig.customRules,
          targetCaseSnap,
          activeCaseReportRules,
        );
        if (action) passiveRagBlocks.push(`[로컬 조회 · 빈칸 확인]
${action.reply}`);
      }
      if (passiveKinds.dates) {
        const action = resolveLocalChatAction(
          '날짜가 맞는지도 봐줘.',
          activeReportConfig.customRules,
          targetCaseSnap,
          activeCaseReportRules,
        );
        if (action) passiveRagBlocks.push(`[로컬 조회 · 날짜 확인]
${action.reply}`);
      }
      if (controller.signal.aborted) return;
      const withMeddraVerification = async (replyText: string): Promise<string> => {
        if (!replyText.trim()) return replyText;
        const checks = await verifyMeddraCodesInReply(replyText, controller.signal).catch(() => []);
        const note = formatMeddraVerificationNote(checks);
        return note ? `${replyText}\n\n${note}` : replyText;
      };

      if (intent === 'report' && effectiveScope === 'edit' && !readOnlyRequest) {
        let editSnapshotOverride: AdrCase | undefined;
        const emptyTarget = !targetCaseSnap.detail.trim() && !targetCaseSnap.rawEmr.trim();
        if (emptyTarget && !options?.choiceMessageId) {
          const emptyChoice = buildEmptyA4ProofreadChoice(requestText, attachedTexts, attachments);
          const candidateText = extractChatEmrCandidate(requestText, attachedTexts);
          if (emptyChoice && candidateText) {
            const choiceMessageId = `choice_${crypto.randomUUID()}`;
            pendingChoicePayloadsRef.current.set(choiceMessageId, {
              attachmentLabels: [...attachments],
              imagesBase64: [...imagesBase64],
              attachedTexts: [...attachedTexts],
              emrCandidateText: candidateText,
            });
            const choiceMessage: ChatMessage = {
              id: choiceMessageId,
              sender: 'ai',
              text: emptyChoice.question,
              meta: '선택 필요',
              choicePrompt: emptyChoice,
            };
            commitMessagesToThread(
              threadId,
              [...afterUser, choiceMessage],
              { ...commitMeta, appendedMessages: [choiceMessage] },
            );
            return;
          }
        }
        if (options?.choiceId === 'adopt_emr_edit' && options.emrCandidateText?.trim()) {
          const adoptedText = options.emrCandidateText.trim();
          // 선택 카드를 띄운 뒤 사용자가 A4를 먼저 편집했을 수 있다. 그 경우 채팅 내용으로
          // 덮어쓰지 않고, 원래 채팅 내용은 대화에 남긴 채 현재 A4를 기준으로 계속한다.
          const liveBeforeAdopt = getCaseById(targetCaseId) || targetCaseSnap;
          if (liveBeforeAdopt.detail.trim() || liveBeforeAdopt.rawEmr.trim()) {
            appendReplyToThread(threadId, afterUser, {
              id: `a_${crypto.randomUUID()}`,
              sender: 'ai',
              text: 'A4에 이미 작성된 내용이 있어 채팅에 붙여넣은 내용으로 덮어쓰지 않았습니다. 기존 본문을 그대로 두었으니, 채팅 내용을 반영하려면 A4 본문을 비우거나 직접 붙여넣어 주세요.',
              meta: '동시 편집 보호',
            });
            showToast('A4에 이미 내용이 있어 채팅 내용을 덮어쓰지 않았습니다.');
            return;
          }
          editSnapshotOverride = {
            ...targetCaseSnap,
            isBlank: false,
            detail: adoptedText,
            originalDetail: targetCaseSnap.originalDetail ?? adoptedText,
            rawEmr: targetCaseSnap.rawEmr.trim() ? targetCaseSnap.rawEmr : adoptedText,
          };
          updateCaseById(
            targetCaseId,
            (prev) =>
              prev.detail.trim() || prev.rawEmr.trim()
                ? prev
                : {
                    ...prev,
                    isBlank: false,
                    detail: adoptedText,
                    originalDetail: prev.originalDetail ?? adoptedText,
                    rawEmr: prev.rawEmr.trim() ? prev.rawEmr : adoptedText,
                  },
            true,
          );
        }
        const res = await runEditProofread(contextualUserPrompt, controller.signal, {
          expectedThreadId: threadId,
          controller,
          snapshotOverride: editSnapshotOverride,
          history: recentHistory,
        });
        if (
          res.superseded ||
          !isLatestScopedRequest({
            signal: controller.signal,
            caseId: targetCaseId,
            curCaseIdRef,
            threadId,
            activeThreadIdRef,
          })
        ) {
          return;
        }
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: await withMeddraVerification(res.cleanReply),
          meta: res.meta,
          ...(res.proposalCards?.length ? { proposalCards: res.proposalCards } : {}),
        });
        if (res.ok && curStep !== 2) setPendingStepConfirm({ targetStep: 2, label: '첨삭' });
        return;
      }

      if (intent === 'report' && effectiveScope === 'review' && !readOnlyRequest) {
        const res = await runReview({
          userPrompt: contextualUserPrompt,
          controller,
          expectedThreadId: threadId,
          history: recentHistory,
        });
        if (
          res.superseded ||
          !isLatestScopedRequest({
            signal: controller.signal,
            caseId: targetCaseId,
            curCaseIdRef,
            threadId,
            activeThreadIdRef,
          })
        ) {
          return;
        }
        const replyText = res.offlinePreview
          ? '웹 미리보기 모드에서는 규칙 엔진으로 인과성을 판정했습니다. AI 검토의견은 데스크톱 앱에서 연결 후 생성됩니다.'
          : res.formatError
            ? 'AI가 보고서 형식(JSON)으로 응답하지 않아 규칙 엔진으로만 판정했습니다. 다시 시도를 눌러 재실행할 수 있습니다.'
            : res.error
              ? `AI 리뷰에 실패해(${res.error}) 규칙 엔진 평가와 문헌 조회만 반영했습니다.${/\b429\b/.test(res.error) ? ' 제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요.' : ' 원인을 확인한 후 [다시 리뷰]로 재시도해 주세요.'}`
              : res.summary;
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: await withMeddraVerification(replyText),
          meta: res.meta,
          ...(res.failedTargets?.length
            ? { literatureRetry: { caseId: targetCaseId, failedTargets: res.failedTargets } }
            : {}),
        });
        if (curStep !== 3) setPendingStepConfirm({ targetStep: 3, label: '리뷰' });
        return;
      }

      const historyBlock = chatWindow.summary;
      const clinicalRequest = intent === 'report' && !readOnlyRequest;
      const ruleApplicationPolicy: import('../../types/adr').PolicyMode =
        latestSettingsRef.current.policy === 'strict' ? 'strict' : 'clinical';
      const activeRules = activeReportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
      const activeReportRules = activeCaseReportRules.map((r) => `- ${r}`).join('\n');

      const basePrompt =
        intent === 'casual'
          ? buildCasualSystemPrompt(historyBlock)
          : intent === 'question' && !caseContextQuestion
            ? buildQuestionSystemPrompt(
                historyBlock,
                activeRules,
                activeReportRules,
                activeReportConfig,
                ruleApplicationPolicy,
              )
            : buildReportSystemPrompt({
                history: historyBlock,
                scope: effectiveScope === 'ask' ? 'write' : effectiveScope,
                reportConfig: activeReportConfig,
                userRefs,
                pathBCases,
                curCase: targetCaseSnap,
                readOnly: readOnlyRequest || caseContextQuestion,
                reportRules: activeCaseReportRules,
                policy: ruleApplicationPolicy,
              });
      const hasRecentMeddra = hasRecentMeddraMessages(currentMessages);
      const refersToEarlierLookup = refersToPreviousMeddraLookup(requestText) &&
        currentMessages.some((message) => Boolean(message.meddraLookup) || /로컬 MedDRA/.test(message.meta || ''));
      // A generic word such as "차이" is not a MedDRA reference. Only a
      // MedDRA-specific cue in the current message may inherit the recent
      // lookup context; literature questions keep their own source path.
      const meddraTopic = refersToEarlierLookup || meddraTopicForRequest(requestText, {
        directTopic: isMeddraTopic(requestText),
        recentMeddra: hasRecentMeddra,
      });
      // MedDRA 주제라도 문헌·허가사항 질문이면 공식 근거 조회를 함께 진행한다.
      const sourceRequest = (intent === 'question' || readOnlyRequest) && medicalTerms.medical;
      const sourceResult = sourceRequest
        ? await prepareMedicalSources(medicalTerms, fetchLiteratureSafe, controller.signal)
        : null;
      if (controller.signal.aborted) return;
      if (clinicalRequest && !isLatestScopedRequest({ signal: controller.signal, caseId: targetCaseId, curCaseIdRef })) return;

      const meddraContext = meddraTopic
        ? await buildMeddraPromptContext(requestText, targetCaseSnap, controller.signal, {
            recentMessages: refersToEarlierLookup ? currentMessages : currentMessages.slice(-8),
          })
        : '';
      if (controller.signal.aborted) return;
      if (clinicalRequest && !isLatestScopedRequest({ signal: controller.signal, caseId: targetCaseId, curCaseIdRef })) return;

      const effortNote = reasoningEffortHint(llmConfig, providerStatuses, imagesBase64.length > 0);
      const systemPrompt = [
        basePrompt,
        contextPrompt,
        sourceResult?.prompt,
        meddraContext,
        ...passiveRagBlocks,
        effortNote,
      ].filter(Boolean).join('\n\n');
      const ruleContextSnapshot = [
        contextPrompt,
        basePrompt.match(/\[사용자 규칙 적용 계층[\s\S]*?(?=\n\n|$)/)?.[0] || '',
      ].filter(Boolean).join('\n\n');

      const chatPatientNames = collectPatientNames(targetCaseSnap, fullUserPrompt);
      const structuredMaskTerms = collectStructuredPhiTerms(targetCaseSnap);
      let live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
      let cleanReply = '';
      const appliedFields: string[] = [];
      const conflictedFields: string[] = [];
      let parsedForCommit: Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }> | undefined;
      let writeRequestId: number | undefined;

      if (clinicalRequest) {
        writeRequestId = ++chatWriteSeqRef.current;
        const writeRes = await sendClinicalChatWithRetry({
          systemPrompt,
          fullUserPrompt,
          text: requestText,
          effectiveScope,
          forceLongPasteWrite,
          targetCaseId,
          targetCaseSnap,
          chatPatientNames,
          structuredMaskTerms,
          imagesBase64,
          threadId,
          writeRequestId,
          controller,
          fallbackMessages: afterUser,
          messages: chatWindow.messages,
        });
        if (controller.signal.aborted) {
          showToast('작업을 중단했습니다.');
          return;
        }
        if (writeRes.handled) return;
        live = writeRes.live;
        cleanReply = await withMeddraVerification(writeRes.cleanReply);
        appliedFields.push(...writeRes.appliedFields);
        conflictedFields.push(...writeRes.conflictedFields);
        if (writeRes.workingCase && writeRes.parsed) {
          const finalParsed = writeRes.parsed;
          parsedForCommit = finalParsed;
          updateCaseById(targetCaseId, (current) => {
            if (
              !isLatestScopedRequest({
                signal: controller.signal,
                caseId: targetCaseId,
                curCaseIdRef,
                requestId: writeRequestId,
                latestRequestSeqRef: chatWriteSeqRef,
                threadId,
                activeThreadIdRef,
              })
            ) {
              return current;
            }
            const guarded = applyChatReportWithConflictGuard(current, targetCaseSnap, finalParsed);
            return guarded.appliedFields.length > 0 ? guarded.working : current;
          }, true);
        } else if (conflictedFields.length > 0) {
          const conflictOutcome = formatChatWriteOutcome({
            appliedFields: [],
            conflictedFields,
            cleanReply,
            providerUsed: live.ok ? live.data.providerUsed : '',
            modelUsed: live.ok ? live.data.modelUsed : undefined,
            phiMasked: live.ok ? live.data.phiMasked : undefined,
          });
          if (conflictOutcome.toast) showToast(conflictOutcome.toast);
        }
      } else {
        const sent = await sendChatRequest({
          actionLabel: '채팅 요청',
          systemPrompt,
          userPrompt: fullUserPrompt,
          messages: chatWindow.messages,
          patientNames: chatPatientNames,
          imagesBase64,
          structuredMaskTerms,
          signal: controller.signal,
          reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'write'),
          injectStreamReviewBrief: false,
          effortHint: reasoningEffortNote(llmConfig.reasoningEffort),
          onProgress: (message) => showReviewProgress(controller, message),
          onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
        });
        if (!sent) {
          showToast(controller.signal.aborted ? '작업을 중단했습니다.' : '외부 AI 전송을 취소했습니다.');
          return;
        }
        live = sent;
      }

      if (controller.signal.aborted) {
        showToast('작업을 중단했습니다.');
        return;
      }
      if (
        clinicalRequest &&
        !isLatestScopedRequest({
          signal: controller.signal,
          caseId: targetCaseId,
          curCaseIdRef,
          requestId: writeRequestId,
          latestRequestSeqRef: chatWriteSeqRef,
          threadId,
          activeThreadIdRef,
        })
      ) {
        return;
      }

      if (live.ok) {
        const citationSources = sourceRequest
          ? await verifyAnswerCitations(
              live.data.reply,
              [medicalTerms.drug, medicalTerms.reaction].filter((term): term is string => Boolean(term)),
              auditCitationsSafe,
              controller.signal,
            )
          : [];
        if (controller.signal.aborted) return;
        if (clinicalRequest && !isLatestScopedRequest({ signal: controller.signal, caseId: targetCaseId, curCaseIdRef })) return;

        const medicalSources = sourceResult
          ? [...sourceResult.sources, ...citationSources]
          : undefined;
        if (readOnlyRequest || caseContextQuestion) {
          const readOnlyReply = await withMeddraVerification(
            parseAdrUpdateResponse(live.data.reply).cleanReply || '응답을 확인했습니다.',
          );
          appendReplyToThread(threadId, afterUser, {
            id: `a_${crypto.randomUUID()}`,
            sender: 'ai',
            text: readOnlyReply,
            ...(medicalSources ? { medicalSources } : {}),
            ...(ruleContextSnapshot ? { contextSnapshot: ruleContextSnapshot } : {}),
            meta: `${live.data.providerUsed}${live.data.modelUsed ? ` (${live.data.modelUsed})` : ''} · ${isAskScope ? '질문 · 채팅에만 표시' : '채팅에만 표시'}`,
          });
          return;
        }
        if (!clinicalRequest) cleanReply = await withMeddraVerification(live.data.reply);
        const latestThreadMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? afterUser;
        if (clinicalRequest && parsedForCommit && appliedFields.length > 0 && writeRequestId !== undefined) {
          const noticeId = `wn_${crypto.randomUUID()}`;
          setPendingWriteNotices((prev) => [
            ...prev,
            {
              id: noticeId,
              targetCaseId,
              baseline: { title: targetCaseSnap.title, detail: targetCaseSnap.detail },
              parsed: parsedForCommit,
              fallbackApplied: [...appliedFields],
              fallbackConflicted: [...conflictedFields],
              cleanReply,
              live,
              medicalSources,
              threadId,
              writeRequestId,
              controller,
              fallbackMessages: latestThreadMsgs,
              contextSnapshot: ruleContextSnapshot,
            },
          ]);
          return;
        }
        const immediateOutcome = formatChatWriteOutcome({
          appliedFields,
          conflictedFields,
          cleanReply,
          providerUsed: live.data.providerUsed,
          modelUsed: live.data.modelUsed,
          phiMasked: live.data.phiMasked,
        });
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: immediateOutcome.text,
          ...(medicalSources ? { medicalSources } : {}),
          ...(ruleContextSnapshot ? { contextSnapshot: ruleContextSnapshot } : {}),
          meta: immediateOutcome.meta,
        });
        return;
      }

      if (!live.offlinePreview) {
        if (live.phiCancelled) {
          showToast('외부 AI 전송을 취소했습니다.');
          return;
        }
        const notFoundHint = isModelNotFoundError(live.error) ? `\n${formatModelNotFoundHint().trim()}` : '';
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: `AI 호출에 실패했습니다: ${live.error}${notFoundHint}\n하단 모델 선택 → [모델 관리…]에서 AI 연결을 확인하세요.`,
          meta: 'AI 연결 오류',
        });
        showToast(`AI 호출 실패: ${live.error}`);
        return;
      }

      if (intent === 'casual') {
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: '안녕하세요. 무엇을 도와드릴까요?',
          meta: 'AI 도우미',
        });
        return;
      }

      if (intent === 'question' || isAskScope) {
        appendReplyToThread(threadId, afterUser, {
          id: `a_${crypto.randomUUID()}`,
          sender: 'ai',
          text: '웹 미리보기 모드입니다. 데스크톱 앱에서 AI를 연결하면 답변합니다.',
          meta: 'AI 도우미',
        });
        return;
      }

      const offlineReply =
        effectiveScope === 'write'
          ? '웹 미리보기 모드여서 AI 초안 생성은 실행되지 않습니다. 데스크톱 앱에서 AI를 연결해 사용해 주세요.'
          : '리뷰 단계로 전환하려면 아래 [리뷰로 이동]을 누르거나 데스크톱 앱에서 AI를 연결해 주세요.';
      if (
        curStep !== 1 &&
        isLatestScopedRequest({
          signal: controller.signal,
          caseId: targetCaseId,
          curCaseIdRef,
          threadId,
          activeThreadIdRef,
        })
      ) {
        setPendingStepConfirm({ targetStep: 1, label: '쓰기' });
      }
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: offlineReply,
        meta: '웹 미리보기 안내',
      });
    } finally {
      stopMascotWork();
    }
  };

  const handleResolveChatChoice = (messageId: string, optionId: ChatChoiceId, request: string) => {
    const owner = chatThreadsRef.current.find((thread) =>
      thread.messages.some((message) => message.id === messageId),
    );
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
        : message,
    );
    commitMessagesToThread(owner.id, nextMessages);

    const payload = pendingChoicePayloadsRef.current.get(messageId);
    pendingChoicePayloadsRef.current.delete(messageId);
    const attachmentLabels = payload?.attachmentLabels ?? choiceMessage.choicePrompt.attachmentLabels;
    void handleSendChat(
      request,
      attachmentLabels,
      payload?.imagesBase64 ?? [],
      payload?.attachedTexts ?? [],
      {
        choiceMessageId: messageId,
        choiceId: optionId,
        ...(payload?.emrCandidateText ? { emrCandidateText: payload.emrCandidateText } : {}),
      },
    );
  };

  const generateA4WritingDraft = async (
    body: string,
    memo: string,
    signal: AbortSignal,
  ): Promise<WritingDraftResult> => {
    const currentSettings = latestSettingsRef.current.writingSettings ?? writingSettings;
    const requestedCaseId = curCaseIdRef.current;
    const workController = new AbortController();
    const onExternalAbort = () => workController.abort();
    signal.addEventListener('abort', onExternalAbort, { once: true });
    if (signal.aborted) workController.abort();
    const stopWork = startMascotWork({ caseId: requestedCaseId, activity: 'draft', controller: workController });
    try {
      const res = await trackBackgroundWork(() =>
        generateWritingDraft(body, memo, currentSettings, curCase, workController.signal, (request) =>
          callAiWithAdrJsonRetry({
            ...request,
            structuredMaskTerms: collectStructuredPhiTerms(curCase),
            reasoningEffort: stageReasoningEffort(llmConfig.reasoningEffort, 'write'),
            injectStreamReviewBrief: true,
            onAttempt: (attempt) => updateMascotWorkBanner(workController, attempt),
            onProgress: (message) => showReviewProgress(workController, message),
          }),
        ),
      );
      if (workController.signal.aborted && !signal.aborted) {
        return { ok: false, message: '작업을 중단했습니다.' };
      }
      if (curCaseIdRef.current !== requestedCaseId) {
        return { ok: false, message: '다른 문서로 전환되어 초안 생성을 반영하지 않았습니다.' };
      }
      return res;
    } finally {
      signal.removeEventListener('abort', onExternalAbort);
      stopWork();
    }
  };

  return {
    generateA4WritingDraft,
    handleSendChat,
    handleResolveChatChoice,
  };
}
