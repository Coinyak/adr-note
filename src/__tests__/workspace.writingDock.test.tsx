import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { installWorkspaceTestHooks, openNewBlankInEditor } from './support/workspaceTestHarness';

describe('workspace clarification dock', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

  test('플로팅 독 확인 질문에도 이미 반영된 답변은 반영됨 배지를 표시한다', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          questions: [
            {
              question: '본문의 합성약 표기를 확인했나요?',
              options: [
                { label: '합성약 알파', value: '합성약 알파', replaceOrig: '약물 A', target: 'detail' },
              ],
            },
          ],
          suspectRows: [],
        }) + '\n```',
        providerUsed: 'OpenAI',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 알파 투여 후 발진이 발생했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
      fireEvent.click(screen.getByRole('button', { name: '교정 실행' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      fireEvent.click(await within(getDock()).findByRole('button', { name: '합성약 알파' }));
      expect(await within(getDock()).findByText('반영됨')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });
});
