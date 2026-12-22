import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as tauriAi from '../services/tauri/ai';
import type { ChatMessage, ChatScope } from '../types/adr';
import { makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

/** 규칙으로 오인된 말이라도 한 번 눌러 되돌리고 원래 질문의 답을 받을 수 있어야 한다. */
function setupChat(options: { rules?: string[]; chatScope?: ChatScope } = {}) {
  const callAi = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true, data: { reply: '합성 답변', providerUsed: 'stub', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const curCase = makeCase();
  const updateReportConfig = vi.fn();
  // 화면 상태만 바뀌는 상황을 재현하려고 ref는 일부러 갱신하지 않는다.
  const reportScopedRulesRef = { current: { [curCase.id]: options.rules ?? [] } as Record<string, string[]> };
  const chat = setupWithStatefulChat({
    curCase, updateReportConfig, reportScopedRulesRef, setReportScopedRules: vi.fn(), chatScope: options.chatScope ?? 'write',
  });
  const send = (text: string) => act(async () => { await chat.result.current.handleSendChat(text, []); });
  const choose = (id: string, option: 'rule_answer' | 'rule_save') =>
    act(async () => { chat.result.current.handleResolveChatChoice(id, option, option); });
  const cards = (): ChatMessage[] => chat.chatThreadsRef.current.flatMap((thread) => thread.messages).filter((message) => message.ruleConfirm);
  const rules = () => reportScopedRulesRef.current[curCase.id];
  const lastPrompt = () => callAi.mock.calls[callAi.mock.calls.length - 1][0];
  return { ...chat, callAi, updateReportConfig, send, choose, cards, rules, lastPrompt };
}

describe('규칙으로 오인된 말', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test('공통 규칙 카드에서 저장하지 않고 원래 질문의 답을 한 번만 받는다', async () => {
    const question = '앞으로 모든 보고서에 존댓말을 쓰면 어때 보여';
    const chat = setupChat();
    await chat.send(question);
    expect(chat.callAi).not.toHaveBeenCalled();
    const { id } = chat.cards()[0];
    await chat.choose(id, 'rule_answer');
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.lastPrompt().userPrompt).toContain(question);
    expect(chat.cards()[0].ruleConfirm?.status).toBe('cancelled');
    await chat.choose(id, 'rule_answer');
    await chat.choose(id, 'rule_save');
    expect(chat.callAi).toHaveBeenCalledTimes(1);
    expect(chat.updateReportConfig).not.toHaveBeenCalled();
  });

  test('이번 보고서 규칙을 취소하면 다음 요청에 그 규칙을 보내지 않는다', async () => {
    const question = '이 보고서에서만 약어를 금지하면 뭐가 달라지는지 설명해줘';
    const chat = setupChat();
    await chat.send(question);
    expect(chat.rules()).toHaveLength(1);
    await chat.choose(chat.cards()[0].id, 'rule_answer');
    expect(chat.rules()).toEqual([]);
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.lastPrompt().userPrompt).toContain(question);
    expect(chat.lastPrompt().systemPrompt).not.toContain('약어를 금지하면');
  });

  test('남은 요청이 함께 있는 이번 보고서 규칙도 되돌릴 수 있다', async () => {
    const chat = setupChat();
    await chat.send('이번 보고서만 약어를 금지하고 검토의견 작성해줘');
    expect(chat.rules()).toEqual(['약어를 금지']);
    const card = chat.cards()[0];
    expect(card.choicePrompt?.options.map((option) => option.id)).toEqual(['rule_answer']);
    await chat.choose(card.id, 'rule_answer');
    expect(chat.rules()).toEqual([]);
  });

  test('답변받기는 작성 동사가 있어도 리뷰나 문서 수정을 실행하지 않는다', async () => {
    const chat = setupChat({ chatScope: 'review' });
    await chat.send('이번 보고서만 검토의견을 존댓말로 써줘.');
    await chat.choose(chat.cards()[0].id, 'rule_answer');
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.lastPrompt().systemPrompt).toContain('읽기 전용');
    expect(chat.callAiWithAdrJsonRetry).not.toHaveBeenCalled();
  });

  test('취소는 그 카드가 넣은 규칙만 뺀다', async () => {
    const rule = '이번 보고서만 존댓말로 써줘.';
    const kept = setupChat({ rules: ['존댓말로 써줘.'] });
    await kept.send(rule);
    await kept.choose(kept.cards()[0].id, 'rule_answer');
    expect(kept.rules()).toEqual(['존댓말로 써줘.']);

    // 같은 말을 두 번 보낸 뒤 첫 카드로 취소하고 다시 등록해도, 남은 옛 카드가 새 규칙을 지우지 않는다.
    const again = setupChat();
    await again.send(rule);
    await again.send(rule);
    const [first, second] = again.cards();
    await again.choose(first.id, 'rule_answer');
    expect(again.rules()).toEqual([]);
    await again.send(rule);
    await again.choose(second.id, 'rule_answer');
    expect(again.rules()).toEqual(['존댓말로 써줘.']);
  });

  test('다른 문서의 대화에 남은 카드로는 되돌리거나 보내지 않는다', async () => {
    const chat = setupChat();
    await chat.send('이번 보고서만 존댓말로 써줘.');
    chat.chatThreadsRef.current = chat.chatThreadsRef.current.map((thread) => ({ ...thread, caseId: 'case_other' }));
    await chat.choose(chat.cards()[0].id, 'rule_answer');
    expect(chat.rules()).toEqual(['존댓말로 써줘.']);
    expect(chat.callAi).not.toHaveBeenCalled();
    expect(chat.showToast).toHaveBeenCalledWith(expect.stringContaining('보고서가 전환되'));
  });
});
