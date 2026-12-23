import { act, cleanup } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatMessage, ReportConfig } from '../types/adr';
import { makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mockChat() {
  return vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true,
    data: { reply: '합성 응답입니다.', providerUsed: 'stub', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
}

function pendingConfirm(messages: ChatMessage[]): ChatMessage | undefined {
  return [...messages].reverse().find((message) => message.ruleConfirm?.status === 'pending');
}

describe('N06 — 채팅 규칙 적용 범위와 확인 절차', () => {
  test('does not save a clinical instruction as a common rule but confirms an explicit global style rule', async () => {
    mockChat();
    const updateReportConfig = vi.fn();
    const { result, chatThreadsRef } = setupWithStatefulChat({ updateReportConfig });

    await act(async () => {
      await result.current.handleSendChat('앞으로 합성약 A 복용 시간을 기록해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('이 환자의 발진 사진도 앞으로 기록해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    const confirm = pendingConfirm(chatThreadsRef.current[0].messages);
    expect(confirm?.choicePrompt?.originalRequest).toContain('변경 대상: 공통 작성 규칙');
    expect(confirm?.choicePrompt?.originalRequest).toContain('적용 범위: 모든 보고서');
    expect(confirm?.choicePrompt?.originalRequest).toContain('변경 내용: 앞으로 모든 보고서는 존댓말로 해줘');

    act(() => {
      result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 해줘', enabled: true }),
    ]));
  });

  test('promotes a report-only rule only when the request has an all-report scope and approval', async () => {
    mockChat();
    const curCase = makeCase();
    const updateReportConfig = vi.fn();
    const setReportScopedRules = vi.fn();
    const { result, chatThreadsRef } = setupWithStatefulChat({
      curCase,
      reportScopedRulesRef: { current: { [curCase.id]: ['짧게 써줘.'] } },
      setReportScopedRules,
      updateReportConfig,
    });

    await act(async () => {
      await result.current.handleSendChat('모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(setReportScopedRules).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('이 환자에게는 앞으로도 그렇게 해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(setReportScopedRules).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서에도 그렇게 해줘', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    const confirm = pendingConfirm(chatThreadsRef.current[0].messages);
    expect(confirm?.ruleConfirm?.promotedFromReport).toBe(true);
    expect(confirm?.choicePrompt?.originalRequest).toContain('현재 보고서의 임시 규칙을 공통 규칙으로 승격합니다.');

    act(() => {
      result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '짧게 써줘.', enabled: true }),
    ]));
  });

  test('applies the same scope judgment to new all-report rules and promotions through confirmation', async () => {
    mockChat();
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

    for (const { phrase, expected } of cases) {
      const curCase = makeCase();
      const updateReportConfig = vi.fn();
      const setReportScopedRules = vi.fn();
      const { result, chatThreadsRef } = setupWithStatefulChat({
        curCase,
        reportScopedRulesRef: { current: { [curCase.id]: ['짧게 써줘'] } },
        setReportScopedRules,
        updateReportConfig,
      });

      await act(async () => {
        await result.current.handleSendChat(phrase, []);
      });
      expect(updateReportConfig, phrase).not.toHaveBeenCalled();
      expect(setReportScopedRules, phrase).not.toHaveBeenCalled();
      const confirm = pendingConfirm(chatThreadsRef.current[0].messages);
      if (!expected) {
        expect(confirm, phrase).toBeUndefined();
        continue;
      }

      expect(confirm?.ruleConfirm?.text, phrase).toBe(expected);
      act(() => {
        result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
      });
      expect(updateReportConfig, phrase).toHaveBeenCalledTimes(1);
      const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
      expect(nextConfig.customRules.map((rule) => rule.text)).toEqual([expected]);
      expect(nextConfig.customRules[0]?.enabled).toBe(true);
    }
  });
});
