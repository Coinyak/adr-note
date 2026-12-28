import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: mockInvoke, Channel: class { constructor(readonly onmessage: (message: string) => void) {} } }));

import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex';
import { sendLlmChatSafe } from '../services/tauri/ai';
import type { LlmConfig } from '../types/adr';
import { WHOLE_SOURCE_MAX_CHARS } from '../utils/promptStages';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import { excludeSpan } from './support/excludeSpan';

/** 클라우드 AI가 실패해 로컬 AI로 넘어갈 때도 로컬의 원문 상한을 지킨다. 전송과 전환은 앱의 실제 코드를 쓰고 원문은 합성이다. */
const HIDDEN = '평가자가 뺀 문단 기록임. 특별한 불편 없음.\n';
const LINE = '외래경과 (2026-01-10) 특별한 불편 없음. 식사와 수면 양호함.\n';
const config = { provider: 'ollamaCloud', model: 'synthetic:31b-cloud', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: false, reasoningEffort: 'auto', fallbackOrder: ['ollamaLocal', 'openAiApi'] } as LlmConfig;
const providers = [
  { id: 'ollamaLocal', available: true, models: ['synthetic:8b'] },
  { id: 'openAiApi', available: true, models: ['synthetic-api'] },
];
type Sent = { provider: string; prompt: string };

beforeEach(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; const wait = globalThis.setTimeout; vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => wait(run, 0)) as typeof setTimeout); });
afterEach(() => { mockInvoke.mockReset(); vi.restoreAllMocks(); delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });

async function review(
  length: number,
  cloudFails: (prompt: string) => Error | boolean,
  { excluded = 0, badDetail = false, availableProviders = providers } = {},
) {
  const sent: Sent[] = [];
  const attempts: string[] = [];
  mockInvoke.mockImplementation(async (cmd: string, args: { request: { config: LlmConfig; userPrompt: string } }) => {
    if (cmd === 'detect_providers_cmd') return availableProviders;
    if (cmd === 'get_emr_index_cmd') return null;
    if (cmd.endsWith('_llm_work_cmd')) return undefined;
    if (cmd !== 'send_llm_chat_cmd') throw new Error('시험에서 쓰지 않는 명령');
    const { config: used, userPrompt: prompt } = args.request;
    if (used.provider === 'ollamaCloud') {
      const failure = cloudFails(prompt);
      if (failure) throw failure instanceof Error ? failure : new Error('503 합성 장애');
    }
    sent.push({ provider: used.provider, prompt });
    const reply = prompt.includes('"timeline"')
      ? '{"timeline":[]}'
      : badDetail && prompt.includes('검토의견 합성기') && !prompt.includes('[위반 항목')
        ? '{"opinion":"[중대한 이상사례] 합성 의견입니다."}'
        : badDetail && !prompt.includes('[위반 항목')
          ? '{"adrRows":[{"term":"발진","sae":"비중대"}],"suspectRows":[],"concomRows":[],"questions":[],"opinion":"합성 의견입니다."}'
          : '{"adrRows":[],"suspectRows":[],"concomRows":[],"questions":[],"opinion":"합성 의견입니다."}';
    return { reply, providerUsed: used.provider, phiMasked: false };
  });
  const raw = LINE.repeat(Math.ceil(length / LINE.length)).slice(0, length) + (excluded ? `\n\n간호일지 (2026-01-11)\n${HIDDEN.repeat(Math.ceil(excluded / HIDDEN.length))}` : '');
  const id = `fallback_${length}_${excluded}_${badDetail}`;
  if (excluded) {
    const indexed = indexEmrLocal(raw, id);
    saveEmrIndexLocal(indexed.spans.filter((span) => span.rawExcerpt.includes('뺀 문단')).reduce((doc, span) => excludeSpan(doc, span.spanId), indexed));
  }
  const legacy = vi.fn(async () => ({ live: { ok: false as const, offlinePreview: false as const, error: '대체 경로' }, parsed: null }));
  const result = await callReviewAi({
    working: { ...createBlankCase(), id, isBlank: false, rawEmr: raw, detail: raw },
    userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical', skipLiterature: true,
    userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], llmConfig: config, providerStatuses: [],
    signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: ({ provider }) => attempts.push(provider),
    sendChatRequest: (request) => sendLlmChatSafe({ ...request, config, patientNames: [], imagesBase64: [] } as unknown as Parameters<typeof sendLlmChatSafe>[0]),
    callAiWithAdrJsonRetry: legacy,
  } as ReviewAiCallOptions);
  return { sent, attempts, result, legacy, to: (provider: string) => sent.filter((item) => item.provider === provider).map((item) => item.prompt) };
}

test.each([
  ['처음부터', () => true],
  ['의견 단계에서', (prompt: string) => prompt.includes('[원문 전체]')],
])('클라우드가 %s 실패하면 로컬에는 원문을 나눠서 보낸다', async (_label, cloudFails) => {
  const { sent, result, legacy, to } = await review(WHOLE_SOURCE_MAX_CHARS + 8_000, cloudFails);
  expect(result.live.ok).toBe(true);
  expect(legacy).not.toHaveBeenCalled();
  for (const prompt of to('ollamaLocal')) expect(prompt).not.toContain('[원문 전체]');
  expect(sent.filter(({ prompt }) => prompt.includes('"timeline"')).length).toBeGreaterThan(1);
  // 평가자가 정한 전환 순서에서 로컬 다음인 외부 AI로 건너뛰지 않는다.
  expect(to('openAiApi')).toEqual([]);
});

test('보완 단계에서만 클라우드가 실패하면 앞 단계를 버리지 않고 로컬에서 보완을 끝낸다', async () => {
  const { sent, result, to } = await review(WHOLE_SOURCE_MAX_CHARS + 8_000, (prompt) => prompt.includes('[위반 항목'), { badDetail: true });
  expect(result.live.ok).toBe(true);
  expect(to('ollamaLocal')).toHaveLength(1);
  expect(to('ollamaLocal')[0]).toContain('[위반 항목');
  expect(sent).toHaveLength(4);
});

test('제외한 문단을 빼면 로컬 상한 안인 원문은 처음부터 다시 보내지 않는다', async () => {
  const { sent, result, to } = await review(WHOLE_SOURCE_MAX_CHARS - 4_000, (prompt) => prompt.includes('[원문 전체]'), { excluded: 8_000 });
  expect(result.live.ok).toBe(true);
  expect(sent).toHaveLength(3);
  expect(to('ollamaLocal')).toHaveLength(1);
  expect(sent.map(({ prompt }) => prompt).join('')).not.toContain('뺀 문단');
});

test('로컬 상한 안의 원문은 멈추지 않고 그대로 로컬로 넘어간다', async () => {
  const { result, to } = await review(WHOLE_SOURCE_MAX_CHARS - 2_000, () => true);
  expect(result.live.ok).toBe(true);
  expect(to('ollamaLocal')).toHaveLength(3);
  expect(to('ollamaLocal').some((prompt) => prompt.includes('[원문 전체]'))).toBe(true);
});

test('클라우드가 정상이면 로컬 상한을 넘어도 통째로 보낸다', async () => {
  const { sent, to } = await review(WHOLE_SOURCE_MAX_CHARS + 8_000, () => false);
  expect(sent).toHaveLength(3);
  expect(to('ollamaCloud').some((prompt) => prompt.includes('[원문 전체]'))).toBe(true);
});

test.each([
  'HTTP 400: context length exceeded',
  'HTTP 400: context length exceeded (403 in the completion)',
  'HTTP 413 Payload Too Large',
])('클라우드가 32,000자 초과 원문을 크기 초과(%s)로 거절하면 단일 요청 전에 32,000자로 다시 나눈다', async (message) => {
  const { sent, result, legacy, to } = await review(
    WHOLE_SOURCE_MAX_CHARS + 8_000,
    (prompt) => (prompt.includes('[원문 전체]') ? new Error(message) : false),
    { availableProviders: [] },
  );
  expect(result.live.ok).toBe(true);
  expect(legacy).not.toHaveBeenCalled();
  expect(sent.filter(({ prompt }) => prompt.includes('"timeline"')).length).toBeGreaterThan(2);
  expect(to('ollamaCloud').some((prompt) => prompt.includes('[원문 전체]'))).toBe(false);
});

test.each([
  '401 Unauthorized: invalid API token',
  'Expired access token',
])('인증·토큰 오류(%s)는 32,000자 재분할을 시도하지 않는다', async (message) => {
  const { sent, result, legacy } = await review(
    WHOLE_SOURCE_MAX_CHARS + 8_000,
    (prompt) => (prompt.includes('[원문 전체]') ? new Error(message) : false),
    { availableProviders: [] },
  );
  expect(result.live.ok).toBe(false);
  expect(legacy).toHaveBeenCalledTimes(1);
  // 최초 사건표 1회와 표 추출 1회만 보내고 재분할 사건표를 추가 호출하지 않는다.
  expect(sent.filter(({ prompt }) => prompt.includes('"timeline"'))).toHaveLength(1);
});

test('초장문(65,000자) 병렬 사건표가 로컬로 전환되면 동시 요청 없이 순차로 다시 수집한다', async () => {
  let localActive = 0;
  let maxLocalActive = 0;
  let localMapCalls = 0;
  mockInvoke.mockImplementation(async (cmd: string, args: { request: { config: LlmConfig; userPrompt: string } }) => {
    if (cmd === 'detect_providers_cmd') return [{ id: 'ollamaLocal', available: true, models: ['synthetic:8b'] }];
    if (cmd === 'get_emr_index_cmd') return null;
    if (cmd.endsWith('_llm_work_cmd')) return undefined;
    if (cmd !== 'send_llm_chat_cmd') throw new Error('시험에서 쓰지 않는 명령');
    const { config: used, userPrompt: prompt } = args.request;
    if (used.provider === 'ollamaCloud') throw new Error('503 합성 장애');
    localActive += 1;
    maxLocalActive = Math.max(maxLocalActive, localActive);
    if (prompt.includes('"timeline"')) localMapCalls += 1;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    localActive -= 1;
    const reply = prompt.includes('"timeline"') ? '{"timeline":[]}' : '{"adrRows":[],"suspectRows":[],"concomRows":[],"questions":[],"opinion":"합성 의견입니다."}';
    return { reply, providerUsed: used.provider, phiMasked: false };
  });
  const raw = LINE.repeat(Math.ceil(65_000 / LINE.length)).slice(0, 65_000);
  const result = await callReviewAi({
    working: { ...createBlankCase(), id: 'fallback_65k_seq', isBlank: false, rawEmr: raw, detail: raw },
    userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical', skipLiterature: true,
    userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], llmConfig: config, providerStatuses: [],
    signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: () => undefined,
    sendChatRequest: (request) => sendLlmChatSafe({ ...request, config, patientNames: [], imagesBase64: [] } as unknown as Parameters<typeof sendLlmChatSafe>[0]),
    callAiWithAdrJsonRetry: vi.fn(async () => ({ live: { ok: false as const, offlinePreview: false as const, error: '대체 경로' }, parsed: null })),
  } as ReviewAiCallOptions);
  expect(result.live.ok).toBe(true);
  expect(localMapCalls).toBeGreaterThan(2);
  expect(maxLocalActive).toBe(1);
});
