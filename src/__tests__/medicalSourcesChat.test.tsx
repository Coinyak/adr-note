import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../App';
import * as bridge from '../services/tauriBridge';

beforeEach(() => window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true })));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('EMR 설명 질문은 문서를 유지하며 근거 확인 안내를 채팅에 표시한다', async () => {
  const lookup = vi.spyOn(bridge, 'fetchLiteratureSafe').mockResolvedValue([]);
  const send = vi.spyOn(bridge, 'sendLlmChatSafe').mockResolvedValue({ ok: true, data: { reply: '원인은 확인이 필요합니다.', providerUsed: 'test', phiMasked: false } });
  let container!: HTMLElement;
  await act(async () => { ({ container } = render(<App />)); });
  fireEvent.click(screen.getByTestId('home-new-doc'));
  const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
  editor.textContent = '합성 원문: 투약 후 발진';
  fireEvent.input(editor);
  fireEvent.blur(editor);
  const composer = container.querySelector('#chatInput') as HTMLDivElement;
  composer.textContent = 'EMR의 발진이 왜 발생했어?';
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
  expect(await screen.findByText('원인은 확인이 필요합니다.')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: '의학 출처 확인' })).toHaveTextContent('개별 근거를 확인하지 못했습니다');
  expect(screen.getByRole('link', { name: /MedlinePlus · 발진/ })).toHaveAttribute('href', 'https://medlineplus.gov/rashes.html');
  expect(editor.textContent).toBe('합성 원문: 투약 후 발진');
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0].systemPrompt).toContain('합성 원문');
  expect(lookup).not.toHaveBeenCalled();
});
