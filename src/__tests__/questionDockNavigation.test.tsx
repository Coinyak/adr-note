import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { installWorkspaceTestHooks, openNewBlankInEditor } from './support/workspaceTestHarness';

describe('A4 확인 질문 이동과 강조', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

  test('답변 전에도 이전/다음 질문을 오가고 약물명·이상반응명만 글자색으로 강조한다', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          questions: [
            { slot: 'dechallenge', question: '합성약 A 중단 후 발진이 호전됐나요?', options: ['호전됨', '호전 안 됨'] },
            { slot: 'rechallenge', question: '합성약 A를 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
          ],
          suspectRows: [{ drug: '합성약 A' }],
          adrRows: [{ term: '발진' }],
        }) + '\n```',
        providerUsed: '합성 제공자',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 A 복용 후 발진이 발생하여 투약을 중단했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
      fireEvent.click(screen.getByRole('button', { name: '교정 실행' }));

      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(within(getDock()).getByText('1/2')).toBeInTheDocument());
      const dock = getDock();
      const expandDock = within(dock).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const applyAll = within(rightPane).queryByRole('button', { name: /모두 적용/ });
      if (applyAll) fireEvent.click(applyAll);

      const question = dock.querySelector('.eq-q') as HTMLElement;
      expect(question.querySelector('.eq-term-drug')).toHaveTextContent('합성약 A');
      expect(question.querySelector('.eq-term-adr')).toHaveTextContent('발진');
      expect(dock.textContent).not.toMatch(/●\s*(약물|이상반응|경과·조치)/);

      expect(within(dock).getByRole('button', { name: '‹ 이전' })).toBeDisabled();
      fireEvent.click(within(dock).getByRole('button', { name: '다음 ›' }));
      expect(within(dock).getByText('2/2')).toBeInTheDocument();
      expect(dock.querySelector('.eq-q')).toHaveTextContent('다시 투여했나요?');
      expect(within(dock).getByRole('button', { name: '다음 ›' })).toBeDisabled();
      fireEvent.click(within(dock).getByRole('button', { name: '‹ 이전' }));
      expect(within(dock).getByText('1/2')).toBeInTheDocument();
      expect(chat).toHaveBeenCalledTimes(1);

      fireEvent.click(within(dock).getByRole('button', { name: '호전됨' }));
      await waitFor(() => expect(within(getDock()).getByText('2/2')).toBeInTheDocument());
      fireEvent.click(within(getDock()).getByRole('button', { name: '재투여하지 않음' }));
      expect(await within(getDock()).findByRole('button', { name: '답변 반영 · 다시 리뷰' })).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });

  test('보류한 질문은 도크 총 건수와 이전/다음 탐색 큐에서 제외된다', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          questions: [
            { slot: 'dechallenge', question: '합성약 A 중단 후 발진이 호전됐나요?', options: ['호전됨', '호전 안 됨'] },
            { slot: 'rechallenge', question: '합성약 A를 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
            { slot: 'withdrawal', question: '합성약 A를 중단했나요?', options: ['중단함', '중단하지 않음'] },
          ],
          suspectRows: [{ drug: '합성약 A' }],
          adrRows: [{ term: '발진' }],
        }) + '\n```',
        providerUsed: '합성 제공자',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 A 복용 후 발진이 발생하여 투약을 중단했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      fireEvent.click(screen.getByRole('tab', { name: /교정/ }));
      fireEvent.click(screen.getByRole('button', { name: '교정 실행' }));

      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(within(getDock()).getByText('1/3')).toBeInTheDocument());
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '모두 보류하고 계속' }));
      await waitFor(() =>
        expect(within(rightPane).getByText(/보류된 확인 질문 3건/)).toBeInTheDocument(),
      );
      expect(container.querySelector('.a4-clarification-dock .edit-questions')).toBeNull();
      expect(within(getDock()).queryByRole('button', { name: '다음 ›' })).toBeNull();
      expect(within(getDock()).queryByRole('button', { name: '‹ 이전' })).toBeNull();
    } finally {
      chat.mockRestore();
    }
  });
});
