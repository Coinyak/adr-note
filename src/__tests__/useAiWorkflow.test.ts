import { act, cleanup, renderHook } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriMeddra from '../services/tauri/meddra';
import * as tauriLiterature from '../services/tauri/literature';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';

import type { AdrCase, ChatThread, LlmConfig, PolicyMode, ReportConfig } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { isChatOnlyRequest } from '../domain/chatActions';
import { isMedicalQuestion } from '../utils/medicalSources';
import { normalizeClarificationQuestions } from '../workspace/clarification';
import { isCloudPhiConfirmNeeded } from '../utils/phiMask';
import { useAiWorkflow, type UseAiWorkflowOptions } from '../workspace/useAiWorkflow';
import { useCaseWorkspace } from '../workspace/useCaseWorkspace';
import { useChatThreads } from '../workspace/useChatThreads';
import { usePhiGate, type AdrJsonRetryResult } from '../workspace/usePhiGate';

const baseLlmConfig: LlmConfig = {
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

const cloudLlmConfig: LlmConfig = { ...baseLlmConfig, provider: 'openAiApi', confirmPhiBeforeSend: true };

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

function makeConfig(overrides: Partial<ReportConfig> = {}): ReportConfig {
  return { ...DEFAULT_REPORT_CONFIG, ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

/** Case 02·07·08처럼 '설명'·'?'·'알려'가 섞인 장문 합성 EMR. 실제 환자 정보는 쓰지 않는다. */
function longSyntheticEmr(): string {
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

function setup(overrides: Partial<UseAiWorkflowOptions> = {}) {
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useAiWorkflow', () => {
  test('restores editBusy after a failed proofreading request', async () => {
    const pending = deferred<AdrJsonRetryResult>();
    const callAi = vi.fn(() => pending.promise);
    const { result } = setup({ callAiWithAdrJsonRetry: callAi });

    let run!: ReturnType<typeof result.current.runEditProofread>;
    act(() => { run = result.current.runEditProofread(); });
    expect(result.current.editBusy).toBe(true);

    await act(async () => {
      pending.resolve({
        live: { ok: false, offlinePreview: false, error: '연결 실패' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await run;
    });

    expect(result.current.editBusy).toBe(false);
    expect(result.current.editStatusMsg).toBeTruthy();
  });

  test('returns a failure result for the writing draft without touching the case', async () => {
    const callAi = vi.fn(async () => ({
      live: { ok: false, offlinePreview: false, error: '연결 실패' },
      parsed: null,
    } as unknown as AdrJsonRetryResult));
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    let draft!: Awaited<ReturnType<typeof result.current.generateA4WritingDraft>>;
    await act(async () => {
      draft = await result.current.generateA4WritingDraft('기존 본문', '추가 메모', new AbortController().signal);
    });

    expect(draft).toEqual({ ok: false, message: '연결 실패' });
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(callAi).toHaveBeenCalledWith(expect.objectContaining({ injectStreamReviewBrief: true }));
  });

  test('does not send a chat request when the user rejects the PHI confirmation', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const requestPhi = vi.fn(async () => ({ proceed: false, extraMaskTerms: [] as string[] }));
    const { result, showToast } = setup({
      llmConfig: cloudLlmConfig,
      requestPhiConfirmationIfNeeded: requestPhi,
    });

    await act(async () => {
      await result.current.handleSendChat('안녕하세요', []);
    });

    expect(requestPhi).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
  });

  test('forwards extra mask terms when the chat PHI confirmation is approved', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const requestPhi = vi.fn(async () => ({ proceed: true, extraMaskTerms: ['합성어'] }));
    const { result } = setup({
      llmConfig: cloudLlmConfig,
      requestPhiConfirmationIfNeeded: requestPhi,
    });

    await act(async () => {
      await result.current.handleSendChat('안녕하세요', []);
    });

    expect(requestPhi).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ extraMaskTerms: ['합성어'] }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ injectStreamReviewBrief: false }));
  });

  test('a read-only case question quoting adr-update keeps the review brief disabled', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup();

    await act(async () => {
      await result.current.handleSendChat('이 보고서의 ```adr-update 블록은 어떤 뜻인가요?', []);
    });

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ injectStreamReviewBrief: false }));
  });

  test('review passes an applied-answer resolver so only changed answers are exempted', async () => {
    const curCase = makeCase({
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
      }],
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: '',
        outcome: '회복중', sae: '', action: '',
      }],
      editQuestionItems: [{
        id: 'q_answered',
        question: '중단?',
        options: [],
        slot: 'withdrawal',
        targetDrug: '합성약 A',
        targetAdr: '발진',
        status: 'answered',
        resolved: true,
        selectedOption: '예',
      }],
    });
    const { result, updateCaseById } = setup({ curCase });

    await act(async () => {
      await result.current.runReview({ skipAi: true });
    });

    const answeredId = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions)[0].id;
    const finalCall = updateCaseById.mock.calls.find((call) => call.length >= 4) as unknown[] | undefined;
    const resolver = finalCall?.[3];
    expect(typeof resolver).toBe('function');
    const changed = {
      ...curCase,
      suspectRows: curCase.suspectRows.map((row) => ({ ...row, action: '투여중지' })),
    };
    expect((resolver as (previous: AdrCase, next: AdrCase) => readonly string[])(curCase, changed))
      .toContain(answeredId);
    // 대상이 바뀌지 않은 수정은 적용 답변으로 넘기지 않는다.
    expect((resolver as (previous: AdrCase, next: AdrCase) => readonly string[])(curCase, { ...curCase, title: '합성 제목' }))
      .toEqual([]);
  });

  test('ignores a review result after the current case changed', async () => {
    const pending = deferred<AdrCase>();
    const apply = vi.fn(() => pending.promise);
    const { result, curCase, curCaseIdRef, updateCaseById } = setup({
      applyCaseCausalityFromFacts: apply,
    });

    let run!: ReturnType<typeof result.current.runReview>;
    act(() => { run = result.current.runReview({ skipAi: true }); });
    curCaseIdRef.current = 'case_other';

    await act(async () => {
      pending.resolve(curCase);
      await run;
    });

    const resultValue = await run;
    expect(resultValue.superseded).toBe(true);
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(result.current.reviewBusy).toBe(false);
  });

  test('ignores a review result superseded by a newer shared evaluation work id', async () => {
    const pending = deferred<AdrCase>();
    const apply = vi.fn(() => pending.promise);
    const { result, curCase, evaluationWorkSeq, updateCaseById } = setup({
      applyCaseCausalityFromFacts: apply,
    });

    let run!: ReturnType<typeof result.current.runReview>;
    act(() => { run = result.current.runReview({ skipAi: true }); });
    evaluationWorkSeq.current += 1;

    await act(async () => {
      pending.resolve(curCase);
      await run;
    });

    const resultValue = await run;
    expect(resultValue.superseded).toBe(true);
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('keeps editStatusMsg and editBusy intact when an older proofreading request settles late', async () => {
    const first = deferred<AdrJsonRetryResult>();
    const second = deferred<AdrJsonRetryResult>();
    const callAi = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = setup({ callAiWithAdrJsonRetry: callAi });

    let firstRun!: ReturnType<typeof result.current.runEditProofread>;
    let secondRun!: ReturnType<typeof result.current.runEditProofread>;
    act(() => { firstRun = result.current.runEditProofread(undefined, new AbortController().signal); });
    act(() => { secondRun = result.current.runEditProofread(undefined, new AbortController().signal); });
    expect(result.current.editBusy).toBe(true);

    await act(async () => {
      first.resolve({
        live: { ok: false, offlinePreview: false, error: 'A 실패' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await firstRun;
    });
    expect(result.current.editBusy).toBe(true);
    expect(result.current.editStatusMsg).toBe('맞춤법·임상 표현 첨삭 제안을 생성하는 중입니다…');

    await act(async () => {
      second.resolve({
        live: { ok: false, offlinePreview: false, error: 'B 실패' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await secondRun;
    });
    expect(result.current.editBusy).toBe(false);
    expect(result.current.editStatusMsg).toContain('B 실패');
  });

  test('does not overwrite editStatusMsg when a proofreading request is aborted', async () => {
    const pending = deferred<AdrJsonRetryResult>();
    const controller = new AbortController();
    const { result } = setup({ callAiWithAdrJsonRetry: vi.fn(() => pending.promise) });

    let run!: ReturnType<typeof result.current.runEditProofread>;
    act(() => { run = result.current.runEditProofread(undefined, controller.signal); });
    expect(result.current.editBusy).toBe(true);

    act(() => controller.abort());
    await act(async () => {
      pending.resolve({
        live: { ok: false, offlinePreview: false, error: '취소' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await run;
    });

    expect(result.current.editStatusMsg).toBe('맞춤법·임상 표현 첨삭 제안을 생성하는 중입니다…');
    expect(result.current.editBusy).toBe(false);
  });

  test('write request without body retries once and applies the retried detail', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    const first = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '작업을 완료했습니다.', data: {}, warnings: [] },
    } as unknown as AdrJsonRetryResult;
    const second = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '', data: { title: '합성 제목', detail: '재요청으로 만든 합성 본문' }, warnings: [] },
    } as unknown as AdrJsonRetryResult;
    const callAi = vi.fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const { result, updateCaseById } = setup({ curCase: blank, callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('가'.repeat(350), []);
    });

    expect(callAi).toHaveBeenCalledTimes(2);
    expect(updateCaseById).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    expect(updater(blank).detail).toBe('재요청으로 만든 합성 본문');
  });

  test('write request that never returns a body announces the miss instead of silently completing', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    const noBody = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '작업을 완료했습니다.', data: {}, warnings: [] },
    } as unknown as AdrJsonRetryResult;
    const callAi = vi.fn().mockResolvedValue(noBody);
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: blank,
      callAiWithAdrJsonRetry: callAi,
      commitMessagesToThread,
    });

    await act(async () => {
      await result.current.handleSendChat('가'.repeat(350), []);
    });

    expect(callAi).toHaveBeenCalledTimes(2);
    expect(updateCaseById).not.toHaveBeenCalled();
    const messages = commitMessagesToThread.mock.calls.flatMap((call) => call[1]);
    expect(messages.some((message: { text: string }) => message.text.includes('본문(상세내용)에는 반영하지 않았습니다'))).toBe(true);
  });

  test('a quoted report excerpt question keeps current report context instead of a generic medical prompt', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup();

    await act(async () => {
      await result.current.handleSendChat('"합성 본문입니다"의 발진 경과를 현재 보고서 기준으로 설명해줘', []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    const request = send.mock.calls[0][0];
    expect(request.systemPrompt).toContain('합성 본문입니다.');
    expect(request.systemPrompt).toContain('읽기 전용');
  });

  test('a quoted question without a medical term keeps the current report context', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup();
    const text = '"합성약 처방 이력이 확인되지 않습니다" 왜 이렇게 적혔나요?';
    expect(isMedicalQuestion(text)).toBe(false);

    await act(async () => {
      await result.current.handleSendChat(text, []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    const request = send.mock.calls[0][0];
    expect(request.systemPrompt).toContain('합성 본문입니다.');
    expect(request.systemPrompt).toContain('읽기 전용');
  });

  test('a long clinical paste in a blank write chat uses the report path instead of a read-only answer', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    const emr = longSyntheticEmr();
    expect(emr.length).toBeGreaterThan(300);
    expect(isMedicalQuestion(emr)).toBe(false);
    expect(isChatOnlyRequest(`${emr}\n채팅에만 표시하지 말고 보고서로 작성`)).toBe(false);
    expect(isChatOnlyRequest('채팅에만 요약해줘')).toBe(true);

    const applied = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: {
        ok: true,
        cleanReply: '보고서를 작성했습니다.',
        data: { title: '합성 장문 EMR 보고서', detail: '합성 장문 EMR 보고서 본문입니다.' },
        warnings: [],
      },
    } as unknown as AdrJsonRetryResult;
    const callAi = vi.fn(async (_opts: unknown) => applied);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const { result, updateCaseById } = setup({ curCase: blank, callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat(emr, []);
    });

    expect(callAi).toHaveBeenCalledTimes(1);
    const request = callAi.mock.calls[0][0] as unknown as {
      actionLabel?: string;
      onProgress?: (message: string) => void;
    };
    expect(request.actionLabel).toBe('채팅 요청');
    expect(typeof request.onProgress).toBe('function');
    expect(send).not.toHaveBeenCalled();
    expect(updateCaseById).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    expect(updater(blank).detail).toBe('합성 장문 EMR 보고서 본문입니다.');
  });

  test('a short general medical question still uses the question path', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result } = setup({ callAiWithAdrJsonRetry: callAi });

    expect(isMedicalQuestion('아목시실린 발진 설명해줘')).toBe(true);

    await act(async () => {
      await result.current.handleSendChat('아목시실린 발진 설명해줘', []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('일반 질문이다');
  });

  test('a chat summary request answers in chat instead of drafting the report', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('지금까지 대화 내용 요약해줘', []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('일반 질문이다');
  });

  test('a three-line summary naming the current report stays read-only', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('현재 보고서의 내용을 세 줄로 요약해줘', []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
  });

  test('a chat summary request in review scope does not run a full review', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const fetchEvidenceForCase = vi.fn(async () => ({
      items: [],
      caseId: 'case_synthetic',
      requestId: 0,
      queriedKeys: [],
      failedTargets: [],
    }));
    const { result } = setup({
      chatScope: 'review',
      callAiWithAdrJsonRetry: callAi,
      fetchEvidenceForCase,
    });

    await act(async () => {
      await result.current.handleSendChat('현재 보고서의 내용을 세 줄로 요약해줘', []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(fetchEvidenceForCase).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
  });

  test('an explicit document write request still drafts the report', async () => {
    const applied = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: {
        ok: true,
        cleanReply: '보고서를 작성했습니다.',
        data: { title: '합성 제목', detail: '합성 초안 본문' },
        warnings: [],
      },
    } as unknown as AdrJsonRetryResult;
    const callAi = vi.fn(async () => applied);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('ADR 보고서를 작성해줘', []);
    });

    expect(send).not.toHaveBeenCalled();
    expect(callAi).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    expect(updater(makeCase()).detail).toBe('합성 초안 본문');
  });

  test('a summary explicitly targeted at the document body still drafts the report', async () => {
    const applied = {
      live: { ok: true, data: { reply: '', providerUsed: 'stub', phiMasked: false } },
      parsed: {
        ok: true,
        cleanReply: '보고서를 작성했습니다.',
        data: { title: '합성 제목', detail: '합성 초안 본문' },
        warnings: [],
      },
    } as unknown as AdrJsonRetryResult;
    const callAi = vi.fn(async () => applied);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('대화 내용을 보고서 본문에 요약해줘', []);
    });

    expect(send).not.toHaveBeenCalled();
    expect(callAi).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    expect(updater(makeCase()).detail).toBe('합성 초안 본문');
  });

  test('a summary of text written in the body stays in chat without changing the report', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result, updateCaseById } = setup({ callAiWithAdrJsonRetry: callAi });

    await act(async () => {
      await result.current.handleSendChat('본문에 적힌 내용을 요약해줘', []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
  });

  test('cancelAllWork immediately aborts and clears current-case in-flight work', async () => {
    const pending = deferred<AdrJsonRetryResult>();
    const { result } = setup({ callAiWithAdrJsonRetry: vi.fn(() => pending.promise) });

    let run!: ReturnType<typeof result.current.runEditProofread>;
    act(() => { run = result.current.runEditProofread(); });
    expect(result.current.pendingMascotWork).toHaveLength(1);
    const controller = result.current.pendingMascotWork[0].controller;

    act(() => result.current.cancelAllWork());

    expect(controller.signal.aborted).toBe(true);
    expect(result.current.pendingMascotWork).toHaveLength(0);

    await act(async () => {
      pending.resolve({
        live: { ok: false, offlinePreview: false, error: '취소' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await run;
    });
  });

  test('does not abort in-flight work for an invalid edited-message request', async () => {
    const pending = deferred<AdrJsonRetryResult>();
    const { result, showToast } = setup({ callAiWithAdrJsonRetry: vi.fn(() => pending.promise) });

    let editRun!: ReturnType<typeof result.current.runEditProofread>;
    act(() => { editRun = result.current.runEditProofread(); });
    expect(result.current.pendingMascotWork).toHaveLength(1);

    await act(async () => {
      await result.current.handleSendChat('수정 요청', [], [], [], { editedMessageId: 'missing-message' });
    });

    expect(showToast).toHaveBeenCalledWith('편집할 원래 메시지를 찾지 못했습니다.');
    expect(result.current.pendingMascotWork).toHaveLength(1);
    expect(result.current.pendingMascotWork[0].controller.signal.aborted).toBe(false);

    await act(async () => {
      pending.resolve({
        live: { ok: false, offlinePreview: false, error: '테스트 종료' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await editRun;
    });
  });

  test('does not update the case when a review-mode chat request is aborted during causality evaluation', async () => {
    const ai = deferred<AdrJsonRetryResult>();
    const applied = deferred<AdrCase>();
    let targetAtCausality: AdrCase | undefined;
    const apply = vi.fn((target: AdrCase) => {
      targetAtCausality = target;
      return applied.promise;
    });
    const auditCitations = vi.spyOn(tauriLiterature, 'auditCitationsSafe').mockResolvedValue([]);
    const commitMessagesToThread = vi.fn();
    const { result, curCase, updateCaseById } = setup({
      chatScope: 'review',
      callAiWithAdrJsonRetry: vi.fn(() => ai.promise),
      applyCaseCausalityFromFacts: apply,
      commitMessagesToThread,
    });

    let run!: Promise<void>;
    act(() => { run = result.current.handleSendChat('보고서를 검토해 주세요', []); });

    await act(async () => {
      ai.resolve({
        live: { ok: true, data: { reply: '검토 완료', providerUsed: 'stub', phiMasked: false } } as unknown as AdrJsonRetryResult['live'],
        parsed: {
          ok: true,
          cleanReply: '검토 완료',
          data: { opinion: '합성 검토의견입니다. (PMID: 12345678)' },
          warnings: [],
        } as unknown as AdrJsonRetryResult['parsed'],
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(targetAtCausality?.opinion).toContain('PMID: 12345678');

    const work = result.current.pendingMascotWork.find((item) => 'threadId' in item && item.activity === 'review');
    expect(work).toBeDefined();
    act(() => result.current.cancelAllWork());
    expect(work!.controller.signal.aborted).toBe(true);
    expect(result.current.pendingMascotWork).toHaveLength(0);

    await act(async () => {
      applied.resolve(targetAtCausality ?? curCase);
      await run;
    });

    expect(auditCitations).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(result.current.reviewBusy).toBe(false);
    const committed = commitMessagesToThread.mock.calls.flatMap((call) => call[1] as Array<{ sender: string }>);
    expect(committed.filter((msg) => msg.sender === 'ai')).toHaveLength(0);
  });

  test('multi-line MedDRA lookup on a blank write report answers locally without LLM, literature fetch, or A4 edits', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 72000,
      enCount: 72000,
      totalCount: 144000,
    });
    const meddraRows = [
      { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
      { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
      { code: '10013954', term: 'Dyslipidaemia', ptCode: '10013954', currency: 'Y', lang: 'en' },
      { code: '10013954', term: '이상지질혈증', ptCode: '10013954', currency: 'Y', lang: 'ko' },
      { code: '10030124', term: 'Oedema peripheral', ptCode: '10030124', currency: 'Y', lang: 'en' },
      { code: '10030124', term: '말초 부종', ptCode: '10030124', currency: 'Y', lang: 'ko' },
      { code: '10047661', term: '성대 마비', ptCode: '10047661', currency: 'Y', lang: 'ko' },
    ];
    const searchSpy = vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (q) =>
      meddraRows.filter((row) => row.term.toLowerCase().includes(q.toLowerCase()) || row.code === q),
    );
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const fetchLit = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe');
    const callAi = vi.fn();
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: blank,
      callAiWithAdrJsonRetry: callAi,
      commitMessagesToThread,
    });

    const prompt = [
      '다음 항목들의 메드라 코드 알려줘',
      '1. HTN',
      '2. Dyslpidemia',
      '3. ezefeno 투여 중단 후에도 지속되는 다리 부종',
      '4. Rt VF palsy (본원 OL)',
      '5. DL',
    ].join('\n');

    await act(async () => {
      await result.current.handleSendChat(prompt, []);
    });

    expect(searchSpy).toHaveBeenCalled();
    expect(callAi).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(fetchLit).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    const committed = commitMessagesToThread.mock.calls.flatMap((call) => call[1]);
    const aiReply = committed.find((msg: { sender: string }) => msg.sender === 'ai');
    expect(aiReply?.meta).toBe('로컬 MedDRA 조회');
    expect(aiReply?.text).toContain('10020772');
    expect(aiReply?.text).toContain('10013954');
    expect(aiReply?.text).toContain('10030124');
    expect(aiReply?.text).toContain('10047661');
  });

  test('unmatched EMR shorthand triggers Stage-2 low-effort AI expansion and verifies every code against local MedDRA DB', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 90099,
      enCount: 0,
      totalCount: 90099,
    });
    const koOnlyRows = [
      { code: '10014625', term: '뇌염', ptCode: '10014625', currency: 'Y', lang: 'ko' },
      { code: '10025008', term: '요추 추간판 변성', ptCode: '10025008', currency: 'Y', lang: 'ko' },
      { code: '10037779', term: '신경근병증', ptCode: '10037779', currency: 'Y', lang: 'ko' },
      { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
    ];
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (q) =>
      koOnlyRows.filter((row) => row.term.includes(q) || row.code === q),
    );
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        providerUsed: 'GeminiCli',
        modelUsed: 'gemini-3-flash',
        phiMasked: false,
        reply: [
          '```json',
          JSON.stringify({
            items: [
              {
                input: 'LDDD, R/O Lt L5 radiculopathy (23년 본원 OS. f/u loss)',
                concepts: [
                  { label: '요추 추간판 변성', queries: ['요추 추간판 변성'] },
                  { label: '신경근병증', queries: ['신경근병증'] },
                ],
              },
            ],
          }),
          '```',
        ].join('\n'),
      },
    });
    const fetchLit = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe');
    const callAi = vi.fn();
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: blank,
      callAiWithAdrJsonRetry: callAi,
      commitMessagesToThread,
    });

    const prompt = [
      '#1. Encephalitis',
      '#2. . LDDD, R/O Lt L5 radiculopathy (23년 본원 OS. f/u loss)',
      '#3. HTN',
      '메드라 코드 알려줘',
    ].join('\n');

    await act(async () => {
      await result.current.handleSendChat(prompt, []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]?.config?.reasoningEffort).toBe('low');
    expect(callAi).not.toHaveBeenCalled();
    expect(fetchLit).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    const committed = commitMessagesToThread.mock.calls.flatMap((call) => call[1]);
    const aiReply = committed.find((msg: { sender: string }) => msg.sender === 'ai');
    expect(aiReply?.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');
    expect(aiReply?.text).toContain('10014625');
    expect(aiReply?.text).toContain('10025008');
    expect(aiReply?.text).toContain('10037779');
    expect(aiReply?.text).toContain('10020772');
    expect(aiReply?.text).not.toContain('**#1.');
    expect(aiReply?.text).not.toContain('**#2.');
  });

  test('keeps a gate-stage MedDRA cancellation distinct from a normal no-match result', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 90099,
      enCount: 0,
      totalCount: 90099,
    });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: false,
      error: '사용자가 외부 전송을 취소했습니다.',
      phiCancelled: true,
    });
    const { result, showToast } = setup({ curCase: blank });

    await act(async () => {
      await result.current.handleSendChat([
        '#1. 합성약 A 복용 후 발생한 두드러기',
        '메드라 코드 알려줘',
      ].join('\n'), []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
  });

  test('MedDRA AI expansion asks the PHI gate and reuses the common low-effort send', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 90099,
      enCount: 0,
      totalCount: 90099,
    });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        providerUsed: 'OpenAI',
        modelUsed: 'gpt-synthetic',
        phiMasked: true,
        reply: '```json\n{"items":[]}\n```',
      },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const requestPhi = vi.fn(async () => ({ proceed: true, extraMaskTerms: ['합성병원'] }));
    const { result } = setup({
      curCase: blank,
      llmConfig: cloudLlmConfig,
      requestPhiConfirmationIfNeeded: requestPhi,
    });

    await act(async () => {
      await result.current.handleSendChat([
        '#1. 합성약 A 복용 후 발생한 두드러기',
        '메드라 코드 알려줘',
      ].join('\n'), []);
    });

    expect(requestPhi).toHaveBeenCalledWith(expect.objectContaining({ actionLabel: 'MedDRA 용어 해석' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]?.config?.reasoningEffort).toBe('low');
    expect(send.mock.calls[0]?.[0]?.extraMaskTerms).toEqual(['합성병원']);
    expect(send.mock.calls[0]?.[0]?.injectStreamReviewBrief).toBe(false);
  });

  test('MedDRA AI expansion stops when the PHI approval is declined', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 90099,
      enCount: 0,
      totalCount: 90099,
    });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const requestPhi = vi.fn(async () => ({ proceed: false, extraMaskTerms: [] as string[] }));
    const { result, showToast } = setup({
      curCase: blank,
      llmConfig: cloudLlmConfig,
      requestPhiConfirmationIfNeeded: requestPhi,
    });

    await act(async () => {
      await result.current.handleSendChat([
        '#1. 합성약 A 복용 후 발생한 두드러기',
        '메드라 코드 알려줘',
      ].join('\n'), []);
    });

    expect(requestPhi).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
  });

  test('multi-line general drug question on a blank write report stays in read-only chat without drafting A4', async () => {
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '상호작용 설명입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result, updateCaseById } = setup({ curCase: blank, callAiWithAdrJsonRetry: callAi });

    const prompt = [
      '다음 약물들 상호작용 알려줘',
      '1. 아스피린',
      '2. 와파린',
      '3. 이부프로펜',
      '4. 아목시실린',
      '5. 메트포르민',
    ].join('\n');

    await act(async () => {
      await result.current.handleSendChat(prompt, []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('일반 질문이다');
  });

  test('analytical MedDRA comparison question injects local MedDRA DB context without literature fetch or A4 edits', async () => {
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 100,
      enCount: 100,
      totalCount: 200,
    });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([
      { code: '10030124', term: 'Oedema peripheral', ptCode: '10030124', currency: 'Y', lang: 'en' },
      { code: '10030124', term: '말초 부종', ptCode: '10030124', currency: 'Y', lang: 'ko' },
    ]);
    const fetchLit = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe');
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '말초 부종이 적절합니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const curCase = makeCase({
      adrRows: [
        { term: '다리 부종', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' },
      ],
    });
    const { result, updateCaseById } = setup({ curCase });

    await act(async () => {
      await result.current.handleSendChat('다리 부종과 말초 부종 중 어떤 MedDRA 용어가 더 적절해?', []);
    });

    expect(fetchLit).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 MedDRA DB 조회 결과');
    expect(send.mock.calls[0][0].systemPrompt).toContain('10030124');
  });

  test('ask mode keeps pasted clinical notes strictly read-only without drafting or mutating the case', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '임상 경과 요약 설명입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const setPendingStepConfirm = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: makeCase({ id: 'blank_ask', isBlank: true, detail: '' }),
      chatScope: 'ask',
      callAiWithAdrJsonRetry: callAi,
      setPendingStepConfirm,
    });

    await act(async () => {
      await result.current.handleSendChat(longSyntheticEmr(), []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(setPendingStepConfirm).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
  });

  test('trailing 설명만해줘 after long clinical paste answers in chat instead of writing the report', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '설명 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const callAi = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: makeCase({ id: 'blank_explain', isBlank: true, detail: '' }),
      chatScope: 'write',
      callAiWithAdrJsonRetry: callAi,
    });

    await act(async () => {
      await result.current.handleSendChat(`${longSyntheticEmr()}\n\n이거 설명만해줘`, []);
    });

    expect(callAi).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('adds the effort text booster only on providers without a native effort parameter', async () => {
    const offline = {
      live: { ok: false, offlinePreview: true },
      parsed: null,
    } as unknown as AdrJsonRetryResult;

    const nativeCall = vi.fn(async (_opts: unknown) => offline);
    const native = setup({
      llmConfig: { ...baseLlmConfig, provider: 'claudeCli', reasoningEffort: 'high' },
      callAiWithAdrJsonRetry: nativeCall,
    });
    await act(async () => { await native.result.current.runEditProofread(); });
    const nativeRequest = nativeCall.mock.calls[0][0] as unknown as { systemPrompt: string };
    expect(nativeRequest.systemPrompt).not.toContain('[추론 강도');

    const fallbackCall = vi.fn(async (_opts: unknown) => offline);
    const fallback = setup({
      llmConfig: { ...baseLlmConfig, provider: 'customOpenAi', model: 'gpt-4o', reasoningEffort: 'high' },
      callAiWithAdrJsonRetry: fallbackCall,
    });
    await act(async () => { await fallback.result.current.runEditProofread(); });
    const fallbackRequest = fallbackCall.mock.calls[0][0] as unknown as { systemPrompt: string };
    expect(fallbackRequest.systemPrompt).toContain('[추론 강도: 높음]');

    // `providerStatuses`가 비어 있는 초기 상태의 `auto`는 안전하게 텍스트 부스터를 유지한다.
    const autoCall = vi.fn(async (_opts: unknown) => offline);
    const auto = setup({
      llmConfig: { ...baseLlmConfig, reasoningEffort: 'high' },
      callAiWithAdrJsonRetry: autoCall,
    });
    await act(async () => { await auto.result.current.runEditProofread(); });
    const autoRequest = autoCall.mock.calls[0][0] as unknown as { systemPrompt: string };
    expect(autoRequest.systemPrompt).toContain('[추론 강도: 높음]');

    // `auto`가 네이티브 effort 지원 제공자(claudeCli)로 해석되면 중복 텍스트 부스터를 넣지 않는다.
    const resolvedNativeCall = vi.fn(async (_opts: unknown) => offline);
    const resolvedNative = setup({
      llmConfig: { ...baseLlmConfig, provider: 'auto', reasoningEffort: 'high' },
      providerStatuses: [{
        id: 'claudeCli',
        label: 'Claude',
        category: 'subscription',
        installed: true,
        available: true,
        detail: 'ok',
        models: [],
      }],
      callAiWithAdrJsonRetry: resolvedNativeCall,
    });
    await act(async () => { await resolvedNative.result.current.runEditProofread(); });
    expect((resolvedNativeCall.mock.calls[0][0] as unknown as { systemPrompt: string }).systemPrompt).not.toContain('[추론 강도');

    // `auto`가 텍스트 부스터만 지원하는 제공자(geminiCli)로 해석되면 부스터를 유지한다.
    const resolvedFallbackCall = vi.fn(async (_opts: unknown) => offline);
    const resolvedFallback = setup({
      llmConfig: { ...baseLlmConfig, provider: 'auto', reasoningEffort: 'high' },
      providerStatuses: [{
        id: 'geminiCli',
        label: 'Gemini CLI',
        category: 'subscription',
        installed: true,
        available: true,
        detail: 'ok',
        models: ['gemini-3-flash'],
      }],
      callAiWithAdrJsonRetry: resolvedFallbackCall,
    });
    await act(async () => { await resolvedFallback.result.current.runEditProofread(); });
    expect((resolvedFallbackCall.mock.calls[0][0] as unknown as { systemPrompt: string }).systemPrompt).toContain('[추론 강도: 높음]');
  });

  test('non-clinical chat resolves auto reasoningEffort via stageReasoningEffort instead of forwarding raw auto', async () => {
    const pending = deferred<Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>>();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(() => pending.promise);
    const { result } = setup({
      chatScope: 'review',
      llmConfig: { ...baseLlmConfig, provider: 'openAiApi', model: 'gpt-6.2-sol', reasoningEffort: 'auto' },
    });
    let run!: ReturnType<typeof result.current.handleSendChat>;
    act(() => {
      run = result.current.handleSendChat('오늘 날씨 좋네', []);
    });
    expect(result.current.pendingMascotWork.map((w) => w.effort)).toEqual(['low']);
    await act(async () => {
      pending.resolve({
        ok: true,
        data: { reply: '일반 응답입니다.', providerUsed: 'openAiApi', modelUsed: 'gpt-6.2-sol', phiMasked: false },
      } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
      await run;
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].config.reasoningEffort).toBe('low');
  });

  test('updates only the matching mascot banner when an attempt lands on legacy Gemini 3 Pro', async () => {
    const pending = deferred<Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>>();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(() => pending.promise);
    const { result } = setup({
      chatScope: 'review',
      llmConfig: { ...baseLlmConfig, provider: 'openAiApi', model: 'gpt-6.2-sol', reasoningEffort: 'medium' },
    });
    let run!: ReturnType<typeof result.current.handleSendChat>;
    act(() => {
      run = result.current.handleSendChat('오늘 날씨 좋네', []);
    });
    expect(result.current.pendingMascotWork[0]).toMatchObject({ model: 'gpt-6.2-sol', effort: 'medium' });

    await act(async () => {
      send.mock.calls[0][0].onAttempt?.({
        provider: 'geminiApi',
        model: 'gemini-3-pro',
        external: true,
        reason: 'fallback',
        systemPrompt: '',
        userPrompt: '',
        imagesBase64: [],
        reasoningEffort: 'medium',
      });
    });
    expect(result.current.pendingMascotWork[0]).toMatchObject({ model: 'gemini-3-pro', effort: 'high' });

    await act(async () => {
      pending.resolve({
        ok: true,
        data: { reply: '일반 응답입니다.', providerUsed: 'geminiApi', modelUsed: 'gemini-3-pro', phiMasked: false },
      } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
      await run;
    });
  });

  test('ask mode never cancels in-flight review literature when asking about literature exclusion', async () => {
    let resolveLit!: (res: { items: []; caseId: string; requestId: number; queriedKeys: string[]; failedTargets: [] }) => void;
    const fetchEvidenceForCase = vi.fn()
      .mockImplementationOnce(
        () => new Promise<{ items: []; caseId: string; requestId: number; queriedKeys: string[]; failedTargets: [] }>((resolve) => {
          resolveLit = resolve;
        }),
      )
      .mockResolvedValue({ items: [], caseId: 'c_lit_ask', requestId: 2, queriedKeys: [], failedTargets: [] });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '문헌 없이 평가 시 허가사항 근거 확인이 제한됩니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);

    const curCase = makeCase({
      id: 'c_lit_ask',
      detail: '합성약 복용 후 발진 발생',
      suspectRows: [
        {
          drug: '합성약',
          kpicQuery: '합성약',
          dose: '10mg',
          doseNote: '',
          freq: '1',
          interval: '1',
          startDate: '2026-11-01',
          endDate: '2026-11-02',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '모름',
          lot: '',
        },
      ],
    });
    const commitMessagesToThread = vi.fn();
    const { result } = setup({ curCase, chatScope: 'ask', fetchEvidenceForCase, commitMessagesToThread });

    let reviewPromise!: Promise<unknown>;
    await act(async () => {
      reviewPromise = result.current.runReview({ userPrompt: '리뷰' });
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.handleSendChat('문헌 없이 평가하면 어떻게 되나요?', []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('일반 질문이다');
    expect(commitMessagesToThread).not.toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([expect.objectContaining({ meta: '범위 조정' })]),
    );

    await act(async () => {
      resolveLit({ items: [], caseId: 'c_lit_ask', requestId: 1, queriedKeys: [], failedTargets: [] });
      await reviewPromise;
    });
    expect(fetchEvidenceForCase).toHaveBeenCalled();
  });

  test('does not save a clinical instruction as a common rule but keeps an explicit global style rule', async () => {
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const updateReportConfig = vi.fn();
    const { result } = setup({ updateReportConfig });

    await act(async () => {
      await result.current.handleSendChat('앞으로 합성약 A 복용 시간을 기록해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();

    // 현재 환자에 대한 기록 지시는 시간 범위가 '앞으로'여도 공통 규칙이 아니다.
    await act(async () => {
      await result.current.handleSendChat('이 환자의 발진 사진도 앞으로 기록해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();

    // 명시적인 모든 보고서 범위의 문체 변경은 실제 설정 저장으로 이어진다.
    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 해줘', []);
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({
        text: '앞으로 모든 보고서는 존댓말로 해줘',
        enabled: true,
      }),
    ]));
  });

  test('promotes a report-only rule only when the request has an all-report scope', async () => {
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const curCase = makeCase();
    const updateReportConfig = vi.fn();
    const setReportScopedRules = vi.fn();
    const { result } = setup({
      curCase,
      reportScopedRulesRef: { current: { [curCase.id]: ['짧게 써줘.'] } },
      setReportScopedRules,
      updateReportConfig,
    });

    // 전역 범위를 부정하고 현재 환자에게만 적용하라고 하면 공통 설정을 저장하지 않는다.
    await act(async () => {
      await result.current.handleSendChat(
        '모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘',
        [],
      );
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(setReportScopedRules).not.toHaveBeenCalled();

    // 현재 환자 범위도 보고서 한정 규칙을 전역으로 승격하지 않는다.
    await act(async () => {
      await result.current.handleSendChat('이 환자에게는 앞으로도 그렇게 해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(setReportScopedRules).not.toHaveBeenCalled();

    // 모든 보고서 범위를 명시하면 같은 규칙을 전역으로 한 번 승격한다.
    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서에도 그렇게 해줘', []);
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '짧게 써줘.', enabled: true }),
    ]));
  });

  test('applies the same scope judgment to new all-report rules and promotions', async () => {
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);

    // expected가 null이면 저장 0회, 문자열이면 그 문구가 정확히 1회 저장된다.
    const cases = [
      { phrase: '모든 보고서에는 적용하지는 말고 이 환자에게만 그렇게 해줘', expected: null },
      { phrase: '모든 보고서에는 이 규칙을 적용하지 말고 이 환자에게만 그렇게 해줘', expected: null },
      { phrase: '모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘', expected: null },
      { phrase: '이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.', expected: null },
      { phrase: '이 환자에게만 그렇게 해줘. 앞으로 모든 보고서에도 그렇게 해줘.', expected: '짧게 써줘' },
      { phrase: '이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.', expected: '앞으로 모든 보고서는 존댓말로 작성해줘.' },
      { phrase: '앞으로 모든 보고서는 존댓말로 작성해줘. 이 환자에게만 합성약 B 복용 여부를 기록해줘.', expected: '앞으로 모든 보고서는 존댓말로 작성해줘.' },
      { phrase: '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.', expected: '앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.' },
      { phrase: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.', expected: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.' },
      { phrase: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.', expected: '앞으로 모든 보고서에서 환자 이름은 쓰지 말고' },
      { phrase: '이번에만 존댓말로 써줘.', expected: null },
      { phrase: '이번 요청에만 존댓말로 써줘.', expected: null },
      { phrase: '앞으로 모든 보고서는 존댓말로 작성해줘.', expected: '앞으로 모든 보고서는 존댓말로 작성해줘.' },
      { phrase: '이번에만 존댓말로 써줘. 앞으로 모든 보고서는 존댓말로 작성해줘.', expected: '앞으로 모든 보고서는 존댓말로 작성해줘.' },
      { phrase: '앞으로 모든 보고서에서 환자 이름은 제외해줘', expected: '앞으로 모든 보고서에서 환자 이름은 제외해줘' },
      { phrase: '앞으로 모든 보고서에서 중복 문장은 제외해줘', expected: '앞으로 모든 보고서에서 중복 문장은 제외해줘' },
      { phrase: '앞으로 모든 보고서에도 그렇게 해줘', expected: '짧게 써줘' },
    ] as const;

    // 각 요청은 보고서 한정 규칙이 있는 독립된 초기 상태에서 실제 전송 경로로 보낸다.
    for (const { phrase, expected } of cases) {
      const curCase = makeCase();
      const updateReportConfig = vi.fn();
      const setReportScopedRules = vi.fn();
      const { result } = setup({
        curCase,
        reportScopedRulesRef: { current: { [curCase.id]: ['짧게 써줘'] } },
        setReportScopedRules,
        updateReportConfig,
      });

      await act(async () => {
        await result.current.handleSendChat(phrase, []);
      });

      expect(updateReportConfig).toHaveBeenCalledTimes(expected ? 1 : 0);
      expect(setReportScopedRules).not.toHaveBeenCalled();
      if (!expected) continue;

      const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
      const savedTexts = nextConfig.customRules.map((rule) => rule.text);
      // 저장 문구 전체가 정확히 1건이며, 다른 절이나 입력 전체가 섞이지 않는다.
      expect(savedTexts).toEqual([expected]);
      expect(nextConfig.customRules[0]?.enabled).toBe(true);
    }
  });

  test('이전 대화 이력이 있는 스레드의 짧은 후속 발화는 잡담 프롬프트로 보내지 않는다', async () => {
    const curCase = makeCase();
    const thread: ChatThread = {
      id: 'thread_history_followup',
      caseId: curCase.id,
      title: '합성 대화',
      updatedAt: '',
      messages: [
        { id: 'u1', sender: 'user', text: '합성약 A 인과성은?', meta: '' },
        { id: 'a1', sender: 'ai', text: 'Possible로 판단됩니다.', meta: '' },
      ],
    };
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
    });

    await act(async () => {
      await result.current.handleSendChat('좀 더 자세히', []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('일반 질문이다');
    expect(send.mock.calls[0][0].systemPrompt).not.toContain('인사나 가벼운 대화다');
  });

  test('임상 분석이 섞인 날짜 질문은 로컬 날짜 조회 결과를 문맥으로 자동 첨부한다', async () => {
    const curCase = makeCase({
      dateSort: '2026-11-10',
      detail: '11월 3일 오전 투약 후 발진이 발생하여 중단하였다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-04', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '2026-11-03', endDate: '2026-11-03', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
      }],
    });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '날짜 차이를 확인해 인과성을 설명했습니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result, updateCaseById } = setup({ curCase });

    await act(async () => {
      await result.current.handleSendChat('발현일이 투여 종료 후인데 인과성 확인해줘', []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    const systemPrompt = send.mock.calls[0][0].systemPrompt;
    expect(systemPrompt).toContain('[로컬 조회 · 날짜 확인]');
    expect(systemPrompt).toContain('2026-11-04');
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('MedDRA 조회와 임상 분석이 섞인 질문은 로컬 조회 결과를 문맥으로 첨부한다', async () => {
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 100,
      enCount: 100,
      totalCount: 200,
    });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([
      { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
    ]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 답변', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup();

    await act(async () => {
      await result.current.handleSendChat('오심 MedDRA 코드 확인하고 인과성이 어떤지 설명해줘', []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 MedDRA DB 조회 결과');
  });

  test('이번 보고서 한정 규칙과 초안 요청이 함께 들어오면 규칙 저장 뒤 초안 작성을 이어간다', async () => {
    const callAi = vi.fn().mockResolvedValue({
      live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '초안 완료', data: { title: '합성 제목', detail: '합성 초안 본문' }, warnings: [] },
    } as unknown as AdrJsonRetryResult);
    const setReportScopedRules = vi.fn();
    const { result, updateCaseById } = setup({
      callAiWithAdrJsonRetry: callAi,
      setReportScopedRules,
    });

    await act(async () => {
      await result.current.handleSendChat('이번 보고서만 간결하게 쓰고 초안 만들어줘', []);
    });

    expect(setReportScopedRules).toHaveBeenCalledWith('case_synthetic', ['간결하게']);
    expect(callAi).toHaveBeenCalledTimes(1);
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('간결하게');
    expect(callAi.mock.calls[0][0].userPrompt).toContain('초안 만들어줘');
    expect(callAi.mock.calls[0][0].userPrompt).not.toContain('이번 보고서만');
    expect(updateCaseById).toHaveBeenCalledTimes(1);
  });

  test('공통 규칙과 초안 요청이 함께 들어오면 같은 턴의 시스템 프롬프트에 저장 규칙을 즉시 반영한다', async () => {
    const callAi = vi.fn().mockResolvedValue({
      live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '초안 완료', data: { title: '합성 제목', detail: '합성 초안 본문' }, warnings: [] },
    } as unknown as AdrJsonRetryResult);
    const updateReportConfig = vi.fn();
    const { result } = setup({
      callAiWithAdrJsonRetry: callAi,
      updateReportConfig,
    });

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 작성하고 초안 만들어줘', []);
    });

    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('존댓말로'), enabled: true }),
    ]));
    expect(callAi).toHaveBeenCalledTimes(1);
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('존댓말로');
    expect(callAi.mock.calls[0][0].userPrompt).toContain('초안 만들어줘');
    expect(callAi.mock.calls[0][0].userPrompt).not.toContain('앞으로 모든 보고서는');
  });
});

describe('MedDRA follow-up chat routing', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const meddraRows = [
    { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
    { code: '10033795', term: '오심', ptCode: '10033795', currency: 'Y', lang: 'ko' },
  ];

  test('passes the new term of each follow-up question to the local searcher', async () => {
    const curCase = makeCase();
    const initialMessages = [
      { id: 'u1', sender: 'user' as const, text: '구역 메드라 코드 알려줘', meta: '' },
      {
        id: 'a1', sender: 'ai' as const, text: '로컬 MedDRA DB 조회 결과\n\n1. **구역** → 구역 (`LLT 10028813`)',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched' as const, terms: ['구역'] },
      },
    ];
    const thread: ChatThread = {
      id: 'thread_followup', caseId: curCase.id, title: '합성 MedDRA 대화', updatedAt: '', messages: initialMessages,
    };
    const calls: string[] = [];
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query: string) => {
      calls.push(query);
      return meddraRows.filter((row) => row.term.includes(query) || row.code === query);
    });
    const commitMessagesToThread = vi.fn();
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
      commitMessagesToThread,
    });

    await act(async () => {
      await result.current.handleSendChat('오심은?', []);
    });
    expect(calls[0]).toBe('오심');
    const aiMessages = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as Array<{ sender: string; meddraLookup?: { terms: string[] } }>)
      .filter((message) => message.sender === 'ai');
    const firstAi = aiMessages[aiMessages.length - 1];
    expect(firstAi?.meddraLookup?.terms).toEqual(['오심']);

    thread.messages = [
      ...initialMessages,
      ...commitMessagesToThread.mock.calls.flatMap((call) => call[1] as typeof initialMessages),
    ];
    calls.length = 0;
    await act(async () => {
      await result.current.handleSendChat('구역 찾아봐', []);
    });
    expect(calls[0]).toBe('구역');
  });

  test('does not inherit a lookup across a report switch, new conversation, or edited message', async () => {
    const curCase = makeCase();
    const oldThread: ChatThread = {
      id: 'thread_other_case', caseId: 'other_case', title: '', updatedAt: '',
      messages: [{
        id: 'a1', sender: 'ai', text: '로컬 MedDRA DB 조회 결과', meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched', terms: ['구역'] },
      }],
    };
    const search = vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });

    const switched = setup({
      curCase,
      chatThreadsRef: { current: [oldThread] },
      activeThreadIdRef: { current: oldThread.id },
    });
    await act(async () => {
      await switched.result.current.handleSendChat('오심은?', []);
    });
    expect(search).not.toHaveBeenCalled();
    switched.unmount();

    const sameCaseThread: ChatThread = {
      id: 'thread_same_case', caseId: curCase.id, title: '', updatedAt: '',
      messages: [{
        id: 'a1', sender: 'ai', text: '로컬 MedDRA DB 조회 결과', meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched', terms: ['구역'] },
      }],
    };
    const edited = setup({
      curCase,
      chatThreadsRef: { current: [sameCaseThread] },
      activeThreadIdRef: { current: sameCaseThread.id },
    });
    await act(async () => {
      await edited.result.current.handleSendChat('오심은?', [], [], [], { editedMessageId: 'a1' });
    });
    expect(search).not.toHaveBeenCalled();
  });

  test('keeps thanks and document requests on their normal chat paths', async () => {
    const curCase = makeCase();
    const thread: ChatThread = {
      id: 'thread_general', caseId: curCase.id, title: '합성 대화', updatedAt: '',
      messages: [{
        id: 'a1', sender: 'ai', text: '로컬 MedDRA DB 조회 결과', meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched', terms: ['구역'] },
      }],
    };
    const search = vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
    });

    await act(async () => {
      await result.current.handleSendChat('고마워', []);
    });
    expect(search).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('본문 요약해줘', []);
    });
    expect(search).not.toHaveBeenCalled();
  });

  test('saves a global rule once and keeps a replay request conversational without MedDRA search', async () => {
    const curCase = makeCase();
    const initialMessages = [
      { id: 'u1', sender: 'user' as const, text: '구역 메드라 코드 알려줘', meta: '' },
      {
        id: 'a1', sender: 'ai' as const, text: '로컬 MedDRA DB 조회 결과\n\n1. **구역** → 구역 (`LLT 10028813`)',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched' as const, terms: ['구역'] },
      },
    ];
    const thread: ChatThread = {
      id: 'thread_rule_replay', caseId: curCase.id, title: '합성 MedDRA 대화', updatedAt: '', messages: initialMessages,
    };
    const searchCalls: string[] = [];
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query: string) => {
      searchCalls.push(query);
      return meddraRows.filter((row) => row.term.includes(query) || row.code === query);
    });
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const updateReportConfig = vi.fn();
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
      updateReportConfig,
    });

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 해줘', []);
    });
    expect(searchCalls).toEqual([]);
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const savedConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(savedConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 해줘', enabled: true }),
    ]));

    await act(async () => {
      await result.current.handleSendChat('이전 답변 다시 보여줘', []);
    });
    expect(searchCalls).toEqual([]);
    expect(updateReportConfig).toHaveBeenCalledTimes(1);

    // 같은 자리에서 용어 질문은 여전히 새 용어를 조회한다.
    await act(async () => {
      await result.current.handleSendChat('오심은?', []);
    });
    expect(searchCalls[0]).toBe('오심');

    searchCalls.length = 0;
    await act(async () => {
      await result.current.handleSendChat('구역 찾아봐', []);
    });
    expect(searchCalls[0]).toBe('구역');
  });

  test('sends both terms of an explicit multi-term request even after a prior lookup', async () => {
    const curCase = makeCase();
    const initialMessages = [
      { id: 'u1', sender: 'user' as const, text: '구역 메드라 코드 알려줘', meta: '' },
      {
        id: 'a1', sender: 'ai' as const, text: '로컬 MedDRA DB 조회 결과\n\n1. **구역** → 구역 (`LLT 10028813`)',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched' as const, terms: ['구역'] },
      },
    ];
    const thread: ChatThread = {
      id: 'thread_multi', caseId: curCase.id, title: '합성 MedDRA 대화', updatedAt: '', messages: initialMessages,
    };
    const calls: string[] = [];
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    // 일치 항목이 없어도 각 검색어가 조회기에 한 번씩 도착하는지 본다.
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query: string) => {
      calls.push(query);
      return [];
    });
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '{"items":[]}', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
    });

    await act(async () => {
      await result.current.handleSendChat('구역 메드라 코드, 오심 메드라 코드 알려줘', []);
    });
    // 두 검색어가 각각 실제 조회기에 한 번씩 도착해야 한다.
    expect(calls).toEqual(['구역', '오심']);
  });

  test('explains the same recorded no-match twice without recording a success', async () => {
    const curCase = makeCase();
    const initialMessages = [
      { id: 'u1', sender: 'user' as const, text: '없는용어 메드라 코드 알려줘', meta: '' },
      {
        id: 'a1', sender: 'ai' as const, text: '로컬 MedDRA DB 조회 결과\n\n로컬 DB 일치 항목 없음',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'no-match' as const, terms: ['없는용어'] },
      },
    ];
    const thread: ChatThread = {
      id: 'thread_explain', caseId: curCase.id, title: '합성 MedDRA 대화', updatedAt: '', messages: initialMessages,
    };
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const commitMessagesToThread = vi.fn();
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
      commitMessagesToThread,
    });

    await act(async () => {
      await result.current.handleSendChat('왜 조회가 안 되지?', []);
    });
    const firstAiMessages = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as Array<{ sender: string; text: string; meddraLookup?: { outcome: string } }>)
      .filter((message) => message.sender === 'ai');
    const firstAi = firstAiMessages[firstAiMessages.length - 1];
    expect(firstAi?.text).toContain('일치 항목을 찾지 못했습니다');
    expect(firstAi?.meddraLookup?.outcome).toBe('no-match');

    thread.messages = [
      ...initialMessages,
      ...commitMessagesToThread.mock.calls.flatMap((call) => call[1] as typeof initialMessages),
    ];
    commitMessagesToThread.mockClear();
    await act(async () => {
      await result.current.handleSendChat('왜 조회가 안 되지?', []);
    });
    const secondAiMessages = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as Array<{ sender: string; text: string; meddraLookup?: { outcome: string } }>)
      .filter((message) => message.sender === 'ai');
    const secondAi = secondAiMessages[secondAiMessages.length - 1];
    expect(secondAi?.text).toContain('일치 항목을 찾지 못했습니다');
    expect(secondAi?.text).not.toContain('결과가 있었습니다');
    expect(send).not.toHaveBeenCalled();
  });

  test('handles multi-turn MedDRA follow-ups, 8-digit code verification, recheck, and comparative LLM context', async () => {
    const curCase = makeCase({ id: 'case_meddra_multiturn' });
    const thread: ChatThread = {
      id: 'thread_meddra_multiturn',
      caseId: curCase.id,
      title: '합성 MedDRA 연속 대화',
      updatedAt: '',
      messages: [],
    };
    const dbRows = [
      { code: '10018473', term: '당뇨', ptCode: '10018473', currency: 'Y', lang: 'ko' },
      { code: '10018473', term: 'Glycosuria', ptCode: '10018473', currency: 'Y', lang: 'en' },
      { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
      { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
      { code: '10037087', term: '소양감', ptCode: '10037087', currency: 'Y', lang: 'ko' },
      { code: '10037087', term: 'Pruritus', ptCode: '10037087', currency: 'Y', lang: 'en' },
      { code: '10023084', term: '가려움', ptCode: '10037087', currency: 'Y', lang: 'ko' },
      { code: '10023084', term: 'Itching', ptCode: '10037087', currency: 'Y', lang: 'en' },
    ];
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 90099, enCount: 90099, totalCount: 180198 });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (q: string) =>
      dbRows.filter((row) => row.term.toLowerCase().includes(q.toLowerCase()) || row.code === q),
    );
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '10023084는 10037087의 LLT입니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const commitMessagesToThread = vi.fn((_tid: string, nextMessages: ChatThread['messages']) => {
      thread.messages = nextMessages;
    });
    const { result } = setup({
      curCase,
      chatThreadsRef: { current: [thread] },
      activeThreadIdRef: { current: thread.id },
      commitMessagesToThread,
    });

    const lastMsg = () => thread.messages[thread.messages.length - 1];

    await act(async () => {
      await result.current.handleSendChat('Past History\n당뇨\n메드라 코드 알려줘', []);
    });
    expect(lastMsg()?.text).toContain('당뇨병 (10012601) | Diabetes mellitus');
    expect(lastMsg()?.text).toContain('당뇨 (10018473) | Glycosuria');
    expect(lastMsg()?.text).not.toContain('Past History');

    await act(async () => {
      await result.current.handleSendChat('가려움증', []);
    });
    expect(lastMsg()?.meta).toBe('로컬 MedDRA 조회');
    expect(lastMsg()?.text).toContain('10023084');
    expect(lastMsg()?.text).toContain('10037087');

    await act(async () => {
      await result.current.handleSendChat('가려움 (10023084) 이거는?', []);
    });
    expect(lastMsg()?.text).toContain('가려움 (10023084) | Itching');

    await act(async () => {
      await result.current.handleSendChat('확인해보라고', []);
    });
    expect(lastMsg()?.text).toContain('가려움 (10023084) | Itching');
    expect(send).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('10023084랑 10037087 차이 알려줘', []);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('가려움 (10023084) | Itching [상위 PT: 10037087]');
  });
});

describe('useAiWorkflow H18 regression invariants', () => {
  test('ask mode keeps write-like phrasing read-only without mutating the document', async () => {
    const updateCaseById = vi.fn();
    const callAiWithAdrJsonRetry = vi.fn();
    const sendChatRequest = vi.fn(async () => ({
      ok: true as const,
      data: {
        reply: '```adr-update\n{"detail":"질문 모드에서 문서에 쓰여선 안 됨"}\n```\n설명입니다.',
        providerUsed: 'OpenAI',
        phiMasked: true,
      },
    }));

    const { result } = setup({
      chatScope: 'ask',
      updateCaseById,
      callAiWithAdrJsonRetry,
      sendChatRequest,
    });

    await act(async () => {
      await result.current.handleSendChat('이 내용을 보고서 상세내용에 바로 작성해줘', [], [], []);
    });

    expect(callAiWithAdrJsonRetry).not.toHaveBeenCalled();
    expect(sendChatRequest).toHaveBeenCalledTimes(1);
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('blocks A4 mutation and notifies cancellation when clinical send is declined before PHI approval', async () => {
    const updateCaseById = vi.fn();
    const showToast = vi.fn();
    const callAiWithAdrJsonRetry = vi.fn(async (): Promise<AdrJsonRetryResult> => ({
      live: {
        ok: false,
        offlinePreview: false,
        phiCancelled: true,
        error: '외부 전송 취소',
      },
      parsed: null,
    }));

    const { result } = setup({
      chatScope: 'write',
      updateCaseById,
      showToast,
      callAiWithAdrJsonRetry,
    });

    await act(async () => {
      await result.current.handleSendChat('보고서 상세내용을 새로 작성해줘', [], [], []);
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
  });

  test('blocks late clinical chat write result after switching to another document', async () => {
    let resolveAi!: (value: AdrJsonRetryResult) => void;
    const callAiWithAdrJsonRetry = vi.fn(
      () => new Promise<AdrJsonRetryResult>((resolve) => { resolveAi = resolve; }),
    );
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();
    const blankCase = createBlankCase();
    const curCaseIdRef = { current: blankCase.id };

    const { result } = setup({
      curCase: blankCase,
      curCaseIdRef,
      chatScope: 'write',
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 상세내용을 새로 작성해줘', [], [], []);
    });
    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(1);
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);

    curCaseIdRef.current = 'other_case';
    await act(async () => {
      resolveAi({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"다른 문서로 간 뒤 도착한 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '작성 완료',
          data: { detail: '다른 문서로 간 뒤 도착한 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining('A4 보고서'));
  });

  test('blocks late clinical chat write result after switching conversation thread', async () => {
    let resolveAi!: (value: AdrJsonRetryResult) => void;
    const callAiWithAdrJsonRetry = vi.fn(
      () => new Promise<AdrJsonRetryResult>((resolve) => { resolveAi = resolve; }),
    );
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const blankCase = createBlankCase();
    const activeThreadIdRef = { current: 't_first' };

    const { result } = setup({
      curCase: blankCase,
      activeThreadIdRef,
      chatScope: 'write',
      updateCaseById,
      commitMessagesToThread,
      callAiWithAdrJsonRetry,
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 상세내용을 새로 작성해줘', [], [], []);
    });
    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(1);
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);

    activeThreadIdRef.current = 't_second';
    await act(async () => {
      resolveAi({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"다른 대화로 전환된 뒤 도착한 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '작성 완료',
          data: { detail: '다른 대화로 전환된 뒤 도착한 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);
  });

  test('blocks late review-mode chat result after switching conversation thread', async () => {
    let resolveCausality!: (next: AdrCase) => void;
    const applyCaseCausalityFromFacts = vi.fn(
      () => new Promise<AdrCase>((resolve) => { resolveCausality = resolve; }),
    );
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const setPendingStepConfirm = vi.fn();
    const activeThreadIdRef = { current: 't_review_1' };

    const { result, curCase } = setup({
      activeThreadIdRef,
      chatScope: 'review',
      updateCaseById,
      commitMessagesToThread,
      setPendingStepConfirm,
      applyCaseCausalityFromFacts,
      callAiWithAdrJsonRetry: vi.fn(async (): Promise<AdrJsonRetryResult> => ({
        live: { ok: false, offlinePreview: true },
        parsed: null,
      })),
    });

    let pendingSend!: Promise<void>;
    await act(async () => {
      pendingSend = result.current.handleSendChat('현재 보고서를 리뷰해줘', [], [], []);
      await vi.waitFor(() => expect(applyCaseCausalityFromFacts).toHaveBeenCalledTimes(1));
    });

    activeThreadIdRef.current = 't_review_2';
    await act(async () => {
      resolveCausality(curCase);
      await pendingSend;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(setPendingStepConfirm).not.toHaveBeenCalled();
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);
  });

  test('blocks late edit-mode chat commit and step confirm after switching document', async () => {
    let resolveAi!: (value: AdrJsonRetryResult) => void;
    const callAiWithAdrJsonRetry = vi.fn(
      () => new Promise<AdrJsonRetryResult>((resolve) => { resolveAi = resolve; }),
    );
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const setPendingStepConfirm = vi.fn();
    const curCaseIdRef = { current: '' };

    const { result, curCase } = setup({
      curCaseIdRef,
      chatScope: 'edit',
      curStep: 1,
      updateCaseById,
      commitMessagesToThread,
      setPendingStepConfirm,
      callAiWithAdrJsonRetry,
    });
    curCaseIdRef.current = curCase.id;

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 본문을 첨삭해줘', [], [], []);
    });
    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(1);
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);

    curCaseIdRef.current = 'other_case';
    await act(async () => {
      resolveAi({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"다른 문서로 전환 뒤 도착한 첨삭"}\n```\n첨삭 완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '첨삭 완료',
          data: { detail: '다른 문서로 전환 뒤 도착한 첨삭' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(setPendingStepConfirm).not.toHaveBeenCalled();
    expect(commitMessagesToThread).toHaveBeenCalledTimes(1);
  });

  test('preserves direct user edits on title/detail and retains writingNotes when late AI write result arrives', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const callAiWithAdrJsonRetry = vi.fn(() => aiDeferred.promise);
    const notes = [{ id: 'note_1', text: '보존할 사용자 메모' }];
    let caseStore = makeCase({
      id: 'case_conflict_both',
      title: '요청 당시 제목',
      detail: '요청 당시 본문',
      writingNotes: notes,
    });
    const curCaseIdRef = { current: caseStore.id };
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      caseStore = updater(caseStore);
    });
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();

    const { result } = setup({
      curCase: caseStore,
      curCaseIdRef,
      getCaseById: () => caseStore,
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
      chatScope: 'write',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 제목과 상세내용을 새로 작성해줘', [], [], []);
    });
    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(1);

    // While AI write request is in flight, user directly edits title and detail on the same document.
    caseStore = {
      ...caseStore,
      title: '사용자가 직접 고친 제목',
      detail: '사용자가 직접 고친 본문',
    };

    await act(async () => {
      aiDeferred.resolve({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"늦게 온 AI 제목","detail":"늦게 온 AI 본문"}\n```\n작성 완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '작성 완료',
          data: { title: '늦게 온 AI 제목', detail: '늦게 온 AI 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(caseStore.title).toBe('사용자가 직접 고친 제목');
    expect(caseStore.detail).toBe('사용자가 직접 고친 본문');
    expect(caseStore.writingNotes).toEqual(notes);
    expect(updateCaseById).not.toHaveBeenCalled();

    const aiReply = commitMessagesToThread.mock.calls.flatMap((call) => call[1]).find((m) => m.sender === 'ai');
    expect(aiReply?.text).toContain('제목, 상세내용');
    expect(aiReply?.text).toMatch(/미반영|반영하지|덮어쓰지/);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/제목, 상세내용/));
  });

  test('preserves user-edited detail during 1x empty-detail retry while keeping unconflicted title and writingNotes', async () => {
    const retryDeferred = deferred<AdrJsonRetryResult>();
    const notes = [{ id: 'note_retry', text: '재요청 메모 보존' }];
    let caseStore = makeCase({
      id: 'case_conflict_retry',
      title: '초기 제목',
      detail: '',
      isBlank: true,
      writingNotes: notes,
    });
    const curCaseIdRef = { current: caseStore.id };
    const callAiWithAdrJsonRetry = vi
      .fn()
      .mockResolvedValueOnce({
        live: {
          ok: true,
          data: { reply: '핵심 내용 요약입니다.', providerUsed: 'OpenAI', phiMasked: true },
        },
        parsed: {
          ok: true,
          cleanReply: '핵심 내용 요약입니다.',
          data: {},
          warnings: [],
        },
      } as AdrJsonRetryResult)
      .mockImplementationOnce(() => retryDeferred.promise);
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      caseStore = updater(caseStore);
    });
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();

    const { result } = setup({
      curCase: caseStore,
      curCaseIdRef,
      getCaseById: () => caseStore,
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
      chatScope: 'write',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat(longSyntheticEmr(), [], [], []);
    });
    await vi.waitFor(() => expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(2));

    // User directly fills detail while empty-detail retry is running; title remains untouched.
    caseStore = {
      ...caseStore,
      detail: '재요청 중 사용자가 직접 입력한 본문',
    };

    await act(async () => {
      retryDeferred.resolve({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"AI가 만든 제목","detail":"AI 재요청 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '완료',
          data: { title: 'AI가 만든 제목', detail: 'AI 재요청 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(caseStore.detail).toBe('재요청 중 사용자가 직접 입력한 본문');
    expect(caseStore.title).toBe('AI가 만든 제목');
    expect(caseStore.writingNotes).toEqual(notes);

    const aiReply = commitMessagesToThread.mock.calls.flatMap((call) => call[1]).find((m) => m.sender === 'ai');
    expect(aiReply?.text).toContain('제목');
    expect(aiReply?.text).toContain('상세내용');
    expect(aiReply?.text).toMatch(/미반영|유지/);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/상세내용/));
  });

  const makeOriginThreadStore = (caseId: string, threadId: string, title: string) => {
    const originThread: ChatThread = {
      id: threadId,
      caseId,
      title,
      updatedAt: '2026-12-05',
      messages: [],
    };
    const chatThreadsRef = { current: [originThread] };
    const activeThreadIdRef = { current: originThread.id };
    const commitMessagesToThread = vi.fn((id: string, nextMessages: ChatThread['messages']) => {
      const rest = chatThreadsRef.current.filter((t) => t.id !== id);
      chatThreadsRef.current = [{ ...originThread, id, messages: nextMessages }, ...rest];
    });
    return { chatThreadsRef, activeThreadIdRef, commitMessagesToThread };
  };

  test('delivers late read-only question reply to originating thread after switching to another document', async () => {
    const sendDeferred = deferred<Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>>();
    const sendChatRequest = vi.fn(() => sendDeferred.promise);
    const originCase = makeCase({ id: 'case_origin', title: '원래 문서', detail: '원래 본문' });
    const curCaseIdRef = { current: originCase.id };
    const { chatThreadsRef, activeThreadIdRef, commitMessagesToThread } = makeOriginThreadStore(
      originCase.id,
      'thread_origin',
      '원래 대화',
    );
    const updateCaseById = vi.fn();
    const setPendingStepConfirm = vi.fn();

    const { result } = setup({
      curCase: originCase,
      curCaseIdRef,
      chatThreadsRef,
      activeThreadIdRef,
      commitMessagesToThread,
      updateCaseById,
      setPendingStepConfirm,
      sendChatRequest,
      chatScope: 'ask',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('이 약물의 이상반응 주의사항 알려줘', [], [], []);
    });
    await vi.waitFor(() => expect(sendChatRequest).toHaveBeenCalledTimes(1));

    // Switch to another document & thread before the read-only answer arrives.
    curCaseIdRef.current = 'case_other';
    activeThreadIdRef.current = 'thread_other';

    await act(async () => {
      sendDeferred.resolve({
        ok: true,
        data: { reply: '원래 대화에 남아야 할 주의사항 답변입니다.', providerUsed: 'OpenAI', phiMasked: true },
      });
      await pendingSend;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(setPendingStepConfirm).not.toHaveBeenCalled();
    expect(curCaseIdRef.current).toBe('case_other');
    expect(activeThreadIdRef.current).toBe('thread_other');
    expect(chatThreadsRef.current.find((t) => t.id === 'thread_origin')?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sender: 'ai', text: '원래 대화에 남아야 할 주의사항 답변입니다.' }),
      ]),
    );
  });

  test('delivers late MedDRA read-only lookup reply to originating thread after switching to another document', async () => {
    const statusSpy = vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
      koCount: 90099,
      enCount: 0,
      totalCount: 90099,
    });
    const searchDeferred = deferred<Awaited<ReturnType<typeof tauriMeddra.searchMeddraSafe>>>();
    const searchSpy = vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(() => searchDeferred.promise);
    try {
      const originCase = makeCase({ id: 'case_meddra_origin', title: '원래 메드라 문서', detail: '' });
      const curCaseIdRef = { current: originCase.id };
      const { chatThreadsRef, activeThreadIdRef, commitMessagesToThread } = makeOriginThreadStore(
        originCase.id,
        'thread_meddra_origin',
        '메드라 대화',
      );
      const updateCaseById = vi.fn();

      const { result } = setup({
        curCase: originCase,
        curCaseIdRef,
        chatThreadsRef,
        activeThreadIdRef,
        commitMessagesToThread,
        updateCaseById,
        chatScope: 'ask',
      });

      let pendingSend!: Promise<void>;
      act(() => {
        pendingSend = result.current.handleSendChat('두드러기 메드라 코드 알려줘', [], [], []);
      });
      await vi.waitFor(() => expect(searchSpy).toHaveBeenCalled());

      curCaseIdRef.current = 'case_other';
      activeThreadIdRef.current = 'thread_other';

      await act(async () => {
        searchDeferred.resolve([
          { code: '10046735', term: '두드러기', ptCode: '10046735', currency: 'Y', lang: 'ko' },
        ]);
        await pendingSend;
      });

      expect(updateCaseById).not.toHaveBeenCalled();
      expect(chatThreadsRef.current.find((t) => t.id === 'thread_meddra_origin')?.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sender: 'ai', text: expect.stringContaining('10046735') }),
        ]),
      );
    } finally {
      statusSpy.mockRestore();
      searchSpy.mockRestore();
    }
  });

  test('prioritizes phiCancelled when 2nd PHI confirmation on empty-detail retry is rejected', async () => {
    const callAiWithAdrJsonRetry = vi
      .fn()
      .mockResolvedValueOnce({
        live: {
          ok: true,
          data: { reply: '채팅 답변만 작성했습니다.', providerUsed: 'OpenAI', phiMasked: true },
        },
        parsed: {
          ok: true,
          cleanReply: '채팅 답변만 작성했습니다.',
          data: { title: '첫 응답 제목' },
          warnings: [],
        },
      } as AdrJsonRetryResult)
      .mockResolvedValueOnce({
        live: {
          ok: false,
          offlinePreview: false,
          phiCancelled: true,
          error: '사용자가 외부 전송을 취소했습니다.',
        },
        parsed: null,
      } as AdrJsonRetryResult);
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();
    const blankCase = makeCase({ id: 'case_retry_phi', title: '', detail: '', isBlank: true });

    const { result } = setup({
      curCase: blankCase,
      chatScope: 'write',
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
    });

    await act(async () => {
      await result.current.handleSendChat(longSyntheticEmr(), [], [], []);
    });

    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(2);
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
    expect(showToast).not.toHaveBeenCalledWith('AI 응답에 보고서 본문이 없어 문서에 반영되지 않았습니다.');

    const committed = commitMessagesToThread.mock.calls.flatMap((call) => call[1]);
    expect(committed.some((m) => m.sender === 'ai' && m.text.includes('반영하지 않았습니다'))).toBe(false);
  });

  test('preserves user-edited title while applying unconflicted detail and writingNotes', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const callAiWithAdrJsonRetry = vi.fn(() => aiDeferred.promise);
    const notes = [{ id: 'note_title', text: '제목 충돌 시 메모 유지' }];
    let caseStore = makeCase({
      id: 'case_conflict_title_only',
      title: '원래 제목',
      detail: '원래 본문',
      writingNotes: notes,
    });
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      caseStore = updater(caseStore);
    });
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();

    const { result } = setup({
      curCase: caseStore,
      getCaseById: () => caseStore,
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
      chatScope: 'write',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 제목과 상세내용 새로 작성해줘', [], [], []);
    });

    caseStore = {
      ...caseStore,
      title: '사용자가 수정한 제목',
    };

    await act(async () => {
      aiDeferred.resolve({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"AI 제목","detail":"AI 새 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '완료',
          data: { title: 'AI 제목', detail: 'AI 새 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(caseStore.title).toBe('사용자가 수정한 제목');
    expect(caseStore.detail).toBe('AI 새 본문');
    expect(caseStore.writingNotes).toEqual(notes);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/상세내용.*제목|제목/));
  });

  test('reconciles toast and chat reply when user edits detail after getCaseById check and before updateCaseById updater runs', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const callAiWithAdrJsonRetry = vi.fn(() => aiDeferred.promise);
    const notes = [{ id: 'note_race', text: '업데이터 경합 시 메모 유지' }];
    let caseStore = makeCase({
      id: 'case_updater_race_partial',
      title: '요청 시 제목',
      detail: '요청 시 본문',
      writingNotes: notes,
    });
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      // User edit lands right after sendClinicalChatWithRetry's getCaseById check
      // and right before updateCaseById's updater executes.
      caseStore = { ...caseStore, detail: '직전에 직접 수정한 본문' };
      caseStore = updater(caseStore);
    });
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();

    const { result } = setup({
      curCase: caseStore,
      getCaseById: () => caseStore,
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
      chatScope: 'write',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 제목과 상세내용을 새로 작성해줘', [], [], []);
    });

    await act(async () => {
      aiDeferred.resolve({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"AI 새 제목","detail":"AI 새 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '완료',
          data: { title: 'AI 새 제목', detail: 'AI 새 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(caseStore.title).toBe('AI 새 제목');
    expect(caseStore.detail).toBe('직전에 직접 수정한 본문');
    expect(caseStore.writingNotes).toEqual(notes);
    expect(showToast).not.toHaveBeenCalledWith('A4 보고서(제목, 상세내용)에 반영했습니다.');
    expect(showToast).toHaveBeenCalledWith('A4 보고서(제목)에 반영했고, 직접 수정한 상세내용 항목은 유지했습니다.');

    const aiReply = commitMessagesToThread.mock.calls.flatMap((call) => call[1]).find((m) => m.sender === 'ai');
    expect(aiReply?.text).not.toContain('제목, 상세내용 항목을 보고서에 반영했습니다.');
    expect(aiReply?.text).toContain('제목 항목을 보고서에 반영했습니다.');
    expect(aiReply?.text).toContain('상세내용');
    expect(aiReply?.text).toMatch(/미반영|유지/);
  });

  test('reconciles toast and chat reply when all targeted fields conflict right before updateCaseById updater runs', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const callAiWithAdrJsonRetry = vi.fn(() => aiDeferred.promise);
    let caseStore = makeCase({
      id: 'case_updater_race_all',
      title: '요청 시 제목',
      detail: '요청 시 본문',
    });
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      caseStore = { ...caseStore, detail: '업데이터 직전 직접 수정한 본문' };
      caseStore = updater(caseStore);
    });
    const commitMessagesToThread = vi.fn();
    const showToast = vi.fn();

    const { result } = setup({
      curCase: caseStore,
      getCaseById: () => caseStore,
      updateCaseById,
      commitMessagesToThread,
      showToast,
      callAiWithAdrJsonRetry,
      chatScope: 'write',
    });

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.handleSendChat('보고서 본문을 새로 작성해줘', [], [], []);
    });

    await act(async () => {
      aiDeferred.resolve({
        live: {
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"AI 새 본문"}\n```\n완료',
            providerUsed: 'OpenAI',
            phiMasked: true,
          },
        },
        parsed: {
          ok: true,
          cleanReply: '완료',
          data: { detail: 'AI 새 본문' },
          warnings: [],
        },
      });
      await pendingSend;
    });

    expect(caseStore.detail).toBe('업데이터 직전 직접 수정한 본문');
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining('A4 보고서'));
    expect(showToast).toHaveBeenCalledWith('직접 수정한 상세내용 항목이 있어 AI 결과를 문서에 반영하지 않았습니다.');

    const aiReply = commitMessagesToThread.mock.calls.flatMap((call) => call[1]).find((m) => m.sender === 'ai');
    expect(aiReply?.text).toContain('직접 수정하신 상세내용');
    expect(aiReply?.text).toContain('반영하지 않았습니다');
    expect(aiReply?.text).toContain('> 완료');
    expect(aiReply?.text).not.toContain('\n\n완료');
  });

  test('skipped conflicting AI write preserves existing workspace undo/redo history', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const callAiWithAdrJsonRetry = vi.fn(() => aiDeferred.promise);
    const seedCase = makeCase({ id: 'case_undo_redo_conflict', title: '초기 제목', detail: '초기 본문' });
    const showToast = vi.fn();

    const { result } = renderHook(() => {
      const ws = useCaseWorkspace({ autosaveOn: false, view: 'editor', showToast });
      const curCaseIdRef = { current: ws.curCase.id };
      const updateCaseById: UseAiWorkflowOptions['updateCaseById'] = (id, updater, pushUndo, appliedQuestionId) => {
        if (pushUndo) {
          // Simulate a synchronous user edit batched right before updateCaseById's updater executes.
          ws.updateCaseById(id, (prev) => ({ ...prev, detail: 'AI 대기 중 업데이터 직전 사용자 수정' }), false);
        }
        ws.updateCaseById(id, updater, pushUndo, appliedQuestionId);
      };
      const workflow = useAiWorkflow({
        curCase: ws.curCase,
        curCaseIdRef,
        getCaseById: ws.getCaseById,
        updateCaseById,
        policy: 'clinical',
        reportConfig: makeConfig(),
        userRefs: [],
        pathBCases: [],
        customDict: [],
        llmConfig: baseLlmConfig,
        providerStatuses: [],
        latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: makeConfig() } },
        writingSettings: DEFAULT_WRITING_SETTINGS,
        fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: ws.curCase.id, requestId: 0, queriedKeys: [], failedTargets: [] })),
        isLatestEvidenceRequest: () => true,
        chatThreadsRef: { current: [{ id: 't_undo', caseId: seedCase.id, title: '대화', updatedAt: '', messages: [] }] },
        activeThreadIdRef: { current: 't_undo' },
        messages: [],
        commitMessagesToThread: vi.fn(),
        activateThread: vi.fn(),
        pendingChoicePayloadsRef: { current: new Map() },
        reportScopedRulesRef: { current: {} },
        setReportScopedRules: vi.fn(),
        callAiWithAdrJsonRetry,
        sendChatRequest: vi.fn(),
        requestPhiConfirmationIfNeeded: vi.fn(async () => ({ proceed: true, extraMaskTerms: [] })),
        evaluationWorkSeq: { current: 0 },
        trackBackgroundWork: async (work) => work(),
        applyCaseCausalityFromFacts: async (target) => target,
        curStep: 1,
        chatScope: 'write',
        changeStep: vi.fn(),
        setPendingStepConfirm: vi.fn(),
        updateReportConfig: vi.fn(),
        showToast,
      });
      return { ws, workflow };
    });

    act(() => {
      result.current.ws.replaceCasesLocal([seedCase]);
      result.current.ws.setCurCaseId(seedCase.id);
    });
    act(() => {
      result.current.ws.updateCaseById(seedCase.id, (prev) => ({ ...prev, detail: '이전 편집 1' }), true);
    });
    act(() => {
      result.current.ws.updateCaseById(seedCase.id, (prev) => ({ ...prev, detail: '다시실행 대상 편집 2' }), true);
    });
    act(() => {
      result.current.ws.onUndo();
    });
    expect(result.current.ws.curCase.detail).toBe('이전 편집 1');

    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = result.current.workflow.handleSendChat('본문만 새로 작성해줘', [], [], []);
    });

    await act(async () => {
      aiDeferred.resolve({
        live: { ok: true, data: { reply: 'ok', providerUsed: 'OpenAI', phiMasked: false } } as unknown as AdrJsonRetryResult['live'],
        parsed: { ok: true as const, cleanReply: '완료', data: { detail: 'AI 덮어쓰기 시도' }, warnings: [] },
      });
      await pendingSend;
    });

    expect(result.current.ws.curCase.detail).toBe('AI 대기 중 업데이터 직전 사용자 수정');
    act(() => {
      result.current.ws.onRedo();
    });
    expect(result.current.ws.curCase.detail).toBe('다시실행 대상 편집 2');
    expect(showToast).not.toHaveBeenCalledWith('다시 실행할 항목이 없습니다.');
  });

  test('prioritizes phiCancelled via real usePhiGate when 2nd confirmation on empty-detail retry is rejected', async () => {
    const sendSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"본문 없이 검토의견만 응답"}\n```\n요약',
        providerUsed: 'OpenAI',
        phiMasked: true,
      },
    });
    const blank = makeCase({ detail: '', title: '', isBlank: true });
    const showToast = vi.fn();
    const updateCaseById = vi.fn();
    const commitMessagesToThread = vi.fn();
    const thread: ChatThread = {
      id: 'thread_real_phi',
      caseId: blank.id,
      title: '합성 대화',
      updatedAt: '2026-12-05',
      messages: [],
    };
    const { result } = renderHook(() => {
      const phiGate = usePhiGate({ llmConfig: cloudLlmConfig, providerStatuses: [] });
      const workflow = useAiWorkflow({
        curCase: blank,
        curCaseIdRef: { current: blank.id },
        getCaseById: (id) => (id === blank.id ? blank : undefined),
        updateCaseById,
        policy: 'clinical',
        reportConfig: makeConfig(),
        userRefs: [],
        pathBCases: [],
        customDict: [],
        llmConfig: cloudLlmConfig,
        providerStatuses: [],
        latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: makeConfig() } },
        writingSettings: DEFAULT_WRITING_SETTINGS,
        fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: blank.id, requestId: 0, queriedKeys: [], failedTargets: [] })),
        isLatestEvidenceRequest: () => true,
        chatThreadsRef: { current: [thread] },
        activeThreadIdRef: { current: thread.id },
        messages: [],
        commitMessagesToThread,
        activateThread: vi.fn(),
        pendingChoicePayloadsRef: { current: new Map() },
        reportScopedRulesRef: { current: {} },
        setReportScopedRules: vi.fn(),
        callAiWithAdrJsonRetry: phiGate.callAiWithAdrJsonRetry,
        sendChatRequest: phiGate.sendChatRequest,
        requestPhiConfirmationIfNeeded: phiGate.requestPhiConfirmationIfNeeded,
        evaluationWorkSeq: { current: 0 },
        trackBackgroundWork: async (work) => work(),
        applyCaseCausalityFromFacts: async (target) => target,
        curStep: 1,
        chatScope: 'write',
        changeStep: vi.fn(),
        setPendingStepConfirm: vi.fn(),
        updateReportConfig: vi.fn(),
        showToast,
      });
      return { phiGate, workflow };
    });

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = result.current.workflow.handleSendChat('가'.repeat(350), []);
    });
    expect(result.current.phiGate.pendingPhiConfirm).not.toBeNull();

    await act(async () => {
      result.current.phiGate.resolvePhiConfirmation({ proceed: true, extraMaskTerms: [] });
      await Promise.resolve();
    });
    expect(result.current.phiGate.pendingPhiConfirm).not.toBeNull();

    await act(async () => {
      result.current.phiGate.resolvePhiConfirmation({ proceed: false, extraMaskTerms: [] });
      await sendPromise;
    });

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(updateCaseById).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining('문서에 반영되지 않았습니다'));
  });

  test('preserves every conversation and late reply without a persisted thread cap', async () => {
    const slowAsk = deferred<tauriAi.LlmChatSafeResult>();
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockReturnValueOnce(slowAsk.promise);

    const caseA = makeCase({ id: 'case_thread_evict' });
    const persist = vi.fn();
    const { result } = renderHook(() => {
      const threads = useChatThreads(caseA.id, persist);
      const workflow = useAiWorkflow({
        curCase: caseA,
        curCaseIdRef: { current: caseA.id },
        getCaseById: () => caseA,
        updateCaseById: vi.fn(),
        policy: 'clinical',
        reportConfig: makeConfig(),
        userRefs: [],
        pathBCases: [],
        customDict: [],
        llmConfig: baseLlmConfig,
        providerStatuses: [],
        latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: makeConfig() } },
        writingSettings: DEFAULT_WRITING_SETTINGS,
        fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: caseA.id, requestId: 0, queriedKeys: [], failedTargets: [] })),
        isLatestEvidenceRequest: () => true,
        chatThreadsRef: threads.chatThreadsRef,
        activeThreadIdRef: threads.activeThreadIdRef,
        messages: threads.messages,
        commitMessagesToThread: threads.commitMessagesToThread,
        activateThread: threads.activateThread,
        pendingChoicePayloadsRef: threads.pendingChoicePayloadsRef,
        reportScopedRulesRef: { current: {} },
        setReportScopedRules: vi.fn(),
        callAiWithAdrJsonRetry: vi.fn(),
        sendChatRequest: vi.fn(async () => tauriAi.sendLlmChatSafe({
          config: baseLlmConfig,
          systemPrompt: 's',
          userPrompt: 'u',
          patientNames: [],
          extraMaskTerms: [],
          allowCloudImages: false,
          imagesBase64: [],
          injectStreamReviewBrief: false,
          authorizeAttempt: async () => ({ proceed: true }),
        })),
        requestPhiConfirmationIfNeeded: vi.fn(async () => ({ proceed: true, extraMaskTerms: [] })),
        evaluationWorkSeq: { current: 0 },
        trackBackgroundWork: async (work) => work(),
        applyCaseCausalityFromFacts: async (target) => target,
        curStep: 3,
        chatScope: 'ask',
        changeStep: vi.fn(),
        setPendingStepConfirm: vi.fn(),
        updateReportConfig: vi.fn(),
        showToast: vi.fn(),
      });
      return { threads, workflow };
    });

    const editedThreadId = 'thread_fork_1';
    act(() => {
      result.current.threads.activateThread(editedThreadId, []);
      result.current.threads.commitMessagesToThread(
        editedThreadId,
        [{ id: 'u_seed', sender: 'user', text: '시드 메시지', meta: '나 · 방금' }],
        { parentThreadId: 'parent_thread_0', sourceMessageId: 'msg_0', title: '수정본 원본 제목' },
      );
    });

    let slowSend!: Promise<void>;
    act(() => {
      slowSend = result.current.workflow.handleSendChat('첫 번째 읽기 전용 질문입니다.', []);
    });
    act(() => {
      result.current.threads.commitMessagesToThread(editedThreadId, [
        ...result.current.threads.chatThreadsRef.current.find((t) => t.id === editedThreadId)!.messages,
        { id: 'u_followup', sender: 'user', text: '대기 중 추가한 후속 질문', meta: '나 · 방금' },
      ]);
    });

    // Send many newer threads; the originating thread must remain persisted.
    act(() => {
      for (let i = 1; i <= 20; i += 1) {
        result.current.threads.commitMessagesToThread(`thread_other_${i}`, [
          { id: `u_${i}`, sender: 'user', text: `다른 대화 ${i}`, meta: '나 · 방금' },
        ]);
      }
    });
    expect(result.current.threads.chatThreadsRef.current.some((t) => t.id === editedThreadId)).toBe(true);

    await act(async () => {
      slowAsk.resolve({
        ok: true,
        data: { reply: '늦게 도착한 읽기 전용 답변입니다.', providerUsed: 'stub', phiMasked: false },
      });
      await slowSend;
    });

    const restored = result.current.threads.chatThreadsRef.current.find((t) => t.id === editedThreadId);
    expect(restored).toBeDefined();
    expect(restored?.parentThreadId).toBe('parent_thread_0');
    expect(restored?.sourceMessageId).toBe('msg_0');
    expect(restored?.messages.some((m) => m.text === '대기 중 추가한 후속 질문')).toBe(true);
    expect(restored?.messages.some((m) => m.text === '늦게 도착한 읽기 전용 답변입니다.')).toBe(true);
  });

  test('does not strand editBusy when a concurrent empty-case proofreading call returns early', async () => {
    const first = deferred<AdrJsonRetryResult>();
    const nonEmpty = makeCase({ id: 'case_nonempty', detail: '합성 약물 투여 후 발진.' });
    const emptyCase = makeCase({ id: 'case_empty', detail: '', rawEmr: '' });
    let activeCase = nonEmpty;
    const { result, rerender } = renderHook(
      ({ cur }: { cur: AdrCase }) =>
        useAiWorkflow({
          curCase: cur,
          curCaseIdRef: { current: cur.id },
          getCaseById: () => cur,
          updateCaseById: vi.fn(),
          policy: 'clinical',
          reportConfig: makeConfig(),
          userRefs: [],
          pathBCases: [],
          customDict: [],
          llmConfig: baseLlmConfig,
          providerStatuses: [],
          latestSettingsRef: { current: { writingSettings: DEFAULT_WRITING_SETTINGS, reportConfig: makeConfig() } },
          writingSettings: DEFAULT_WRITING_SETTINGS,
          fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: cur.id, requestId: 0, queriedKeys: [], failedTargets: [] })),
          isLatestEvidenceRequest: () => true,
          chatThreadsRef: { current: [] },
          activeThreadIdRef: { current: 'thread_edit_empty' },
          messages: [],
          commitMessagesToThread: vi.fn(),
          activateThread: vi.fn(),
          pendingChoicePayloadsRef: { current: new Map() },
          reportScopedRulesRef: { current: {} },
          setReportScopedRules: vi.fn(),
          callAiWithAdrJsonRetry: vi.fn(() => first.promise),
          sendChatRequest: vi.fn(),
          requestPhiConfirmationIfNeeded: vi.fn(async () => ({ proceed: true, extraMaskTerms: [] })),
          evaluationWorkSeq: { current: 0 },
          trackBackgroundWork: async (work) => work(),
          applyCaseCausalityFromFacts: async (target) => target,
          curStep: 2,
          chatScope: 'edit',
          changeStep: vi.fn(),
          setPendingStepConfirm: vi.fn(),
          updateReportConfig: vi.fn(),
          showToast: vi.fn(),
        }),
      { initialProps: { cur: activeCase } },
    );

    let firstRun!: ReturnType<typeof result.current.runEditProofread>;
    act(() => {
      firstRun = result.current.runEditProofread();
    });
    expect(result.current.editBusy).toBe(true);

    rerender({ cur: emptyCase });
    let emptyRun!: ReturnType<typeof result.current.runEditProofread>;
    await act(async () => {
      emptyRun = result.current.runEditProofread('채팅 첨삭', new AbortController().signal);
      await emptyRun;
    });

    await act(async () => {
      first.resolve({
        live: { ok: false, offlinePreview: false, error: '완료' } as unknown as AdrJsonRetryResult['live'],
        parsed: null,
      });
      await firstRun;
    });

    expect(result.current.editBusy).toBe(false);
  });

  test('does not return unregistered proofreading proposalCards when the case detail changed before commit', async () => {
    const aiDeferred = deferred<AdrJsonRetryResult>();
    const initialCase = makeCase({ id: 'case_edit_race', detail: '초기 합성 본문입니다.' });
    let storeCase = initialCase;
    const updateCaseById = vi.fn();
    const { result } = setup({
      curCase: initialCase,
      getCaseById: () => storeCase,
      updateCaseById,
      callAiWithAdrJsonRetry: vi.fn(() => aiDeferred.promise),
    });

    let editRun!: ReturnType<typeof result.current.runEditProofread>;
    act(() => {
      editRun = result.current.runEditProofread();
    });

    // User modifies detail while proofreading is in flight.
    storeCase = { ...initialCase, detail: '사용자가 수정한 최신 본문입니다.' };

    let editResult!: Awaited<ReturnType<typeof result.current.runEditProofread>>;
    await act(async () => {
      aiDeferred.resolve({
        live: { ok: true, data: { reply: 'ok', providerUsed: 'stub', phiMasked: false } } as unknown as AdrJsonRetryResult['live'],
        parsed: {
          ok: true,
          cleanReply: '첨삭 완료',
          data: {
            edits: [{ orig: '초기 합성', sugg: '교정된 합성', type: 'spell', desc: '맞춤법' }],
          },
          warnings: [],
        },
      });
      editResult = await editRun;
    });

    expect(updateCaseById).not.toHaveBeenCalled();
    expect(editResult.proposalCards).toBeUndefined();
    expect(editResult.cleanReply).toContain('다시 첨삭');
  });

  test('does not exclude pre-evidence target keys when the pre-evidence response was superseded', async () => {
    const caseLit = makeCase({
      id: 'case_lit_superseded',
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '', freq: '', interval: '',
        startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
      }],
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-11-02', endDate: '', timeNote: '',
        outcome: '회복중', sae: '비중대', action: '',
      }],
    });
    const fetchEvidenceForCase = vi.fn(async (_t: AdrCase, _s?: AbortSignal, _p?: unknown, excludeKeys?: Set<string>) => {
      if (excludeKeys === undefined && fetchEvidenceForCase.mock.calls.length === 1) {
        return {
          items: [{ role: '의심약', status: 'matched', quote: 'stale', sourceLabel: 'OpenFDA', url: 'https://example.invalid', drug: '합성약 A' }],
          caseId: caseLit.id,
          requestId: 1,
          queriedKeys: ['합성약 a::'],
          failedTargets: [{ key: '합성약 a::', drugQuery: '합성약 A', displayDrug: '합성약 A', reactionHint: '발진' }],
        };
      }
      return {
        items: [{ role: '의심약', status: 'matched', quote: 'fresh', sourceLabel: 'OpenFDA', url: 'https://example.invalid/fresh', drug: '합성약 A' }],
        caseId: caseLit.id,
        requestId: 2,
        queriedKeys: ['합성약 a::'],
        failedTargets: [],
      };
    });
    const isLatestEvidenceRequest = vi.fn((res: { requestId: number }) => res.requestId === 2);
    const { result } = setup({
      curCase: caseLit,
      fetchEvidenceForCase,
      isLatestEvidenceRequest,
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true, data: { reply: '```adr-update\n{}\n```', providerUsed: 'stub', phiMasked: false } } as unknown as AdrJsonRetryResult['live'],
        parsed: { ok: true as const, cleanReply: '검토 완료', data: {}, warnings: [] },
      })),
    });

    await act(async () => {
      await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(fetchEvidenceForCase).toHaveBeenCalledTimes(2);
    expect(fetchEvidenceForCase.mock.calls[1][3]).toBeUndefined();
  });

  test('keeps failedTargets from invalidated post-evidence for retry when still needed', async () => {
    const casePostFail = makeCase({
      id: 'case_post_fail_retry',
      suspectRows: [{
        drug: '합성약 B', kpicQuery: '', dose: '1', doseNote: '', freq: '', interval: '',
        startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
      }],
      adrRows: [{
        term: '두드러기', meddra: '', startDate: '2026-11-02', endDate: '', timeNote: '',
        outcome: '회복중', sae: '비중대', action: '',
      }],
    });
    const fetchEvidenceForCase = vi.fn(async () => ({
      items: [{ role: '의심약', status: 'matched', quote: 'stale', sourceLabel: 'OpenFDA', url: 'https://example.invalid', drug: '합성약 B' }],
      caseId: casePostFail.id,
      requestId: 1,
      queriedKeys: [],
      failedTargets: [{ key: '합성약 b::', drugQuery: '합성약 B', displayDrug: '합성약 B', reactionHint: '두드러기' }],
    }));
    const { result } = setup({
      curCase: casePostFail,
      fetchEvidenceForCase,
      isLatestEvidenceRequest: () => false,
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true, data: { reply: '```adr-update\n{}\n```', providerUsed: 'stub', phiMasked: false } } as unknown as AdrJsonRetryResult['live'],
        parsed: { ok: true as const, cleanReply: '검토 완료', data: {}, warnings: [] },
      })),
    });

    let reviewRes!: Awaited<ReturnType<typeof result.current.runReview>>;
    await act(async () => {
      reviewRes = await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(reviewRes.failedTargets).toEqual([
      expect.objectContaining({ key: '합성약 b::' }),
    ]);
  });
});
