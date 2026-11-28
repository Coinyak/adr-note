import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../App';

describe('ADR Note 3-pane workspace integration', () => {
  beforeEach(() => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  test('renders 7-section KAERS A4 workspace with 한글(숫자) MedDRA and official KAERS dropdowns', () => {
    render(<App />);
    expect(screen.getByText('1. 환자 정보')).toBeInTheDocument();
    expect(screen.getByText('2. 이상반응')).toBeInTheDocument();
    expect(screen.getByText('5. 의심의약품')).toBeInTheDocument();
    expect(screen.getByText('6. 병용의약품')).toBeInTheDocument();

    expect(screen.getAllByText('주입관련반응(10051792)').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('다발성골수종(10028228)').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/MedDRA 10051792/i)).not.toBeInTheDocument();

    const suspectSection = screen.getByTestId('sec-suspect');
    const actionSelect = within(suspectSection).getByLabelText('의심약 투여 조치 0') as HTMLSelectElement;
    const rechallengeSelect = within(suspectSection).getByLabelText('의심약 재투여 여부 0') as HTMLSelectElement;
    expect(actionSelect.value).toBe('용량변경없음');
    expect(rechallengeSelect.value).toBe('재투여함 - 재발 안됨');
  });

  test('toggles right analysis panel cleanly', () => {
    const { container } = render(<App />);
    const ws = container.querySelector('#workspaceGrid')!;
    expect(ws.className).not.toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).not.toContain('right-hidden');
  });

  test('applies custom natural-language rules live in report config modal', () => {
    render(<App />);
    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(opinionEditor.textContent).toContain('WHO-UMC');

    fireEvent.click(screen.getByRole('button', { name: /평가도구 · 의견 · 자유 규칙/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ WHO-UMC로 평가하되/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 검토의견은 존댓말로 작성해라/ }));

    expect(opinionEditor.textContent).not.toContain('WHO-UMC');
    expect(opinionEditor.textContent).toContain('타당합니다.');
    expect(screen.getByText('자유 규칙 2개 적용중')).toBeInTheDocument();
  });

  test('opens LLM settings showing Subscription CLIs, Direct API Keys, and Ollama Local/Cloud with model selector', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /LLM · 구독 · API/ }));
    await waitFor(() => {
      expect(screen.getAllByText(/Ollama Cloud 구독/).length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getAllByText(/Ollama 로컬/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText('OpenAI API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('Ollama Cloud API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('모델 선택')).toBeInTheDocument();
    expect(screen.getByLabelText('모델명')).toBeInTheDocument();

    // Selecting Ollama Cloud populates live/curated Ollama models in the dropdown
    fireEvent.change(screen.getByLabelText('기본 프로바이더 선택'), { target: { value: 'ollamaCloud' } });
    const modelSelect = screen.getByLabelText('모델 선택') as HTMLSelectElement;
    expect(within(modelSelect).getByRole('option', { name: 'gemma4:31b' })).toBeInTheDocument();
  });

  test('isolates undo stack per case and guards Korean IME Enter in chat composer', () => {
    const { container } = render(<App />);

    // Trigger an undoable edit on case 1 via safe abbreviation button or custom opinion blur
    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '수정된 검토의견 1';
    fireEvent.blur(opinionEditor);

    // Switch to blank new case (case 2)
    fireEvent.click(screen.getByRole('button', { name: /\+ 새 보고서/ }));
    expect(opinionEditor.textContent).toBe('');

    // Undo on blank case should NOT overwrite case 2 with case 1's state
    fireEvent.click(screen.getByTitle('실행 취소'));
    expect(screen.getByText('되돌릴 기록이 없습니다.')).toBeInTheDocument();
    expect(opinionEditor.textContent).toBe('');

    // Korean IME Enter must not submit
    const chatInput = container.querySelector('#chatInput') as HTMLDivElement;
    chatInput.textContent = '한글 조합중';
    fireEvent.keyDown(chatInput, { key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true } });
    expect(container.querySelector('.msg.user')).toBeNull();
    expect(chatInput.textContent).toBe('한글 조합중');
  });

  test('does not assign Probable score to blank case on policy change and preserves manual opinion on config toggle', () => {
    render(<App />);
    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '사용자가 직접 수정한 검토의견';
    fireEvent.blur(opinionEditor);

    // Toggling a section in report config must NOT overwrite manual edits
    fireEvent.click(screen.getByRole('button', { name: /평가도구 · 의견 · 자유 규칙/ }));
    const reportModal = document.getElementById('modalReportConfig')!;
    fireEvent.click(within(reportModal).getByLabelText('6. 병용의약품 (KAERS 표)'));
    expect(opinionEditor.textContent).toBe('사용자가 직접 수정한 검토의견');
    fireEvent.click(within(reportModal).getByRole('button', { name: '✕' }));

    // New blank case stays unevaluated on policy change
    fireEvent.click(screen.getByRole('button', { name: /\+ 새 보고서/ }));
    fireEvent.change(screen.getByDisplayValue('정책: 임상 실무형 (WHO-UMC)'), { target: { value: 'strict' } });
    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    expect(screen.getByText('평가 전 (의심약·이상반응 미입력)')).toBeInTheDocument();
  });

  test('auto-opens single-card deck onboarding on first launch without noisy unconfigured pills', async () => {
    window.localStorage.removeItem('adr_note_settings_v1');
    render(<App />);

    const wizard = await screen.findByTestId('onboarding-wizard');
    expect(wizard).toBeInTheDocument();
    expect(within(wizard).getByText('어떤 방식으로 AI를 연결할까요?')).toBeInTheDocument();
    expect(within(wizard).queryByText(/미설정/)).not.toBeInTheDocument();

    // Advance to Card 2: API key guide
    fireEvent.click(within(wizard).getByRole('button', { name: '다음 →' }));
    expect(within(wizard).getByText('API 키 발급 방법과 입력')).toBeInTheDocument();
    expect(within(wizard).getByText(/platform\.openai\.com\/api-keys/)).toBeInTheDocument();

    // Switch to Ollama Cloud guide tab
    fireEvent.click(within(wizard).getByRole('button', { name: 'Ollama Cloud' }));
    expect(within(wizard).getByText(/ollama\.com\/settings\/keys/)).toBeInTheDocument();

    // Card 6 must not contain case-specific 1차 IRR onboarding toggle
    fireEvent.click(within(wizard).getByRole('button', { name: '개인정보 보호' }));
    expect(within(wizard).getByText('개인정보(PHI) 보호 설정')).toBeInTheDocument();
    expect(within(wizard).queryByText(/1차 IRR/)).not.toBeInTheDocument();

    // Skip closes and persists onboardingDone so next render doesn't auto-open
    fireEvent.click(within(wizard).getByRole('button', { name: '건너뛰기' }));
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').onboardingDone).toBe(true);

    // Right analysis panel always displays all 4 causality/severity tools for reference
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getByText(/WHO-UMC 등급/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/한국형 v2\.0 체크/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/나란조 \(Naranjo\)/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/CTCAE \/ 법정 SAE/)).toBeInTheDocument();
  });
});
