import { act } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriMeddra from '../services/tauri/meddra';
import { describe, expect, test, vi } from 'vitest';
import type { ChatThread } from '../types/adr';
import { makeCase, setup } from './support/useAiWorkflowHarness';

describe('MedDRA literature boundary in chat routing', () => {
  test('keeps literature failure questions and a bare recheck out of the MedDRA lookup path', async () => {
    const curCase = makeCase({ id: 'case_literature_recheck' });
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 2, enCount: 0, totalCount: 2 });
    const search = vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockResolvedValue([]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '합성 문헌 경로 답변', providerUsed: 'stub', phiMasked: false },
    } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>);

    const initialMessages: ChatThread['messages'] = [
      { id: 'u_meddra', sender: 'user', text: '구역 메드라 코드 알려줘', meta: '' },
      {
        id: 'a_meddra', sender: 'ai', text: '로컬 MedDRA DB 조회 결과\n\n1. **구역** → 구역 (`LLT 10028813`)',
        meta: '로컬 MedDRA 조회',
        meddraLookup: { outcome: 'matched', terms: ['구역'] },
      },
    ];
    for (let i = 0; i < 4; i += 1) {
      initialMessages.push({ id: `u_lit_${i}`, sender: 'user', text: '문헌을 검색해줘', meta: '' });
      initialMessages.push({ id: `a_lit_${i}`, sender: 'ai', text: '문헌을 찾지 못했어요.', meta: '' });
    }

    const questions = [
      '왜 아까 검색한 문헌 조회가 실패했어?',
      '왜 이전 검색에서 논문 조회가 안 돼?',
      '확인해봐',
    ];
    for (const [index, question] of questions.entries()) {
      const thread: ChatThread = {
        id: `thread_literature_${index}`,
        caseId: curCase.id,
        title: '합성 문헌 실패 대화',
        updatedAt: '',
        messages: [...initialMessages],
      };
      const commitMessagesToThread = vi.fn((_threadId: string, nextMessages: ChatThread['messages']) => {
        thread.messages = nextMessages;
      });
      const view = setup({
        curCase,
        chatThreadsRef: { current: [thread] },
        activeThreadIdRef: { current: thread.id },
        commitMessagesToThread,
      });
      search.mockClear();
      send.mockClear();
      await act(async () => {
        await view.result.current.handleSendChat(question, []);
      });
      expect(search).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });
});
