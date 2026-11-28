import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../App';
import { ChatMarkdown } from '../components/ChatMarkdown';

function loadOptInSampleCases() {
  fireEvent.click(screen.getByRole('button', { name: /새 보고서.*▾/ }));
  fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
}

describe('ADR Note 3-pane workspace integration', () => {
  beforeEach(() => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  test('starts clean without lecture-case contamination and supports Ieum-style document toolbar', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: /새 보고서.*▾/ })).toBeInTheDocument();
    expect(screen.queryByText(/다잘렉스|Daratumumab|박OO/)).not.toBeInTheDocument();

    const sheet = document.getElementById('a4Sheet') as HTMLElement;
    expect(sheet.style.getPropertyValue('--doc-font')).toContain('Pretendard');
    expect(sheet.style.getPropertyValue('--doc-size')).toBe('13.5px');
    expect(sheet.style.getPropertyValue('--doc-lh')).toBe('1.85');
    expect(sheet.style.getPropertyValue('--doc-align')).toBe('left');

    fireEvent.change(screen.getByLabelText('글꼴'), { target: { value: 'myeongjo' } });
    fireEvent.click(screen.getByLabelText('글자 크게'));
    fireEvent.change(screen.getByLabelText('줄 간격'), { target: { value: '2.1' } });
    fireEvent.click(screen.getByLabelText('양쪽 정렬'));

    expect(sheet.style.getPropertyValue('--doc-font')).toContain('AppleMyungjo');
    expect(sheet.style.getPropertyValue('--doc-size')).toBe('14px');
    expect(sheet.style.getPropertyValue('--doc-lh')).toBe('2.1');
    expect(sheet.style.getPropertyValue('--doc-align')).toBe('justify');
  });

  test('renders clean formatted Markdown in ChatMarkdown without raw asterisks', () => {
    const { container } = render(
      <ChatMarkdown text={'핵심 요약입니다.\n\n**굵은 텍스트** 확인\n- 첫 번째 항목\n- 두 번째 항목'} />
    );
    expect(container.querySelector('strong')?.textContent).toBe('굵은 텍스트');
    expect(container.querySelectorAll('ul > li').length).toBe(2);
    expect(container.textContent).not.toContain('**');
  });

  test('renders 7-section KAERS A4 workspace with 한글(숫자) MedDRA and official KAERS dropdowns when sample cases are loaded', () => {
    render(<App />);
    loadOptInSampleCases();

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
    loadOptInSampleCases();

    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(opinionEditor.textContent).toContain('WHO-UMC');

    fireEvent.click(screen.getByRole('button', { name: '양식 설정' }));
    fireEvent.click(screen.getByRole('button', { name: /\+ WHO-UMC로 평가하되/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 검토의견은 존댓말로 작성해라/ }));

    expect(opinionEditor.textContent).not.toContain('WHO-UMC');
    expect(opinionEditor.textContent).toContain('타당합니다.');
    expect(screen.getByText('규칙 2')).toBeInTheDocument();
  });

  test('opens LLM settings showing only connected active providers while keeping key registration forms', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /LLM · API/ }));
    await waitFor(() => {
      expect(screen.getAllByText(/Ollama Cloud 구독/).length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getAllByText(/Ollama 로컬/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText('OpenAI API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('Ollama Cloud API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('모델 선택')).toBeInTheDocument();
    expect(screen.getByLabelText('모델명')).toBeInTheDocument();

    const providerSelect = screen.getByLabelText('기본 프로바이더 선택') as HTMLSelectElement;
    expect(within(providerSelect).getByRole('option', { name: 'Claude Code 구독 CLI' })).toBeInTheDocument();
    expect(within(providerSelect).queryByRole('option', { name: /OpenAI API/ })).not.toBeInTheDocument();

    fireEvent.change(providerSelect, { target: { value: 'claudeCli' } });
    const modelSelect = screen.getByLabelText('모델 선택') as HTMLSelectElement;
    expect(within(modelSelect).getByRole('option', { name: 'claude-sonnet-4-5' })).toBeInTheDocument();
  });

  test('shows connected-only grouped LLM picker in ChatPane and closes cleanly on Escape, outside click, close button, and selection', async () => {
    render(<App />);
    const trigger = await screen.findByRole('button', { name: '모델 선택 열기' });
    await waitFor(() => {
      expect(trigger.textContent).toContain('자동 · Codex');
    });

    // Open popover and verify only connected providers appear grouped with their models
    fireEvent.click(trigger);
    const pop = screen.getByTestId('llm-model-popover');
    expect(within(pop).getByText('Codex')).toBeInTheDocument();
    expect(within(pop).getByText('Claude')).toBeInTheDocument();
    expect(within(pop).getByText('Gemini')).toBeInTheDocument();
    expect(within(pop).getByText('claude-sonnet-4-5')).toBeInTheDocument();
    expect(within(pop).queryByText('OpenAI')).not.toBeInTheDocument();
    expect(within(pop).queryByText('Anthropic')).not.toBeInTheDocument();
    expect(within(pop).queryByText('Ollama Cloud')).not.toBeInTheDocument();

    // Escape closes popover
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // Outside mousedown closes popover
    fireEvent.click(trigger);
    expect(screen.getByTestId('llm-model-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // Explicit close button closes popover
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 선택 닫기' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // Selecting a model closes popover and updates trigger label
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: 'claude-sonnet-4-5' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();
    expect(trigger.textContent).toContain('Claude · claude-sonnet-4-5');

    // Footer "모델 관리…" opens AI 연결 설정 modal
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 관리…' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();
    expect(screen.getByText('AI 연결 설정')).toBeInTheDocument();
  });

  test('isolates undo stack per case and guards Korean IME Enter in chat composer', () => {
    const { container } = render(<App />);
    loadOptInSampleCases();

    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '수정된 검토의견 1';
    fireEvent.blur(opinionEditor);

    fireEvent.click(screen.getByRole('button', { name: /\+ 새 보고서/ }));
    expect(opinionEditor.textContent).toBe('');

    fireEvent.click(screen.getByTitle('실행 취소'));
    expect(screen.getByText('되돌릴 기록이 없습니다.')).toBeInTheDocument();
    expect(opinionEditor.textContent).toBe('');

    const chatInput = container.querySelector('#chatInput') as HTMLDivElement;
    chatInput.textContent = '한글 조합중';
    fireEvent.keyDown(chatInput, { key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true } });
    expect(container.querySelector('.msg.user')).toBeNull();
    expect(chatInput.textContent).toBe('한글 조합중');
  });

  test('does not assign Probable score to blank case on policy change and preserves manual opinion on config toggle', () => {
    render(<App />);
    loadOptInSampleCases();

    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '사용자가 직접 수정한 검토의견';
    fireEvent.blur(opinionEditor);

    fireEvent.click(screen.getByRole('button', { name: '양식 설정' }));
    const reportModal = document.getElementById('modalReportConfig')!;
    fireEvent.click(within(reportModal).getByLabelText('6. 병용의약품 (KAERS 표)'));
    expect(opinionEditor.textContent).toBe('사용자가 직접 수정한 검토의견');
    fireEvent.click(within(reportModal).getByRole('button', { name: '✕' }));

    fireEvent.click(screen.getByRole('button', { name: /\+ 새 보고서/ }));
    fireEvent.change(screen.getByDisplayValue('정책: 임상 실무형'), { target: { value: 'strict' } });
    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getAllByText('미평가').length).toBeGreaterThanOrEqual(4);
  });

  test('auto-opens single-card deck onboarding on first launch without noisy unconfigured pills', async () => {
    window.localStorage.removeItem('adr_note_settings_v1');
    render(<App />);

    const wizard = await screen.findByTestId('onboarding-wizard');
    expect(wizard).toBeInTheDocument();
    expect(within(wizard).getByText('어떤 방식으로 AI를 연결할까요?')).toBeInTheDocument();
    expect(within(wizard).queryByText(/미설정/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '다음 →' }));
    expect(within(wizard).getByText('API 키 발급 방법과 입력')).toBeInTheDocument();
    expect(within(wizard).getByText(/platform\.openai\.com\/api-keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: 'Ollama Cloud' }));
    expect(within(wizard).getByText(/ollama\.com\/settings\/keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '개인정보 보호' }));
    expect(within(wizard).getByText('개인정보(PHI) 보호 설정')).toBeInTheDocument();
    expect(within(wizard).queryByText(/1차 IRR/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '건너뛰기' }));
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').onboardingDone).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getByText(/WHO-UMC 등급/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/한국형 v2\.0 체크/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/나란조 \(Naranjo\)/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/CTCAE \/ 법정 SAE/)).toBeInTheDocument();
  });
});
