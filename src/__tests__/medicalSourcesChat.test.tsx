import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriAi from '../services/tauri/ai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../App';

import { isMedicalQuestion } from '../utils/medicalSources';

beforeEach(() => window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true })));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('EMR 설명 질문은 문서를 유지하며 근거 확인 안내를 채팅에 표시한다', async () => {
  const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({ ok: true, data: { reply: '원인은 확인이 필요합니다.', providerUsed: 'test', phiMasked: false } });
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

test('장문 합성 EMR 쓰기 요청은 채팅 전용이 아니라 보고서 본문으로 반영된다', async () => {
  const longEmr = [
    '2026-11-01 09:00 내원. 환자에게 설명함: 합성약 A 복용 후 두드러기가 발생할 수 있음. r/o ?',
    '2026-11-01 10:00 합성약 A 10mg 1일 1회 투여 시작.',
    '2026-11-02 08:30 전신 두드러기 발생. 발생 시점은 확인되지 않음.',
    '2026-11-02 09:10 합성약 A 투여 중단. 항히스타민제 투여 후 호전 여부는 확인 필요.',
    '2026-11-03 09:00 외래 경과 관찰. 재투여는 시행하지 않음.',
    '2026-11-04 09:00 발진 소실. 환자에게 재노출 주의를 설명함.',
    '2026-11-05 09:00 합성약 A 대신 합성약 C로 변경. 두드러기 재발 없음.',
    '2026-11-06 09:00 발생 시점과 회복 시점을 확인함.',
    '2026-11-07 09:00 추적 관찰 종료. 이상반응 인과성 평가가 필요한 사례임.',
    '2026-11-08 09:00 환자에게 이상반응 경과를 알려 주었음.',
  ].join('\n');
  expect(isMedicalQuestion(longEmr)).toBe(false);
  const reply =
    '```adr-update\n' +
    JSON.stringify({ title: '합성 장문 EMR 보고서', detail: '합성 장문 EMR 정리 본문입니다.' }) +
    '\n```';
  const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
    ok: true,
    data: { reply, providerUsed: 'test', phiMasked: false },
  });
  let container!: HTMLElement;
  await act(async () => { ({ container } = render(<App />)); });
  fireEvent.click(screen.getByTestId('home-new-doc'));
  const composer = container.querySelector('#chatInput') as HTMLDivElement;
  composer.textContent = longEmr;
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));

  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await waitFor(() => {
    const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
    expect(editor.textContent).toContain('합성 장문 EMR 정리 본문입니다.');
  });
  expect(screen.queryByText(/채팅에만 표시/)).not.toBeInTheDocument();
});
