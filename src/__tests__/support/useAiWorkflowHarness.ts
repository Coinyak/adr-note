import { renderHook } from '@testing-library/react';
import { vi } from 'vitest';
import * as tauriAi from '../../services/tauri/ai';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../../data/seedCases';
import type { AdrCase, ChatMessage, ChatThread, LlmConfig, PolicyMode, ReportConfig } from '../../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../../utils/a4Writing';
import { isCloudPhiConfirmNeeded } from '../../utils/phiMask';
import { useAiWorkflow, type UseAiWorkflowOptions } from '../../workspace/useAiWorkflow';
import type { AdrJsonRetryResult } from '../../workspace/usePhiGate';

export const baseLlmConfig: LlmConfig = {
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

export const cloudLlmConfig: LlmConfig = { ...baseLlmConfig, provider: 'openAiApi', confirmPhiBeforeSend: true };

export function makeCase(overrides: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_synthetic',
    patientName: '합성환자',
    title: '합성 보고서',
    detail: '합성 본문입니다.',
    opinion: '합성 검토의견입니다.',
    ...overrides,
  };
}

export function makeConfig(overrides: Partial<ReportConfig> = {}): ReportConfig {
  return { ...DEFAULT_REPORT_CONFIG, ...overrides };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** Case 02·07·08처럼 '설명'·'?'·'알려'가 섞인 장문 합성 EMR. 실제 환자 정보는 쓰지 않는다. */
export function longSyntheticEmr(): string {
  return [
    '2026-11-01 09:00 내원. 환자에게 설명함: 합성약 A 복용 후 두드러기가 발생할 수 있음. r/o ?',
    '2026-11-01 10:00 합성약 A 10mg 1일 1회 투여 시작. 과거 두드러기 알려진 바 없음.',
    '2026-11-02 08:30 전신 두드러기 발생. 발현 시점은 확인되지 않음.',
    '2026-11-02 09:10 합성약 A 투여 중단. 항히스타민제 투여 후 호전 여부는 확인 필요.',
    '2026-11-02 14:00 두드러기가 호전됨. 병용약은 합성병용약 B 5mg 1일 1회.',
    '2026-11-03 09:00 외래 경과 관찰. 재투여는 시행하지 않음.',
    '2026-11-04 09:00 발진 소실. 환자에게 재노출 주의를 설명함.',
    '2026-11-05 09:00 합성약 A 대신 합성약 C로 변경. 두드러기 재발 없음.',
    '2026-11-06 09:00 경과기록 정리. 발생 시점과 회복 시점을 확인함.',
    '2026-11-07 09:00 추적 관찰 종료. 이상반응 인과성 평가가 필요한 사례임.',
    '2026-11-08 09:00 환자에게 이상반응 경과를 알려 주었음. 추가 검사는 시행하지 않음.',
    '2026-11-09 09:00 최종 확인. 본원 처방과 투약 기록을 대조함.',
  ].join('\n');
}

export function setup(overrides: Partial<UseAiWorkflowOptions> = {}) {
  const curCase = overrides.curCase ?? makeCase();
  const curCaseIdRef = overrides.curCaseIdRef ?? { current: curCase.id };
  const evaluationWorkSeq = overrides.evaluationWorkSeq ?? { current: 0 };
  const thread: ChatThread = {
    id: 'thread_synthetic',
    caseId: curCase.id,
    title: '합성 대화',
    updatedAt: '2026-12-05',
    messages: [],
  };
  const chatThreadsRef = overrides.chatThreadsRef ?? { current: [thread] };
  const activeThreadIdRef = overrides.activeThreadIdRef ?? { current: thread.id };
  const pendingChoicePayloadsRef = overrides.pendingChoicePayloadsRef ?? { current: new Map() };
  const reportScopedRulesRef = overrides.reportScopedRulesRef ?? { current: {} };
  const latestSettingsRef = overrides.latestSettingsRef ?? {
    current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: makeConfig() },
  };

  const updateCaseById = vi.fn((
    _id: string,
    _updater: (prev: AdrCase) => AdrCase,
    _pushUndo?: boolean,
    _appliedQuestionId?: string | readonly string[] | ((previous: AdrCase, next: AdrCase) => readonly string[]),
  ) => {});
  const showToast = vi.fn((_message: string) => {});
  const fetchEvidenceForCase = vi.fn(async () => ({
    items: [],
    caseId: curCase.id,
    requestId: 0,
    queriedKeys: [],
    failedTargets: [],
  }));
  const applyCaseCausalityFromFacts = vi.fn(async (target: AdrCase) => target);
  const callAiWithAdrJsonRetry = vi.fn(async () => ({
    live: { ok: false, offlinePreview: true },
    parsed: null,
  } as unknown as AdrJsonRetryResult));
  const requestPhiConfirmationIfNeeded = vi.fn(async () => ({
    proceed: true,
    extraMaskTerms: [] as string[],
  }));

  let options: UseAiWorkflowOptions;
  const sendChatRequest = vi.fn(async (opts: Parameters<UseAiWorkflowOptions['sendChatRequest']>[0]) => {
    const needsConfirmation = isCloudPhiConfirmNeeded(
      options.llmConfig,
      options.providerStatuses,
      (opts.imagesBase64?.length ?? 0) > 0,
    );
    let extraMaskTerms: string[] = [];
    let imagesBase64 = opts.imagesBase64 ?? [];
    if (needsConfirmation) {
      const decision = await options.requestPhiConfirmationIfNeeded({
        actionLabel: opts.actionLabel ?? '채팅 요청',
        previewText: `${opts.userPrompt}\n\n${opts.systemPrompt}`,
        patientNames: opts.patientNames,
        imagesBase64,
        structuredMaskTerms: opts.structuredMaskTerms,
        signal: opts.signal,
      });
      if (!decision.proceed) return null;
      extraMaskTerms = decision.extraMaskTerms;
      if (decision.imagesBase64) imagesBase64 = decision.imagesBase64;
    }
    return tauriAi.sendLlmChatSafe({
      config: { ...options.llmConfig, reasoningEffort: opts.reasoningEffort ?? options.llmConfig.reasoningEffort },
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      patientNames: opts.patientNames,
      extraMaskTerms,
      structuredMaskTerms: opts.structuredMaskTerms,
      imagesBase64,
      allowCloudImages: false,
      authorizeAttempt: async () => true,
      proofread: opts.proofread,
      injectStreamReviewBrief: opts.injectStreamReviewBrief,
      effortHint: opts.effortHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
      onAttempt: opts.onAttempt,
    } as never);
  });

  options = {
    curCase,
    curCaseIdRef,
    getCaseById: vi.fn((id: string) => (id === curCase.id ? curCase : undefined)),
    updateCaseById,
    policy: 'clinical' as PolicyMode,
    reportConfig: makeConfig(),
    userRefs: [],
    pathBCases: [],
    customDict: [],
    llmConfig: baseLlmConfig,
    providerStatuses: [],
    latestSettingsRef,
    writingSettings: DEFAULT_WRITING_SETTINGS,
    fetchEvidenceForCase,
    isLatestEvidenceRequest: () => true,
    chatThreadsRef,
    activeThreadIdRef,
    messages: [],
    commitMessagesToThread: vi.fn(),
    activateThread: vi.fn(),
    pendingChoicePayloadsRef,
    reportScopedRulesRef,
    setReportScopedRules: vi.fn(),
    callAiWithAdrJsonRetry,
    sendChatRequest,
    requestPhiConfirmationIfNeeded,
    evaluationWorkSeq,
    trackBackgroundWork: async <T,>(work: () => Promise<T>) => work(),
    applyCaseCausalityFromFacts,
    curStep: 3,
    chatScope: 'write',
    changeStep: vi.fn(),
    setPendingStepConfirm: vi.fn(),
    updateReportConfig: vi.fn(),
    showToast,
    ...overrides,
  };

  const view = renderHook(() => useAiWorkflow(options));
  return {
    ...view,
    options,
    curCase,
    curCaseIdRef,
    evaluationWorkSeq,
    updateCaseById,
    showToast,
    fetchEvidenceForCase,
    applyCaseCausalityFromFacts,
    callAiWithAdrJsonRetry,
    requestPhiConfirmationIfNeeded,
  };
}

/** Stateful chat-thread harness for confirmation cards and multi-turn rule flows. */
export function setupWithStatefulChat(overrides: Partial<UseAiWorkflowOptions> = {}) {
  const curCase = overrides.curCase ?? makeCase();
  const curCaseIdRef = overrides.curCaseIdRef ?? { current: curCase.id };
  const initialThread: ChatThread = {
    id: 'thread_stateful',
    caseId: curCase.id,
    title: '합성 대화',
    updatedAt: '2026-12-21',
    messages: [],
  };
  const chatThreadsRef = overrides.chatThreadsRef ?? { current: [initialThread] };
  const activeThreadIdRef = overrides.activeThreadIdRef ?? { current: chatThreadsRef.current[0]?.id ?? initialThread.id };
  const commitMessagesToThread = vi.fn((
    threadId: string,
    nextMessages: ChatMessage[],
    meta: { appendedMessages?: ChatMessage[]; title?: string } = {},
  ) => {
    const previous = chatThreadsRef.current.find((thread) => thread.id === threadId);
    let resolved = nextMessages;
    if (meta.appendedMessages?.length && previous) {
      const seen = new Set(previous.messages.map((message) => message.id));
      const additions = meta.appendedMessages.filter((message) => !seen.has(message.id));
      resolved = [...previous.messages, ...additions];
    }
    if (resolved.length === 0) return;
    const nextThread: ChatThread = {
      ...(previous ?? { id: threadId, caseId: curCase.id, title: '합성 대화', updatedAt: '2026-12-21' }),
      ...(meta.title ? { title: meta.title } : {}),
      messages: resolved,
    };
    chatThreadsRef.current = previous
      ? chatThreadsRef.current.map((thread) => (thread.id === threadId ? nextThread : thread))
      : [...chatThreadsRef.current, nextThread];
  });
  const activateThread = vi.fn((id: string, nextMessages: ChatMessage[]) => {
    activeThreadIdRef.current = id;
    const existing = chatThreadsRef.current.some((thread) => thread.id === id);
    if (existing) {
      chatThreadsRef.current = chatThreadsRef.current.map((thread) =>
        thread.id === id ? { ...thread, messages: nextMessages } : thread,
      );
    } else {
      chatThreadsRef.current = [
        ...chatThreadsRef.current,
        { id, caseId: curCase.id, title: '합성 대화', updatedAt: '2026-12-21', messages: nextMessages },
      ];
    }
  });
  const harness = setup({
    ...overrides,
    curCase,
    curCaseIdRef,
    chatThreadsRef,
    activeThreadIdRef,
    commitMessagesToThread,
    activateThread,
  });
  return { ...harness, curCase, curCaseIdRef, chatThreadsRef, activeThreadIdRef, commitMessagesToThread };
}
