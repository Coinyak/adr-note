import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import { installWorkspaceTestHooks, openNewBlankInEditor } from './support/workspaceTestHarness';

describe('Phase 4 quoted selection context', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

  test('document switch does not carry a pending selection into a different report', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      chatThreads: [],
    }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '다른 문서 응답', providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      editor.textContent = '첫 문서 전용 선택 문장.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const range = document.createRange();
      range.setStart(editor.firstChild!, 0);
      range.setEnd(editor.firstChild!, 6);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      range.getBoundingClientRect = () => ({
        x: 10, y: 10, width: 10, height: 20, top: 10, right: 20, bottom: 30, left: 10, toJSON: () => ({}),
      } as DOMRect);
      await act(async () => {
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      fireEvent.click(screen.getByRole('button', { name: '채팅에 추가' }));
      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '새 문서 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).not.toContain('첫 문서 전용 선택 문장');
      expect(send.mock.calls[0][0].systemPrompt).toContain('선택 영역: 없음');
    } finally {
      send.mockRestore();
    }
  });
  test('채팅에 추가 keeps the structured selection until send and clears it afterwards', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '선택 범위를 확인했습니다.', providerUsed: 'test', phiMasked: true },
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
      fireEvent.click(screen.getByRole('button', { name: '채팅에 추가' }));

      const chat = screen.getByRole('complementary', { name: 'AI 도우미' });
      expect(within(chat).getByText(/선택 영역 7자/)).toBeInTheDocument();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이 부분만 다시 봐줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('선택 영역(detail): 합성약 A');
      await waitFor(() => {
        const composerSummary = chat.querySelector('.composer-context-summary');
        expect(composerSummary?.textContent || '').not.toContain('선택 영역');
      });
    } finally {
      send.mockRestore();
    }
  });

  test('pending selection is isolated to its thread and opinion source is not mislabeled as detail', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      chatThreads: [{
        id: 'thread_first', caseId: 'case_shared', title: '첫 대화', updatedAt: '2026-12-14',
        messages: [],
      }, {
        id: 'thread_second', caseId: 'case_shared', title: '둘째 대화', updatedAt: '2026-12-14',
        messages: [],
      }],
    }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '선택 범위를 확인했습니다.', providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const opinion = container.querySelector<HTMLElement>('[data-asec="opinion"] .a4-editor')!;
      opinion.textContent = '합성 검토의견 선택 문장.';
      fireEvent.input(opinion);
      fireEvent.blur(opinion);
      const range = document.createRange();
      range.setStart(opinion.firstChild!, 0);
      range.setEnd(opinion.firstChild!, 6);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      range.getBoundingClientRect = () => ({
        x: 10, y: 10, width: 10, height: 20, top: 10, right: 20, bottom: 30, left: 10, toJSON: () => ({}),
      } as DOMRect);
      await act(async () => {
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      fireEvent.click(screen.getByRole('button', { name: '채팅에 추가' }));
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이 선택 범위를 봐줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('선택 영역(opinion):');
      expect(send.mock.calls[0][0].systemPrompt).not.toContain('선택 영역(detail):');
    } finally {
      send.mockRestore();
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
      expect(screen.getByText('요청에 전달한 규칙·맥락 보기')).toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });
});
