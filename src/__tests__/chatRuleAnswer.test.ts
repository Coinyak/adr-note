import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseChatRuleCommand } from '../domain/chatActions';
import * as tauriAi from '../services/tauri/ai';
import type { ChatMessage } from '../types/adr';
import { makeCase, setupWithStatefulChat } from './support/useAiWorkflowHarness';

/** 규칙으로 오인된 말이라도 한 번 눌러 되돌리고 원래 질문의 답을 받을 수 있어야 한다. */
function setupChat() {
  const callAi = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true, data: { reply: '합성 답변', providerUsed: 'stub', phiMasked: false },
  } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);
  const curCase = makeCase();
  const updateReportConfig = vi.fn();
  const setReportScopedRules = vi.fn();
  const chat = setupWithStatefulChat({ curCase, updateReportConfig, setReportScopedRules });
  const send = (text: string) => act(async () => { await chat.result.current.handleSendChat(text, []); });
  const choose = (id: string, option: 'rule_answer' | 'rule_save') =>
    act(async () => { chat.result.current.handleResolveChatChoice(id, option, option); });
  const card = (): ChatMessage => {
    const found = chat.chatThreadsRef.current[0].messages.find((message) => message.ruleConfirm);
    if (!found) throw new Error('규칙 카드가 없습니다.');
    return found;
  };
  return { callAi, curCase, updateReportConfig, setReportScopedRules, send, choose, card };
}

describe('규칙으로 오인된 말', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test('공통 규칙 카드에서 저장하지 않고 원래 질문의 답을 한 번만 받는다', async () => {
    const question = '왜 존댓말 규칙이 안 지켜졌는지 설명해줘';
    const chat = setupChat();
    await chat.send(question);
    expect(chat.callAi).not.toHaveBeenCalled();
    const { id } = chat.card();
    await chat.choose(id, 'rule_answer');
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].userPrompt).toContain(question);
    expect(chat.card().ruleConfirm?.status).toBe('cancelled');
    await chat.choose(id, 'rule_answer');
    await chat.choose(id, 'rule_save');
    expect(chat.callAi).toHaveBeenCalledTimes(1);
    expect(chat.updateReportConfig).not.toHaveBeenCalled();
  });

  test('이번 보고서에 바로 적용된 규칙을 취소하고 원래 질문의 답을 받는다', async () => {
    const question = '이 보고서에서만 약어를 금지하면 뭐가 달라지는지 설명해줘';
    const chat = setupChat();
    await chat.send(question);
    expect(chat.setReportScopedRules).toHaveBeenLastCalledWith(chat.curCase.id, [expect.stringContaining('약어를 금지하면')]);
    await chat.choose(chat.card().id, 'rule_answer');
    expect(chat.setReportScopedRules).toHaveBeenLastCalledWith(chat.curCase.id, []);
    await waitFor(() => expect(chat.callAi).toHaveBeenCalledTimes(1));
    expect(chat.callAi.mock.calls[0][0].userPrompt).toContain(question);
  });
});

test('작성 지시를 질문·거부로 오인해 저장하지 않고 넘기지 않는다', () => {
  for (const rule of [
    '앞으로 모든 보고서는 비교 표현 없이 간결하게 부탁드려요',
    '앞으로 모든 보고서에 주의할 점 항목은 생략하도록',
    '모든 문서에서 존댓말은 이제 그만',
    '앞으로 모든 보고서에 글머리표 추가는 금지',
  ]) expect(parseChatRuleCommand(rule)?.scope, rule).toBe('global');
});

test('물음표로 묻거나 저장을 직접 거부한 말은 카드도 띄우지 않는다', () => {
  for (const text of [
    '이번 보고서만 존댓말로 쓰면 이상할까?',
    '앞으로 모든 보고서에 존댓말 규칙 추가할까요? 조언해 주세요',
    '공통 규칙으로는 저장하지 말아줘',
    '규칙 등록은 하지 마',
  ]) expect(parseChatRuleCommand(text), text).toBeNull();
});

test('앱이 안내한 문구 "앞으로 모든 보고서…"는 표현과 상관없이 저장 카드로 확인한다', () => {
  for (const rule of [
    '앞으로 모든 보고서는 개조식으로 써줘',
    '앞으로 모든 보고서 검토의견은 다섯 문장 넘기지 마',
    '앞으로 모든 보고서의 결론은 무슨 약이 원인인지부터 쓴다',
    '앞으로 모든 보고서에서 불필요한 형용사는 넣지 말 것',
  ]) expect(parseChatRuleCommand(rule), rule).toEqual({ scope: 'global', text: rule });
  expect(parseChatRuleCommand('앞으로 모든 보고서는 개조식으로 쓸까?')).toBeNull();
  expect(parseChatRuleCommand('앞으로 모든 보고서에 이 규칙은 적용하지 마')).toBeNull();
});
