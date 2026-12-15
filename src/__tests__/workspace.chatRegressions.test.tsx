import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as tauriAi from '../services/tauri/ai';
import { expect, test, vi } from 'vitest';
import { App } from '../App';
import {
  installWorkspaceTestHooks,
  loadSamplesAndOpenFirstFromHome,
  openNewBlankInEditor,
} from './support/workspaceTestHarness';

describe('workspace chat regression flows', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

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
