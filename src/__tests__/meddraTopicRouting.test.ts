import { act, cleanup, renderHook } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriMeddra from '../services/tauri/meddra';
import { afterEach, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ChatThread, LlmConfig } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { useAiWorkflow, type UseAiWorkflowOptions } from '../workspace/useAiWorkflow';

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

function setup(curCase: AdrCase, thread: ChatThread) {
  const updateCaseById = vi.fn();
  const sendChatRequest = vi.fn(async (opts: Parameters<UseAiWorkflowOptions['sendChatRequest']>[0]) =>
    tauriAi.sendLlmChatSafe({
      config: llmConfig,
      systemPrompt: opts.systemPrompt,
      userPrompt: opts.userPrompt,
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
  };
  return { ...renderHook(() => useAiWorkflow(options)), updateCaseById };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('an unrelated drug-difference question after eight messages uses literature, not the old lookup', async () => {
  const curCase = makeCase({ id: 'case_meddra_boundary', title: '합성 경계', detail: '합성 본문' });
  const thread: ChatThread = {
    id: 'thread_meddra_boundary', caseId: curCase.id, title: '경계 대화', updatedAt: '',
    messages: [
      {
        id: 'a_old', sender: 'ai',
        text: '로컬 MedDRA DB 조회 결과\n1. **가려움** → 가려움 (10023084) | Itching',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched', terms: ['가려움'] },
      },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `filler_${index}`,
        sender: index % 2 === 0 ? 'user' as const : 'ai' as const,
        text: index % 2 === 0 ? '오늘 날씨 어때?' : '일반 답변입니다.',
        meta: '',
      })),
    ],
  };
  const statusSpy = vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
    koCount: 90099, enCount: 0, totalCount: 90099,
  });
  const fetchLit = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe');
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true,
    data: { reply: '문헌 근거를 확인했습니다.', providerUsed: 'stub', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const { result } = setup(curCase, thread);

  await act(async () => {
    await result.current.handleSendChat('ibuprofen과 aspirin 부작용 차이를 알려줘', []);
  });

  expect(statusSpy).not.toHaveBeenCalled();
  expect(fetchLit).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  const prompt = send.mock.calls[0][0].systemPrompt;
  expect(prompt).toContain('[의학 출처 확인]');
  expect(prompt).not.toContain('[로컬 MedDRA DB 조회 결과');
});

test('an immediate MedDRA comparison asks the AI with prior-code prompt context without changing the document', async () => {
  const curCase = makeCase({ id: 'case_meddra_compare', title: '합성 비교', detail: '합성 본문' });
  const thread: ChatThread = {
    id: 'thread_meddra_compare', caseId: curCase.id, title: '비교 대화', updatedAt: '',
    messages: [{
      id: 'a_old', sender: 'ai',
      text: '로컬 MedDRA DB 조회 결과\n1. **가려움** → 가려움 (10023084) | Itching',
      meta: '로컬 MedDRA 조회',
      meddraLookup: { outcome: 'matched', terms: ['가려움'] },
    }],
  };
  const statusSpy = vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
    koCount: 90099, enCount: 0, totalCount: 90099,
  });
  vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([
    { code: '10023084', term: '가려움', ptCode: '10037087', currency: 'Y', lang: 'ko' },
    { code: '10037087', term: '소양감', ptCode: '10037087', currency: 'Y', lang: 'ko' },
  ]);
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true,
    data: { reply: '비교 답변입니다.', providerUsed: 'stub', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const { result, updateCaseById } = setup(curCase, thread);

  await act(async () => {
    await result.current.handleSendChat('둘 중 어느 쪽이 더 적절해?', []);
  });

  expect(statusSpy).toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 MedDRA DB 조회 결과');
  expect(send.mock.calls[0][0].systemPrompt).toContain('10023084');
  expect(updateCaseById).not.toHaveBeenCalled();
});
