import { act, cleanup, renderHook } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { afterEach, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ChatThread, LlmConfig } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { useAiWorkflow, type UseAiWorkflowOptions } from '../workspace/useAiWorkflow';
import { assembleChatPrompt } from '../workspace/ai/chatPromptAssembly';

const llmConfig: LlmConfig = {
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

function makeCase(overrides: Partial<AdrCase> = {}): AdrCase {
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function setup(params: {
  curCase: AdrCase;
  thread?: ChatThread;
  overrides?: Partial<UseAiWorkflowOptions>;
}) {
  const { curCase } = params;
  const thread = params.thread ?? {
    id: 'thread_synthetic', caseId: curCase.id, title: '합성 대화', updatedAt: '', messages: [],
  };
  const updateCaseById = vi.fn();
  const sendChatRequest = vi.fn(async (opts: Parameters<UseAiWorkflowOptions['sendChatRequest']>[0]) =>
    tauriAi.sendLlmChatSafe({
      config: llmConfig,
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
      messages: opts.messages,
      patientNames: opts.patientNames,
      extraMaskTerms: [],
      structuredMaskTerms: opts.structuredMaskTerms,
      imagesBase64: opts.imagesBase64 ?? [],
      allowCloudImages: false,
      authorizeAttempt: async () => true,
      injectStreamReviewBrief: opts.injectStreamReviewBrief,
      effortHint: opts.effortHint,
      signal: opts.signal,
      onProgress: opts.onProgress,
      onAttempt: opts.onAttempt,
    } as never));
  const options: UseAiWorkflowOptions = {
    curCase,
    curCaseIdRef: { current: curCase.id },
    getCaseById: vi.fn((id: string) => (id === curCase.id ? curCase : undefined)),
    updateCaseById,
    policy: 'clinical',
    reportConfig: DEFAULT_REPORT_CONFIG,
    userRefs: [],
    pathBCases: [],
    customDict: [],
    llmConfig,
    providerStatuses: [],
    latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: DEFAULT_REPORT_CONFIG } },
    writingSettings: DEFAULT_WRITING_SETTINGS,
    fetchEvidenceForCase: vi.fn(async () => ({
      items: [], caseId: curCase.id, requestId: 0, queriedKeys: [], failedTargets: [],
    })),
    isLatestEvidenceRequest: () => true,
    chatThreadsRef: { current: [thread] },
    activeThreadIdRef: { current: thread.id },
    messages: [],
    commitMessagesToThread: vi.fn(),
    activateThread: vi.fn(),
    pendingChoicePayloadsRef: { current: new Map() },
    reportScopedRulesRef: { current: {} },
    setReportScopedRules: vi.fn(),
    callAiWithAdrJsonRetry: vi.fn(async () => ({ live: { ok: false, offlinePreview: true }, parsed: null } as never)),
    sendChatRequest,
    requestPhiConfirmationIfNeeded: vi.fn(async () => ({ proceed: true, extraMaskTerms: [] })),
    evaluationWorkSeq: { current: 0 },
    trackBackgroundWork: async <T,>(work: () => Promise<T>) => work(),
    applyCaseCausalityFromFacts: vi.fn(async (target: AdrCase) => target),
    curStep: 3,
    chatScope: 'write',
    changeStep: vi.fn(),
    setPendingStepConfirm: vi.fn(),
    updateReportConfig: vi.fn(),
    showToast: vi.fn(),
    ...params.overrides,
  };
  return { ...renderHook(() => useAiWorkflow(options)), updateCaseById };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('another case or thread never receives the previous applied-change summary', async () => {
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: false,
    offlinePreview: true,
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const curCase = makeCase({ id: 'case_b', title: 'B 보고서', detail: 'B 본문' });
  const threadB: ChatThread = {
    id: 'thread_b', caseId: 'case_b', title: 'B 대화', updatedAt: '2026-12-14', messages: [],
  };
  const { result } = setup({ curCase, thread: threadB });

  await act(async () => {
    await result.current.handleSendChat('현재 보고서의 내용을 세 줄로 요약해줘', [], [], [], {
      structuredContext: {
        lastAppliedChange: {
          actionId: 'apply_a',
          caseId: 'case_a',
          threadId: 'thread_a',
          label: 'A 문서 변경',
          summaryBefore: 'A_ONLY_MARKER',
          summaryAfter: 'A_ONLY_MARKER_AFTER',
          undoAvailable: true,
          targetFields: ['detail'],
          appliedAt: '2026-12-14T00:00:00.000Z',
        },
        mentionedDrugs: [],
        mentionedConditions: [],
      },
    });
  });
  const prompt = send.mock.calls[0][0].systemPrompt;
  expect(prompt).not.toContain('A_ONLY_MARKER');
  expect(prompt).not.toContain('A 문서 변경');
});

test('the same case and thread keeps the applied-change summary without full-document state', async () => {
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: false,
    offlinePreview: true,
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const curCase = makeCase({
    id: 'case_same', title: '같은 보고서', detail: '같은 본문',
    rawEmr: 'RAW_EMR_SHOULD_NOT_BE_IN_SUMMARY',
  });
  const thread: ChatThread = {
    id: 'thread_same', caseId: 'case_same', title: '대화', updatedAt: '2026-12-14', messages: [],
  };
  const { result } = setup({ curCase, thread });

  await act(async () => {
    await result.current.handleSendChat('현재 보고서의 내용을 세 줄로 요약해줘', [], [], [], {
      structuredContext: {
        lastAppliedChange: {
          actionId: 'apply_same',
          caseId: 'case_same',
          threadId: 'thread_same',
          label: '상세내용 교정',
          summaryBefore: '상세내용: 10자 · 교정 제안: 2건 (적용 0)',
          summaryAfter: '상세내용: 12자 · 교정 제안: 2건 (적용 1)',
          undoAvailable: true,
          targetFields: ['detail', 'fixes'],
          appliedAt: '2026-12-14T00:00:00.000Z',
        },
        mentionedDrugs: [],
        mentionedConditions: [],
      },
    });
  });
  const prompt = send.mock.calls[0][0].systemPrompt;
  expect(prompt).toContain('직전 AI 수정: 상세내용 교정');
  expect(prompt).toContain('상세내용: 12자');
  expect(prompt).not.toContain('RAW_EMR_SHOULD_NOT_BE_IN_SUMMARY');
});

test('edited request extracts drug entities only from the retained prefix', async () => {
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: false,
    offlinePreview: true,
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const curCase = makeCase({ id: 'case_edit', title: '편집 보고서', detail: '본문' });
  const thread: ChatThread = {
    id: 'thread_edit', caseId: 'case_edit', title: '편집 대화', updatedAt: '2026-12-14',
    messages: [
      { id: 'm1', sender: 'user', text: 'PREFIXMARKER 약을 복용했어.', meta: '' },
      { id: 'a1', sender: 'ai', text: '확인했습니다.', meta: '' },
      { id: 'm2', sender: 'user', text: 'FUTUREMARKER 약을 복용했어.', meta: '' },
      { id: 'a2', sender: 'ai', text: 'FUTUREMARKER 답변입니다.', meta: '' },
    ],
  };
  const { result } = setup({ curCase, thread });

  await act(async () => {
    await result.current.handleSendChat('현재 보고서의 내용을 세 줄로 요약해줘', [], [], [], { editedMessageId: 'm2' });
  });
  const request = send.mock.calls[0][0];
  const sent = `${request.systemPrompt}\n${JSON.stringify(request.messages ?? [])}`;
  expect(sent).toContain('PREFIXMARKER');
  expect(sent).not.toContain('FUTUREMARKER');
});

test('review commits preserve the new checkpoint and ignore a rawEmr edit at the final updater', async () => {
  const curCase = makeCase({ id: 'case_review_checkpoint', rawEmr: 'A 문서 원문', detail: '본문' });
  const { result, updateCaseById } = setup({ curCase });

  await act(async () => {
    await result.current.runReview({ skipAi: true });
  });

  const finalCall = updateCaseById.mock.calls.find((call) => typeof call[3] === 'function') as unknown[] | undefined;
  expect(finalCall).toBeDefined();
  const updater = finalCall?.[1] as (previous: AdrCase) => AdrCase;
  const checkpoint = {
    id: 'checkpoint_review', caseId: curCase.id, createdAt: '2026-12-14T00:00:00Z',
    label: 'AI 전체 리뷰 반영 전', reason: 'ai_full_review' as const, snapshot: curCase,
  };
  const committed = updater({ ...curCase, checkpoints: [checkpoint] });
  expect(committed.checkpoints).toEqual([checkpoint]);
  expect(committed.rawEmr).toBe('A 문서 원문');
  expect(committed.evaluationHistory?.length).toBeGreaterThan(0);

  const changedRawEmr = { ...curCase, rawEmr: 'B 문서 원문' };
  expect(updater(changedRawEmr)).toBe(changedRawEmr);
});

test('review blocks before commit when rawEmr changed while waiting', async () => {
  const pending = deferred<AdrCase>();
  const apply = vi.fn(() => pending.promise);
  const curCase = makeCase({ id: 'case_review_raw', rawEmr: 'A 문서 원문', detail: '본문' });
  let latest = curCase;
  const getCaseById = vi.fn((id: string) => (id === curCase.id ? latest : undefined));
  const { result, updateCaseById } = setup({
    curCase,
    overrides: { applyCaseCausalityFromFacts: apply, getCaseById },
  });

  let run!: ReturnType<typeof result.current.runReview>;
  act(() => { run = result.current.runReview({ skipAi: true }); });
  latest = { ...curCase, rawEmr: 'B 문서 원문' };

  await act(async () => {
    pending.resolve(curCase);
    await run;
  });
  expect(updateCaseById).not.toHaveBeenCalled();
  expect((await run).ok).toBe(false);
});


test('rule context snapshot retains blank lines in evaluation criteria and the complete active rule block', () => {
  const curCase = makeCase({ id: 'case_rule_snapshot', detail: '합성 본문' });
  const reportConfig = {
    ...DEFAULT_REPORT_CONFIG,
    activeEvaluationProfileId: 'profile_snapshot',
    activeEvaluationCriteria: '첫 문장 기준\n\n둘째 문장 기준',
    activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
    customRules: [{ id: 'safe', text: '마지막 활성 공통 규칙', enabled: true }],
  };
  const prompt = assembleChatPrompt({
    text: '현재 보고서 내용을 확인해줘',
    intent: 'report',
    readOnlyRequest: false,
    caseContextQuestion: false,
    effectiveScope: 'review',
    reportConfig,
    policy: 'clinical',
    caseReportRules: [],
    targetCaseSnap: curCase,
    currentMessages: [],
    medicalTerms: { medical: false },
    userRefs: [],
    pathBCases: [],
    fetchLiteratureSafe: vi.fn(),
    signal: new AbortController().signal,
    llmConfig,
    providerStatuses: [],
    hasImages: false,
    contextPrompt: '[구조화된 대화 맥락]\n합성 맥락',
    shouldContinue: () => true,
  });
  if (!prompt || prompt instanceof Promise) throw new Error('synchronous prompt expected');
  expect(prompt.ruleContextSnapshot).toContain('첫 문장 기준\n\n둘째 문장 기준');
  expect(prompt.ruleContextSnapshot).toContain('마지막 활성 공통 규칙');
  expect(prompt.ruleContextSnapshot).not.toContain('[적용하지 않는 규칙]');
});

test('casual chat records no delivered rules because its prompt carries none', () => {
  const curCase = makeCase({ id: 'case_casual_snapshot', detail: '합성 본문' });
  const reportConfig = {
    ...DEFAULT_REPORT_CONFIG,
    activeEvaluationProfileId: 'profile_snapshot',
    activeEvaluationCriteria: '첫 문장 기준\n\n둘째 문장 기준',
    activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
    customRules: [{ id: 'safe', text: '마지막 활성 공통 규칙', enabled: true }],
  };
  const prompt = assembleChatPrompt({
    text: '안녕',
    intent: 'casual',
    readOnlyRequest: false,
    caseContextQuestion: false,
    effectiveScope: 'review',
    reportConfig,
    policy: 'clinical',
    caseReportRules: [],
    targetCaseSnap: curCase,
    currentMessages: [],
    medicalTerms: { medical: false },
    userRefs: [],
    pathBCases: [],
    fetchLiteratureSafe: vi.fn(),
    signal: new AbortController().signal,
    llmConfig,
    providerStatuses: [],
    hasImages: false,
    contextPrompt: '[구조화된 대화 맥락]\n합성 맥락',
    shouldContinue: () => true,
  });
  if (!prompt || prompt instanceof Promise) throw new Error('synchronous prompt expected');
  expect(prompt.systemPrompt).not.toContain('마지막 활성 공통 규칙');
  expect(prompt.ruleContextSnapshot).not.toContain('마지막 활성 공통 규칙');
});
