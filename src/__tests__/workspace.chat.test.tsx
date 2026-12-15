import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriClinical from '../services/tauri/clinical';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { ChatMarkdown } from '../components/ChatMarkdown';

import { getMascotStatus, getTopPolicySelect, openNewBlankInEditor, loadSamplesAndOpenFirstFromHome, openReportSettingsFromHeader, installWorkspaceTestHooks } from './support/workspaceTestHarness';

async function flushChatSend() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('ADR Note workspace & home library integration', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

test('상단과 검토의견의 평가 방식 · 규칙 버튼이 같은 설정 모달을 연다', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    openNewBlankInEditor();

    const actionsLeft = container.querySelector('.actions-left') as HTMLElement;
    const referenceButton = within(actionsLeft).getByRole('button', { name: '참고자료 · 사전' });
    const rulesButton = within(actionsLeft).getByRole('button', { name: '평가 방식 · 규칙' });
    expect(within(actionsLeft).queryByRole('button', { name: '규칙' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '양식 설정' })).not.toBeInTheDocument();
    expect(rulesButton.parentElement).toContainElement(referenceButton);

    fireEvent.click(rulesButton);
    const modal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '평가 방식 · 규칙' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '새 평가 방식 만들기' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '저장된 기존 방식' })).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '공통 표시 항목' })).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '공통 작성 규칙' })).toBeInTheDocument();
    expect(within(modal).getByRole('combobox', { name: '기본 방식' })).toBeInTheDocument();
    expect(within(modal).getByRole('button', { name: '새 방식 만들기' })).toBeInTheDocument();
    expect(within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/)).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 평가 기준' }), {
      target: { value: '메뉴 모달에서도 동일하게 저장되는 기준' },
    });
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 이름' }), {
      target: { value: '메뉴에서 만든 방식' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '저장' }));
    expect(within(modal).getByRole('listitem', { name: '저장된 평가 방식 메뉴에서 만든 방식' })).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: '설정 닫기' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    });
    const opinionSection = container.querySelector('.a4-sec-opinion') as HTMLElement;
    fireEvent.click(within(opinionSection).getByRole('button', { name: '평가 방식 · 규칙' }));

    const reopenedModal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(reopenedModal).getByRole('heading', { name: '평가 방식 · 규칙' })).toBeInTheDocument();
    expect(within(reopenedModal).getByRole('listitem', { name: '저장된 평가 방식 메뉴에서 만든 방식' })).toBeInTheDocument();
  });

test('renders clean formatted Markdown in ChatMarkdown without raw asterisks', () => {
    const { container } = render(
      <ChatMarkdown text={'핵심 요약입니다.\n\n**굵은 텍스트** 확인\n- 첫 번째 항목\n- 두 번째 항목'} />
    );
    expect(container.querySelector('strong')?.textContent).toBe('굵은 텍스트');
    expect(container.querySelectorAll('ul > li').length).toBe(2);
    expect(container.textContent).not.toContain('**');
  });

test('새 보고서와 다른 보고서의 이전 대화는 AI 요청에 섞이지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const submit = async (message: string, expectedCalls: number) => {
        const composer = container.querySelector('#chatInput')!;
        composer.textContent = message;
        fireEvent.click(screen.getByRole('button', { name: '보내기' }));
        await waitFor(() => expect(send).toHaveBeenCalledTimes(expectedCalls));
        await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      };
      await submit('첫 문서 비밀표식 ALPHA', 1);
      await submit('같은 문서 후속 질문', 2);
      expect(
        `${send.mock.calls[1][0].systemPrompt}\n${JSON.stringify(send.mock.calls[1][0].messages ?? [])}`,
      ).toContain('첫 문서 비밀표식 ALPHA');

      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      expect(screen.queryByText('첫 문서 비밀표식 ALPHA')).not.toBeInTheDocument();
      await submit('두 번째 문서 질문', 3);
      expect(
        `${send.mock.calls[2][0].systemPrompt}\n${JSON.stringify(send.mock.calls[2][0].messages ?? [])}`,
      ).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(send.mock.calls[2][0].userPrompt).not.toContain('첫 문서 비밀표식 ALPHA');

      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByText('첫 문서 비밀표식 ALPHA'));
      expect(screen.getByText('첫 문서 비밀표식 ALPHA')).toBeInTheDocument();
      await submit('다른 문서에서 보낸 질문', 4);
      expect(
        `${send.mock.calls[3][0].systemPrompt}\n${JSON.stringify(send.mock.calls[3][0].messages ?? [])}`,
      ).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(send.mock.calls[3][0].userPrompt).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(screen.queryByText('첫 문서 비밀표식 ALPHA')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      expect(within(screen.getByTestId('chat-history-popover')).getByText('첫 문서 비밀표식 ALPHA')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });

test('기존에 저장된 문서로 이동해도 이전 문서의 대화가 전송되지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      loadSamplesAndOpenFirstFromHome();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '첫 사례 대화 ALPHA';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      fireEvent.click(screen.getByTestId('doc-card-c2').querySelector('.doc-card-open') as HTMLButtonElement);
      expect(screen.queryByText('첫 사례 대화 ALPHA')).not.toBeInTheDocument();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '둘째 사례의 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(
        `${send.mock.calls[1][0].systemPrompt}\n${JSON.stringify(send.mock.calls[1][0].messages ?? [])}`,
      ).not.toContain('첫 사례 대화 ALPHA');
    } finally { send.mockRestore(); }
  });

test('문서 연결 정보가 없는 기존 대화는 보존하되 새로운 요청에 포함하지 않는다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      chatThreads: [{ id: 'legacy-thread', title: '기존 대화', updatedAt: '2026-01-01', messages: [
        { id: 'legacy-message', sender: 'user', text: '오래된 비밀표식 LEGACY', meta: '' },
      ] }],
    }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      const history = await screen.findByTestId('chat-history-popover');
      await waitFor(() => expect(within(history).getByText('기존 대화')).toBeInTheDocument());
      fireEvent.click(within(history).getByText('기존 대화'));
      expect(screen.getByText('오래된 비밀표식 LEGACY')).toBeInTheDocument();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '새 문서 합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).not.toContain('오래된 비밀표식 LEGACY');
      expect(screen.queryByText('오래된 비밀표식 LEGACY')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      expect(within(screen.getByTestId('chat-history-popover')).getByText('기존 대화')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });

test('오래 걸리는 AI 요청의 경과 시간과 중단 안내를 표시한다', async () => {
    let finish!: (value: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      vi.useFakeTimers();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('0분 0초');
      act(() => { vi.advanceTimersByTime(31_000); });
      expect(getMascotStatus()).toHaveTextContent('0분 31초');
      expect(getMascotStatus()).toHaveTextContent('필요하면 작업을 중단할 수 있습니다');
      await flushChatSend();
      expect(send).toHaveBeenCalledTimes(1);
      await act(async () => { finish({ ok: true, data: { reply: '완료', providerUsed: 'test', phiMasked: false } }); });
      expect(getMascotStatus()).toBeEmptyDOMElement();
    } finally { vi.useRealTimers(); send.mockRestore(); }
  });

test('A4 상단 배너에 auto에서 실제 적용되는 추론 강도와 Antigravity 티어 모델을 표시한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: {
        provider: 'antigravityCli',
        model: 'gemini-4-hydrogen-high',
        visibleModels: { antigravityCli: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'] },
        reasoningEffort: 'auto',
        maskPhiForCloud: true,
        confirmPhiBeforeSend: false,
      },
    }));
    let finish!: (value: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '안녕하세요';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const status = await waitFor(() => {
        const element = container.querySelector('.a4-work-status');
        expect(element).toBeInTheDocument();
        return element as HTMLElement;
      });
      // auto는 쓰기 단계에서 low로 적용되고, -high 접미사는 실제 호출 모델에 맞춰 -low가 된다.
      expect(status).toHaveTextContent('gemini-4-hydrogen-low');
      expect(status).toHaveTextContent('추론 low');
      expect(status).not.toHaveTextContent('gemini-4-hydrogen-high');
      expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument();
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');

      await act(async () => {
        finish({ ok: true, data: { reply: '완료', providerUsed: 'AntigravityCli', phiMasked: true } });
      });
    } finally {
      send.mockRestore();
    }
  });

test('deleting a conversation prevents a pending response from recreating it', async () => {
    let finish!: (reply: tauriAi.LlmChatSafeResult) => void;
    const reply = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '합성 삭제 대화';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByRole('button', { name: '합성 삭제 대화 삭제' }));
      await flushChatSend();
      await act(async () => {
        finish({ ok: true, data: { reply: '늦은 합성 응답', providerUsed: 'test', phiMasked: false } });
      });
      expect(screen.queryByText('늦은 합성 응답')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('chat-history-popover')).queryByText('합성 삭제 대화')).not.toBeInTheDocument();
    } finally {
      reply.mockRestore();
    }
  });

test('shows chatbot activity only in the conversation whose request is pending', async () => {
    const finishReplies: Array<(reply: tauriAi.LlmChatSafeResult) => void> = [];
    const reply = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((finish) => { finishReplies.push(finish); })
    );

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();

      const header = container.querySelector('.util-left')!;
      expect(header.firstElementChild).toHaveTextContent('ADR Note');
      expect(header.firstElementChild?.querySelector('img')).toHaveAttribute('src', '/mascot/icon.svg');
      const chatPane = screen.getByRole('complementary', { name: 'AI 도우미' });
      expect(chatPane.querySelector('.chat-head-title, .chat-head img')).not.toBeInTheDocument();
      const mascot = chatPane.querySelector('.chat-mascot-dock img')!;
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      expect(mascot.parentElement?.nextElementSibling).toHaveClass('chat-composer-wrap');
      expect(screen.queryByRole('heading', { name: '무엇을 도와드릴까요?' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'EMR 정리해 초안 작성' })).not.toBeInTheDocument();

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '안녕하세요';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('답변 준비 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/thinking.svg');
      await flushChatSend();
      expect(finishReplies).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: '새 대화' }));
      expect(getMascotStatus()).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('보고서 작업 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/writing.svg');
      await flushChatSend();
      expect(finishReplies).toHaveLength(2);

      await act(async () => {
        finishReplies[0]({ ok: true, data: { reply: '테스트 응답', providerUsed: 'test', phiMasked: false } });
      });
      expect(screen.queryByText('테스트 응답')).not.toBeInTheDocument();
      expect(getMascotStatus()).toHaveTextContent('보고서 작업 중…');

      await act(async () => {
        finishReplies[1]({ ok: false, offlinePreview: false, error: '테스트 연결 오류' });
      });
      expect(screen.getByText(/AI 호출에 실패했습니다/)).toBeInTheDocument();
      expect(getMascotStatus()).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('실패'),
      );
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      expect(recentFlow).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);
      expect(recentFlow).toHaveTextContent('실패');
      expect(recentFlow).toHaveTextContent('요청을 완료하지 못했습니다.');

      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByText('안녕하세요'));
      expect(screen.getByText('테스트 응답')).toBeInTheDocument();
      expect(getMascotStatus()).toBeEmptyDOMElement();
      // Returning to the first conversation restores its own completion, not the
      // failure that happened in the second conversation.
      await waitFor(() => {
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('답변을 정리했어요');
      });
      expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).not.toHaveTextContent('실패');
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
    } finally {
      reply.mockRestore();
    }
  });

test('animates the chatbot for document reviews and proofreading begun outside the chat', async () => {
    const finishReplies: Array<(reply: tauriAi.LlmChatSafeResult) => void> = [];
    const request = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishReplies.push(resolve); })
    );

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const documentBody = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      documentBody.textContent = '합성 본문입니다.';
      fireEvent.input(documentBody);
      fireEvent.blur(documentBody);

      const mascot = container.querySelector('.chat-mascot-dock img')!;
      const status = within(screen.getByRole('complementary', { name: 'AI 도우미' })).getByRole('status');
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      expect(status).toHaveTextContent('보고서를 준비하고 AI에 검토 요청 중');
      expect(mascot).toHaveAttribute('src', '/mascot/thinking.svg');

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      expect(status).toHaveTextContent('첨삭 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/writing.svg');
      await flushChatSend();
      expect(finishReplies.length).toBeGreaterThan(0);

      await act(async () => { finishReplies[0]({ ok: false, offlinePreview: false, error: '합성 연결 오류' }); });
      expect(status).toHaveTextContent('첨삭 중…');
      await act(async () => { finishReplies[1]({ ok: false, offlinePreview: true }); });
      expect(status).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
    } finally {
      request.mockRestore();
    }
  });

test('chat request receives selected text, prior AI change, current tables, and document state', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '선택 범위와 직전 수정 맥락을 확인했습니다.', providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      editor.textContent = '합성약 A 투여 후 발진.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const textNode = editor.firstChild!;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 7);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const rect = { x: 10, y: 10, width: 10, height: 20, top: 10, right: 20, bottom: 30, left: 10, toJSON: () => ({}) } as DOMRect;
      range.getBoundingClientRect = () => rect;
      await act(async () => {
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이거 왜 이렇게 판단했어?';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const request = send.mock.calls[0][0];
      expect(request.systemPrompt).toContain('[구조화된 대화 맥락]');
      expect(request.systemPrompt).toContain('선택 영역(detail): 합성약 A');
      expect(request.systemPrompt).toContain('현재 문서: (제목 없음)');
      expect(request.systemPrompt).toContain('의심약 0 · 이상반응 0 · 병용약 0');
      const reply = await screen.findByText('선택 범위와 직전 수정 맥락을 확인했습니다.');
      expect(reply).toBeInTheDocument();
      expect(screen.getByText('적용한 규칙·맥락 보기')).toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });

test('applies custom natural-language rules live in report config modal', async () => {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(opinionEditor.textContent).toContain('WHO-UMC');

    openReportSettingsFromHeader();
    fireEvent.click(screen.getByRole('button', { name: /\+ WHO-UMC로 평가하되/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 검토의견은 존댓말로 작성해라/ }));

    expect(opinionEditor.textContent).not.toContain('WHO-UMC');
    expect(opinionEditor.textContent).toContain('타당합니다.');
    expect(screen.getByText('규칙 2')).toBeInTheDocument();
  });

test('규칙 버튼에서 기존 작성 규칙을 수정하고 취소하거나 저장한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    openReportSettingsFromHeader();
    const modal = document.getElementById('modalReportConfig') as HTMLElement;
    const input = within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/);
    fireEvent.change(input, { target: { value: '합성 기존 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '+ 규칙 추가' }));
    fireEvent.click(within(modal).getByRole('button', { name: '합성 기존 규칙 수정' }));
    const editInput = within(modal).getByRole('textbox', { name: '작성 규칙 수정' });
    expect(editInput).toHaveFocus();
    fireEvent.change(editInput, { target: { value: '취소할 내용' } });
    fireEvent.click(within(modal).getByRole('button', { name: '규칙 수정 취소' }));
    expect(within(modal).getByText('합성 기존 규칙')).toBeInTheDocument();
    const originalEditButton = within(modal).getByRole('button', { name: '합성 기존 규칙 수정' });
    expect(originalEditButton).toHaveFocus();
    fireEvent.click(originalEditButton);
    fireEvent.change(within(modal).getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: '합성 수정 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '규칙 수정 저장' }));
    expect(within(modal).getByText('합성 수정 규칙')).toBeInTheDocument();
    expect(within(modal).getByRole('button', { name: '합성 수정 규칙 수정' })).toHaveFocus();
    await waitFor(() => {
      const rules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').reportConfig.customRules;
      expect(rules).toHaveLength(1);
      expect(rules[0]).toMatchObject({ text: '합성 수정 규칙', enabled: true });
    });
  });

test('규칙 모달을 닫으면 수정 상태를 초기화한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    openReportSettingsFromHeader();
    let modal = document.getElementById('modalReportConfig') as HTMLElement;
    const input = within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/);
    fireEvent.change(input, { target: { value: '닫기 전 합성 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '+ 규칙 추가' }));
    fireEvent.click(within(modal).getByRole('button', { name: '닫기 전 합성 규칙 수정' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: '저장하지 않은 수정' } });
    fireEvent.click(within(modal).getByRole('button', { name: '설정 닫기' }));

    openReportSettingsFromHeader();
    modal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(modal).queryByRole('textbox', { name: '작성 규칙 수정' })).not.toBeInTheDocument();
    expect(within(modal).getByText('닫기 전 합성 규칙')).toBeInTheDocument();
  });

test('작성 규칙 조회는 저장 없이 활성 규칙을 답하고 AI를 호출하지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '앞으로 모든 보고서에서 검토의견은 존댓말로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await screen.findByText(/작성 규칙에 추가했습니다\. 저장된 규칙은 총 1건/);
      const countBeforeQuery = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules.length;

      composer.textContent = '현재 작성 규칙이 뭐야?';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/현재 활성 작성 규칙은 1건이에요\./)).toBeInTheDocument();
      expect(screen.getAllByText(/검토의견은 존댓말로 작성해줘\./).length).toBeGreaterThan(0);
      const countAfterQuery = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules.length;
      expect(countAfterQuery).toBe(countBeforeQuery);
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

test('이번 문서만 규칙은 공통 규칙을 바꾸지 않고 현재 보고서에만 적용되며 요청 시 공통 규칙으로 승격한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '초안을 정리했어요.\n```adr-update\n{"detail":"합성 초안 본문입니다."}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이번 문서만 존댓말로 써줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(
        await screen.findByText(/이 보고서에 한해 다음 작성부터 적용할게요\. 공통 작성 규칙은 그대로 두었어요\./)
      ).toBeInTheDocument();
      const globalBefore =
        JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').reportConfig?.customRules ?? [];
      expect(globalBefore).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();

      composer.textContent = '현재 작성 규칙이 뭐야?';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/공통 활성 작성 규칙은 없고/)).toBeInTheDocument();
      expect(screen.getAllByText(/존댓말로 써줘\./).length).toBeGreaterThan(0);
      expect(send).not.toHaveBeenCalled();

      composer.textContent = '합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[이번 보고서 임시 규칙]');
      expect(send.mock.calls[0][0].systemPrompt).toContain('- 존댓말로 써줘.');

      // 새 보고서(문서 B)에는 문서 A의 임시 규칙이 섞이지 않는다.
      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      composer.textContent = '다른 합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('[이번 보고서 임시 규칙]');
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('존댓말로 써줘.');

      // 문서 B에 임시 규칙을 두고 공통 규칙으로 승격하면 정확히 1건 저장되고 중복되지 않는다.
      composer.textContent = '이번 보고서만 짧게 써줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/이 보고서에 한해 다음 작성부터 적용할게요\./)).toBeInTheDocument();

      composer.textContent = '앞으로 모든 보고서에도 그렇게 해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/작성 규칙에 추가했습니다\. 저장된 규칙은 총 1건/)).toBeInTheDocument();
      await waitFor(() => {
        const globalRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
          .reportConfig.customRules;
        expect(globalRules).toHaveLength(1);
        expect(globalRules[0]).toMatchObject({ text: '짧게 써줘.', enabled: true });
      });

      composer.textContent = '앞으로 모든 보고서에 이 규칙을 추가해.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => {
        const globalRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
          .reportConfig.customRules;
        expect(globalRules).toHaveLength(1);
      });

      // 승격된 공통 규칙은 새 보고서(문서 C) 프롬프트에도 포함된다.
      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      composer.textContent = '세 번째 합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].systemPrompt).toContain('[사용자 작성 규칙]');
      expect(send.mock.calls[2][0].systemPrompt).toContain('- 짧게 써줘.');
    } finally {
      send.mockRestore();
    }
  });

test('빈칸 조회는 현재 표를 읽어 답하고 문서와 규칙을 바꾸지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-library')).toBeInTheDocument());
      loadSamplesAndOpenFirstFromHome();
      const adrStart = screen.getByLabelText('이상반응 발현일 1') as HTMLInputElement;
      const suspectEnd = screen.getByLabelText('의심약 종료일 1') as HTMLInputElement;
      const before = [adrStart.value, suspectEnd.value];
      const rulesBefore = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig?.customRules?.length ?? 0;

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이 보고서에서 빈칸만 알려줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/현재 표에서 확인된 빈칸은 1개예요\./)).toBeInTheDocument();
      expect(screen.getByText(/병용약 3 \(.*\): 투여 종료일/)).toBeInTheDocument();
      const jumpBtn = screen.getByRole('button', { name: '병용약 3 · 투여 종료일 칸으로 이동' });
      fireEvent.click(jumpBtn);
      expect(screen.getByLabelText('병용약 종료일 3')).toHaveFocus();
      expect([adrStart.value, suspectEnd.value]).toEqual(before);
      const rulesAfter = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig?.customRules?.length ?? 0;
      expect(rulesAfter).toBe(rulesBefore);
      expect(send).not.toHaveBeenCalled();

      // 본문과 표 날짜 불일치 점검: 모델 호출·문서 수정 없이 두 날짜를 짚고 해당 칸으로 이동한다.
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      const detailEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '11월 3일 오전 투약 후 이상반응이 발생하였다.';
      fireEvent.input(detailEditor);
      const adrStartWrite = screen.getByLabelText('이상반응 발현일 1') as HTMLInputElement;
      fireEvent.change(adrStartWrite, { target: { value: '2026-11-04' } });
      composer.textContent = '날짜가 맞는지도 봐줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/확인이 필요한 날짜 차이/)).toBeInTheDocument();
      expect(screen.getByText(/표에는 2026-11-04, 본문에는 11월 3일/)).toBeInTheDocument();
      expect(screen.getByText(/어느 날짜가 맞는지는 원기록으로 확인해 주세요\./)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이상반응 1 · 발현일 칸으로 이동' }));
      expect(adrStartWrite).toHaveFocus();
      expect(adrStartWrite.value).toBe('2026-11-04');
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

test('대화형 후속 조작은 두 번째 글 위 제안만 적용하고 같은 항목을 되돌린다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [
        { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' },
        { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기' },
      ],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 기록: 추적보고 및 확인후.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await screen.findByRole('button', { name: '확인 후 적용' });

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      expect(editor.textContent).toContain('추적보고');
      expect(editor.textContent).not.toContain('추적 보고');
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      const manuallyEdited = `${editor.textContent}\n사용자 직접 수정`;
      editor.textContent = manuallyEdited;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/적용 뒤 해당 항목이 바뀌어 자동으로 되돌리지 않았어요/)).toBeInTheDocument();
      expect(editor.textContent).toBe(manuallyEdited);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

test('대화형 후속 조작은 두 번째 표 제안만 적용하고 해당 표만 되돌린다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [],
      adrRows: [{ term: '합성 발진', startDate: '2026-11-30', outcome: '회복중', sae: '비중대', action: '모니터링' }],
      suspectRows: [{ drug: '가상약 A', dose: '10mg', freq: '1', interval: '1일', startDate: '2026-11-30', indication: '합성 적응증', action: '투여중지', rechallenge: '모름' }],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성 사례: 가상약 A 투여 후 발진.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await screen.findByText('5. 의심의약품 표 (1건)');

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상약 A'));
      expect(screen.queryByDisplayValue('합성 발진')).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.queryByLabelText('의심약명 1')).not.toBeInTheDocument());
      expect(screen.queryByDisplayValue('가상약 A')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('합성 발진')).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

test('does not auto-enable CLIs on fresh start, lets user opt-in & filter visible LLM models, and closes picker cleanly', async () => {
    await act(async () => { render(<App />); });
    openNewBlankInEditor();

    // 1. Fresh start: Codex/Claude must NOT be connected automatically
    const trigger = await screen.findByRole('button', { name: '모델 선택 열기' });
    await waitFor(() => {
      expect(trigger.textContent).toContain('AI 연결 필요');
    });
    fireEvent.click(trigger);
    const emptyPop = screen.getByTestId('llm-model-popover');
    expect(within(emptyPop).getByText(/연결된 AI가 없습니다/)).toBeInTheDocument();
    expect(within(emptyPop).queryByText('Codex')).not.toBeInTheDocument();
    expect(within(emptyPop).queryByText('Claude')).not.toBeInTheDocument();

    // Dismiss via footer close button (✕)
    fireEvent.click(within(emptyPop).getByRole('button', { name: '모델 선택 닫기' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // 2. Open LLM Settings via footer "모델 관리…" and connect ONLY Ollama Local
    fireEvent.click(trigger);
    await act(async () => { fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 관리…' })); });
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ollama 로컬 연결 토글' })); });
    await waitFor(() => {
      const visibilityCard = screen.getByTestId('model-visibility-card');
      expect(within(visibilityCard).getByText('qwen3.5:4b')).toBeInTheDocument();
      expect(within(visibilityCard).getByText('gemma4:12b')).toBeInTheDocument();
    });

    // 3. Uncheck gemma4:12b so ONLY qwen3.5:4b appears in ChatPane
    const visibilityCard = screen.getByTestId('model-visibility-card');
    await act(async () => { fireEvent.click(within(visibilityCard).getByLabelText('gemma4:12b')); });
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

    fireEvent.click(trigger);
    const pop = screen.getByTestId('llm-model-popover');
    expect(within(pop).getByText('Ollama')).toBeInTheDocument();
    expect(within(pop).getByText('qwen3.5:4b')).toBeInTheDocument();
    expect(within(pop).queryByText('gemma4:12b')).not.toBeInTheDocument();
    expect(within(pop).queryByText('Codex')).not.toBeInTheDocument();

    // 4. Dismissal via Escape and outside mousedown
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByTestId('llm-model-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // 5. Selecting qwen3.5:4b closes popover and updates trigger label
    fireEvent.click(trigger);
    await act(async () => { fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: 'qwen3.5:4b' })); });
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();
    expect(trigger.textContent).toContain('Ollama · qwen3.5:4b');
  });

test('isolates undo stack per case and guards Korean IME Enter in chat composer', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '수정된 검토의견 1';
    fireEvent.blur(opinionEditor);

    fireEvent.click(screen.getByRole('button', { name: /새 보고서/ }));
    expect(opinionEditor.textContent).toBe('');

    fireEvent.click(screen.getByTitle('실행 취소'));
    expect(screen.getByText('되돌릴 기록이 없습니다.')).toBeInTheDocument();
    expect(opinionEditor.textContent).toBe('');

    const chatInput = container.querySelector('#chatInput') as HTMLDivElement;
    chatInput.textContent = '한글 조합중';
    fireEvent.keyDown(chatInput, { key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true } });
    expect(container.querySelector('.msg.user')).toBeNull();
    expect(chatInput.textContent).toBe('한글 조합중');
  });

test('기존 academic 설정은 열 때 표준 보고와 병용약·기저질환 감별 표시로 변환한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      policy: 'academic',
      reportConfig: { opinionParts: { concomDiff: false } },
    }));

    render(<App />);
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.policy).toBe('clinical');
      expect(saved.reportConfig.opinionParts.concomDiff).toBe(true);
      expect(JSON.stringify(saved)).not.toContain('academic');
    });

    openNewBlankInEditor();
    expect(getTopPolicySelect()).toHaveValue('clinical');
    openReportSettingsFromHeader();
    const reportModal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(reportModal).getByRole('checkbox', { name: '검토의견 표현 병용약·기저질환 감별' })).toBeChecked();
  });

test('최상위 policy가 strict이어도 저장 프로필만 academic에서 정규화해 다시 저장한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      policy: 'strict',
      reportConfig: {
        sections: { patient: true, opinion: true },
        customRules: [{ id: 'rule_keep', text: '보존할 합성 규칙', enabled: true }],
        evaluationProfiles: [{
          id: 'legacy_profile',
          name: '저장된 legacy 방식',
          policy: 'academic',
          evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
          opinionParts: { concomDiff: false, literature: true },
          ending: 'polite',
        }],
      },
    }));

    render(<App />);
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(JSON.stringify(saved)).not.toContain('academic');
      expect(saved.policy).toBe('strict');
      expect(saved.reportConfig.sections).toMatchObject({ patient: true, opinion: true });
      expect(saved.reportConfig.customRules).toEqual([
        { id: 'rule_keep', text: '보존할 합성 규칙', enabled: true },
      ]);
      expect(saved.reportConfig.evaluationProfiles[0]).toMatchObject({
        id: 'legacy_profile',
        name: '저장된 legacy 방식',
        policy: 'clinical',
        evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
        opinionParts: { concomDiff: true, literature: true },
        ending: 'polite',
      });
    });
  });

test.each([
    'API 키 보관 안내: 기존 키가 평문 파일에 남아 있습니다.',
    'API 키 보관 오류: 키체인 접근이 거부됐습니다.',
  ])('키 보관 상태를 자세한 설정에서 표시한다: %s', async (detail) => {
    const probe = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([{
      id: 'openAiApi', label: 'OpenAI', category: 'api_key', available: false, detail, models: [],
    }]);
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
      expect(await within(screen.getByTestId('detailed-settings-modal')).findByRole('alert')).toHaveTextContent(detail);
    } finally { probe.mockRestore(); }
  });

test('이미 ChatGPT에 로그인했어도 앱 연결을 다시 켤 수 있다', async () => {
    const probe = vi.spyOn(tauriAi, 'detectProvidersSafe').mockImplementation(async (config) => [{
      id: 'codexCli', label: 'ChatGPT / Codex 구독 CLI', category: 'subscription_cli', installed: true,
      authenticated: true, available: (config.enabledProviders || []).includes('codexCli'), detail: 'ChatGPT 로그인됨', models: ['gpt-6.2-sol'],
    }]);
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      const wizard = screen.getByTestId('onboarding-wizard');
      const connect = await within(wizard).findByRole('button', { name: '앱에 연결' });
      expect(within(wizard).queryByRole('button', { name: 'ChatGPT 로그인' })).not.toBeInTheDocument();
      fireEvent.click(connect);
      await waitFor(() => expect(within(wizard).queryByRole('button', { name: '앱에 연결' })).not.toBeInTheDocument());
      expect(probe.mock.calls.some(([config]) => config.enabledProviders?.includes('codexCli'))).toBe(true);
    } finally { probe.mockRestore(); }
  });

test('opens the settings cards when an AI provider is already connected', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: { provider: 'codexCli', enabledProviders: ['codexCli'] },
    }));
    await act(async () => { render(<App />); });

    // Wait for the saved provider to be detected through the normal settings flow.
    openNewBlankInEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '모델 선택 열기' })).toHaveTextContent(/Codex/));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '설정' })); });
    const wizard = screen.getByTestId('onboarding-wizard');
    expect(within(wizard).getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();
    expect(within(wizard).getByText('ChatGPT 로그인됨 ✓')).toBeInTheDocument();
    expect(within(wizard).queryByRole('button', { name: 'ChatGPT 로그인' })).not.toBeInTheDocument();
    expect(within(wizard).getByRole('link', { name: /Codex 설치 안내/ })).toHaveAttribute('href', 'https://developers.openai.com/codex/cli');
    expect(await within(wizard).findByText(/바로 연결 가능 감지됨/)).toBeInTheDocument();
    fireEvent.click(within(wizard).getByRole('button', { name: '평가 방식' }));
    expect(within(wizard).getByRole('heading', { name: '평가 방식' })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /표준 보고/ })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /엄격 규제/ })).toBeInTheDocument();

    await act(async () => { fireEvent.click(within(wizard).getByRole('button', { name: '자세한 설정' })); });
    const detailed = screen.getByTestId('detailed-settings-modal');
    await act(async () => { fireEvent.click(within(detailed).getByRole('button', { name: '간편 설정 (카드형)' })); });
    expect(screen.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '초기 세팅 닫기' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '문서 목록' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '설정' })); });
    expect(screen.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();
  });

test('로그인 도중 자세한 설정으로 전환해도 개인정보 보호 설정을 보존한다', async () => {
    let finishLogin!: () => void;
    const login = vi.spyOn(tauriAi, 'loginCodexSafe').mockImplementation(() => new Promise<void>((resolve) => { finishLogin = resolve; }));
    const detect = vi.spyOn(tauriAi, 'detectProvidersSafe').mockResolvedValue([
      { id: 'codexCli', label: 'ChatGPT / Codex', category: 'subscription_cli', installed: true, available: false, detail: '로그인 필요', models: [] },
    ]);
    try {
      window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true, llmConfig: { provider: 'auto', maskPhiForCloud: false, enabledProviders: [] } }));
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      const wizard = screen.getByTestId('onboarding-wizard');
      const loginButton = within(wizard).getByRole('button', { name: 'ChatGPT 로그인' });
      await waitFor(() => expect(loginButton).toBeEnabled());
      fireEvent.click(loginButton);
      fireEvent.click(within(wizard).getByRole('button', { name: '자세한 설정' }));
      const masking = screen.getByRole('checkbox', { name: '클라우드 전송 시 성명·등록번호 자동 마스킹' });
      fireEvent.click(masking);
      await act(async () => { finishLogin(); });
      expect(masking).toBeChecked();
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').llmConfig).toMatchObject({ provider: 'codexCli', maskPhiForCloud: true }));
    } finally {
      login.mockRestore();
      detect.mockRestore();
    }
  });

test('auto-opens single-card deck onboarding on first launch without noisy unconfigured pills', async () => {
    window.localStorage.removeItem('adr_note_settings_v1');
    await act(async () => { render(<App />); });

    const wizard = await screen.findByTestId('onboarding-wizard');
    expect(wizard).toBeInTheDocument();
    expect(within(wizard).getByText('어떤 방식으로 AI를 연결할까요?')).toBeInTheDocument();
    expect(within(wizard).queryByText(/미설정/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '다음 →' }));
    expect(within(wizard).getByText('API 키 발급 방법과 입력')).toBeInTheDocument();
    expect(within(wizard).getByText(/platform\.openai\.com\/api-keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: 'Ollama Cloud' }));
    expect(within(wizard).getByText(/ollama\.com\/settings\/keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '평가 방식' }));
    expect(within(wizard).getByRole('button', { name: /표준 보고/ })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /엄격 규제/ })).toBeInTheDocument();
    expect(within(wizard).queryByRole('button', { name: /교육 · 연구형/ })).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '개인정보 보호' }));
    expect(within(wizard).getByText('개인정보(PHI) 보호 설정')).toBeInTheDocument();
    expect(within(wizard).queryByText(/1차 IRR/)).not.toBeInTheDocument();

    expect(within(wizard).queryByRole('button', { name: '건너뛰기' })).not.toBeInTheDocument();
    expect(within(wizard).queryByRole('button', { name: '이 단계 건너뛰기' })).not.toBeInTheDocument();
    fireEvent.click(within(wizard).getByRole('button', { name: '초기 세팅 닫기' }));
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').onboardingDone).toBe(true);

    openNewBlankInEditor();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' })); });
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getByText(/WHO-UMC 등급/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/한국형 v2\.0 체크/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/나란조 \(Naranjo\)/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/CTCAE \/ 법정 SAE/)).toBeInTheDocument();
  });

test('removes duplicate AI 도우미 button, supports chat history, reasoning effort, and unified Settings with Public Medical APIs', async () => {
    const { container } = render(<App />);
    openNewBlankInEditor();

    // No duplicate TopHeader AI 도우미 button while ChatPane is open
    const topShell = container.querySelector('.top-shell') as HTMLElement;
    expect(within(topShell).queryByRole('button', { name: 'AI 도우미' })).not.toBeInTheDocument();

    const resizeName = 'AI 도우미 창 너비 조절';
    expect(screen.getByRole('separator', { name: resizeName })).toHaveAttribute('aria-controls', 'chatPane');

    // Closing ChatPane reveals reopen button in TopHeader
    fireEvent.click(screen.getByRole('button', { name: 'AI 도우미 접기' }));
    expect(screen.queryByRole('separator', { name: resizeName })).not.toBeInTheDocument();
    const reopenBtn = within(topShell).getByRole('button', { name: 'AI 도우미' });
    expect(reopenBtn).toBeInTheDocument();
    fireEvent.click(reopenBtn);
    expect(within(topShell).queryByRole('button', { name: 'AI 도우미' })).not.toBeInTheDocument();
    expect(screen.getByRole('separator', { name: resizeName })).toBeInTheDocument();

    // Reasoning effort selector updates trigger label
    const effortBtn = screen.getByRole('button', { name: '추론 강도 선택' });
    fireEvent.click(effortBtn);
    const effortPop = screen.getByTestId('effort-popover');
    fireEvent.click(within(effortPop).getByRole('button', { name: /높음/ }));
    expect(effortBtn.textContent).toContain('높음');

    // Icon composer buttons exist
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이미지 첨부' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '작업 폴더' })).toBeInTheDocument();

    // Chat history: send message -> start new thread -> restore previous thread
    const chatInput = container.querySelector('#chatInput') as HTMLDivElement;
    chatInput.textContent = '와파린 출혈 확인';
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => {
      expect(screen.getByText('와파린 출혈 확인')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '새 대화' }));
    expect(screen.queryByText('와파린 출혈 확인')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
    const historyPop = screen.getByTestId('chat-history-popover');
    fireEvent.click(historyPop.querySelector('.history-row-open') as HTMLButtonElement);
    expect(screen.getByText('와파린 출혈 확인')).toBeInTheDocument();

    // Unified Settings: defaults to Card view first -> switch Detailed <-> Card and save 식약처 공공데이터 API key
    fireEvent.click(within(topShell).getByRole('button', { name: '설정' }));
    expect(screen.getByTestId('onboarding-wizard')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '간편 설정 (카드형)' }));
    expect(screen.getByTestId('onboarding-wizard')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '공공데이터 · 의학 API' }));
    const mfdsInput = screen.getByLabelText('식약처 공공데이터 API 키') as HTMLInputElement;
    expect(screen.getByLabelText('FDA openFDA API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('NCBI PubMed API 키')).toBeInTheDocument();

    fireEvent.change(mfdsInput, { target: { value: 'test-data-go-kr-key' } });
    fireEvent.click(mfdsInput.parentElement!.querySelector('button')!);
    await waitFor(() => {
      expect(screen.getByText('연결됨')).toBeInTheDocument();
    });
  });

test('모호한 정리 요청은 모델 호출 없이 선택 카드를 만들고 확정한 읽기 전용 요청만 전송한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '채팅에만 세 줄로 정리했습니다.', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '수정되면 안 되는 합성 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const card = await screen.findByTestId('chat-choice-card');
      expect(send).not.toHaveBeenCalled();
      const choices = within(card).getAllByRole('radio');
      expect(choices[0]).toHaveAccessibleName('채팅에서 세 줄로 요약');
      expect(choices[1]).toHaveAccessibleName('현재 보고서의 본문 초안 제안');
      expect(choices[choices.length - 1]).toHaveAccessibleName('직접 입력');
      expect(choices[0]).toBeChecked();

      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(
        '현재 보고서 내용을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.'
      );
      expect(await screen.findByText('채팅에만 세 줄로 정리했습니다.')).toBeInTheDocument();
      expect(editor.textContent).toBe('수정되면 안 되는 합성 본문');
    } finally {
      send.mockRestore();
    }
  });

test('직접 입력은 빈 값과 한글 조합 중 Enter를 무시하고 작성 문장을 그대로 전송한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '직접 요청만 반영한 답변', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const card = await screen.findByTestId('chat-choice-card');

      fireEvent.click(within(card).getByRole('radio', { name: '직접 입력' }));
      const customInput = within(card).getByRole('textbox', { name: '직접 입력 문장' }) as HTMLTextAreaElement;
      await waitFor(() => expect(customInput).toHaveFocus());
      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      expect(send).not.toHaveBeenCalled();

      const customRequest = '규칙은 그대로 두고 시간순으로 정리해서 채팅에만 보여줘.';
      fireEvent.change(customInput, { target: { value: customRequest } });
      fireEvent.click(within(card).getByRole('radio', { name: '채팅에서 세 줄로 요약' }));
      fireEvent.click(within(card).getByRole('radio', { name: '직접 입력' }));
      expect(within(card).getByRole('textbox', { name: '직접 입력 문장' })).toHaveValue(
        customRequest
      );
      fireEvent.keyDown(within(card).getByRole('textbox', { name: '직접 입력 문장' }), {
        key: 'Enter',
        keyCode: 229,
        nativeEvent: { isComposing: true },
      });
      expect(send).not.toHaveBeenCalled();

      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(customRequest);
      const savedRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules as unknown[];
      expect(savedRules).toEqual([]);
    } finally {
      send.mockRestore();
    }
  });

test('본문 초안 선택은 채팅에 초안을 제안하고 현재 문서를 수정하지 않는다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '제안 초안: 합성 본문입니다.', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '기존 합성 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const card = await screen.findByTestId('chat-choice-card');

      fireEvent.click(within(card).getByRole('radio', { name: '현재 보고서의 본문 초안 제안' }));
      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(
        '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.'
      );
      expect(await screen.findByText('제안 초안: 합성 본문입니다.')).toBeInTheDocument();
      expect(editor.textContent).toBe('기존 합성 본문');
    } finally {
      send.mockRestore();
    }
  });

test('과거 요청을 편집하면 원본 대화와 적용된 문서를 남기고 직전 기록만 쓴 새 버전을 만든다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(async ({ userPrompt }) => {
      if (userPrompt === '첫 번째 요청') {
        return { ok: true, data: { reply: '첫 응답 OLD_RESPONSE', providerUsed: 'test', phiMasked: false } };
      }
      if (userPrompt === '두 번째 요청') {
        return { ok: true, data: { reply: '둘째 응답 LATER_RESPONSE', providerUsed: 'test', phiMasked: false } };
      }
      return { ok: true, data: { reply: '수정 응답 NEW_RESPONSE', providerUsed: 'test', phiMasked: false } };
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '첫 번째 요청';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('첫 응답 OLD_RESPONSE')).toBeInTheDocument();
      composer.textContent = '두 번째 요청';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('둘째 응답 LATER_RESPONSE')).toBeInTheDocument();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '현재 적용된 수정';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      composer.textContent = '작성 중이던 메시지';
      fireEvent.click(screen.getByRole('button', { name: '첫 번째 요청 수정해서 다시 요청' }));
      expect(composer.textContent).toBe('첫 번째 요청');
      fireEvent.click(screen.getByRole('button', { name: '편집 취소' }));
      expect(composer.textContent).toBe('작성 중이던 메시지');
      expect(screen.getByText('첫 응답 OLD_RESPONSE')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '첫 번째 요청 수정해서 다시 요청' }));
      composer.textContent = '바뀐 첫 번째 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].userPrompt).toBe('바뀐 첫 번째 질문');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('OLD_RESPONSE');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('두 번째 요청');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('LATER_RESPONSE');
      expect(await screen.findByText('수정 응답 NEW_RESPONSE')).toBeInTheDocument();
      expect(screen.queryByText('첫 응답 OLD_RESPONSE')).not.toBeInTheDocument();
      expect(editor.textContent).toBe('현재 적용된 수정');

      const savedThreads = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').chatThreads as Array<{
        title: string;
        parentThreadId?: string;
        messages: Array<{ text: string }>;
      }>;
      expect(savedThreads).toHaveLength(2);
      expect(savedThreads.some((thread) => thread.title === '첫 번째 요청')).toBe(true);
      expect(savedThreads.some((thread) => thread.parentThreadId && thread.title === '수정본 · 바뀐 첫 번째 질문')).toBe(true);
      expect(savedThreads.find((thread) => thread.title === '첫 번째 요청')?.messages.map((message) => message.text)).toEqual([
        '첫 번째 요청',
        '첫 응답 OLD_RESPONSE',
        '두 번째 요청',
        '둘째 응답 LATER_RESPONSE',
      ]);
    } finally {
      send.mockRestore();
    }
  });

test('실행 중에 과거 요청을 편집해 다시 보내면 이전 작업을 취소하고 늦은 문서 반영을 막는다', async () => {
    let finishOld!: (result: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(({ userPrompt }) => {
      if (userPrompt === '과거 명확한 질문') {
        return Promise.resolve({
          ok: true,
          data: { reply: '첫 응답', providerUsed: 'test', phiMasked: false },
        });
      }
      if (userPrompt === '보고서 본문을 새로 작성해줘') {
        return new Promise((resolve) => {
          finishOld = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        data: { reply: '새 질문 응답', providerUsed: 'test', phiMasked: false },
      });
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '기존 적용 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '과거 명확한 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('첫 응답')).toBeInTheDocument();
      composer.textContent = '보고서 본문을 새로 작성해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '과거 명확한 질문 수정해서 다시 요청' }));
      composer.textContent = '바뀐 빠른 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[1][0].signal?.aborted).toBe(true);
      expect(await screen.findByText('새 질문 응답')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());

      await act(async () => {
        finishOld({
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"늦게 도착한 응답이 적용되면 안 됨"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
      });
      expect(editor.textContent).toBe('기존 적용 본문');
      expect(screen.queryByText(/늦게 도착한 응답이 적용되면 안 됨/)).not.toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });

test('첨부가 있던 과거 메시지를 편집할 때 파일 내용이 저장되지 않았음을 알린다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"detail":"첨부 기반 합성 본문"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const fileInput = container.querySelector('input[type="file"][accept*=".txt"]') as HTMLInputElement;
      const file = new File(['합성 첨부 내용'], 'synthetic-note.txt', { type: 'text/plain' });
      Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue('합성 첨부 내용') });
      fireEvent.change(fileInput, { target: { files: [file] } });
      await screen.findByText('파일: synthetic-note.txt');

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '첨부와 함께 확인';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: '첨부와 함께 확인 수정해서 다시 요청' }));

      const notice = screen.getByRole('region', { name: '메시지 편집' });
      expect(notice).toHaveTextContent('파일: synthetic-note.txt');
      expect(notice).toHaveTextContent('파일 내용은 저장되지 않았어요');
      expect(notice).toHaveTextContent('다시 첨부하거나 첨부 없이 요청');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

test('자세한 설정 AI 탭에서 전송 전 마스킹 확인창 토글과 현재 보고서 마스킹 미리보기·추가 단어를 지원한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    fireEvent.click(screen.getByRole('button', { name: '설정' }));
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    const settingsModal = screen.getByTestId('detailed-settings-modal');
    expect(within(settingsModal).getByRole('checkbox', { name: '외부 AI 전송 전 마스킹 대상 확인창 표시' })).toBeInTheDocument();

    fireEvent.click(within(settingsModal).getByRole('button', { name: '현재 보고서 마스킹 미리보기' }));
    const phiModal = await screen.findByTestId('phi-confirm-modal');
    expect(within(phiModal).getByText('박OO')).toBeInTheDocument();
    expect(within(phiModal).getByText('2405-8831')).toBeInTheDocument();

    const extraInput = within(phiModal).getByLabelText('추가로 가릴 단어');
    fireEvent.change(extraInput, { target: { value: '합성병원' } });
    fireEvent.click(within(phiModal).getByRole('button', { name: '추가' }));
    expect(within(phiModal).getByText('합성병원')).toBeInTheDocument();

    fireEvent.click(within(phiModal).getByRole('button', { name: '닫기' }));
    expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument();
  });

test('전송 전 마스킹 확인이 켜진 클라우드 제공자는 취소 시 AI를 호출하지 않고 확인 시 추가 단어를 전달한다', async () => {
    window.localStorage.setItem(
      'adr_note_settings_v1',
      JSON.stringify({
        onboardingDone: true,
        llmConfig: {
          provider: 'openAiApi',
          maskPhiForCloud: true,
          confirmPhiBeforeSend: true,
        },
      })
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"합성 확인 통과 검토의견"}\n```',
        providerUsed: 'OpenAiApi',
        phiMasked: true,
      },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      const cancelModal = await screen.findByTestId('phi-confirm-modal');
      fireEvent.click(within(cancelModal).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument());
      expect(chat).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      const confirmModal = await screen.findByTestId('phi-confirm-modal');
      fireEvent.change(within(confirmModal).getByLabelText('추가로 가릴 단어'), { target: { value: '합성병원' } });
      fireEvent.click(within(confirmModal).getByRole('button', { name: '추가' }));
      fireEvent.click(within(confirmModal).getByRole('button', { name: '마스킹 적용 후 전송' }));

      await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
      expect(chat.mock.calls[0][0].extraMaskTerms).toEqual(['합성병원']);
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });

test('전송 전 마스킹 확인이 켜져 있어도 Ollama 로컬 제공자는 확인창 없이 바로 전송한다', async () => {
    window.localStorage.setItem(
      'adr_note_settings_v1',
      JSON.stringify({
        onboardingDone: true,
        llmConfig: {
          provider: 'ollamaLocal',
          maskPhiForCloud: true,
          confirmPhiBeforeSend: true,
        },
      })
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"로컬 즉시 전송 검토의견"}\n```',
        providerUsed: 'OllamaLocal',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument();
      expect(chat.mock.calls[0][0].extraMaskTerms).toEqual([]);
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });

test('복잡한 EMR 장문 붙여넣기 접기, 마크다운 표·복사, 임상 비율 배제 및 빈칸·날짜 동시 조회가 동작한다', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: [
          '핵심 요약 표입니다.',
          '',
          '| 항목 | 수치 | 날짜 |',
          '| --- | --- | --- |',
          '| BP | 85/50 | 26.11.03 |',
          '| 통증 | VAS 4/10 | 11/4 |',
        ].join('\n'),
        providerUsed: 'test',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const messyNarrative = [
        '[합성 응급실 경과기록]',
        '26.11.03 내원 당시 BP 85/50 mmHg, VAS 4/10 측정.',
        '가상약 알파 1/2정 투여 후 11/4 두드러기 및 소양감 악화 소견 보임.',
        '병용약 가상약 베타는 유지하였고 추가 경과 관찰 예정.',
        '기타 합성 검사 수치는 안정 범위로 유지되며 재투여는 보류함.',
      ].join('\n');
      editor.textContent = messyNarrative;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두드러기' } });
      fireEvent.change(screen.getByLabelText('이상반응 발현일 1'), { target: { value: '2026-11-05' } });

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = `${messyNarrative}\n이 내용 채팅에서만 표로 요약해줘. 보고서는 수정하지 마.`;
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const toggleBtn = await screen.findByRole('button', { name: '원문 전체 보기' });
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggleBtn);
      expect(screen.getByRole('button', { name: '접기' })).toHaveAttribute('aria-expanded', 'true');

      const mdTable = await waitFor(() => container.querySelector('.md-table'));
      expect(mdTable).not.toBeNull();
      expect(within(mdTable as HTMLElement).getByText('85/50')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '응답 복사' }));
      expect(writeText).toHaveBeenCalledTimes(1);

      composer.textContent = '빈칸이랑 날짜 불일치 둘 다 확인해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      expect(await screen.findByText(/확인이 필요한 날짜 차이/)).toBeInTheDocument();
      const chatPane = container.querySelector('.chat-pane') as HTMLElement;
      expect(within(chatPane).getByText(/표에는 2026-11-05/)).toBeInTheDocument();
      expect(within(chatPane).queryByText(/4월 10일/)).not.toBeInTheDocument();
      expect(within(chatPane).queryByText(/1월 2일/)).not.toBeInTheDocument();
      expect(within(chatPane).getByRole('button', { name: '이상반응 1 · 발현일 칸으로 이동' })).toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

test('제안 카드는 생성 시점의 제안 ID에 고정되어 앞 제안이 적용돼도 두 번째 번호가 밀리지 않고 되돌릴 수 있다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [
        { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기 1' },
        { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기 2' },
        { orig: '평가안됨', sugg: '평가 안 됨', type: 'spell', desc: '띄어쓰기 3' },
      ],
    }) + '\n```';
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성 기록: 추적보고 및 확인후 평가안됨.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '첨삭까지' }));
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '첨삭 제안 만들어줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const applyCard1 = await screen.findByRole('button', { name: '제안 1 적용: 추적보고 → 추적 보고' });
      expect(screen.getByRole('button', { name: '제안 2 적용: 확인후 → 확인 후' })).toBeInTheDocument();
      fireEvent.click(applyCard1);
      await waitFor(() => expect(applyCard1).toBeDisabled());
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      await waitFor(() => expect(editor.textContent).toContain('추적 보고'));

      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      expect(editor.textContent).toContain('평가안됨');
      expect(editor.textContent).not.toContain('평가 안 됨');

      const undoButtons = screen.getAllByRole('button', { name: '되돌리기' });
      fireEvent.click(undoButtons[undoButtons.length - 1]);
      await waitFor(() => expect(editor.textContent).toContain('확인후'));
      expect(editor.textContent).toContain('추적 보고');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

test('화면 · UI/UX 설정 탭에서 AI 작동 효과와 강도를 선택하면 저장된다', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /설정/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    });
    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.click(within(modal).getByRole('button', { name: '화면 · UI/UX' }));

    expect(within(modal).getByTestId('uiux-aura-preview')).toBeInTheDocument();
    expect(within(modal).queryByRole('radio', { name: '세이지' })).not.toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('radio', { name: /3D 프리즘 파편/ }));
    fireEvent.click(within(modal).getByRole('radio', { name: '선명함' }));

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.uiSettings).toEqual({ aiAuraStyle: 'shards', aiAuraIntensity: 'vivid' });
      expect(saved.theme).toBe('clean');
    });
  });

test('질문 버튼으로 전환하면 긴 EMR 붙여넣기도 문서를 수정하지 않고 채팅으로만 답한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '임상 기록의 핵심 경과를 설명해 드렸습니다.', providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const askBtn = screen.getByRole('button', { name: '질문' });
      fireEvent.click(askBtn);
      expect(askBtn).toHaveAttribute('aria-pressed', 'true');
      expect(container.querySelector('.composer-box')).toHaveClass('is-ask-mode');

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = [
        '# IBS',
        '2024 IGRA (-)',
        '2026-02-10 Calprotectin 20.0',
        '2026.11 MAYO 3, MES 1, Bleeding 1 -> AZA 복용마다 고열',
        '이거 설명만해줘',
      ].join('\n');
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
      expect(await screen.findByText('임상 기록의 핵심 경과를 설명해 드렸습니다.')).toBeInTheDocument();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      expect(editor.textContent).toBe('');
    } finally {
      send.mockRestore();
    }
  });

test('질문 모드에서 다른 문서로 이동한 뒤 늦게 도착한 응답은 원래 대화에만 남고 현재 문서·대화를 바꾸지 않는다', async () => {
    let finishFirstReply!: (reply: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishFirstReply = resolve; }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());

      openNewBlankInEditor();
      const firstTitle = container.querySelector('.a4-doc-title') as HTMLDivElement;
      firstTitle.textContent = '첫 번째 합성 문서';
      fireEvent.blur(firstTitle);
      fireEvent.click(screen.getByRole('button', { name: '질문' }));

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이 첫 번째 문서의 질문에 답해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

      // Switch to a brand new second document while the read-only question is still in flight.
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      openNewBlankInEditor();
      const secondTitle = container.querySelector('.a4-doc-title') as HTMLDivElement;
      secondTitle.textContent = '두 번째 합성 문서';
      fireEvent.blur(secondTitle);
      const secondEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      expect(secondEditor.textContent).toBe('');

      await act(async () => {
        finishFirstReply({ ok: true, data: { reply: '원래 문서 대화에만 도착해야 하는 합성 답변', providerUsed: 'test', phiMasked: true } });
      });

      // Active second document and its active conversation remain untouched.
      expect(screen.queryByText('원래 문서 대화에만 도착해야 하는 합성 답변')).not.toBeInTheDocument();
      expect((container.querySelector('.a4-doc-title') as HTMLDivElement).textContent).toBe('두 번째 합성 문서');
      expect(secondEditor.textContent).toBe('');

      // Opening the original thread from history shows the background reply saved there.
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      const history = await screen.findByTestId('chat-history-popover');
      fireEvent.click(within(history).getByText('이 첫 번째 문서의 질문에 답해줘'));
      expect(await screen.findByText('원래 문서 대화에만 도착해야 하는 합성 답변')).toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });

test('getCaseById 확인 이후 updater 실행 전 본문 편집이 발생하면 실제 반영 결과와 토스트·채팅 안내를 일치시킨다', async () => {
    let finishWrite!: (reply: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishWrite = resolve; }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());

      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '요청 당시 합성 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '보고서 제목과 상세내용을 새로 작성해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

      await act(async () => {
        finishWrite({
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"AI가 제안한 제목","detail":"AI가 제안한 본문"}\n```\n초안 반영 완료',
            providerUsed: 'test',
            phiMasked: true,
          },
        });
        // Queue a direct body edit before React flushes the pending AI response/getCaseById snapshot.
        editor.textContent = 'updater 실행 전 직접 고친 본문';
        fireEvent.input(editor);
      });

      expect((container.querySelector('.a4-doc-title') as HTMLDivElement).textContent).toBe('AI가 제안한 제목');
      expect(editor.textContent).toBe('updater 실행 전 직접 고친 본문');
      expect(screen.queryByText(/제목, 상세내용 항목을 보고서에 반영했습니다/)).not.toBeInTheDocument();
      expect(await screen.findByText(/제목 항목을 보고서에 반영했습니다.*직접 수정한 상세내용/)).toBeInTheDocument();
      expect(container.querySelector('.toast.show')?.textContent).toBe(
        'A4 보고서(제목)에 반영했고, 직접 수정한 상세내용 항목은 유지했습니다.',
      );
    } finally {
      send.mockRestore();
    }
  });

  test('ChatMarkdown preserves ordered list numbering after nested alternative-candidate bullets', () => {
    const markdown = [
      '1. **당뇨** → 당뇨병 (10012601) | Diabetes mellitus',
      '   - 다른 후보: 당뇨 (10018473) | Glycosuria',
      '2. **가려움증** → 가려움 (10023084) | Itching',
    ].join('\n');

    const { container } = render(<ChatMarkdown text={markdown} />);
    const orderedLists = Array.from(container.querySelectorAll('ol'));
    expect(orderedLists).toHaveLength(2);
    expect(orderedLists[0]).not.toHaveAttribute('start');
    expect(orderedLists[1]).toHaveAttribute('start', '2');
  });

  test('채팅에서 첨삭을 요청하면 부모 작업 진행 로그와 제안 건수가 상태 카드에 기록된다', async () => {
    let finishEdit!: (reply: tauriAi.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(({ onProgress }) => {
      onProgress?.('AI 첨삭 원문 대조 중');
      return new Promise((resolve) => { finishEdit = resolve; });
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '추적보고 기록입니다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '실행' }));
      fireEvent.click(screen.getByRole('button', { name: '첨삭까지' }));

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '본문 첨삭해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const status = getMascotStatus();
      expect(status).toHaveTextContent('AI 첨삭 원문 대조 중');

      await act(async () => {
        finishEdit({
          ok: true,
          data: {
            reply: '```adr-update\n{"edits":[{"orig":"추적보고","sugg":"추적 보고","type":"spell","desc":"띄어쓰기"}]}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
      });

      const recentFlow = await screen.findByRole('region', { name: '최근 리뷰 흐름' });
      expect(recentFlow).toHaveTextContent('AI 첨삭 완료');
      expect(recentFlow).toHaveTextContent('첨삭 제안 1건 정리');
      fireEvent.click(within(recentFlow).getByRole('button', { expanded: false }));
      const drawer = screen.getByRole('region', { name: '작업 상세 로그' });
      expect(drawer).toHaveTextContent('AI 첨삭 원문 대조 중');
      expect(drawer).toHaveTextContent('첨삭 제안 1건 정리');
    } finally {
      send.mockRestore();
    }
  });

  test('빈 A4 문서에서 첨삭까지 모드로 EMR 원문을 채팅에 입력하면 A4 반영 선택 카드를 제시하고 선택 시 첨삭을 실행한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"edits":[{"orig":"발진발생","sugg":"발진 발생","type":"spell","desc":"띄어쓰기"}]}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '실행' }));
      fireEvent.click(screen.getByRole('button', { name: '첨삭까지' }));

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '본문 첨삭해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const chatPane = document.getElementById('chatPane') as HTMLElement;
      await waitFor(() =>
        expect(within(chatPane).getByText('첨삭할 본문이나 EMR 내용이 없습니다.')).toBeInTheDocument(),
      );
      expect(send).not.toHaveBeenCalled();

      composer.textContent =
        '2026-11-01 합성약 A 100mg 투여 시작\n2026-11-03 전신 발진발생, 투여 중단 후 호전됨\n첨삭해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const choiceCard = await screen.findByTestId('chat-choice-card');
      expect(within(choiceCard).getByText('채팅 내용을 A4 초안으로 반영하고 첨삭')).toBeInTheDocument();
      expect(send).not.toHaveBeenCalled();

      fireEvent.click(within(choiceCard).getByRole('button', { name: '선택한 요청 보내기' }));

      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const detailEditor = container.querySelector('[data-asec="detail"]') as HTMLElement;
      expect(detailEditor.textContent).toContain('발진발생');
    } finally {
      send.mockRestore();
    }
  });

  test('수동 로컬 조회 칩 없이 임상 질문에 로컬 날짜 조회 결과를 자동 첨부한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '날짜 조회를 참고해 답변했습니다.', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const composerWrap = container.querySelector('.chat-composer-wrap') as HTMLElement;
      expect(within(composerWrap).queryByRole('group', { name: '로컬 조회 첨부' })).not.toBeInTheDocument();
      expect(within(composerWrap).queryByRole('button', { name: '빈칸' })).not.toBeInTheDocument();
      expect(within(composerWrap).queryByRole('button', { name: '날짜' })).not.toBeInTheDocument();
      expect(within(composerWrap).queryByRole('button', { name: 'MedDRA' })).not.toBeInTheDocument();
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '발현일이 투여 종료 후인데 인과성 확인해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[로컬 조회 · 날짜 확인]');
      expect(await screen.findByText(/날짜 조회를 참고해 답변했습니다/)).toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });

  test('서버에서 사라진 stale 모델만 저장돼 있어도 라이브 모델 체크 해제가 정상 저장된다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: {
        provider: 'auto', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
        ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true,
        confirmPhiBeforeSend: false, enabledProviders: ['ollamaLocal'],
        visibleModels: { ollamaLocal: ['stale-model:7b'] },
        visibleModelModes: { ollamaLocal: 'manual' }, reasoningEffort: 'auto',
      },
    }));
    await act(async () => { render(<App />); });
    openNewBlankInEditor();
    const trigger = await screen.findByRole('button', { name: '모델 선택 열기' });
    await waitFor(() => expect(trigger.textContent).toContain('Ollama'));
    fireEvent.click(trigger);
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 관리…' }));
    });
    const visibilityCard = await screen.findByTestId('model-visibility-card');
    expect(within(visibilityCard).getByText(/stale-model:7b.*서버 미확인/)).toBeInTheDocument();
    const qwen = within(visibilityCard).getByLabelText('qwen3.5:4b') as HTMLInputElement;
    const gemma = within(visibilityCard).getByLabelText('gemma4:12b') as HTMLInputElement;
    expect(qwen.checked).toBe(true);
    expect(gemma.checked).toBe(true);

    await act(async () => { fireEvent.click(qwen); });

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.llmConfig.visibleModels.ollamaLocal).toEqual(['gemma4:12b']);
      expect(saved.llmConfig.visibleModelModes.ollamaLocal).toBe('manual');
    });
    expect((within(visibilityCard).getByLabelText('qwen3.5:4b') as HTMLInputElement).checked).toBe(false);
    expect((within(visibilityCard).getByLabelText('gemma4:12b') as HTMLInputElement).checked).toBe(true);
  });

  test('챗봇에 질문은 읽기 전용 질문 모드로 전환한다', async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-library')).toBeInTheDocument());
    loadSamplesAndOpenFirstFromHome();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    });
    const rightPanel = screen.getByRole('complementary', { name: 'AI 도우미' }).parentElement!
      .querySelector('.right-panel') as HTMLElement | null;
    const panel = rightPanel ?? document.body;
    const doubtButton = await waitFor(() => within(panel).getAllByRole('button', { name: '챗봇에 질문' })[0]);
    fireEvent.click(doubtButton);
    const askButton = screen.getByRole('button', { name: '질문' });
    expect(askButton).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(container.querySelector('#chatInput')?.textContent || '').toContain('확인해줘'),
    );
  });
});
