import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import * as tauriAi from '../services/tauri/ai';
import * as tauriClinical from '../services/tauri/clinical';
import { installWorkspaceTestHooks, labelPickRequests, loadSamplesAndOpenFirstFromHome, reviewRequests } from './support/workspaceTestHarness';

describe('리뷰 뒤에 근거 문장 찾기', { timeout: 20_000 }, () => {
  installWorkspaceTestHooks();

  test('리뷰를 먼저 반영한 뒤 라벨과 이상반응 이름만 보내고, 답이 오면 근거 카드를 채운다', async () => {
    let answer: (reply: string) => void = () => {};
    const picked = new Promise<string>((resolve) => { answer = resolve; });
    const live = (reply: string) => ({ ok: true as const, data: { reply, providerUsed: 'OllamaLocal', phiMasked: false } });
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(async ({ systemPrompt }) => (
      live(systemPrompt.startsWith('당신은 의약품 라벨') ? await picked : '```adr-update\n{"opinion":"합성 검토의견"}\n```')
    ));
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      const { container } = render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(labelPickRequests(send)).toHaveLength(1));
      expect(reviewRequests(send)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument();

      const { userPrompt } = labelPickRequests(send)[0];
      expect(userPrompt).toContain('[보고된 이상반응]\n주입관련반응\n저혈압');
      expect(userPrompt).not.toMatch(/2405-8831|박OO|다발성골수종|T 37\.9/);
      expect(container.querySelector('mark.lit-word')).toBeNull();

      const line = /^(\d+-\d+) .*저혈압/m.exec(userPrompt)!;
      await act(async () => { answer(JSON.stringify({ 저혈압: [`${line[1]} 저혈압`], 주입관련반응: [] })); await picked; });
      await waitFor(() => expect(container.querySelector('mark.lit-word')?.textContent).toBe('저혈압'));
    } finally {
      send.mockRestore();
      evaluate.mockRestore();
    }
  });
});
