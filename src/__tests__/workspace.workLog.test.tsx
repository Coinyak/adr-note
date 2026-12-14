import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { installWorkspaceTestHooks, openNewBlankInEditor } from './support/workspaceTestHarness';

describe('completed work log scope', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

  test('completed work logs are restored per conversation and never borrow another thread evidence', async () => {
    let call = 0;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(async (opts) => {
      call += 1;
      if (call === 1) {
        opts.onProgress?.('근거 링크 · OpenFDA (naproxen) ↗ · https://api.fda.gov/drug/label.json?search=id=thread_a');
      }
      return {
        ok: true,
        data: {
          reply: call === 1 ? '첫 답변입니다.' : '둘째 답변입니다.',
          providerUsed: 'test',
          phiMasked: false,
        },
      } as unknown as Awaited<ReturnType<typeof tauriAi.sendLlmChatSafe>>;
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const input = container.querySelector('#chatInput')!;
      input.textContent = '안녕하세요';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByText('첫 답변입니다.')).toBeInTheDocument());
      expect(screen.getByRole('region', { name: '최근 리뷰 흐름' }).textContent).toContain('OpenFDA (naproxen)');

      fireEvent.click(screen.getByRole('button', { name: '새 대화' }));
      input.textContent = '고마워';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByText('둘째 답변입니다.')).toBeInTheDocument());
      await waitFor(() => {
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('답변을 정리했어요');
      });
      expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).not.toHaveTextContent('naproxen');

      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      const historyPop = screen.getByTestId('chat-history-popover');
      const firstThread = Array.from(historyPop.querySelectorAll('.history-row-open'))
        .find((row) => row.textContent?.includes('안녕하세요'));
      expect(firstThread).toBeTruthy();
      fireEvent.click(firstThread as HTMLButtonElement);
      await waitFor(() => expect(screen.getByText('첫 답변입니다.')).toBeInTheDocument());
      expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('OpenFDA (naproxen)');
    } finally {
      send.mockRestore();
    }
  });
});
