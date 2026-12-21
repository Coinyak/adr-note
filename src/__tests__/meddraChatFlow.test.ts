import { cleanup, act } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as tauriAi from '../services/tauri/ai';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriMeddra from '../services/tauri/meddra';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { ChatMessage } from '../types/adr';
import { makeCase, setup } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DB: MeddraSearchHit[] = [
  { code: '10038262', term: 'Reflux esophagitis', ptCode: '10038262', currency: 'Y', lang: 'en' },
  { code: '10038262', term: '역류성 식도염', ptCode: '10038262', currency: 'Y', lang: 'ko' },
  { code: '10038263', term: 'Reflux oesophagitis', ptCode: '10038263', currency: 'Y', lang: 'en' },
  { code: '10038263', term: '역류성 식도염', ptCode: '10038263', currency: 'Y', lang: 'ko' },
  { code: '10008882', term: 'Chronic superficial gastritis', ptCode: '10008882', currency: 'Y', lang: 'en' },
  { code: '10008882', term: '만성 표재성 위염', ptCode: '10008882', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: 'Urticaria', ptCode: '10012401', currency: 'Y', lang: 'en' },
  { code: '10028813', term: '구역', ptCode: '10028813', currency: 'Y', lang: 'ko' },
];

function mockMeddraDb() {
  vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({
    koCount: 3, enCount: 3, totalCount: 6,
  });
  vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
    const q = query.trim().toLowerCase();
    return DB.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  });
}

const FOUR_LINE = [
  'Assessment & Plan',
  'Reflux esophagitis, minimal',
  'Chronic superficial gastritis CLO Negative',
  '메드라 코드좀',
].join('\n');

const FOUR_LINE_REPLY = '```json\n' + JSON.stringify({
  items: [
    { spanId: 'S0001', quote: 'Assessment & Plan', role: 'context', decision: 'exclude', queries: [] },
    { spanId: 'S0002', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
    { spanId: 'S0003', quote: 'Chronic superficial gastritis CLO Negative', role: 'diagnosis', decision: 'lookup', queries: ['Chronic superficial gastritis'] },
    { spanId: 'S0004', quote: '메드라 코드좀', role: 'context', decision: 'exclude', queries: [] },
  ],
  notes: [],
}) + '\n```';

describe('#138 chat workflow regression', () => {
  test('four-line clinical note stays read-only, sends full context once, and renders exact original rows', async () => {
    const blank = makeCase({ id: 'case_138', detail: '', title: '', isBlank: true });
    mockMeddraDb();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: FOUR_LINE_REPLY, providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const fetchLit = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe');
    const callAi = vi.fn();
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({
      curCase: blank,
      callAiWithAdrJsonRetry: callAi,
      commitMessagesToThread,
    });

    await act(async () => {
      await result.current.handleSendChat(FOUR_LINE, []);
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].config?.reasoningEffort).toBe('low');
    expect(send.mock.calls[0][0].userPrompt).toContain('Assessment & Plan');
    expect(send.mock.calls[0][0].userPrompt).toContain('Reflux esophagitis, minimal');
    expect(send.mock.calls[0][0].userPrompt).toContain('Chronic superficial gastritis CLO Negative');
    expect(send.mock.calls[0][0].userPrompt).toContain('메드라 코드좀');
    expect(callAi).not.toHaveBeenCalled();
    expect(fetchLit).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();

    const committed = commitMessagesToThread.mock.calls.flatMap((call) => call[1] as ChatMessage[]);
    const aiReply = committed.filter((message) => message.sender === 'ai').slice(-1)[0];
    expect(aiReply.meta).toBe('로컬 MedDRA 조회 · AI 용어 해석');
    expect(aiReply.meddraTable?.rows).toHaveLength(2);
    expect(aiReply.meddraTable?.rows.map((row) => ({
      original: row.original,
      code: row.code,
      koName: row.koName,
      enName: row.enName,
      status: row.status,
    }))).toEqual([
      { original: 'Reflux esophagitis, minimal', code: '10038262', koName: '역류성 식도염', enName: 'Reflux esophagitis', status: 'confirmed' },
      { original: 'Chronic superficial gastritis CLO Negative', code: '10008882', koName: '만성 표재성 위염', enName: 'Chronic superficial gastritis', status: 'confirmed' },
    ]);
    expect(aiReply.text).toContain('Reflux esophagitis, minimal');
    expect(aiReply.text).toContain('Chronic superficial gastritis CLO Negative');
    expect(aiReply.text).not.toContain('Assessment & Plan');
    expect(aiReply.meddraLookup?.outcome).toBe('matched');
    expect(aiReply.meddraLookup?.items).toEqual([
      { input: 'Reflux esophagitis, minimal', matched: true },
      { input: 'Chronic superficial gastritis CLO Negative', matched: true },
    ]);
  });

  test('one-line variant keeps the exact qualifier phrase as the original', async () => {
    const blank = makeCase({ id: 'case_138_one_line', detail: '', title: '', isBlank: true });
    mockMeddraDb();
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: JSON.stringify({
          items: [
            { spanId: 'S0001', quote: 'Reflux esophagitis, minimal', role: 'diagnosis', decision: 'lookup', queries: ['Reflux esophagitis'] },
          ],
        }),
        providerUsed: 'stub',
        phiMasked: false,
      },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({ curCase: blank, commitMessagesToThread });
    await act(async () => {
      await result.current.handleSendChat('Reflux esophagitis, minimal 메드라 코드좀', []);
    });
    const aiReply = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as ChatMessage[])
      .filter((message) => message.sender === 'ai')
      .slice(-1)[0];
    expect(aiReply.meddraTable?.rows).toHaveLength(1);
    expect(aiReply.meddraTable?.rows[0]).toMatchObject({
      original: 'Reflux esophagitis, minimal',
      code: '10038262',
    });
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('gate cancellation shows the short notice and keeps only safe needs-check fallback rows', async () => {
    const blank = makeCase({ id: 'case_138_cancel', detail: '', title: '', isBlank: true });
    mockMeddraDb();
    vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: false,
      phiCancelled: true,
      error: '사용자가 외부 전송을 취소했습니다.',
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const commitMessagesToThread = vi.fn();
    const { result, showToast, updateCaseById } = setup({ curCase: blank, commitMessagesToThread });
    await act(async () => {
      await result.current.handleSendChat(FOUR_LINE, []);
    });
    expect(showToast).toHaveBeenCalledWith('외부 AI 전송을 취소했습니다.');
    const aiReply = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as ChatMessage[])
      .filter((message) => message.sender === 'ai')
      .slice(-1)[0];
    expect(aiReply.meta).toBe('로컬 MedDRA 조회');
    expect(aiReply.meddraTable?.rows.every((row) => row.status === 'needs-check' && !row.code)).toBe(true);
    expect(aiReply.text).toContain('원문별로 확인이 필요한 항목만 표시');
    expect(aiReply.text).not.toContain('10038262');
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('date check combined with a MedDRA code request returns both local results without AI', async () => {
    const curCase = makeCase({
      id: 'case_date_meddra',
      dateSort: '2026-11-10',
      detail: '11월 3일 투약 후 발진이 발생하였다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-04', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '2026-11-03', endDate: '2026-11-03', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
      }],
    });
    mockMeddraDb();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const commitMessagesToThread = vi.fn();
    const { result, updateCaseById } = setup({ curCase, commitMessagesToThread });
    await act(async () => {
      await result.current.handleSendChat('발현일 확인하고 두드러기 메드라 코드도 알려줘', []);
    });
    expect(send).not.toHaveBeenCalled();
    expect(updateCaseById).not.toHaveBeenCalled();
    const aiReply = commitMessagesToThread.mock.calls
      .flatMap((call) => call[1] as ChatMessage[])
      .filter((message) => message.sender === 'ai')
      .slice(-1)[0];
    expect(aiReply.meta).toContain('날짜 확인');
    expect(aiReply.meta).toContain('로컬 MedDRA 조회');
    expect(aiReply.text).toContain('확인이 필요한 날짜 차이');
    expect(aiReply.text).toContain('두드러기 (10012401)');
    expect(aiReply.meddraTable?.rows[0]).toMatchObject({ original: '두드러기', code: '10012401' });
    expect(aiReply.fieldJumps?.length).toBeGreaterThan(0);
    expect(aiReply.meddraTable?.notes?.[0]).toContain('확인이 필요한 날짜 차이');
  });

  test('date check combined with an analysis request keeps the remaining request on the AI path with local date context', async () => {
    const curCase = makeCase({
      id: 'case_date_analysis',
      dateSort: '2026-11-10',
      detail: '11월 3일 투약 후 발진이 발생하였다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-04', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '2026-11-03', endDate: '2026-11-03', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
      }],
    });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '날짜와 관련성을 함께 설명했습니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result, updateCaseById } = setup({ curCase });
    await act(async () => {
      await result.current.handleSendChat('발현일 확인하고 약과 관련 있는지도 알려줘', []);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 조회 · 날짜 확인]');
    expect(send.mock.calls[0][0].systemPrompt).toContain('2026-11-04');
    expect(updateCaseById).not.toHaveBeenCalled();
  });

  test('a contextual MedDRA lookup plus a remaining analysis request goes to AI context without dropping the request', async () => {
    const blank = makeCase({ id: 'case_138_analysis', detail: '', title: '', isBlank: true });
    mockMeddraDb();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '두드러기와 약물의 인과성을 함께 설명했습니다.', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
    const { result, updateCaseById } = setup({ curCase: blank });
    const text = 'Reflux esophagitis, minimal\n두드러기 메드라 코드와 약물 인과성도 함께 판단해줘';
    await act(async () => {
      await result.current.handleSendChat(text, []);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].userPrompt).toContain('약물 인과성도 함께 판단해줘');
    expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 MedDRA DB 조회 결과');
    expect(updateCaseById).not.toHaveBeenCalled();
  });
});
