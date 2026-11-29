import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { App } from '../App';
import { ChatMarkdown } from '../components/ChatMarkdown';

function openNewBlankInEditor() {
  fireEvent.click(screen.getByTestId('home-new-doc'));
}

function loadSamplesAndOpenFirstFromHome() {
  fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
  const openBtn = screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement;
  fireEvent.click(openBtn);
}

describe('ADR Note workspace & home library integration', () => {
  beforeEach(() => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  test('starts on Home Document Library with 새 문서 tile, zero lecture contamination, and navigates cleanly to/from editor', () => {
    render(<App />);
    const home = screen.getByTestId('home-library');
    expect(home).toBeInTheDocument();
    expect(screen.getByTestId('home-new-doc')).toHaveTextContent('새 문서');
    expect(document.getElementById('workspaceGrid')).toBeNull();
    expect(screen.queryByText(/다잘렉스|Daratumumab|박OO/)).not.toBeInTheDocument();

    // Load sample cases onto Home Library and open Daratumumab card
    fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
    expect(screen.getByTestId('doc-card-c1')).toBeInTheDocument();
    expect(screen.getByTestId('doc-card-c2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement);
    expect(document.getElementById('workspaceGrid')).toBeInTheDocument();
    expect(screen.getByText('1. 환자 정보')).toBeInTheDocument();

    // Return to Document Library
    fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
    expect(screen.getByTestId('home-library')).toBeInTheDocument();
    expect(document.getElementById('workspaceGrid')).toBeNull();
  });

  test('opens blank document from 새 문서 and supports Ieum-style typography toolbar', () => {
    render(<App />);
    openNewBlankInEditor();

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

  test('renders 7-section KAERS A4 workspace with 한글(숫자) MedDRA and official KAERS dropdowns', () => {
    render(<App />);
    loadSamplesAndOpenFirstFromHome();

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
    openNewBlankInEditor();
    const ws = container.querySelector('#workspaceGrid')!;
    expect(ws.className).not.toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).not.toContain('right-hidden');
  });

  test('applies custom natural-language rules live in report config modal', () => {
    render(<App />);
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(opinionEditor.textContent).toContain('WHO-UMC');

    fireEvent.click(screen.getByRole('button', { name: '양식 설정' }));
    fireEvent.click(screen.getByRole('button', { name: /\+ WHO-UMC로 평가하되/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 검토의견은 존댓말로 작성해라/ }));

    expect(opinionEditor.textContent).not.toContain('WHO-UMC');
    expect(opinionEditor.textContent).toContain('타당합니다.');
    expect(screen.getByText('규칙 2')).toBeInTheDocument();
  });

  test('does not auto-enable CLIs on fresh start, lets user opt-in & filter visible LLM models, and closes picker cleanly', async () => {
    render(<App />);
    openNewBlankInEditor();

    // 1. Fresh start: Codex/Claude must NOT be connected automatically
    const trigger = await screen.findByRole('button', { name: '모델 선택 열기' });
    await waitFor(() => {
      expect(trigger.textContent).toContain('AI 연결 필요');
    });
    fireEvent.click(trigger);
    const emptyPop = screen.getByTestId('llm-model-popover');
    expect(within(emptyPop).getByText(/연결된 AI가 없습니다/)).toBeInTheDocument();
    expect(within(emptyPop).queryByText('Codex')).not.toBeInTheDocument();
    expect(within(emptyPop).queryByText('Claude')).not.toBeInTheDocument();

    // Dismiss via footer close button (✕)
    fireEvent.click(within(emptyPop).getByRole('button', { name: '모델 선택 닫기' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // 2. Open LLM Settings via footer "모델 관리…" and connect ONLY Ollama Local
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 관리…' }));
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ollama 로컬 연결 토글' }));
    await waitFor(() => {
      const visibilityCard = screen.getByTestId('model-visibility-card');
      expect(within(visibilityCard).getByText('qwen3.5:4b')).toBeInTheDocument();
      expect(within(visibilityCard).getByText('gemma4:12b')).toBeInTheDocument();
    });

    // 3. Uncheck gemma4:12b so ONLY qwen3.5:4b appears in ChatPane
    const visibilityCard = screen.getByTestId('model-visibility-card');
    fireEvent.click(within(visibilityCard).getByLabelText('gemma4:12b'));
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

    fireEvent.click(trigger);
    const pop = screen.getByTestId('llm-model-popover');
    expect(within(pop).getByText('Ollama')).toBeInTheDocument();
    expect(within(pop).getByText('qwen3.5:4b')).toBeInTheDocument();
    expect(within(pop).queryByText('gemma4:12b')).not.toBeInTheDocument();
    expect(within(pop).queryByText('Codex')).not.toBeInTheDocument();

    // 4. Dismissal via Escape and outside mousedown
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByTestId('llm-model-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();

    // 5. Selecting qwen3.5:4b closes popover and updates trigger label
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: 'qwen3.5:4b' }));
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();
    expect(trigger.textContent).toContain('Ollama · qwen3.5:4b');
  });

  test('isolates undo stack per case and guards Korean IME Enter in chat composer', () => {
    const { container } = render(<App />);
    loadSamplesAndOpenFirstFromHome();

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
    loadSamplesAndOpenFirstFromHome();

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

    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getByText(/WHO-UMC 등급/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/한국형 v2\.0 체크/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/나란조 \(Naranjo\)/)).toBeInTheDocument();
    expect(within(rightPane).getByText(/CTCAE \/ 법정 SAE/)).toBeInTheDocument();
  });

  test('removes duplicate AI 도우미 button, supports chat history, reasoning effort, and unified Settings with Public Medical APIs', async () => {
    const { container } = render(<App />);
    openNewBlankInEditor();

    // No duplicate TopHeader AI 도우미 button while ChatPane is open
    const topShell = container.querySelector('.top-shell') as HTMLElement;
    expect(within(topShell).queryByRole('button', { name: 'AI 도우미' })).not.toBeInTheDocument();

    // Closing ChatPane reveals reopen button in TopHeader
    fireEvent.click(screen.getByRole('button', { name: 'AI 도우미 접기' }));
    const reopenBtn = within(topShell).getByRole('button', { name: 'AI 도우미' });
    expect(reopenBtn).toBeInTheDocument();
    fireEvent.click(reopenBtn);
    expect(within(topShell).queryByRole('button', { name: 'AI 도우미' })).not.toBeInTheDocument();

    // Reasoning effort selector updates trigger label
    const effortBtn = screen.getByRole('button', { name: '추론 강도 선택' });
    fireEvent.click(effortBtn);
    const effortPop = screen.getByTestId('effort-popover');
    fireEvent.click(within(effortPop).getByRole('button', { name: /높음/ }));
    expect(effortBtn.textContent).toContain('높음');

    // Icon composer buttons exist
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이미지 첨부' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '작업 폴더' })).toBeInTheDocument();

    // Chat history: send message -> start new thread -> restore previous thread
    const chatInput = container.querySelector('#chatInput') as HTMLDivElement;
    chatInput.textContent = '와파린 출혈 확인';
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    await waitFor(() => {
      expect(screen.getByText('와파린 출혈 확인')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '새 대화' }));
    expect(screen.queryByText('와파린 출혈 확인')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
    const historyPop = screen.getByTestId('chat-history-popover');
    fireEvent.click(historyPop.querySelector('.history-row-open') as HTMLButtonElement);
    expect(screen.getByText('와파린 출혈 확인')).toBeInTheDocument();

    // Unified Settings: defaults to Card view first -> switch Detailed <-> Card and save 식약처 공공데이터 API key
    fireEvent.click(within(topShell).getByRole('button', { name: '설정' }));
    expect(screen.getByTestId('onboarding-wizard')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '간편 설정 (카드형)' }));
    expect(screen.getByTestId('onboarding-wizard')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '공공데이터 · 의학 API' }));
    const mfdsInput = screen.getByLabelText('식약처 공공데이터 API 키') as HTMLInputElement;
    expect(screen.getByLabelText('FDA openFDA API 키')).toBeInTheDocument();
    expect(screen.getByLabelText('NCBI PubMed API 키')).toBeInTheDocument();

    fireEvent.change(mfdsInput, { target: { value: 'test-data-go-kr-key' } });
    fireEvent.click(mfdsInput.parentElement!.querySelector('button')!);
    await waitFor(() => {
      expect(screen.getByText('연결됨')).toBeInTheDocument();
    });
  });
});
