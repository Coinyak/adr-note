import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import * as tauriAi from '../services/tauri/ai';
import type { ChatMessage, ChatThread, ReportConfig } from '../types/adr';
import { makeCase, setup, setupWithStatefulChat } from './support/useAiWorkflowHarness';
import { installWorkspaceTestHooks, openNewBlankInEditor } from './support/workspaceTestHarness';

function savedCustomRules(): Array<{ text: string; enabled?: boolean }> {
  const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
  return saved.reportConfig?.customRules ?? [];
}

function sendComposer(container: HTMLElement, message: string) {
  const composer = container.querySelector('#chatInput') as HTMLElement;
  composer.textContent = message;
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
}

function mockChatReply() {
  return vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true,
    data: { reply: '합성 답변입니다.', providerUsed: 'synthetic', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
}

describe('N06 — 채팅 공통 규칙 저장 확인', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  test('물음표로 묻거나 저장을 거부한 말은 카드 없이 AI가 답한다', async () => {
    const send = mockChatReply();
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();

    for (const message of [
      '앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?',
      '아직 저장하지 마',
      '“앞으로 모든 보고서는 존댓말로 작성해줘”라고 하면 저장돼?',
    ]) {
      const callsBefore = send.mock.calls.length;
      sendComposer(container, message);
      await waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(callsBefore));
      expect(savedCustomRules()).toHaveLength(0);
      expect(screen.queryByTestId('chat-rule-confirm-card')).not.toBeInTheDocument();
    }
  });

  test('명시적 공통 규칙은 확인 카드 승인 뒤 한 번만 저장되고 재시작에도 유지된다', async () => {
    const send = mockChatReply();
    const first = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();

    sendComposer(first.container, '앞으로 모든 보고서는 존댓말로 작성해줘');
    const card = await screen.findByTestId('chat-rule-confirm-card');
    expect(card).toHaveTextContent('변경 대상: 공통 작성 규칙');
    expect(card).toHaveTextContent('적용 범위: 모든 보고서');
    expect(card).toHaveTextContent('변경 내용: 앞으로 모든 보고서는 존댓말로 작성해줘');
    expect(savedCustomRules()).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();

    const saveButton = screen.getByRole('button', { name: '공통 규칙 저장' });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    expect(await screen.findByText(/작성 규칙에 추가했습니다\. 저장된 규칙은 총 1건/)).toBeInTheDocument();
    await waitFor(() => expect(savedCustomRules()).toHaveLength(1));
    expect(savedCustomRules()).toEqual([
      expect.objectContaining({ text: '앞으로 모든 보고서는 존댓말로 작성해줘', enabled: true }),
    ]);
    expect(screen.queryByRole('button', { name: '공통 규칙 저장' })).not.toBeInTheDocument();

    first.unmount();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    await waitFor(() => expect(savedCustomRules()).toHaveLength(1));
    expect(savedCustomRules()[0].text).toBe('앞으로 모든 보고서는 존댓말로 작성해줘');
  });

  test('취소 버튼·취소 발화는 저장하지 않고 이번 문서 한정 규칙은 기존처럼 즉시 적용한다', async () => {
    mockChatReply();
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();

    sendComposer(container, '앞으로 모든 보고서는 존댓말로 작성해줘');
    await waitFor(() => expect(screen.getAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '공통 규칙 저장 취소' }));
    expect(await screen.findByText('공통 규칙을 저장하지 않고 취소했어요.')).toBeInTheDocument();
    expect(savedCustomRules()).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(0);

    sendComposer(container, '앞으로 모든 보고서는 간결체로 작성해줘');
    await waitFor(() => expect(screen.getAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(1));
    sendComposer(container, '아직 저장하지 마');
    await waitFor(() => expect(screen.queryAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(0));
    expect(screen.getAllByText('공통 규칙을 저장하지 않고 취소했어요.')).toHaveLength(2);
    expect(savedCustomRules()).toHaveLength(0);

    sendComposer(container, '이번 문서만 존댓말로 써줘.');
    expect(
      await screen.findByText(/이 보고서에 한해 다음 작성부터 적용할게요\. 공통 작성 규칙은 그대로 두었어요\./),
    ).toBeInTheDocument();
    expect(savedCustomRules()).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(0);
  });

  test('문서를 전환하면 보류 중인 확인 카드가 다른 문서로 넘어가지 않는다', async () => {
    mockChatReply();
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    sendComposer(container, '앞으로 모든 보고서는 존댓말로 작성해줘');
    await screen.findByTestId('chat-rule-confirm-card');
    fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
    await waitFor(() => expect(screen.queryByTestId('chat-rule-confirm-card')).not.toBeInTheDocument());
    expect(savedCustomRules()).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '공통 규칙 저장' })).toHaveLength(0);
  });

  test('보류 중인 확인은 재시작 시 자동 저장되지 않는다', async () => {
    mockChatReply();
    const first = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    sendComposer(first.container, '앞으로 모든 보고서는 존댓말로 작성해줘');
    await screen.findByTestId('chat-rule-confirm-card');
    expect(savedCustomRules()).toHaveLength(0);

    first.unmount();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    expect(savedCustomRules()).toHaveLength(0);
  });
});

describe('N06 — 공통 규칙 확인의 문서 전환·중복 승인 보호', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function setupStatefulChat() {
    const curCase = {
      ...(setup().curCase),
      id: 'case_confirm_a',
    };
    const thread: ChatThread = {
      id: 'thread_confirm',
      caseId: curCase.id,
      title: '합성 대화',
      updatedAt: '2026-12-21',
      messages: [],
    };
    const chatThreadsRef = { current: [thread] };
    const activeThreadIdRef = { current: thread.id };
    const curCaseIdRef = { current: curCase.id };
    const commitMessagesToThread = vi.fn((threadId: string, nextMessages: ChatMessage[]) => {
      chatThreadsRef.current = chatThreadsRef.current.map((item) =>
        item.id === threadId ? { ...item, messages: nextMessages } : item,
      );
    });
    const activateThread = vi.fn((id: string, nextMessages: ChatMessage[]) => {
      activeThreadIdRef.current = id;
      chatThreadsRef.current = [...chatThreadsRef.current.filter((item) => item.id !== id), { ...thread, id, messages: nextMessages }];
    });
    const updateReportConfig = vi.fn();
    const showToast = vi.fn();
    const harness = setup({
      curCase,
      curCaseIdRef,
      chatThreadsRef,
      activeThreadIdRef,
      commitMessagesToThread,
      activateThread,
      updateReportConfig,
      showToast,
    });
    return { ...harness, curCase, curCaseIdRef, chatThreadsRef, commitMessagesToThread, updateReportConfig, showToast };
  }

  test('한 입력의 이번 보고서 규칙과 공통 규칙은 승인 뒤 각각의 범위에 저장된다', async () => {
    const curCase = makeCase();
    const updateReportConfig = vi.fn();
    const setReportScopedRules = vi.fn();
    const { result, chatThreadsRef } = setupWithStatefulChat({
      curCase, updateReportConfig, setReportScopedRules,
    });
    await act(async () => {
      await result.current.handleSendChat('이번 보고서만 짧게 써줘. 앞으로 모든 보고서는 존댓말로 작성해줘.', []);
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(setReportScopedRules).not.toHaveBeenCalled();
    const confirm = chatThreadsRef.current[0].messages.find((message) => message.ruleConfirm?.status === 'pending');
    expect(confirm?.choicePrompt?.originalRequest).toContain('이번 보고서에만: 짧게 써줘.');
    expect(confirm?.choicePrompt?.originalRequest).toContain('변경 내용: 앞으로 모든 보고서는 존댓말로 작성해줘.');
    act(() => {
      result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    expect((updateReportConfig.mock.calls[0][0] as ReportConfig).customRules.map((rule) => rule.text)).toEqual([
      '앞으로 모든 보고서는 존댓말로 작성해줘.',
    ]);
    expect(setReportScopedRules).toHaveBeenCalledWith(curCase.id, ['짧게 써줘.']);
  });

  test('문서가 전환되면 이전 문서의 보류 확인을 저장하지 않고 원래 문서에서만 한 번 승인한다', async () => {
    const { result, curCase, curCaseIdRef, chatThreadsRef, updateReportConfig, showToast } = setupStatefulChat();

    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 작성해줘', []);
    });
    const confirmMessage = chatThreadsRef.current
      .flatMap((thread) => thread.messages)
      .find((message) => message.ruleConfirm?.status === 'pending');
    expect(confirmMessage).toBeDefined();
    expect(updateReportConfig).not.toHaveBeenCalled();

    curCaseIdRef.current = 'case_confirm_b';
    act(() => {
      result.current.handleResolveChatChoice(confirmMessage!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('보고서가 전환되어'));

    curCaseIdRef.current = curCase.id;
    act(() => {
      result.current.handleResolveChatChoice(confirmMessage!.id, 'rule_save', '공통 규칙 저장');
      result.current.handleResolveChatChoice(confirmMessage!.id, 'rule_save', '공통 규칙 저장');
    });
    expect(updateReportConfig).toHaveBeenCalledTimes(1);
    const nextConfig = updateReportConfig.mock.calls[0][0] as ReportConfig;
    expect(nextConfig.customRules.filter((rule) => rule.text === '앞으로 모든 보고서는 존댓말로 작성해줘')).toHaveLength(1);
  });

  test('방금 만든 규칙 저장을 취소하면 문서 제안을 되돌리지 않고 확인 카드만 취소한다', async () => {
    const updateReportConfig = vi.fn();
    const { result, chatThreadsRef } = setupWithStatefulChat({ updateReportConfig });
    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 작성해줘', []);
    });
    await act(async () => {
      await result.current.handleSendChat('방금 공통 규칙 저장을 취소해줘', []);
    });
    const messages = chatThreadsRef.current[0].messages;
    expect(messages.find((message) => message.ruleConfirm)?.ruleConfirm?.status).toBe('cancelled');
    expect(messages[messages.length - 1].text).toBe('공통 규칙을 저장하지 않고 취소했어요.');
    expect(updateReportConfig).not.toHaveBeenCalled();
  });

  test('리뷰 범위에서 승인한 뒤 남은 초안 요청은 승인한 규칙으로 초안을 작성한다', async () => {
    const callAi = vi.fn(async (_opts: { userPrompt: string; systemPrompt: string }) => ({
      live: { ok: true, data: { reply: '초안 완료', providerUsed: 'stub', phiMasked: false } },
      parsed: { ok: true, cleanReply: '초안 완료', data: { detail: '합성 초안 본문' }, warnings: [] },
    } as never));
    const { result, chatThreadsRef } = setupWithStatefulChat({
      chatScope: 'review', updateReportConfig: vi.fn(), callAiWithAdrJsonRetry: callAi as never,
    });
    await act(async () => {
      await result.current.handleSendChat('앞으로 모든 보고서는 존댓말로 작성하고 초안 만들어줘', []);
    });
    const confirm = chatThreadsRef.current[0].messages.find((message) => message.ruleConfirm?.status === 'pending');
    expect(confirm?.ruleConfirm?.remainingRequest).toBe('초안 만들어줘');
    await act(async () => {
      result.current.handleResolveChatChoice(confirm!.id, 'rule_save', '공통 규칙 저장');
    });
    await waitFor(() => expect(callAi).toHaveBeenCalledTimes(1));
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('쓰기 (초안 작성)');
    expect(callAi.mock.calls[0][0].systemPrompt).toContain('앞으로 모든 보고서는 존댓말로');
  });
});
