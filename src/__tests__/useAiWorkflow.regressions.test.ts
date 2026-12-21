import { act, cleanup, waitFor } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriMeddra from '../services/tauri/meddra';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatThread, ReportConfig } from '../types/adr';
import type { AdrJsonRetryResult } from '../workspace/usePhiGate';
import { makeCase, setup, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useAiWorkflow regressions', () => {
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

  test('공통 규칙과 초안 요청이 함께 들어오면 승인 전에는 저장하지 않고 승인 뒤 후속 요청에 규칙을 반영한다', async () => {
    const callAi = vi.fn().mockResolvedValue({
      live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '초안 완료', data: { title: '합성 제목', detail: '합성 초안 본문' }, warnings: [] },
    } as unknown as AdrJsonRetryResult);
    const updateReportConfig = vi.fn();
    const { result, chatThreadsRef } = setupWithStatefulChat({
      callAiWithAdrJsonRetry: callAi,
      updateReportConfig,
    });

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 작성하고 초안 만들어줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(callAi).not.toHaveBeenCalled();
    const confirm = chatThreadsRef.current[0].messages.find((message) => message.ruleConfirm?.status === 'pending');
    expect(confirm?.ruleConfirm?.remainingRequest).toBe('초안 만들어줘');

    act(() => {
      result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('존댓말로'), enabled: true }),
    ]));
    await waitFor(() => expect(callAi).toHaveBeenCalledTimes(1));
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('존댓말로');
    expect(callAi.mock.calls[0][0].userPrompt).toContain('초안 만들어줘');
    expect(callAi.mock.calls[0][0].userPrompt).not.toContain('앞으로 모든 보고서는');
  });

  test('빈 A4 선택 카드 제시 단계에서는 완료 배너(completedMascotLines)를 띄우지 않는다', async () => {
    const blank = makeCase({ isBlank: true, detail: '', rawEmr: '' });
    const { result } = setup({
      curCase: blank,
      chatScope: 'edit',
    });

    await act(async () => {
      await result.current.handleSendChat('아래 EMR 내용으로 첨삭해줘.\n2026-08-10 가상항생제A정 500mg PO 복용 후 발진', []);
    });

    expect(Object.keys(result.current.completedMascotLines)).toHaveLength(0);
  });

  test('3단계 리뷰 스코프에서도 복합 규칙의 순수 초안 요청은 리뷰 대신 쓰기로 이어간다', async () => {
    const callAi = vi.fn().mockResolvedValue({
      live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '초안 완료', data: { detail: '합성 초안 본문' }, warnings: [] },
    } as unknown as AdrJsonRetryResult);
    const { result, updateCaseById, applyCaseCausalityFromFacts } = setup({
      chatScope: 'review',
      callAiWithAdrJsonRetry: callAi,
    });

    await act(async () => {
      await result.current.handleSendChat('이번 보고서만 간결하게 쓰고 초안 만들어줘', []);
    });

    expect(applyCaseCausalityFromFacts).not.toHaveBeenCalled();
    expect(callAi).toHaveBeenCalledTimes(1);
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('간결하게');
    expect(updateCaseById).toHaveBeenCalledTimes(1);
  });
});
