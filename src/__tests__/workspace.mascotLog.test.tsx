import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { flushChatSend, getMascotStatus, openNewBlankInEditor, installWorkspaceTestHooks } from './support/workspaceTestHarness';

describe('workspace mascot activity log', () => {
  installWorkspaceTestHooks();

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
});
