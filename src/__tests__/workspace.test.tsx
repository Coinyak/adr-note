import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { ChatMarkdown } from '../components/ChatMarkdown';
import { Modals } from '../components/Modals';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import * as tauriBridge from '../services/tauriBridge';
import type { AdrCase, EvaluationProfile, LiteratureItem, LlmConfig } from '../types/adr';
import { buildDefaultKorItems, deriveClinicalFacts } from '../utils/evalChecklist';

function getMascotStatus() {
  return document.querySelector('.chat-mascot-status') as HTMLElement;
}

function getTopPolicySelect() {
  const topShell = document.querySelector('.top-shell') as HTMLElement;
  return within(topShell).getByRole('combobox', { name: '평가 방식' }) as HTMLSelectElement;
}

function openNewBlankInEditor() {
  fireEvent.click(screen.getByTestId('home-new-doc'));
}

function loadSamplesAndOpenFirstFromHome() {
  fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
  const openBtn = screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement;
  fireEvent.click(openBtn);
}

function openReportSettingsFromHeader() {
  const actionsLeft = document.querySelector('.actions-left') as HTMLElement;
  fireEvent.click(within(actionsLeft).getByRole('button', { name: '평가 방식 · 규칙' }));
}

async function openDetailedReportSettings() {
  fireEvent.click(screen.getByRole('button', { name: '설정' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '자세한 설정' })); });
  fireEvent.click(within(screen.getByTestId('detailed-settings-modal')).getByRole('button', { name: '평가 방식 · 규칙' }));
}

function syntheticProfile(overrides: Partial<EvaluationProfile> = {}): EvaluationProfile {
  return {
    id: 'profile_default',
    name: '합성 프로필',
    criteria: '',
    policy: 'clinical',
    evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
    opinionParts: {
      clinical: true,
      concomDiff: false,
      literature: false,
      causality: true,
      severity: false,
      rechallenge: false,
    },
    ending: 'concise',
    ...overrides,
  };
}

const modalTestLlmConfig: LlmConfig = {
  provider: 'auto',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: false,
  enabledProviders: [],
  visibleModels: {},
  reasoningEffort: 'auto',
};

function renderModalHarness(overrides: Partial<React.ComponentProps<typeof Modals>> = {}) {
  const closeModal = vi.fn();
  const props: React.ComponentProps<typeof Modals> = {
    onUpdateAvailable: vi.fn(),
    activeModal: 'evidence',
    evalTab: 'who',
    setEvalTab: vi.fn(),
    settingsMode: 'detailed',
    setSettingsMode: vi.fn(),
    settingsTab: 'report',
    setSettingsTab: vi.fn(),
    subTab: '',
    setSubTab: vi.fn(),
    closeModal,
    onFinishOnboarding: vi.fn(),
    onSkipOnboarding: vi.fn(),
    curCase: createBlankCase(),
    policy: 'clinical',
    onChangePolicy: vi.fn(),
    onApplyEvaluationConfig: vi.fn(),
    reportConfig: DEFAULT_REPORT_CONFIG,
    setReportConfig: vi.fn(),
    llmConfig: modalTestLlmConfig,
    setLlmConfig: vi.fn(),
    providerStatuses: [],
    onRefreshProviders: vi.fn(async () => {}),
    customDict: [],
    setCustomDict: vi.fn(),
    userRefs: [],
    setUserRefs: vi.fn(),
    pathBCases: [],
    setPathBCases: vi.fn(),
    onImportMeddra: vi.fn(),
    onApplyMeddraTerm: vi.fn(),
    onCopyText: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
  const view = render(<Modals {...props} />);
  return { ...view, closeModal, props };
}

function seedEvaluationProfileSettings(profiles: EvaluationProfile[], activeId: string | null = null) {
  window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
    onboardingDone: true,
    policy: 'clinical',
    reportConfig: {
      evalTools: { who: true, kor: false, naranjo: false, ctcae: false },
      opinionParts: {
        clinical: true,
        concomDiff: false,
        literature: false,
        causality: true,
        severity: false,
        rechallenge: false,
      },
      ending: 'concise',
      evaluationProfiles: profiles,
      ...(activeId ? { activeEvaluationProfileId: activeId } : {}),
    },
  }));
}

describe('ADR Note workspace & home library integration', { timeout: 15000 }, () => {
  let actWarnings: string[];
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    actWarnings = [];
    const originalError = console.error;
    consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (String(args[0]).includes('not wrapped in act(')) actWarnings.push(`${String(args[1])}: ${String(args[0])}`);
      else originalError(...args);
    });
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
    expect(actWarnings).toEqual([]);
  });

  test('starts on Home Document Library with 새 문서 tile, zero lecture contamination, and navigates cleanly to/from editor', async () => {
    await act(async () => { render(<App />); });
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

  test('opens blank document from 새 문서 and supports Ieum-style typography toolbar', async () => {
    await act(async () => { render(<App />); });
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

  test('Escape closes one modal once and ignores an active IME composition', async () => {
    let harness!: ReturnType<typeof renderModalHarness>;
    await act(async () => { harness = renderModalHarness(); });
    const { closeModal, rerender, props } = harness;

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).toHaveBeenCalledTimes(1);

    closeModal.mockClear();
    fireEvent.compositionStart(window);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
    expect(closeModal).not.toHaveBeenCalled();
    fireEvent.compositionEnd(window);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).toHaveBeenCalledTimes(1);

    closeModal.mockClear();
    await act(async () => { rerender(<Modals {...props} activeModal="settings" />); });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).toHaveBeenCalledTimes(1);
  });

  test('Escape works after a composition ends while the modal is closed', async () => {
    let harness!: ReturnType<typeof renderModalHarness>;
    await act(async () => { harness = renderModalHarness(); });
    const { closeModal, rerender, props } = harness;
    closeModal.mockClear();

    fireEvent.compositionStart(window);
    await act(async () => { rerender(<Modals {...props} activeModal={null} />); });
    fireEvent.compositionEnd(window);
    await act(async () => { rerender(<Modals {...props} activeModal="evidence" />); });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closeModal).toHaveBeenCalledTimes(1);
  });

  test('상단과 검토의견의 평가 방식 · 규칙 버튼이 같은 설정 모달을 연다', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    openNewBlankInEditor();

    const actionsLeft = container.querySelector('.actions-left') as HTMLElement;
    const referenceButton = within(actionsLeft).getByRole('button', { name: '참고자료 · 사전' });
    const rulesButton = within(actionsLeft).getByRole('button', { name: '평가 방식 · 규칙' });
    expect(within(actionsLeft).queryByRole('button', { name: '규칙' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '양식 설정' })).not.toBeInTheDocument();
    expect(rulesButton.parentElement).toContainElement(referenceButton);

    fireEvent.click(rulesButton);
    const modal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(modal).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '평가 방식 · 규칙' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '새 평가 방식 만들기' })).toBeInTheDocument();
    expect(within(modal).getByRole('region', { name: '저장된 기존 방식' })).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '공통 표시 항목' })).toBeInTheDocument();
    expect(within(modal).getByRole('heading', { name: '공통 작성 규칙' })).toBeInTheDocument();
    expect(within(modal).getByRole('combobox', { name: '기본 방식' })).toBeInTheDocument();
    expect(within(modal).getByRole('button', { name: '새 방식 만들기' })).toBeInTheDocument();
    expect(within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/)).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 평가 기준' }), {
      target: { value: '메뉴 모달에서도 동일하게 저장되는 기준' },
    });
    fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 이름' }), {
      target: { value: '메뉴에서 만든 방식' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '저장' }));
    expect(within(modal).getByRole('listitem', { name: '저장된 평가 방식 메뉴에서 만든 방식' })).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: '설정 닫기' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    });
    const opinionSection = container.querySelector('.a4-sec-opinion') as HTMLElement;
    fireEvent.click(within(opinionSection).getByRole('button', { name: '평가 방식 · 규칙' }));

    const reopenedModal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(reopenedModal).getByRole('heading', { name: '평가 방식 · 규칙' })).toBeInTheDocument();
    expect(within(reopenedModal).getByRole('listitem', { name: '저장된 평가 방식 메뉴에서 만든 방식' })).toBeInTheDocument();
  });

  test('상단과 A4 하단의 KAERS 8탭 진입을 제거한다', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    openNewBlankInEditor();

    const topShell = container.querySelector('.top-shell') as HTMLElement;
    expect(within(topShell).queryByRole('button', { name: 'KAERS 8탭' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'KAERS 8탭 도우미' })).not.toBeInTheDocument();
  });

  test('리뷰 단계 상단 도구줄에서 글 위 제안과 다시 리뷰 사이에 KAERS 8탭 도우미 버튼이 놓이고 모달을 연다', async () => {
    const { container } = render(<App />);
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

    const rightPane = document.getElementById('rightPane') as HTMLElement;
    expect(within(rightPane).queryByRole('button', { name: 'KAERS 8탭 도우미' })).not.toBeInTheDocument();

    const ctaGroup = container.querySelector('.step-cta-group') as HTMLElement;
    const openKaers = await within(ctaGroup).findByRole('button', { name: 'KAERS 8탭 도우미' });
    expect(openKaers).toHaveClass('btn-kaers-crimson');
    const inlineToggle = within(ctaGroup).getByRole('button', { name: /글 위 제안/ });
    const rerunReview = within(ctaGroup).getByRole('button', { name: /다시 리뷰|리뷰 중/ });
    expect(inlineToggle.compareDocumentPosition(openKaers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(openKaers.compareDocumentPosition(rerunReview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'KAERS 8탭 도우미' })).toHaveLength(1);
    fireEvent.click(openKaers);
    expect(screen.getByTestId('kaers-8tab-modal')).toBeInTheDocument();
  });

  test('현재 설정, 새 방식 만들기, 저장된 기존 방식을 고정된 세 영역으로 구분한다', async () => {
    await act(async () => { render(<App />); });
    openNewBlankInEditor();

    const topSelect = getTopPolicySelect();
    expect(Array.from(topSelect.options).map((option) => [option.value, option.textContent])).toEqual([
      ['clinical', '평가 방식: 표준 보고'],
      ['strict', '평가 방식: 엄격 규제'],
    ]);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' })); });
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    const rightSelect = within(rightPane).getByRole('combobox', { name: '평가 방식' }) as HTMLSelectElement;
    expect(Array.from(rightSelect.options).map((option) => [option.value, option.textContent])).toEqual([
      ['clinical', '표준 보고'],
      ['strict', '엄격 규제'],
    ]);

    fireEvent.click(screen.getByRole('button', { name: '설정' }));
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    fireEvent.click(within(screen.getByTestId('detailed-settings-modal')).getByRole('button', { name: '평가 방식 · 규칙' }));
    const currentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    const settingsSelect = within(currentCard).getByRole('combobox', { name: '기본 방식' }) as HTMLSelectElement;

    expect(currentCard).toHaveAttribute('aria-label', '현재 적용 중인 기존 설정');
    expect(createCard).toHaveAttribute('aria-label', '새 평가 방식 만들기');
    expect(savedCard).toHaveAttribute('aria-label', '저장된 기존 방식');
    expect(screen.getAllByRole('combobox', { name: '기본 방식' })).toHaveLength(1);
    expect(screen.queryByRole('combobox', { name: '인과성 평가 방식' })).not.toBeInTheDocument();
    const clinicalDescription = '시간 관계, 중단 후 경과, 대체 원인을 바탕으로 WHO-UMC 등급을 판정합니다.';
    const strictDescription = '대체 원인이 불명확하거나 중단 후 호전이 늦으면 더 보수적으로 판정하고, EMR 주의 경고 등록을 검토하도록 안내합니다.';
    expect(within(currentCard).getByText('기존 설정 · 현재 적용 중')).toBeInTheDocument();
    expect(within(currentCard).getByText(clinicalDescription)).toBeInTheDocument();
    expect(within(currentCard).queryByText(strictDescription)).not.toBeInTheDocument();
    expect(within(currentCard).getByText('세부 구성')).toBeInTheDocument();
    expect(within(createCard).getByText('새로 만들기')).toBeInTheDocument();
    expect(within(createCard).getByText('표준 보고나 엄격 규제에 매이지 않고 나만의 평가 기준·판정 원칙, 평가 도구, 검토의견 구성을 직접 만들어 저장합니다.')).toBeInTheDocument();
    expect(within(savedCard).getByText('기존 저장 방식')).toBeInTheDocument();
    expect(within(savedCard).getByText('직접 만든 평가 방식이 여기에 저장되며, 상단과 리뷰 패널의 평가 방식 목록에서도 바로 선택할 수 있습니다.')).toBeInTheDocument();
    expect(within(savedCard).getByRole('list', { name: '저장된 평가 방식' })).toBeInTheDocument();
    expect(within(savedCard).getByText('아직 저장된 평가 방식이 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '공통 표시 항목' })).toBeInTheDocument();
    expect(screen.getByText('평가 방식과 상관없이 현재 보고서에 적용됩니다.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '공통 작성 규칙' })).toBeInTheDocument();
    expect(screen.getByText('평가 방식과 상관없이 모든 보고서에 적용됩니다.')).toBeInTheDocument();
    expect(within(currentCard).queryByText('공통 표시 항목')).not.toBeInTheDocument();
    expect(within(createCard).queryByText('공통 작성 규칙')).not.toBeInTheDocument();
    expect(within(savedCard).queryByText('공통 표시 항목')).not.toBeInTheDocument();
    expect(within(createCard).getByRole('button', { name: '새 방식 만들기' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '새 방식 이름' })).not.toBeInTheDocument();
    expect(within(savedCard).queryByRole('button', { name: '새 방식 만들기' })).not.toBeInTheDocument();
    expect(within(savedCard).queryByRole('textbox', { name: '새 방식 이름' })).not.toBeInTheDocument();
    expect(Array.from(settingsSelect.options).map((option) => [option.value, option.textContent])).toEqual([
      ['clinical', '표준 보고'],
      ['strict', '엄격 규제'],
    ]);
    await act(async () => { fireEvent.change(settingsSelect, { target: { value: 'strict' } }); });
    expect(within(currentCard).queryByText(clinicalDescription)).not.toBeInTheDocument();
    expect(within(currentCard).getByText(strictDescription)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('정책');
  });

  test('새 평가 방식 만들기 폼은 focus를 옮기고 빈 이름을 막으며 취소하면 시작 버튼으로 돌아간다', async () => {
    await act(async () => { render(<App />); });
    openNewBlankInEditor();
    await openDetailedReportSettings();

    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    const startButton = within(createCard).getByRole('button', { name: '새 방식 만들기' });
    expect(within(createCard).queryByRole('textbox', { name: '새 방식 이름' })).not.toBeInTheDocument();

    fireEvent.click(startButton);

    const nameInput = within(createCard).getByRole('textbox', { name: '새 방식 이름' });
    const criteriaInput = within(createCard).getByRole('textbox', { name: '새 방식 평가 기준' });
    const saveButton = within(createCard).getByRole('button', { name: '저장' });
    await waitFor(() => expect(nameInput).toHaveFocus());
    expect(nameInput).toHaveAttribute('placeholder', '예: 외래 표준 검토');
    expect(criteriaInput).toHaveValue('');
    expect(within(createCard).queryByRole('combobox', { name: '새 방식 기본 방식' })).not.toBeInTheDocument();
    expect(within(createCard).getByRole('heading', { name: '평가 도구' })).toBeInTheDocument();
    expect(within(createCard).getByRole('heading', { name: '검토의견 표현' })).toBeInTheDocument();
    expect(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
    expect(within(createCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(saveButton).toBeDisabled();

    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(saveButton).toBeDisabled();

    fireEvent.change(criteriaInput, { target: { value: '초안 작성 후 병용약 감별을 우선 기록' } });
    fireEvent.click(within(createCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' }));
    fireEvent.click(within(createCard).getByRole('checkbox', { name: '검토의견 표현 중증도 (CTCAE/SAE)' }));
    fireEvent.change(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' }), { target: { value: 'polite' } });

    fireEvent.click(within(createCard).getByRole('button', { name: '취소' }));
    expect(within(createCard).queryByRole('textbox', { name: '새 방식 이름' })).not.toBeInTheDocument();
    expect(within(createCard).queryByRole('heading', { name: '평가 도구' })).not.toBeInTheDocument();
    await waitFor(() => expect(startButton).toHaveFocus());
    fireEvent.click(startButton);
    fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 평가 기준' }), { target: { value: '취소 후 초기화될 기준' } });
    fireEvent.click(within(createCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' }));
    fireEvent.change(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' }), { target: { value: 'polite' } });
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));
    await openDetailedReportSettings();

    const reopenedCreateCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    fireEvent.click(within(reopenedCreateCard).getByRole('button', { name: '새 방식 만들기' }));
    expect(within(reopenedCreateCard).getByRole('textbox', { name: '새 방식 이름' })).toHaveValue('');
    expect(within(reopenedCreateCard).getByRole('textbox', { name: '새 방식 평가 기준' })).toHaveValue('');
    expect(within(reopenedCreateCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(within(reopenedCreateCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
  });

  test('평가 방식 이름과 공통 작성 규칙 입력은 한글 IME 조합 중 Enter로 저장하지 않고 조합 완료 후 Enter로 저장한다', async () => {
    await act(async () => { render(<App />); });
    openNewBlankInEditor();
    await openDetailedReportSettings();

    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    fireEvent.click(within(createCard).getByRole('button', { name: '새 방식 만들기' }));

    const nameInput = within(createCard).getByRole('textbox', { name: '새 방식 이름' });
    fireEvent.change(nameInput, { target: { value: '외래 검토' } });
    fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(nameInput, { key: 'Enter', keyCode: 229 });
    expect(within(createCard).getByRole('textbox', { name: '새 방식 이름' })).toHaveValue('외래 검토');
    expect(screen.queryByRole('listitem', { name: '저장된 평가 방식 외래 검토' })).not.toBeInTheDocument();

    fireEvent.keyDown(nameInput, { key: 'Enter' });
    const savedItem = screen.getByRole('listitem', { name: '저장된 평가 방식 외래 검토' });

    fireEvent.click(within(savedItem).getByRole('button', { name: '평가 방식 편집 외래 검토' }));
    const editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    const editNameInput = within(editSection).getByRole('textbox', { name: '평가 방식 이름' });
    fireEvent.change(editNameInput, { target: { value: '외래 정밀 검토' } });
    fireEvent.keyDown(editNameInput, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(editNameInput, { key: 'Enter', keyCode: 229 });
    expect(within(editSection).getByRole('textbox', { name: '평가 방식 이름' })).toHaveValue('외래 정밀 검토');
    expect(screen.queryByRole('listitem', { name: '저장된 평가 방식 외래 정밀 검토' })).not.toBeInTheDocument();

    fireEvent.keyDown(editNameInput, { key: 'Enter' });
    expect(screen.getByRole('listitem', { name: '저장된 평가 방식 외래 정밀 검토' })).toBeInTheDocument();

    const ruleInput = screen.getByPlaceholderText(/검토의견에 WHO-UMC/);
    fireEvent.change(ruleInput, { target: { value: '한글 조합 규칙' } });
    fireEvent.keyDown(ruleInput, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(ruleInput, { key: 'Enter', keyCode: 229 });
    expect(ruleInput).toHaveValue('한글 조합 규칙');
    expect(screen.queryByText('한글 조합 규칙')).not.toBeInTheDocument();

    fireEvent.keyDown(ruleInput, { key: 'Enter' });
    expect(screen.getByText('한글 조합 규칙')).toBeInTheDocument();
    expect(ruleInput).toHaveValue('');
  });

  test('문서 배율은 70~200%에서 10%씩 조절되고 Ctrl+휠을 따르며 저장하지 않는다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();

    const article = document.getElementById('a4Sheet') as HTMLElement;
    const zoomButton = () => screen.getByRole('button', { name: /^현재 배율 / });
    expect(zoomButton()).toHaveTextContent('100%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: '문서 축소' }));
    expect(zoomButton()).toHaveTextContent('90%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('0.9');

    fireEvent.click(zoomButton());
    expect(zoomButton()).toHaveTextContent('100%');

    expect(fireEvent.wheel(article, { ctrlKey: true, deltaY: -120, cancelable: true })).toBe(false);
    expect(zoomButton()).toHaveTextContent('110%');
    fireEvent.wheel(article, { deltaY: -120 });
    expect(zoomButton()).toHaveTextContent('110%');

    for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole('button', { name: '문서 확대' }));
    expect(zoomButton()).toHaveTextContent('200%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('2');

    for (let i = 0; i < 14; i += 1) fireEvent.click(screen.getByRole('button', { name: '문서 축소' }));
    expect(zoomButton()).toHaveTextContent('70%');
    expect(article.style.getPropertyValue('--doc-zoom')).toBe('0.7');
    expect(window.localStorage.getItem('adr_note_settings_v1') || '').not.toContain('zoom');
  });

  test('문서 배율이 바뀌면 글 위 제안 레이아웃을 다시 계산한다', async () => {
    render(<App />);
    openNewBlankInEditor();
    const editor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
    editor.textContent = '가상약 A 투여 후 중단햇고 추적보고 확인.';
    fireEvent.input(editor);
    fireEvent.blur(editor);
    fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));

    const container = await screen.findByTestId('ruby-inline-editor');
    const base = container.querySelector('.hl-base') as HTMLElement;
    const rt = container.querySelector('.hl-rt') as HTMLElement;
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 400, top: 0, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}),
    });
    const baseRect = vi.spyOn(base, 'getBoundingClientRect').mockReturnValue({
      left: 120, right: 150, top: 20, bottom: 40, width: 30, height: 20, x: 120, y: 20, toJSON: () => ({}),
    });
    Object.defineProperty(rt, 'scrollWidth', { configurable: true, value: 220 });
    vi.spyOn(rt, 'getBoundingClientRect').mockReturnValue({
      left: 120, right: 340, top: 0, bottom: 16, width: 220, height: 16, x: 120, y: 0, toJSON: () => ({}),
    });

    baseRect.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '문서 확대' }));
    await waitFor(() => expect(baseRect).toHaveBeenCalled());
  });

  test('쓰기 본문과 AI 초안을 갱신해도 선택하지 않은 표가 생기지 않는다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      title: '합성 보고서', detail: '합성 기록을 정리한 초안',
      patient: { name: '합성 환자' }, opinion: '자동 의견',
      adrRows: [{ term: '어지러움' }], suspectRows: [{ drug: '가상약 A' }],
      concomRows: [{ drug: '가상약 B' }],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply, providerUsed: 'test', phiMasked: true },
    });
    try {
      let container!: HTMLElement;
      await act(async () => { ({ container } = render(<App />)); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '직접 쓴 합성 기록';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor).toHaveTextContent('합성 기록을 정리한 초안'));
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(screen.queryByDisplayValue('합성 환자')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('어지러움')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상약 A')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상약 B')).not.toBeInTheDocument();
      expect(container.querySelector('[data-asec="opinion"]')).not.toHaveTextContent('자동 의견');
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
    } finally { send.mockRestore(); }
  });

  test('A4 쓰기 설정은 AI 작성에만 쓰이며 초안을 확인한 뒤 본문에 적용한다', async () => {
    const source = '가상약을 투여한 뒤 발진을 기록했다.';
    const memo = '추적 경과는 확인 중이다.';
    const draft = '가상약 투여 후 발진을 기록했으며, 추적 경과는 확인 중이다.';
    const profile = syntheticProfile({ id: 'write-independent', criteria: '합성 평가 기준 표지' });
    seedEvaluationProfileSettings([profile], profile.id);
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n' + JSON.stringify({
          detail: draft, title: '적용하지 않을 제목', opinion: '적용하지 않을 평가', adrRows: [{ term: '합성 평가 행' }],
        }) + '\n```',
        providerUsed: 'test',
        phiMasked: true,
      },
    });

    try {
      const { container } = render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      editor.textContent = source;
      fireEvent.input(editor);

      fireEvent.click(within(sheet).getByRole('button', { name: '쓰기 설정' }));
      const settings = within(sheet).getByRole('region', { name: '쓰기 설정' });
      fireEvent.change(within(settings).getByRole('combobox', { name: '글 구성' }), { target: { value: 'prose' } });
      fireEvent.change(within(settings).getByRole('combobox', { name: '분량' }), { target: { value: 'short' } });
      fireEvent.change(within(settings).getByRole('textbox', { name: '추가 지시' }), {
        target: { value: '경과 확인 여부를 명시합니다.' },
      });
      fireEvent.click(within(settings).getByRole('button', { name: '저장' }));
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.writingSettings).toEqual({
          format: 'prose', length: 'short', instructions: '경과 확인 여부를 명시합니다.',
        });
        expect(saved.reportConfig.activeEvaluationCriteria).toBe('합성 평가 기준 표지');
      });

      fireEvent.click(within(sheet).getByRole('button', { name: 'AI 작성' }));
      const authoring = within(sheet).getByRole('region', { name: 'AI 작성' });
      expect(send).not.toHaveBeenCalled();
      fireEvent.change(within(authoring).getByRole('textbox', { name: '추가 메모 (선택)' }), { target: { value: memo } });
      fireEvent.click(within(authoring).getByRole('button', { name: '초안 만들기' }));
      expect(await within(authoring).findByText(draft)).toBeVisible();
      expect(editor).toHaveTextContent(source);
      expect(send).toHaveBeenCalledTimes(1);
      const request = send.mock.calls[0][0];
      expect(request.systemPrompt).toContain('경과 확인 여부를 명시합니다.');
      expect(request.systemPrompt).toContain('문단형');
      expect(request.systemPrompt).toContain('짧게');
      expect(request.systemPrompt).not.toContain('합성 평가 기준 표지');
      expect(request.userPrompt).toContain(source);
      expect(request.userPrompt).toContain(memo);

      fireEvent.click(within(authoring).getByRole('button', { name: '본문에 적용' }));
      await waitFor(() => expect(editor).toHaveTextContent(draft));
      expect(sheet).not.toHaveTextContent('적용하지 않을 제목');
      expect(sheet).not.toHaveTextContent('적용하지 않을 평가');
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(within(sheet).queryByRole('button', { name: 'AI 작성' })).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('합성 평가 행')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(editor).toHaveTextContent(draft);
    } finally {
      send.mockRestore();
    }
  });

  test('A4 AI 작성 중 본문을 편집하면 오래된 초안을 적용하지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"detail":"합성 초안"}\n```',
        providerUsed: 'test',
        phiMasked: true,
      },
    });

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      editor.textContent = '합성 본문';
      fireEvent.input(editor);
      fireEvent.click(within(sheet).getByRole('button', { name: 'AI 작성' }));
      const authoring = within(sheet).getByRole('region', { name: 'AI 작성' });
      fireEvent.click(within(authoring).getByRole('button', { name: '초안 만들기' }));
      expect(await within(authoring).findByText('합성 초안')).toBeVisible();
      expect(send.mock.calls[0][0].userPrompt).toContain('합성 본문');

      editor.textContent = '새로 직접 수정한 본문';
      fireEvent.input(editor);

      expect(within(authoring).getByRole('button', { name: '본문에 적용' })).toBeDisabled();
      expect(within(authoring).getByText('본문이 바뀌었습니다. 초안을 다시 만들어 주세요.')).toBeVisible();
      expect(editor).toHaveTextContent('새로 직접 수정한 본문');
    } finally {
      send.mockRestore();
    }
  });

  test('A4 쓰기에서만 메모를 추가하고 드래그한 구절에 연결한다', async () => {
    const save = vi.spyOn(tauriBridge, 'saveCaseSafe').mockResolvedValue(undefined);
    const selection = window.getSelection()!;
    try {
      const { container } = render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      const sheet = document.getElementById('a4Sheet')!;
      const pane = document.getElementById('docPane')!;
      const editor = container.querySelector('[data-asec="detail"] .a4-editor')!;
      expect(within(pane).queryByRole('complementary', { name: '본문 메모' })).not.toBeInTheDocument();

      const addMemo = screen.getByRole('button', { name: '+메모' });
      expect(sheet).not.toContainElement(addMemo);
      fireEvent.click(addMemo);
      const notes = within(pane).getByRole('complementary', { name: '본문 메모' });
      expect(sheet).not.toContainElement(notes);
      fireEvent.change(within(notes).getByRole('textbox', { name: '메모 1' }), { target: { value: '일반 메모' } });

      const source = '앞 문장. 연결할 합성 구절. 뒤 문장.';
      editor.textContent = source;
      fireEvent.input(editor);
      const range = document.createRange();
      const start = source.indexOf('연결할 합성 구절');
      range.setStart(editor.firstChild!, start);
      range.setEnd(editor.firstChild!, start + '연결할 합성 구절'.length);
      Object.defineProperty(range, 'getBoundingClientRect', { value: () => ({
        left: 350, top: 260, width: 100, height: 20,
      }) });
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent.mouseUp(editor);

      expect(screen.getByRole('button', { name: '채팅에 추가' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
      fireEvent.change(within(notes).getByRole('textbox', { name: '메모 2' }), { target: { value: '구절에 연결한 메모' } });
      const mention = within(notes).getByRole('button', { name: '@연결할 합성 구절' });
      expect(mention).toBeVisible();
      fireEvent.click(within(notes).getByRole('region', { name: '메모 2' }));
      expect(mention).toHaveAttribute('aria-current', 'location');
      expect(within(notes).getByRole('textbox', { name: '메모 1' })).toHaveValue('일반 메모');
      expect(editor).toHaveTextContent(source);

      await waitFor(() => {
        const saved = save.mock.calls.map((call) => JSON.parse(call[3]));
        expect(saved.some((doc) => doc.writingNotes?.[1]?.text === '구절에 연결한 메모'
          && doc.writingNotes[1].anchor?.text === '연결할 합성 구절')).toBe(true);
      }, { timeout: 2500 });

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 첨삭' })); });
      expect(within(pane).queryByRole('complementary', { name: '본문 메모' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+메모' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '메모에 추가' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(within(pane).getByRole('textbox', { name: '메모 2' })).toHaveValue('구절에 연결한 메모');
    } finally {
      selection.removeAllRanges();
      save.mockRestore();
    }
  });

  test('A4 메모만 있는 보고서는 목록과 예시 사례를 거쳐도 보존된다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();

    fireEvent.click(screen.getByRole('button', { name: '+메모' }));
    fireEvent.change(screen.getByRole('textbox', { name: '메모 1' }), { target: { value: '메모로 시작한 합성 보고서' } });
    fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
    expect(screen.getByTestId('home-doc-count')).toHaveTextContent('1건');

    fireEvent.click(screen.getByRole('button', { name: '예시 사례 불러오기' }));
    fireEvent.click(screen.getByText('새 보고서', { exact: true }));
    expect(screen.getByRole('textbox', { name: '메모 1' })).toHaveValue('메모로 시작한 합성 보고서');
  });

  test('keeps a written draft compact and reopens a text-only draft saved before lastStep', async () => {
    const legacy = { ...createBlankCase(), id: 'blank_legacy', isBlank: false, lastStep: undefined, detail: '이전 초안' };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(legacy)]);
    try {
      const { container } = render(<App />);
      await screen.findByTestId('doc-card-blank_legacy');
      openNewBlankInEditor();
      const sheet = container.querySelector('#a4Sheet')!;
      const body = sheet.querySelector('[data-asec="detail"] .a4-editor')!;
      body.textContent = '가';
      fireEvent.compositionStart(body);
      fireEvent.input(body);
      fireEvent.compositionEnd(body);
      expect(sheet).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      expect(screen.queryByRole('button', { name: '+ 환자 정보' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+ 검토의견' })).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      });
      fireEvent.click(screen.getByRole('button', { name: '+ 검토의견' }));
      expect(sheet).not.toHaveClass('hide-opinion');
      expect(body).toHaveTextContent('가');

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      expect(screen.getByText('가')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('doc-card-blank_legacy').querySelector('.doc-card-open')!);
      expect(container.querySelector('#a4Sheet')).toHaveClass('blank-mode', 'hide-meta', 'hide-opinion');
      expect(container.querySelector('[data-asec="detail"] .a4-editor')).toHaveTextContent('이전 초안');
    } finally {
      load.mockRestore();
    }
  });

  test('renders clean formatted Markdown in ChatMarkdown without raw asterisks', () => {
    const { container } = render(
      <ChatMarkdown text={'핵심 요약입니다.\n\n**굵은 텍스트** 확인\n- 첫 번째 항목\n- 두 번째 항목'} />
    );
    expect(container.querySelector('strong')?.textContent).toBe('굵은 텍스트');
    expect(container.querySelectorAll('ul > li').length).toBe(2);
    expect(container.textContent).not.toContain('**');
  });

  test('inserts editable patient information sets and preserves values when switching sets', async () => {
    const saveCase = vi.spyOn(tauriBridge, 'saveCaseSafe').mockResolvedValue(undefined);
    try {
      render(<App />);
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));

      fireEvent.click(screen.getByRole('button', { name: '분석 패널' }));
      const workspace = document.getElementById('workspaceGrid')!;
      expect(workspace).toHaveClass('right-hidden');
      fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
      expect(workspace).not.toHaveClass('right-hidden');
      const analysisPane = document.getElementById('rightPane')!;
      const setsPanel = within(analysisPane).getByRole('region', { name: '환자 정보 세트' });
      expect(screen.queryByRole('dialog', { name: '환자 정보 세트' })).not.toBeInTheDocument();
      fireEvent.click(within(setsPanel).getByRole('button', { name: '표 넣기' }));
      expect(within(analysisPane).queryByRole('region', { name: '환자 정보 세트' })).not.toBeInTheDocument();
      const table = screen.getByRole('table', { name: '환자 정보 표' });
      expect(within(table).getByRole('textbox', { name: '진료과' })).toHaveValue('');
      fireEvent.change(within(table).getByRole('textbox', { name: '진료과' }), { target: { value: '합성 진료과' } });

      fireEvent.click(screen.getByRole('button', { name: '세트 선택' }));
      const reporting = screen.getByRole('region', { name: '환자 정보 세트' });
      fireEvent.change(within(reporting).getByRole('combobox', { name: '사용할 세트' }), { target: { value: 'reporting' } });
      fireEvent.click(within(reporting).getByRole('button', { name: '표 넣기' }));
      expect(within(table).getByRole('textbox', { name: '등록번호' })).toHaveValue('');
      expect(within(table).getByRole('textbox', { name: '증상발현일' })).toHaveValue('');
      expect(within(table).queryByRole('textbox', { name: '주진단' })).not.toBeInTheDocument();
      expect(within(table).getByRole('textbox', { name: '진료과' })).toHaveValue('합성 진료과');

      fireEvent.click(screen.getByRole('button', { name: '+ 항목 추가' }));
      fireEvent.change(screen.getByRole('textbox', { name: '새 환자 정보 항목명' }), { target: { value: '추가 메모' } });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      expect(within(table).getByRole('textbox', { name: '추가 메모' })).toHaveValue('');

      await waitFor(() => {
        const saved = JSON.parse(saveCase.mock.calls[saveCase.mock.calls.length - 1]?.[3] || '{}');
        expect(saved.dept).toBe('합성 진료과');
        expect(saved.meta.find((field: { k: string }) => field.k === '추가 메모')?.v).toBe('');
      });
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      fireEvent.click(screen.getByText('새 보고서', { exact: true }));
      expect(screen.getByRole('textbox', { name: '진료과' })).toHaveValue('합성 진료과');
    } finally {
      saveCase.mockRestore();
    }
  });

  test('saves, edits and reloads custom patient information sets without storing patient values', async () => {
    const { unmount } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
    const setsPanel = screen.getByRole('region', { name: '환자 정보 세트' });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '새 세트' }));
    const nameInput = within(setsPanel).getByRole('textbox', { name: '세트 이름' });
    const fieldsInput = within(setsPanel).getByRole('textbox', { name: '항목 이름' });
    expect(nameInput).toHaveAttribute('placeholder', '예: 외래 이상반응 보고');
    expect(fieldsInput.getAttribute('placeholder')?.split('\n')).toEqual(['예:', '성명', '진료과', '증상발현일', '보고자']);
    expect(nameInput).toHaveValue('');
    expect(fieldsInput).toHaveValue('');
    expect(within(setsPanel).getByRole('button', { name: '세트 저장' })).toBeDisabled();
    fireEvent.change(nameInput, { target: { value: '내 보고 세트' } });
    fireEvent.change(within(setsPanel).getByRole('textbox', { name: '항목 이름' }), { target: { value: '진료과\n내부 양식\n진료과' } });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 저장' }));
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 편집' }));
    fireEvent.change(within(setsPanel).getByRole('textbox', { name: '항목 이름' }), { target: { value: '내부 양식\n진료과' } });
    fireEvent.click(within(setsPanel).getByRole('button', { name: '세트 저장' }));
    const select = within(setsPanel).getByRole('combobox', { name: '사용할 세트' }) as HTMLSelectElement;
    const setId = select.value;
    expect(select.selectedOptions[0]).toHaveTextContent('내 보고 세트');
    fireEvent.click(within(setsPanel).getByRole('button', { name: '표 넣기' }));
    const table = screen.getByRole('table', { name: '환자 정보 표' });
    expect(within(table).getAllByRole('rowheader').map((item) => item.textContent)).toEqual(['내부 양식', '진료과']);
    fireEvent.change(within(table).getByRole('textbox', { name: '내부 양식' }), { target: { value: '합성 입력값' } });
    const settings = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(settings.patientInfoSets).toEqual([{ id: setId, name: '내 보고 세트', fields: ['내부 양식', '진료과'] }]);

    unmount();
    render(<App />);
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 환자 정보' }));
    const reopened = screen.getByRole('region', { name: '환자 정보 세트' });
    expect(await within(reopened).findByRole('option', { name: '내 보고 세트' })).toBeInTheDocument();
    fireEvent.change(within(reopened).getByRole('combobox', { name: '사용할 세트' }), { target: { value: setId } });
    fireEvent.click(within(reopened).getByRole('button', { name: '표 넣기' }));
    expect(screen.getByRole('textbox', { name: '내부 양식' })).toHaveValue('');
  });

  test('작업 중 중단 버튼이 요청을 취소하고 미완성 응답을 반영하지 않는다', async () => {
    const reply = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(({ signal }) =>
      new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ ok: false, offlinePreview: false, error: '중단' }), { once: true }))
    );
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const stop = screen.getByRole('button', { name: '작업 중단' });
      expect(stop).toHaveTextContent('■');
      fireEvent.click(stop);
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      expect(reply.mock.calls[0][0].signal?.aborted).toBe(true);
      expect(screen.queryByText(/AI 호출에 실패했습니다/)).not.toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('취소'),
      );
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      const recentEntries = within(recentFlow).getAllByRole('listitem');
      expect(recentEntries[recentEntries.length - 1]).toHaveTextContent(/^\d{2}:\d{2}:\d{2}/);
      expect(recentEntries[recentEntries.length - 1]).toHaveTextContent('취소');
    } finally { reply.mockRestore(); }
  });

  test('첨삭에서 띄어쓰기와 근거가 있는 임상 표현을 선택 가능한 글 위 제안으로 표시한다', async () => {
    const response = '```adr-update\n' + JSON.stringify({ edits: [
      { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' },
      { orig: '약물 보류', sugg: '가상약 A 일시 보류', type: 'clinical', desc: '본문에 기재된 약물명' },
      { orig: '본문에 없는 구절', sugg: '임의 수정', type: 'clinical' },
    ] }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 사례: 가상약 A 투여 후 약물 보류. 추적보고 확인.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '추적 보고 (적용)' })).toBeInTheDocument());
      expect(screen.getByRole('button', { name: '가상약 A 일시 보류 (적용)' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '임의 수정 (적용)' })).not.toBeInTheDocument();
      expect(editor.textContent).toBe(original);
      expect(send.mock.calls[0][0].proofread).toBe(true);
      expect(send.mock.calls[0][0].systemPrompt).toContain('원문이나 표에 없는 진단');
      const inline = screen.getByTestId('ruby-inline-editor');
      expect(screen.getByText('현재 첨삭본')).toBeInTheDocument();
      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      expect(editor.textContent).toContain('추적 보고');
      fireEvent.click(within(inline).getByRole('button', { name: '추적보고 되돌리기' }));

      // 제안 문구는 적용 버튼이고, 강조된 본문 자체를 누르면 첨삭 단계에서 직접 편집한다.
      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      fireEvent.click(within(inline).getByText('추적 보고'));
      await waitFor(() => expect(screen.queryByTestId('ruby-inline-editor')).not.toBeInTheDocument());
      expect(document.activeElement).toBe(editor);
      const manuallyEdited = '합성 수정본: 가상약 A 투여 후 약물 보류. 추적 보고 확인.';
      editor.textContent = manuallyEdited;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      // 첨삭본을 고친 뒤 쓰기로 돌아가면 첨삭 전 원문을, 다시 첨삭으로 오면 수정본을 본다.
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      await waitFor(() => expect(editor.textContent).toBe(manuallyEdited));
      expect(screen.getByText('현재 첨삭본')).toBeInTheDocument();
      expect(editor.textContent).toBe(manuallyEdited);
    } finally { send.mockRestore(); }
  });

  test('첨삭 구조화 제안을 모두 적용하면 이상반응·의심약·병용약 표를 채운다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [],
      title: '가상약 A 발진',
      patient: { name: '합성 환자', regNo: 'SYN-001', sexAge: '합성/00세', dept: '합성과', dx: '합성 기저질환' },
      adrRows: [{
        term: '전신 발진', startDate: '2026-11-25', endDate: '', outcome: '회복됨', sae: '비중대', action: '의심약 중단',
      }],
      suspectRows: [{
        drug: '가상약 A 10mg IV', dose: '10mg', freq: '1', interval: '1일', startDate: '2026-11-25', endDate: '2026-11-25', indication: '합성 적응증', action: '투여중지', rechallenge: '재투여하지 않음',
      }],
      concomRows: [{
        drug: '가상약 B 5mg PO', dose: '5mg', freq: '1', interval: '1일', startDate: '2026-11-24', endDate: '', indication: '합성 기저질환', action: '용량변경없음', note: '기저 복용약',
      }],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '2026-11-25 합성 사례: 가상약 A 10mg IV 투여 후 전신 발진. 가상약 B 5mg PO는 기저 복용 중.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));

      expect(send.mock.calls[0][0].systemPrompt).toContain('"title"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"patient"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"adrRows"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"suspectRows"');
      expect(send.mock.calls[0][0].systemPrompt).toContain('"concomRows"');
      await waitFor(() => expect(screen.getByText('보고서 제목 제안')).toBeInTheDocument());
      expect(screen.getByText('1. 환자 정보 구조화')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByText('2. 이상반응 표 (1건)')).toBeInTheDocument());
      expect(screen.getByText('5. 의심의약품 표 (1건)')).toBeInTheDocument();
      expect(screen.getByText('6. 병용의약품 표 (1건)')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
      expect(screen.getByLabelText('이상반응명 1')).toHaveValue('전신 발진');
      expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상약 A 10mg IV');
      expect(screen.getByLabelText('병용약명 1')).toHaveValue('가상약 B 5mg PO');
      expect(container.querySelector('.a4-doc-title')).toHaveTextContent('가상약 A 발진');
      expect(screen.getByRole('textbox', { name: '성명' })).toHaveValue('합성 환자');
    } finally { send.mockRestore(); }
  });
  test('명시된 의심약과 동시 투여약·처치약을 각각 제안하고 쓰기 원문을 보존한다', async () => {
    const original = '보고된 의심의약품: 가상진정제 A\n이상반응: 어지러움\n2026-10-10 검사 시 09:30 가상진정제 A 5mg IV, 가상진통제 B 50mg IV, 가상약 C 5mg IV 투여.\n09:45 어지러움 발생 후 가상처치약 D 0.3mg IV 투여, 회복 더딤. 이후 귀가함.';
    const response = '```adr-update\n' + JSON.stringify({
      edits: [{ orig: '회복 더딤', sugg: '회복이 지연됨', type: 'clinical', desc: '표현 정리' }],
      adrRows: [{ term: '어지러움', startDate: '2026-10-10', outcome: '모름' }],
      suspectRows: [{ drug: '가상진정제 A', dose: '5mg' }],
      concomRows: [{ drug: '가상진통제 B', dose: '50mg' }, { drug: '가상약 C', dose: '5mg' }, { drug: '가상처치약 D', dose: '0.3mg' }],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      expect(send.mock.calls[0][0].systemPrompt).toContain('보고된 의심의약품이 명시되면');
      expect(await screen.findByText('6. 병용의약품 표 (3건)')).toBeInTheDocument();
      expect(screen.queryByDisplayValue('가상진정제 A')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
      expect(screen.getByLabelText('이상반응명 1')).toHaveValue('어지러움');
      expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상진정제 A');
      expect(screen.getByLabelText('병용약명 1')).toHaveValue('가상진통제 B');
      expect(screen.getByLabelText('병용약명 2')).toHaveValue('가상약 C');
      expect(screen.getByLabelText('병용약명 3')).toHaveValue('가상처치약 D');
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      expect(editor.textContent).toBe(original);
      expect(document.getElementById('a4Sheet')).toHaveClass('blank-mode', 'hide-meta');
    } finally { send.mockRestore(); }
  });
  test('AI가 쓰기 단계에서 만든 초안도 첨삭 뒤 쓰기 원문으로 유지한다', async () => {
    const draft = 'AI 합성 초안입니다. 추적보고 확인.';
    const writeResponse = '```adr-update\n' + JSON.stringify({ title: 'AI 합성 초안', detail: draft }) + '\n```';
    const proofreadResponse = '```adr-update\n' + JSON.stringify({
      edits: [{ orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' }],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: writeResponse, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValueOnce({ ok: true, data: { reply: proofreadResponse, providerUsed: 'test', phiMasked: true } });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      await waitFor(() => expect(editor.textContent).toBe(draft));

      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      const inline = await screen.findByTestId('ruby-inline-editor');
      fireEvent.click(within(inline).getByRole('button', { name: '추적 보고 적용' }));
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(draft));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });
  test('리뷰 응답이 상세내용을 다시 작성해도 쓰기 원문은 바뀌지 않는다', async () => {
    const reviewResponse = '```adr-update\n' + JSON.stringify({
      detail: 'AI가 리뷰에서 바꾼 본문',
      opinion: '합성 검토의견',
      patient: { name: '합성 환자' },
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: reviewResponse, providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 리뷰 원문: 가상약 A 투여 후 발진이 발생했다.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const toolbar = screen.getByRole('toolbar', { name: '문서 서식' }).parentElement!;
      await waitFor(() => expect(within(toolbar).getByRole('button', { name: '다시 리뷰' })).toBeEnabled());
      expect(editor.textContent).toBe(original);

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(screen.getByText('쓰기 원문')).toBeInTheDocument();
      expect(document.getElementById('a4Sheet')).toHaveClass('hide-meta', 'hide-opinion');
    } finally { send.mockRestore(); }
  });
  test('새 보고서와 다른 보고서의 이전 대화는 AI 요청에 섞이지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const submit = async (message: string, expectedCalls: number) => {
        const composer = container.querySelector('#chatInput')!;
        composer.textContent = message;
        fireEvent.click(screen.getByRole('button', { name: '보내기' }));
        await waitFor(() => expect(send).toHaveBeenCalledTimes(expectedCalls));
        await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      };
      await submit('첫 문서 비밀표식 ALPHA', 1);
      await submit('같은 문서 후속 질문', 2);
      expect(send.mock.calls[1][0].systemPrompt).toContain('첫 문서 비밀표식 ALPHA');

      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      expect(screen.queryByText('첫 문서 비밀표식 ALPHA')).not.toBeInTheDocument();
      await submit('두 번째 문서 질문', 3);
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(send.mock.calls[2][0].userPrompt).not.toContain('첫 문서 비밀표식 ALPHA');

      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByText('첫 문서 비밀표식 ALPHA'));
      expect(screen.getByText('첫 문서 비밀표식 ALPHA')).toBeInTheDocument();
      await submit('다른 문서에서 보낸 질문', 4);
      expect(send.mock.calls[3][0].systemPrompt).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(send.mock.calls[3][0].userPrompt).not.toContain('첫 문서 비밀표식 ALPHA');
      expect(screen.queryByText('첫 문서 비밀표식 ALPHA')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      expect(within(screen.getByTestId('chat-history-popover')).getByText('첫 문서 비밀표식 ALPHA')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });

  test('기존에 저장된 문서로 이동해도 이전 문서의 대화가 전송되지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      loadSamplesAndOpenFirstFromHome();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '첫 사례 대화 ALPHA';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      fireEvent.click(screen.getByTestId('doc-card-c2').querySelector('.doc-card-open') as HTMLButtonElement);
      expect(screen.queryByText('첫 사례 대화 ALPHA')).not.toBeInTheDocument();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '둘째 사례의 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('첫 사례 대화 ALPHA');
    } finally { send.mockRestore(); }
  });

  test('문서 연결 정보가 없는 기존 대화는 보존하되 새로운 요청에 포함하지 않는다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      chatThreads: [{ id: 'legacy-thread', title: '기존 대화', updatedAt: '2026-01-01', messages: [
        { id: 'legacy-message', sender: 'user', text: '오래된 비밀표식 LEGACY', meta: '' },
      ] }],
    }));
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true, data: { reply: '합성 응답', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      const history = await screen.findByTestId('chat-history-popover');
      await waitFor(() => expect(within(history).getByText('기존 대화')).toBeInTheDocument());
      fireEvent.click(within(history).getByText('기존 대화'));
      expect(screen.getByText('오래된 비밀표식 LEGACY')).toBeInTheDocument();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '새 문서 합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).not.toContain('오래된 비밀표식 LEGACY');
      expect(screen.queryByText('오래된 비밀표식 LEGACY')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      expect(within(screen.getByTestId('chat-history-popover')).getByText('기존 대화')).toBeInTheDocument();
    } finally { send.mockRestore(); }
  });

  test('오래 걸리는 AI 요청의 경과 시간과 중단 안내를 표시한다', async () => {
    let finish!: (value: tauriBridge.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      vi.useFakeTimers();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '합성 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('0분 0초');
      act(() => { vi.advanceTimersByTime(31_000); });
      expect(getMascotStatus()).toHaveTextContent('0분 31초');
      expect(getMascotStatus()).toHaveTextContent('필요하면 작업을 중단할 수 있습니다');
      await act(async () => { finish({ ok: true, data: { reply: '완료', providerUsed: 'test', phiMasked: false } }); });
      expect(getMascotStatus()).toBeEmptyDOMElement();
    } finally { vi.useRealTimers(); send.mockRestore(); }
  });

  test('A4 상단 배너에 auto에서 실제 적용되는 추론 강도와 Antigravity 티어 모델을 표시한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: {
        provider: 'antigravityCli',
        model: 'gemini-4-hydrogen-high',
        visibleModels: { antigravityCli: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'] },
        reasoningEffort: 'auto',
        maskPhiForCloud: true,
        confirmPhiBeforeSend: false,
      },
    }));
    let finish!: (value: tauriBridge.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '안녕하세요';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const status = await waitFor(() => {
        const element = container.querySelector('.a4-work-status');
        expect(element).toBeInTheDocument();
        return element as HTMLElement;
      });
      // auto는 쓰기 단계에서 low로 적용되고, -high 접미사는 실제 호출 모델에 맞춰 -low가 된다.
      expect(status).toHaveTextContent('gemini-4-hydrogen-low');
      expect(status).toHaveTextContent('추론 low');
      expect(status).not.toHaveTextContent('gemini-4-hydrogen-high');
      expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument();
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');

      await act(async () => {
        finish({ ok: true, data: { reply: '완료', providerUsed: 'AntigravityCli', phiMasked: true } });
      });
    } finally {
      send.mockRestore();
    }
  });

  test('가벼운 채팅(hi)에서는 A4 아우라가 켜지지 않고, 첨삭 실행 시에만 A4 아우라가 활성화된다', async () => {
    const resolvers: Array<(value: tauriBridge.LlmChatSafeResult) => void> = [];
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { resolvers.push(resolve); }),
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const documentBody = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      documentBody.textContent = '합성 본문입니다.';
      fireEvent.input(documentBody);
      fireEvent.blur(documentBody);

      (container.querySelector('#chatInput') as HTMLDivElement).textContent = 'hi';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      await waitFor(() => expect(container.querySelector('.a4-work-status')).toBeInTheDocument());
      expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument();
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');

      await act(async () => {
        resolvers[0]({ ok: true, data: { reply: '안녕하세요.', providerUsed: 'test', phiMasked: true } });
      });
      await waitFor(() => expect(container.querySelector('.a4-work-status')).not.toBeInTheDocument());

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const editAura = await waitFor(() => {
        const element = container.querySelector('[data-testid="a4-ai-aura"]');
        expect(element).toBeInTheDocument();
        return element as HTMLElement;
      });
      expect(editAura).toHaveAttribute('data-aura-activity', 'edit');
      expect(container.querySelector('.a4-sheet')).toHaveClass('is-ai-aura-active');

      await act(async () => {
        resolvers[1]({ ok: true, data: { reply: '첨삭 완료\n```adr-update\n{}\n```', providerUsed: 'test', phiMasked: true } });
      });
      await waitFor(() => expect(container.querySelector('[data-testid="a4-ai-aura"]')).not.toBeInTheDocument());
      expect(container.querySelector('.a4-sheet')).not.toHaveClass('is-ai-aura-active');
    } finally {
      send.mockRestore();
    }
  });

  test('deleting a conversation prevents a pending response from recreating it', async () => {
    let finish!: (reply: tauriBridge.LlmChatSafeResult) => void;
    const reply = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      (container.querySelector('#chatInput') as HTMLDivElement).textContent = '합성 삭제 대화';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByRole('button', { name: '합성 삭제 대화 삭제' }));
      await act(async () => {
        finish({ ok: true, data: { reply: '늦은 합성 응답', providerUsed: 'test', phiMasked: false } });
      });
      expect(screen.queryByText('늦은 합성 응답')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('chat-history-popover')).queryByText('합성 삭제 대화')).not.toBeInTheDocument();
    } finally {
      reply.mockRestore();
    }
  });

  test('shows chatbot activity only in the conversation whose request is pending', async () => {
    const finishReplies: Array<(reply: tauriBridge.LlmChatSafeResult) => void> = [];
    const reply = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((finish) => { finishReplies.push(finish); })
    );

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();

      const header = container.querySelector('.util-left')!;
      expect(header.firstElementChild).toHaveTextContent('ADR Note');
      expect(header.firstElementChild?.querySelector('img')).toHaveAttribute('src', '/mascot/icon.svg');
      const chatPane = screen.getByRole('complementary', { name: 'AI 도우미' });
      expect(chatPane.querySelector('.chat-head-title, .chat-head img')).not.toBeInTheDocument();
      const mascot = chatPane.querySelector('.chat-mascot-dock img')!;
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      expect(mascot.parentElement?.nextElementSibling).toHaveClass('chat-composer-wrap');
      expect(screen.queryByRole('heading', { name: '무엇을 도와드릴까요?' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'EMR 정리해 초안 작성' })).not.toBeInTheDocument();

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '안녕하세요';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('답변 준비 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/thinking.svg');

      fireEvent.click(screen.getByRole('button', { name: '새 대화' }));
      expect(getMascotStatus()).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      composer.textContent = 'EMR 정리해 초안 작성';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(getMascotStatus()).toHaveTextContent('보고서 작업 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/writing.svg');

      await act(async () => {
        finishReplies[0]({ ok: true, data: { reply: '테스트 응답', providerUsed: 'test', phiMasked: false } });
      });
      expect(screen.queryByText('테스트 응답')).not.toBeInTheDocument();
      expect(getMascotStatus()).toHaveTextContent('보고서 작업 중…');

      await act(async () => {
        finishReplies[1]({ ok: false, offlinePreview: false, error: '테스트 연결 오류' });
      });
      expect(screen.getByText(/AI 호출에 실패했습니다/)).toBeInTheDocument();
      expect(getMascotStatus()).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('실패'),
      );
      const failedEntries = within(screen.getByRole('region', { name: '최근 리뷰 흐름' }))
        .getAllByRole('listitem');
      const failedEntry = failedEntries[failedEntries.length - 1];
      expect(failedEntry).toHaveTextContent(/^\d{2}:\d{2}:\d{2}/);
      expect(failedEntry).toHaveTextContent('실패');

      fireEvent.click(screen.getByRole('button', { name: '이전 대화' }));
      fireEvent.click(within(screen.getByTestId('chat-history-popover')).getByText('안녕하세요'));
      expect(screen.getByText('테스트 응답')).toBeInTheDocument();
      expect(getMascotStatus()).toBeEmptyDOMElement();
      expect(screen.queryByRole('region', { name: '최근 리뷰 흐름' })).not.toBeInTheDocument();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
    } finally {
      reply.mockRestore();
    }
  });

  test('animates the chatbot for document reviews and proofreading begun outside the chat', async () => {
    const finishReplies: Array<(reply: tauriBridge.LlmChatSafeResult) => void> = [];
    const request = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishReplies.push(resolve); })
    );

    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const documentBody = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      documentBody.textContent = '합성 본문입니다.';
      fireEvent.input(documentBody);
      fireEvent.blur(documentBody);

      const mascot = container.querySelector('.chat-mascot-dock img')!;
      const status = within(screen.getByRole('complementary', { name: 'AI 도우미' })).getByRole('status');
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      expect(status).toHaveTextContent('보고서를 준비하고 AI에 검토 요청 중');
      expect(mascot).toHaveAttribute('src', '/mascot/thinking.svg');

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      expect(status).toHaveTextContent('첨삭 중…');
      expect(mascot).toHaveAttribute('src', '/mascot/writing.svg');

      await act(async () => { finishReplies[0]({ ok: false, offlinePreview: false, error: '합성 연결 오류' }); });
      expect(status).toHaveTextContent('첨삭 중…');
      await act(async () => { finishReplies[1]({ ok: false, offlinePreview: true }); });
      expect(status).toBeEmptyDOMElement();
      expect(mascot).toHaveAttribute('src', '/mascot/idle.svg');
    } finally {
      request.mockRestore();
    }
  });

  test('renders the latest six timestamped review stages and keeps the finished flow visible', async () => {
    const finishReplies: Array<(reply: tauriBridge.LlmChatSafeResult) => void> = [];
    const request = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(({ onProgress }) => {
      onProgress?.('연결된 AI와 모델 확인 중');
      onProgress?.('AI 응답 대기 중 · 합성 모델');
      onProgress?.('AI 검토 항목 확인 중 1');
      onProgress?.('AI 검토 항목 확인 중 2');
      onProgress?.('AI 검토 항목 확인 중 3');
      return new Promise((resolve) => { finishReplies.push(resolve); });
    });
    let finishLookup: (items: []) => void = () => {};
    let reportLookup: ((message: string) => void) | undefined;
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementation((_, __, ___, ____, onProgress) => {
      reportLookup = onProgress;
      return new Promise((resolve) => { finishLookup = resolve; });
    });
    let finishEvaluation: (result: null) => void = () => {};
    const evaluation = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockImplementationOnce(() =>
      new Promise((resolve) => { finishEvaluation = resolve; }),
    ).mockResolvedValue(null);

    try {
      render(<App />);
      loadSamplesAndOpenFirstFromHome();
      const status = within(screen.getByRole('complementary', { name: 'AI 도우미' })).getByRole('status');
      const flowEntries = () => within(status).getAllByRole('listitem');
      const aiResult = (reply: string): tauriBridge.LlmChatSafeResult => ({
        ok: true, data: { reply, providerUsed: 'test', phiMasked: false },
      });

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      expect(status.lastElementChild).toHaveTextContent('문헌 조회 (1/1) · 다잘렉스주 100mg/5mL · 주입관련반응');
      expect(lookup).toHaveBeenCalledOnce();
      expect(request).not.toHaveBeenCalled();

      act(() => { reportLookup?.('약학정보원 조회 · 다잘렉스주 100mg/5mL · https://www.health.kr/drug/2017110300001'); });
      expect(status.lastElementChild).toHaveTextContent('약학정보원 조회 · 다잘렉스주 100mg/5mL · https://www.health.kr/drug/2017110300001');
      expect(flowEntries().length).toBeLessThanOrEqual(6);

      await act(async () => { finishLookup([]); });
      expect(status).toHaveTextContent('AI 응답 대기 중 · 합성 모델');
      expect(flowEntries()).toHaveLength(6);
      expect(flowEntries()[0]).toHaveTextContent(/^\d{2}:\d{2}:\d{2}/);
      expect(flowEntries()[0]).toHaveTextContent('AI 요청');
      await act(async () => { finishReplies[0](aiResult('형식이 빠진 합성 답변')); });
      expect(status).toHaveTextContent('보고서 응답 형식을 다시 요청하는 중');
      expect(flowEntries().length).toBeLessThanOrEqual(6);

      await act(async () => { finishReplies[1](aiResult('```adr-update\n{"opinion":"합성 검토의견"}\n```')); });
      expect(status).toHaveTextContent('AI 검토의견 수신 · 합성 검토의견');
      expect(status.lastElementChild).toHaveTextContent(/규칙 평가 · 시간관계 .*중단 후 호전 .*대체 원인/);
      const ruleEvaluationEntry = flowEntries().find((entry) =>
        entry.textContent?.includes('규칙 평가 · 시간관계'),
      );
      expect(ruleEvaluationEntry).toHaveTextContent('로컬 규칙');
      await act(async () => { finishEvaluation(null); });
      expect(status).toBeEmptyDOMElement();
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      expect(within(recentFlow).getAllByRole('listitem')).toHaveLength(6);
      expect(recentFlow).toHaveTextContent(/로컬 규칙/);
      expect(recentFlow).toHaveTextContent(/완료/);
      expect(screen.getByText(/문헌 조회 (?:<)?[\d.]+초 · AI (?:<)?[\d.]+초 · 규칙 판정 (?:<)?[\d.]+초/)).toBeInTheDocument();
    } finally {
      request.mockRestore();
      lookup.mockRestore();
      evaluation.mockRestore();
    }
  });

  test('explains provider rate limits when an AI review receives HTTP 429', async () => {
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: false,
      error: 'Ollama 오류 (429 Too Many Requests)',
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector<HTMLDivElement>('[data-asec="detail"] .a4-editor')!;
      editor.textContent = '합성 사례입니다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      expect(await screen.findByText(/제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('실패'),
      );
      const failedFlowEntry = within(screen.getByRole('region', { name: '최근 리뷰 흐름' }))
        .getAllByRole('listitem')
        .find((entry) => entry.textContent?.includes('실패'));
      expect(failedFlowEntry).toHaveTextContent(/^\d{2}:\d{2}:\d{2}/);

      chat.mockResolvedValue({
        ok: true,
        data: { reply: '새 질문 답변', providerUsed: 'test', phiMasked: false },
      });
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '새 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('새 질문 답변')).toBeInTheDocument();
      await waitFor(() => expect(getMascotStatus()).toBeEmptyDOMElement());
      expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).not.toHaveTextContent('실패');
    } finally {
      chat.mockRestore();
    }
  });

  test('renders 7-section KAERS A4 workspace with 한글(숫자) MedDRA and official KAERS dropdowns', async () => {
    await act(async () => { render(<App />); });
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

  test('toggles right analysis panel cleanly', async () => {
    const { container } = render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    const ws = container.querySelector('#workspaceGrid')!;
    expect(ws.className).not.toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).toContain('right-hidden');

    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(ws.className).not.toContain('right-hidden');
  });

  test('applies custom natural-language rules live in report config modal', async () => {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(opinionEditor.textContent).toContain('WHO-UMC');

    openReportSettingsFromHeader();
    fireEvent.click(screen.getByRole('button', { name: /\+ WHO-UMC로 평가하되/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 검토의견은 존댓말로 작성해라/ }));

    expect(opinionEditor.textContent).not.toContain('WHO-UMC');
    expect(opinionEditor.textContent).toContain('타당합니다.');
    expect(screen.getByText('규칙 2')).toBeInTheDocument();
  });

  test('규칙 버튼에서 기존 작성 규칙을 수정하고 취소하거나 저장한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    openReportSettingsFromHeader();
    const modal = document.getElementById('modalReportConfig') as HTMLElement;
    const input = within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/);
    fireEvent.change(input, { target: { value: '합성 기존 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '+ 규칙 추가' }));
    fireEvent.click(within(modal).getByRole('button', { name: '합성 기존 규칙 수정' }));
    const editInput = within(modal).getByRole('textbox', { name: '작성 규칙 수정' });
    expect(editInput).toHaveFocus();
    fireEvent.change(editInput, { target: { value: '취소할 내용' } });
    fireEvent.click(within(modal).getByRole('button', { name: '규칙 수정 취소' }));
    expect(within(modal).getByText('합성 기존 규칙')).toBeInTheDocument();
    const originalEditButton = within(modal).getByRole('button', { name: '합성 기존 규칙 수정' });
    expect(originalEditButton).toHaveFocus();
    fireEvent.click(originalEditButton);
    fireEvent.change(within(modal).getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: '합성 수정 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '규칙 수정 저장' }));
    expect(within(modal).getByText('합성 수정 규칙')).toBeInTheDocument();
    expect(within(modal).getByRole('button', { name: '합성 수정 규칙 수정' })).toHaveFocus();
    await waitFor(() => {
      const rules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').reportConfig.customRules;
      expect(rules).toHaveLength(1);
      expect(rules[0]).toMatchObject({ text: '합성 수정 규칙', enabled: true });
    });
  });

  test('규칙 모달을 닫으면 수정 상태를 초기화한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    openReportSettingsFromHeader();
    let modal = document.getElementById('modalReportConfig') as HTMLElement;
    const input = within(modal).getByPlaceholderText(/검토의견에 WHO-UMC/);
    fireEvent.change(input, { target: { value: '닫기 전 합성 규칙' } });
    fireEvent.click(within(modal).getByRole('button', { name: '+ 규칙 추가' }));
    fireEvent.click(within(modal).getByRole('button', { name: '닫기 전 합성 규칙 수정' }));
    fireEvent.change(within(modal).getByRole('textbox', { name: '작성 규칙 수정' }), { target: { value: '저장하지 않은 수정' } });
    fireEvent.click(within(modal).getByRole('button', { name: '설정 닫기' }));

    openReportSettingsFromHeader();
    modal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(modal).queryByRole('textbox', { name: '작성 규칙 수정' })).not.toBeInTheDocument();
    expect(within(modal).getByText('닫기 전 합성 규칙')).toBeInTheDocument();
  });

  test('작성 규칙 조회는 저장 없이 활성 규칙을 답하고 AI를 호출하지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe');
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '앞으로 모든 보고서에서 검토의견은 존댓말로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await screen.findByText(/작성 규칙에 추가했습니다\. 저장된 규칙은 총 1건/);
      const countBeforeQuery = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules.length;

      composer.textContent = '현재 작성 규칙이 뭐야?';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/현재 활성 작성 규칙은 1건이에요\./)).toBeInTheDocument();
      expect(screen.getAllByText(/검토의견은 존댓말로 작성해줘\./).length).toBeGreaterThan(0);
      const countAfterQuery = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules.length;
      expect(countAfterQuery).toBe(countBeforeQuery);
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

  test('이번 문서만 규칙은 공통 규칙을 바꾸지 않고 현재 보고서에만 적용되며 요청 시 공통 규칙으로 승격한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '초안을 정리했어요.\n```adr-update\n{"detail":"합성 초안 본문입니다."}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이번 문서만 존댓말로 써줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(
        await screen.findByText(/이 보고서에 한해 다음 작성부터 적용할게요\. 공통 작성 규칙은 그대로 두었어요\./)
      ).toBeInTheDocument();
      const globalBefore =
        JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').reportConfig?.customRules ?? [];
      expect(globalBefore).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();

      composer.textContent = '현재 작성 규칙이 뭐야?';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/공통 활성 작성 규칙은 없고/)).toBeInTheDocument();
      expect(screen.getAllByText(/존댓말로 써줘\./).length).toBeGreaterThan(0);
      expect(send).not.toHaveBeenCalled();

      composer.textContent = '합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[이번 보고서 임시 규칙]');
      expect(send.mock.calls[0][0].systemPrompt).toContain('- 존댓말로 써줘.');

      // 새 보고서(문서 B)에는 문서 A의 임시 규칙이 섞이지 않는다.
      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      composer.textContent = '다른 합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('[이번 보고서 임시 규칙]');
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('존댓말로 써줘.');

      // 문서 B에 임시 규칙을 두고 공통 규칙으로 승격하면 정확히 1건 저장되고 중복되지 않는다.
      composer.textContent = '이번 보고서만 짧게 써줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/이 보고서에 한해 다음 작성부터 적용할게요\./)).toBeInTheDocument();

      composer.textContent = '앞으로 모든 보고서에도 그렇게 해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/작성 규칙에 추가했습니다\. 저장된 규칙은 총 1건/)).toBeInTheDocument();
      await waitFor(() => {
        const globalRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
          .reportConfig.customRules;
        expect(globalRules).toHaveLength(1);
        expect(globalRules[0]).toMatchObject({ text: '짧게 써줘.', enabled: true });
      });

      composer.textContent = '앞으로 모든 보고서에 이 규칙을 추가해.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => {
        const globalRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
          .reportConfig.customRules;
        expect(globalRules).toHaveLength(1);
      });

      // 승격된 공통 규칙은 새 보고서(문서 C) 프롬프트에도 포함된다.
      fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
      composer.textContent = '세 번째 합성 경과를 보고서 초안으로 작성해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].systemPrompt).toContain('[사용자 작성 규칙]');
      expect(send.mock.calls[2][0].systemPrompt).toContain('- 짧게 써줘.');
    } finally {
      send.mockRestore();
    }
  });

  test('빈칸 조회는 현재 표를 읽어 답하고 문서와 규칙을 바꾸지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe');
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-library')).toBeInTheDocument());
      loadSamplesAndOpenFirstFromHome();
      const adrStart = screen.getByLabelText('이상반응 발현일 1') as HTMLInputElement;
      const suspectEnd = screen.getByLabelText('의심약 종료일 1') as HTMLInputElement;
      const before = [adrStart.value, suspectEnd.value];
      const rulesBefore = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig?.customRules?.length ?? 0;

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '이 보고서에서 빈칸만 알려줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/현재 표에서 확인된 빈칸은 1개예요\./)).toBeInTheDocument();
      expect(screen.getByText(/병용약 3 \(.*\): 투여 종료일/)).toBeInTheDocument();
      const jumpBtn = screen.getByRole('button', { name: '병용약 3 · 투여 종료일 칸으로 이동' });
      fireEvent.click(jumpBtn);
      expect(screen.getByLabelText('병용약 종료일 3')).toHaveFocus();
      expect([adrStart.value, suspectEnd.value]).toEqual(before);
      const rulesAfter = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig?.customRules?.length ?? 0;
      expect(rulesAfter).toBe(rulesBefore);
      expect(send).not.toHaveBeenCalled();

      // 본문과 표 날짜 불일치 점검: 모델 호출·문서 수정 없이 두 날짜를 짚고 해당 칸으로 이동한다.
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      const detailEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '11월 3일 오전 투약 후 이상반응이 발생하였다.';
      fireEvent.input(detailEditor);
      const adrStartWrite = screen.getByLabelText('이상반응 발현일 1') as HTMLInputElement;
      fireEvent.change(adrStartWrite, { target: { value: '2026-11-04' } });
      composer.textContent = '날짜가 맞는지도 봐줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/확인이 필요한 날짜 차이/)).toBeInTheDocument();
      expect(screen.getByText(/표에는 2026-11-04, 본문에는 11월 3일/)).toBeInTheDocument();
      expect(screen.getByText(/어느 날짜가 맞는지는 원기록으로 확인해 주세요\./)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이상반응 1 · 발현일 칸으로 이동' }));
      expect(adrStartWrite).toHaveFocus();
      expect(adrStartWrite.value).toBe('2026-11-04');
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

  test('대화형 후속 조작은 두 번째 글 위 제안만 적용하고 같은 항목을 되돌린다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [
        { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' },
        { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기' },
      ],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const original = '합성 기록: 추적보고 및 확인후.';
      editor.textContent = original;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await screen.findByRole('button', { name: '확인 후 적용' });

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      expect(editor.textContent).toContain('추적보고');
      expect(editor.textContent).not.toContain('추적 보고');
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toBe(original));
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      const manuallyEdited = `${editor.textContent}\n사용자 직접 수정`;
      editor.textContent = manuallyEdited;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText(/적용 뒤 해당 항목이 바뀌어 자동으로 되돌리지 않았어요/)).toBeInTheDocument();
      expect(editor.textContent).toBe(manuallyEdited);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  test('대화형 후속 조작은 두 번째 표 제안만 적용하고 해당 표만 되돌린다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [],
      adrRows: [{ term: '합성 발진', startDate: '2026-11-30', outcome: '회복중', sae: '비중대', action: '모니터링' }],
      suspectRows: [{ drug: '가상약 A', dose: '10mg', freq: '1', interval: '1일', startDate: '2026-11-30', indication: '합성 적응증', action: '투여중지', rechallenge: '모름' }],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성 사례: 가상약 A 투여 후 발진.';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await screen.findByText('5. 의심의약품 표 (1건)');

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.getByLabelText('의심약명 1')).toHaveValue('가상약 A'));
      expect(screen.queryByDisplayValue('합성 발진')).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);

      composer.textContent = '아까 건 다시 되돌려.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(screen.queryByLabelText('의심약명 1')).not.toBeInTheDocument());
      expect(screen.queryByDisplayValue('가상약 A')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('합성 발진')).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  test('does not auto-enable CLIs on fresh start, lets user opt-in & filter visible LLM models, and closes picker cleanly', async () => {
    await act(async () => { render(<App />); });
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
    await act(async () => { fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: '모델 관리…' })); });
    expect(screen.getByTestId('detailed-settings-modal')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ollama 로컬 연결 토글' })); });
    await waitFor(() => {
      const visibilityCard = screen.getByTestId('model-visibility-card');
      expect(within(visibilityCard).getByText('qwen3.5:4b')).toBeInTheDocument();
      expect(within(visibilityCard).getByText('gemma4:12b')).toBeInTheDocument();
    });

    // 3. Uncheck gemma4:12b so ONLY qwen3.5:4b appears in ChatPane
    const visibilityCard = screen.getByTestId('model-visibility-card');
    await act(async () => { fireEvent.click(within(visibilityCard).getByLabelText('gemma4:12b')); });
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
    await act(async () => { fireEvent.click(within(screen.getByTestId('llm-model-popover')).getByRole('button', { name: 'qwen3.5:4b' })); });
    expect(screen.queryByTestId('llm-model-popover')).not.toBeInTheDocument();
    expect(trigger.textContent).toContain('Ollama · qwen3.5:4b');
  });

  test('isolates undo stack per case and guards Korean IME Enter in chat composer', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '수정된 검토의견 1';
    fireEvent.blur(opinionEditor);

    fireEvent.click(screen.getByRole('button', { name: /새 보고서/ }));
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

  test('does not assign Probable score to blank case on policy change and preserves manual opinion on config toggle', async () => {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();

    const opinionEditor = screen.getByTestId('opinion-editor');
    opinionEditor.textContent = '사용자가 직접 수정한 검토의견';
    fireEvent.blur(opinionEditor);

    openReportSettingsFromHeader();
    const reportModal = document.getElementById('modalReportConfig')!;
    fireEvent.click(within(reportModal).getByLabelText('6. 병용의약품 (KAERS 표)'));
    expect(opinionEditor.textContent).toBe('사용자가 직접 수정한 검토의견');
    fireEvent.click(within(reportModal).getByRole('button', { name: '설정 닫기' }));

    fireEvent.click(screen.getByRole('button', { name: /새 보고서/ }));
    fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' })); });
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getAllByText('미평가').length).toBeGreaterThanOrEqual(4);
  });

  test('기존 academic 설정은 열 때 표준 보고와 병용약·기저질환 감별 표시로 변환한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      policy: 'academic',
      reportConfig: { opinionParts: { concomDiff: false } },
    }));

    render(<App />);
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.policy).toBe('clinical');
      expect(saved.reportConfig.opinionParts.concomDiff).toBe(true);
      expect(JSON.stringify(saved)).not.toContain('academic');
    });

    openNewBlankInEditor();
    expect(getTopPolicySelect()).toHaveValue('clinical');
    openReportSettingsFromHeader();
    const reportModal = document.getElementById('modalReportConfig') as HTMLElement;
    expect(within(reportModal).getByRole('checkbox', { name: '검토의견 표현 병용약·기저질환 감별' })).toBeChecked();
  });

  test('최상위 policy가 strict이어도 저장 프로필만 academic에서 정규화해 다시 저장한다', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      policy: 'strict',
      reportConfig: {
        sections: { patient: true, opinion: true },
        customRules: [{ id: 'rule_keep', text: '보존할 합성 규칙', enabled: true }],
        evaluationProfiles: [{
          id: 'legacy_profile',
          name: '저장된 legacy 방식',
          policy: 'academic',
          evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
          opinionParts: { concomDiff: false, literature: true },
          ending: 'polite',
        }],
      },
    }));

    render(<App />);
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(JSON.stringify(saved)).not.toContain('academic');
      expect(saved.policy).toBe('strict');
      expect(saved.reportConfig.sections).toMatchObject({ patient: true, opinion: true });
      expect(saved.reportConfig.customRules).toEqual([
        { id: 'rule_keep', text: '보존할 합성 규칙', enabled: true },
      ]);
      expect(saved.reportConfig.evaluationProfiles[0]).toMatchObject({
        id: 'legacy_profile',
        name: '저장된 legacy 방식',
        policy: 'clinical',
        evalTools: { who: true, kor: false, naranjo: true, ctcae: false },
        opinionParts: { concomDiff: true, literature: true },
        ending: 'polite',
      });
    });
  });

  test('strict 로컬 폴백도 backend와 같은 EMR 주의 경고 안내를 표시한다', async () => {
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => {
        expect(within(rightPane).getByText('주의 경고 라벨 등록 검토 (보수적 규제 기준)')).toBeInTheDocument();
      });
    } finally {
      evaluate.mockRestore();
    }
  });

  test.each([
    'API 키 보관 안내: 기존 키가 평문 파일에 남아 있습니다.',
    'API 키 보관 오류: 키체인 접근이 거부됐습니다.',
  ])('키 보관 상태를 자세한 설정에서 표시한다: %s', async (detail) => {
    const probe = vi.spyOn(tauriBridge, 'detectProvidersSafe').mockResolvedValue([{
      id: 'openAiApi', label: 'OpenAI', category: 'api_key', available: false, detail, models: [],
    }]);
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
      expect(await within(screen.getByTestId('detailed-settings-modal')).findByRole('alert')).toHaveTextContent(detail);
    } finally { probe.mockRestore(); }
  });

  test('이미 ChatGPT에 로그인했어도 앱 연결을 다시 켤 수 있다', async () => {
    const probe = vi.spyOn(tauriBridge, 'detectProvidersSafe').mockImplementation(async (config) => [{
      id: 'codexCli', label: 'ChatGPT / Codex 구독 CLI', category: 'subscription_cli', installed: true,
      authenticated: true, available: (config.enabledProviders || []).includes('codexCli'), detail: 'ChatGPT 로그인됨', models: ['gpt-6.2-sol'],
    }]);
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      const wizard = screen.getByTestId('onboarding-wizard');
      const connect = await within(wizard).findByRole('button', { name: '앱에 연결' });
      expect(within(wizard).queryByRole('button', { name: 'ChatGPT 로그인' })).not.toBeInTheDocument();
      fireEvent.click(connect);
      await waitFor(() => expect(within(wizard).queryByRole('button', { name: '앱에 연결' })).not.toBeInTheDocument());
      expect(probe.mock.calls.some(([config]) => config.enabledProviders?.includes('codexCli'))).toBe(true);
    } finally { probe.mockRestore(); }
  });

  test('opens the settings cards when an AI provider is already connected', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: { provider: 'codexCli', enabledProviders: ['codexCli'] },
    }));
    await act(async () => { render(<App />); });

    // Wait for the saved provider to be detected through the normal settings flow.
    openNewBlankInEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: '모델 선택 열기' })).toHaveTextContent(/Codex/));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '설정' })); });
    const wizard = screen.getByTestId('onboarding-wizard');
    expect(within(wizard).getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();
    expect(within(wizard).getByText('ChatGPT 로그인됨 ✓')).toBeInTheDocument();
    expect(within(wizard).queryByRole('button', { name: 'ChatGPT 로그인' })).not.toBeInTheDocument();
    expect(within(wizard).getByRole('link', { name: /Codex 설치 안내/ })).toHaveAttribute('href', 'https://developers.openai.com/codex/cli');
    expect(await within(wizard).findByText(/바로 연결 가능 감지됨/)).toBeInTheDocument();
    fireEvent.click(within(wizard).getByRole('button', { name: '평가 방식' }));
    expect(within(wizard).getByRole('heading', { name: '평가 방식' })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /표준 보고/ })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /엄격 규제/ })).toBeInTheDocument();

    await act(async () => { fireEvent.click(within(wizard).getByRole('button', { name: '자세한 설정' })); });
    const detailed = screen.getByTestId('detailed-settings-modal');
    await act(async () => { fireEvent.click(within(detailed).getByRole('button', { name: '간편 설정 (카드형)' })); });
    expect(screen.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '초기 세팅 닫기' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '문서 목록' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '설정' })); });
    expect(screen.getByRole('heading', { name: '어떤 방식으로 AI를 연결할까요?' })).toBeInTheDocument();
  });

  test('로그인 도중 자세한 설정으로 전환해도 개인정보 보호 설정을 보존한다', async () => {
    let finishLogin!: () => void;
    const login = vi.spyOn(tauriBridge, 'loginCodexSafe').mockImplementation(() => new Promise<void>((resolve) => { finishLogin = resolve; }));
    const detect = vi.spyOn(tauriBridge, 'detectProvidersSafe').mockResolvedValue([
      { id: 'codexCli', label: 'ChatGPT / Codex', category: 'subscription_cli', installed: true, available: false, detail: '로그인 필요', models: [] },
    ]);
    try {
      window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true, llmConfig: { provider: 'auto', maskPhiForCloud: false, enabledProviders: [] } }));
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: '설정' }));
      const wizard = screen.getByTestId('onboarding-wizard');
      const loginButton = within(wizard).getByRole('button', { name: 'ChatGPT 로그인' });
      await waitFor(() => expect(loginButton).toBeEnabled());
      fireEvent.click(loginButton);
      fireEvent.click(within(wizard).getByRole('button', { name: '자세한 설정' }));
      const masking = screen.getByRole('checkbox', { name: '클라우드 전송 시 성명·등록번호 자동 마스킹' });
      fireEvent.click(masking);
      await act(async () => { finishLogin(); });
      expect(masking).toBeChecked();
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').llmConfig).toMatchObject({ provider: 'codexCli', maskPhiForCloud: true }));
    } finally {
      login.mockRestore();
      detect.mockRestore();
    }
  });

  test('auto-opens single-card deck onboarding on first launch without noisy unconfigured pills', async () => {
    window.localStorage.removeItem('adr_note_settings_v1');
    await act(async () => { render(<App />); });

    const wizard = await screen.findByTestId('onboarding-wizard');
    expect(wizard).toBeInTheDocument();
    expect(within(wizard).getByText('어떤 방식으로 AI를 연결할까요?')).toBeInTheDocument();
    expect(within(wizard).queryByText(/미설정/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '다음 →' }));
    expect(within(wizard).getByText('API 키 발급 방법과 입력')).toBeInTheDocument();
    expect(within(wizard).getByText(/platform\.openai\.com\/api-keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: 'Ollama Cloud' }));
    expect(within(wizard).getByText(/ollama\.com\/settings\/keys/)).toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '평가 방식' }));
    expect(within(wizard).getByRole('button', { name: /표준 보고/ })).toBeInTheDocument();
    expect(within(wizard).getByRole('button', { name: /엄격 규제/ })).toBeInTheDocument();
    expect(within(wizard).queryByRole('button', { name: /교육 · 연구형/ })).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '개인정보 보호' }));
    expect(within(wizard).getByText('개인정보(PHI) 보호 설정')).toBeInTheDocument();
    expect(within(wizard).queryByText(/1차 IRR/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('button', { name: '건너뛰기' }));
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').onboardingDone).toBe(true);

    openNewBlankInEditor();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' })); });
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

    const resizeName = 'AI 도우미 창 너비 조절';
    expect(screen.getByRole('separator', { name: resizeName })).toHaveAttribute('aria-controls', 'chatPane');

    // Closing ChatPane reveals reopen button in TopHeader
    fireEvent.click(screen.getByRole('button', { name: 'AI 도우미 접기' }));
    expect(screen.queryByRole('separator', { name: resizeName })).not.toBeInTheDocument();
    const reopenBtn = within(topShell).getByRole('button', { name: 'AI 도우미' });
    expect(reopenBtn).toBeInTheDocument();
    fireEvent.click(reopenBtn);
    expect(within(topShell).queryByRole('button', { name: 'AI 도우미' })).not.toBeInTheDocument();
    expect(screen.getByRole('separator', { name: resizeName })).toBeInTheDocument();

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

  test('평가 방식 프로필을 이름으로 저장하고 적용, 편집, 삭제한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '설정' }));
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    fireEvent.click(within(screen.getByTestId('detailed-settings-modal')).getByRole('button', { name: '평가 방식 · 규칙' }));

    const currentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    const baseSelect = within(currentCard).getByRole('combobox', { name: '기본 방식' }) as HTMLSelectElement;
    expect(Array.from(baseSelect.options).map((option) => [option.value, option.textContent])).toEqual([
      ['clinical', '표준 보고'],
      ['strict', '엄격 규제'],
    ]);

    fireEvent.click(within(createCard).getByRole('button', { name: '새 방식 만들기' }));
    expect(within(createCard).queryByRole('combobox', { name: '새 방식 기본 방식' })).not.toBeInTheDocument();
    expect(within(createCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
    fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 평가 기준' }), { target: { value: '병용약 감별을 우선 확인하고 보수적으로 검토' } });
    fireEvent.click(within(createCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' }));
    fireEvent.click(within(createCard).getByRole('checkbox', { name: '검토의견 표현 중증도 (CTCAE/SAE)' }));
    fireEvent.change(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' }), { target: { value: 'polite' } });
    fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 이름' }), { target: { value: '합성 평가 방식' } });
    fireEvent.click(within(createCard).getByRole('button', { name: '저장' }));

    expect(screen.getByText('현재 구성을 평가 방식으로 저장했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(within(createCard).getByRole('button', { name: '새 방식 만들기' })).toHaveFocus());
    const createdProfile = within(savedCard).getByRole('listitem', { name: '저장된 평가 방식 합성 평가 방식' });
    expect(createdProfile).toHaveTextContent('사용자 정의');
    expect(createdProfile).toHaveTextContent('병용약 감별을 우선 확인하고 보수적으로 검토');
    expect(within(createdProfile).getByText('기존')).toBeInTheDocument();
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.reportConfig.evaluationProfiles).toHaveLength(1);
      expect(saved.reportConfig.evaluationProfiles[0]).toMatchObject({
        name: '합성 평가 방식',
        criteria: '병용약 감별을 우선 확인하고 보수적으로 검토',
        evalTools: { kor: true },
        opinionParts: { severity: true },
        ending: 'polite',
      });
    });

    expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(within(currentCard).getByRole('checkbox', { name: '검토의견 표현 중증도 (CTCAE/SAE)' })).not.toBeChecked();
    expect(within(currentCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
    fireEvent.click(within(savedCard)
      .getByRole('button', { name: '평가 방식 적용 합성 평가 방식' }));
    await waitFor(() => expect((within(currentCard).getByRole('combobox', { name: '기본 방식' }) as HTMLSelectElement).value).toMatch(/^profile:/));
    expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).toBeChecked();
    expect(within(currentCard).getByRole('checkbox', { name: '검토의견 표현 중증도 (CTCAE/SAE)' })).toBeChecked();
    expect(within(currentCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('polite');
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.reportConfig.activeEvaluationProfileId).toBe(saved.reportConfig.evaluationProfiles[0].id);
      expect(saved.reportConfig.evalTools.kor).toBe(true);
      expect(saved.reportConfig.opinionParts.severity).toBe(true);
      expect(saved.reportConfig.ending).toBe('polite');
    });

    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 편집 합성 평가 방식' }));
    const editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    expect(screen.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBe(currentCard);
    expect(screen.getAllByRole('combobox', { name: '기본 방식' })).toHaveLength(1);
    expect(within(editSection).queryByRole('combobox', { name: '수정할 기본 방식' })).not.toBeInTheDocument();
    expect(within(editSection).getByRole('textbox', { name: '수정할 평가 기준' })).toHaveValue('병용약 감별을 우선 확인하고 보수적으로 검토');
    fireEvent.change(within(editSection).getByRole('textbox', { name: '평가 방식 이름' }), { target: { value: '합성 수정 방식' } });
    fireEvent.click(within(editSection).getByRole('button', { name: '저장만' }));
    expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBe(currentCard);
    expect(screen.getByText('저장된 평가 방식을 수정했습니다.')).toBeInTheDocument();
    expect(within(savedCard).getByRole('listitem', { name: '저장된 평가 방식 합성 수정 방식' })).toBeInTheDocument();
    expect(within(savedCard).queryByRole('listitem', { name: '저장된 평가 방식 합성 평가 방식' })).not.toBeInTheDocument();

    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 삭제 합성 수정 방식' }));
    expect(within(savedCard).queryByRole('listitem', { name: '저장된 평가 방식 합성 수정 방식' })).not.toBeInTheDocument();
    expect(within(savedCard).getByText('아직 저장된 평가 방식이 없습니다.')).toBeInTheDocument();
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.reportConfig.evaluationProfiles).toEqual([]);
      expect(saved.reportConfig.activeEvaluationProfileId).toBeNull();
    });
  });

  test('새로 만든 평가 방식을 상단과 리뷰 패널 평가 방식 드롭다운에서 바로 선택해 AI 프롬프트에 반영한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '검토 완료\n```adr-update\n{"opinion":"사용자 정의 기준 검토의견"}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      await openDetailedReportSettings();
      const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
      fireEvent.click(within(createCard).getByRole('button', { name: '새 방식 만들기' }));
      fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 이름' }), { target: { value: '외래 신속 검토' } });
      fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 평가 기준' }), {
        target: { value: '재투여력이 없으면 불확실성을 명시하고 첫 투여 반응 여부를 우선 구분한다.' },
      });
      fireEvent.change(within(createCard).getByRole('combobox', { name: '검토의견 문장 어미' }), { target: { value: 'polite' } });
      fireEvent.click(within(createCard).getByRole('button', { name: '저장' }));
      fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

      const topSelect = getTopPolicySelect();
      const customOption = Array.from(topSelect.options).find((option) => option.textContent === '평가 방식: 외래 신속 검토');
      expect(customOption).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const rightSelect = within(rightPane).getByRole('combobox', { name: '평가 방식' }) as HTMLSelectElement;
      expect(Array.from(rightSelect.options).some((option) => option.textContent === '외래 신속 검토')).toBe(true);

      // 우측 패널 드롭다운에서 사용자 정의 방식을 선택하면 상단 드롭다운과 동기화되고 기준이 표시된다.
      fireEvent.change(rightSelect, { target: { value: customOption!.value } });
      await waitFor(() => expect(topSelect.value).toBe(customOption!.value));
      expect(within(rightPane).getByText(/재투여력이 없으면 불확실성을 명시/)).toBeInTheDocument();

      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[선택한 평가 방식: 외래 신속 검토]');
      expect(send.mock.calls[0][0].systemPrompt).toContain('재투여력이 없으면 불확실성을 명시하고 첫 투여 반응 여부를 우선 구분한다.');

      // 기본 방식(표준 보고)으로 되돌리면 사용자 정의 방식이 해제되고 프롬프트에서도 빠진다.
      fireEvent.change(topSelect, { target: { value: 'clinical' } });
      await waitFor(() => expect(rightSelect.value).toBe('clinical'));
      expect(within(rightPane).queryByText(/재투여력이 없으면 불확실성을 명시/)).not.toBeInTheDocument();

      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1][0].systemPrompt).not.toContain('[선택한 평가 방식:');
    } finally {
      send.mockRestore();
    }
  });

  test('저장된 strict/polite 평가 방식을 적용하면 합성 문서와 평가 결과를 한 번에 갱신한다', async () => {
    const profile = syntheticProfile({
      id: 'profile_strict_polite',
      name: '엄격 정중 합성',
      policy: 'strict',
      evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
      opinionParts: {
        clinical: true,
        concomDiff: true,
        literature: true,
        causality: true,
        severity: true,
        rechallenge: true,
      },
      ending: 'polite',
    });
    seedEvaluationProfileSettings([profile]);
    render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    const policySelect = getTopPolicySelect() as HTMLSelectElement;
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    const opinionEditor = screen.getByTestId('opinion-editor');
    expect(policySelect).toHaveValue('clinical');
    expect(opinionEditor).not.toHaveTextContent('타당합니다.');

    await openDetailedReportSettings();
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 적용 엄격 정중 합성' }));

    await waitFor(() => expect(policySelect.value).toBe('profile:profile_strict_polite'));
    await waitFor(() => {
      expect(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ }))
        .toHaveTextContent('Possible (가능함)');
    });
    expect(screen.queryByText('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));
    expect(opinionEditor).toHaveTextContent('타당합니다.');
    expect(opinionEditor).toHaveTextContent("WHO-UMC 'Possible'");
    expect(opinionEditor).toHaveTextContent('평가합니다.');

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.policy).toBe('strict');
      expect(saved.reportConfig.evalTools).toEqual({ who: true, kor: true, naranjo: true, ctcae: true });
      expect(saved.reportConfig.opinionParts).toEqual({
        clinical: true,
        concomDiff: true,
        literature: true,
        causality: true,
        severity: true,
        rechallenge: true,
      });
      expect(saved.reportConfig.ending).toBe('polite');
    });
  });

  test('기존 방식 편집은 현재 설정 카드를 유지하고 별도 draft 수정 영역에서만 동작한다', async () => {
    seedEvaluationProfileSettings([syntheticProfile({
      id: 'strict_profile',
      name: '엄격 합성',
      policy: 'strict',
      evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
      opinionParts: {
        clinical: true,
        concomDiff: true,
        literature: true,
        causality: true,
        severity: true,
        rechallenge: true,
      },
      ending: 'polite',
    })]);
    render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();
    const opinionEditor = screen.getByTestId('opinion-editor');
    const originalOpinion = opinionEditor.textContent;
    await openDetailedReportSettings();

    const beforeEdit = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    const currentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    const editButton = within(savedCard).getByRole('button', { name: '평가 방식 편집 엄격 합성' });
    fireEvent.click(editButton);

    expect(screen.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBe(currentCard);
    expect(within(currentCard).getByText('기존 설정 · 현재 적용 중')).toBeInTheDocument();
    const editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    expect(editSection).toHaveAttribute('aria-label', '기존 방식 수정');
    expect(within(editSection).getAllByText('기존 방식 수정')).toHaveLength(2);
    expect(within(editSection).getByText('‘저장만’은 저장된 방식만 고치고 현재 적용 중인 설정과 문서를 유지하며, ‘저장 후 적용’은 저장과 동시에 현재 설정에 반영합니다.')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox', { name: '기본 방식' })).toHaveLength(1);
    expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(editSection).queryByRole('combobox', { name: '수정할 기본 방식' })).not.toBeInTheDocument();
    expect(within(editSection).getByRole('textbox', { name: '수정할 평가 기준' })).toHaveValue('');
    expect(within(editSection).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).toBeChecked();
    expect(within(editSection).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('polite');
    expect(opinionEditor.textContent).toBe(originalOpinion);
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')).toEqual(beforeEdit);

    fireEvent.change(within(editSection).getByRole('textbox', { name: '수정할 평가 기준' }), { target: { value: '취소될 기준' } });
    fireEvent.click(within(editSection).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' }));
    fireEvent.change(within(editSection).getByRole('combobox', { name: '검토의견 문장 어미' }), { target: { value: 'concise' } });
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')).toEqual(beforeEdit);

    fireEvent.click(within(editSection).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
    await waitFor(() => expect(editButton).toHaveFocus());
    expect(screen.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBe(currentCard);
    expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(currentCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
    expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')).toEqual(beforeEdit);
    expect(opinionEditor.textContent).toBe(originalOpinion);
  });

  test('저장된 방식 수정은 이름과 내용만 고치고 닫으면 편집 draft를 버린다', async () => {
    seedEvaluationProfileSettings([syntheticProfile({
      id: 'strict_profile',
      name: '엄격 합성',
      policy: 'strict',
      evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
      opinionParts: {
        clinical: true,
        concomDiff: true,
        literature: true,
        causality: true,
        severity: true,
        rechallenge: true,
      },
      ending: 'polite',
    })]);
    await act(async () => { render(<App />); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();
    const opinionEditor = screen.getByTestId('opinion-editor');
    const originalOpinion = opinionEditor.textContent;
    await openDetailedReportSettings();

    let savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    const currentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
    const editButton = within(savedCard).getByRole('button', { name: '평가 방식 편집 엄격 합성' });
    fireEvent.click(editButton);
    let editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    fireEvent.change(within(editSection).getByRole('textbox', { name: '평가 방식 이름' }), { target: { value: '수정된 엄격 합성' } });
    fireEvent.click(within(editSection).getByRole('button', { name: '저장만' }));

    expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '현재 적용 중인 기존 설정' })).toBe(currentCard);
    await waitFor(() => expect(
      within(savedCard).getByRole('button', { name: '평가 방식 편집 수정된 엄격 합성' })
    ).toHaveFocus());
    expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).not.toBeChecked();
    expect(within(currentCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('concise');
    expect(opinionEditor.textContent).toBe(originalOpinion);
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.policy).toBe('clinical');
      expect(saved.reportConfig.ending).toBe('concise');
      expect(saved.reportConfig.evalTools).toMatchObject({ who: true, kor: false, naranjo: false, ctcae: false });
      expect(saved.reportConfig.evaluationProfiles[0]).toMatchObject({
        id: 'strict_profile',
        name: '수정된 엄격 합성',
        policy: 'strict',
        evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
        ending: 'polite',
      });
    });

    const updatedEditButton = within(savedCard).getByRole('button', { name: '평가 방식 편집 수정된 엄격 합성' });
    fireEvent.click(updatedEditButton);
    editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    fireEvent.change(within(editSection).getByRole('textbox', { name: '평가 방식 이름' }), { target: { value: '닫기 후 남으면 안 됨' } });
    fireEvent.click(within(editSection).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' }));
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));
    await openDetailedReportSettings();

    const reopenedCurrentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
    expect(within(reopenedCurrentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
    expect(within(savedCard).queryByRole('textbox', { name: '새 방식 이름' })).not.toBeInTheDocument();
    expect(within(savedCard).queryByRole('button', { name: '새 방식 만들기' })).not.toBeInTheDocument();
    expect(within(createCard).getByRole('button', { name: '새 방식 만들기' })).toBeInTheDocument();
    expect(within(savedCard).getByRole('listitem', { name: '저장된 평가 방식 수정된 엄격 합성' })).toBeInTheDocument();
  });

  test('기존 방식 수정 영역의 저장 후 적용은 프로필 연결을 유지한 채 기준·어미·구성을 함께 저장하고 적용한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '검토 완료\n```adr-update\n{"opinion":"편집 적용 의견입니다."}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      const profile = syntheticProfile({
        id: 'strict_profile',
        name: '엄격 합성',
        criteria: '기존 엄격 기준',
        policy: 'strict',
        evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
        opinionParts: {
          clinical: true,
          concomDiff: true,
          literature: true,
          causality: true,
          severity: true,
          rechallenge: true,
        },
        ending: 'polite',
      });
      seedEvaluationProfileSettings([profile]);
      render(<App />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      await openDetailedReportSettings();

      const currentCard = screen.getByRole('region', { name: '현재 적용 중인 기존 설정' });
      const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
      expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('clinical');
      const editButton = within(savedCard).getByRole('button', { name: '평가 방식 편집 엄격 합성' });
      fireEvent.click(editButton);

      const editSection = screen.getByRole('region', { name: '기존 방식 수정' });
      fireEvent.change(within(editSection).getByRole('textbox', { name: '수정할 평가 기준' }), {
        target: { value: '편집창에서 바로 적용한 기준' },
      });
      fireEvent.click(within(editSection).getByRole('button', { name: '저장 후 적용' }));

      await waitFor(() => expect(within(currentCard).getByRole('combobox', { name: '기본 방식' })).toHaveValue('profile:strict_profile'));
      expect(within(currentCard).getByRole('checkbox', { name: '평가 도구 한국형 알고리즘' })).toBeChecked();
      expect(within(currentCard).getByRole('combobox', { name: '검토의견 문장 어미' })).toHaveValue('polite');
      expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
      await waitFor(() => expect(editButton).toHaveFocus());
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.policy).toBe('strict');
        expect(saved.reportConfig.activeEvaluationProfileId).toBe('strict_profile');
        expect(saved.reportConfig.activeEvaluationCriteria).toBe('편집창에서 바로 적용한 기준');
        expect(saved.reportConfig.evaluationProfiles[0].criteria).toBe('편집창에서 바로 적용한 기준');
      });

      fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[선택한 평가 방식: 엄격 합성]\n편집창에서 바로 적용한 기준');
      expect(send.mock.calls[0][0].systemPrompt).toContain('정중한 임상 서술문');
    } finally {
      send.mockRestore();
    }
  });

  test('새 보고서를 만들어도 적용한 사용자 정의 평가 방식이 엄격 규제로 초기화되지 않는다', async () => {
    const profile = syntheticProfile({
      id: 'persist_profile',
      name: '새 보고서 유지 방식',
      criteria: '새 보고서에도 유지할 판정 원칙',
      policy: 'clinical',
    });
    seedEvaluationProfileSettings([profile]);
    render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    await openDetailedReportSettings();
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 적용 새 보고서 유지 방식' }));
    await waitFor(() => expect(getTopPolicySelect()).toHaveValue('profile:persist_profile'));
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

    fireEvent.click(screen.getByRole('button', { name: '+ 새 보고서' }));
    await act(async () => { await Promise.resolve(); });
    expect(getTopPolicySelect()).toHaveValue('profile:persist_profile');
    expect(getTopPolicySelect()).not.toHaveValue('strict');
  });

  test('분석 패널 평가 방식의 사용자 정의 기준은 기본 접힘 상태로 표시되고 클릭 시 펼쳐진다', async () => {
    const profileA = syntheticProfile({
      id: 'profile_a',
      name: '다항목 기준 방식',
      criteria: '1. -1점 이하 항목은 제외\n2. 0.5시간 이내 발현 확인\n3. 원문에 없는 회복 추정 금지',
      policy: 'clinical',
    });
    const profileB = syntheticProfile({
      id: 'profile_b',
      name: '단일 기준 방식',
      criteria: '단일 문단 긴 평가 기준입니다.',
      policy: 'clinical',
    });
    seedEvaluationProfileSettings([profileA, profileB]);
    render(<App />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    await openDetailedReportSettings();
    const savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 적용 다항목 기준 방식' }));
    await waitFor(() => expect(getTopPolicySelect()).toHaveValue('profile:profile_a'));
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    const details = document.querySelector('details.eval-custom-criteria') as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    const summary = details!.querySelector('summary')!;
    expect(summary).toHaveTextContent('평가 기준 3개 보기');

    fireEvent.click(summary);
    expect(details).toHaveAttribute('open');
    expect(within(details!).getByText('-1점 이하 항목은 제외')).toBeInTheDocument();
    expect(within(details!).getByText('0.5시간 이내 발현 확인')).toBeInTheDocument();
    expect(within(details!).getByText('원문에 없는 회복 추정 금지')).toBeInTheDocument();

    const panelSelect = document.querySelector('select.policy-select') as HTMLSelectElement;
    expect(panelSelect).toBeInTheDocument();
    fireEvent.change(panelSelect, { target: { value: 'profile:profile_b' } });
    await waitFor(() => expect(getTopPolicySelect()).toHaveValue('profile:profile_b'));

    const nextDetails = document.querySelector('details.eval-custom-criteria') as HTMLDetailsElement | null;
    expect(nextDetails).not.toBeNull();
    expect(nextDetails).not.toHaveAttribute('open');
    expect(nextDetails!.querySelector('summary')).toHaveTextContent('평가 기준 보기');
  });

  test('활성 평가 방식에서 저장만 누르면 기존 기준과 어미를 유지하고, 목록 적용 시 함께 갱신한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '검토 완료\n```adr-update\n{"opinion":"검토 결과입니다."}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      const profile = syntheticProfile({
        id: 'active_edit_profile',
        name: '팀 기본 방식',
        criteria: '기존 적용 기준 A',
        policy: 'clinical',
        ending: 'concise',
      });
      seedEvaluationProfileSettings([profile]);
      render(<App />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      // 먼저 목록의 적용 버튼으로 프로필을 활성화한다.
      await openDetailedReportSettings();
      let savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
      fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 적용 팀 기본 방식' }));
      await waitFor(() => expect(getTopPolicySelect()).toHaveValue('profile:active_edit_profile'));

      // 활성 프로필의 기준과 어미를 함께 고친 뒤 '저장만'을 누른다.
      fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 편집 팀 기본 방식' }));
      const editSection = screen.getByRole('region', { name: '기존 방식 수정' });
      fireEvent.change(within(editSection).getByRole('textbox', { name: '수정할 평가 기준' }), {
        target: { value: '미적용 새 기준 B' },
      });
      fireEvent.change(within(editSection).getByRole('combobox', { name: '검토의견 문장 어미' }), {
        target: { value: 'polite' },
      });
      fireEvent.click(within(editSection).getByRole('button', { name: '저장만' }));

      savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
      expect(within(savedCard).getByText('수정됨 · 미적용')).toBeInTheDocument();

      // 저장만 상태에서는 기존 기준 A와 기존 어미(concise)가 함께 유지되어야 한다.
      fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument());
      expect(send.mock.calls[0][0].systemPrompt).toContain('[선택한 평가 방식: 팀 기본 방식]\n기존 적용 기준 A');
      expect(send.mock.calls[0][0].systemPrompt).not.toContain('미적용 새 기준 B');
      expect(send.mock.calls[0][0].systemPrompt).toContain('~하였다, ~보인다, ~판단된다');

      // 목록의 '적용'을 누르면 새 기준 B와 새 어미(polite)가 함께 반영된다.
      await openDetailedReportSettings();
      savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
      fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 적용 팀 기본 방식' }));
      await waitFor(() => expect(within(savedCard).queryByText('수정됨 · 미적용')).not.toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1][0].systemPrompt).toContain('[선택한 평가 방식: 팀 기본 방식]\n미적용 새 기준 B');
      expect(send.mock.calls[1][0].systemPrompt).toContain('정중한 임상 서술문');
    } finally {
      send.mockRestore();
    }
  });

  test('버튼 리뷰와 채팅 리뷰가 2,075자 본문을 중복 없이 한 번만 보내고 12,000자 초과 시 생략 범위를 안내한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '리뷰 완료\n```adr-update\n{"opinion":"최종 검토의견입니다.","questions":[]}\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-model',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const tailMarker = 'DISCHARGE_SUMMARY_MARKER_2075';
      const prefix = '가상 경과기록 본문. '.repeat(180); // ~2,160자 (1,800자 초과)
      const body2075 = `${prefix.slice(0, 2075 - tailMarker.length)}${tailMarker}`;
      expect(body2075.length).toBe(2075);

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = body2075;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await screen.findByRole('button', { name: '다시 리뷰' });
      await waitFor(() => expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument());
      expect(within(document.getElementById('rightPane') as HTMLElement).getByRole('button', { name: '확인 완료' })).toBeInTheDocument();
      const buttonCall = send.mock.calls[0][0];
      expect(buttonCall.userPrompt).not.toContain(tailMarker);
      expect(buttonCall.systemPrompt).toContain(tailMarker);
      expect(buttonCall.systemPrompt.split(tailMarker)).toHaveLength(2);

      const composer = container.querySelector('#chatInput') as HTMLElement;
      composer.textContent = '현재 보고서를 리뷰해 주세요.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      await screen.findByRole('button', { name: '다시 리뷰' });
      const chatCall = send.mock.calls[1][0];
      expect(chatCall.userPrompt).toBe('현재 보고서를 리뷰해 주세요.');
      expect(chatCall.systemPrompt).toContain(tailMarker);
      expect(chatCall.systemPrompt.split(tailMarker)).toHaveLength(2);

      // 12,000자 초과 시 생략된 문자 범위를 프롬프트와 응답 안내에 표시한다.
      const overLimitBody = `${'A'.repeat(12000)}${'B'.repeat(250)}`;
      editor.textContent = overLimitBody;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].systemPrompt).toContain('12,001~12,250자(250자)는 생략되었습니다.');
      const chatPane = document.getElementById('chatPane') as HTMLElement;
      await waitFor(() => {
        expect(within(chatPane).getAllByText(/12,001~12,250자 생략/).length).toBeGreaterThanOrEqual(1);
      });
    } finally {
      send.mockRestore();
    }
  });

  test('저장된 평가 방식 이름 충돌은 trim 후 대소문자를 무시하고 기존 항목을 덮어쓰지 않는다', async () => {
    const beta = syntheticProfile({
      id: 'profile_beta',
      name: 'Beta',
      policy: 'strict',
      ending: 'polite',
    });
    const alpha = syntheticProfile({
      id: 'profile_alpha',
      name: 'Alpha',
      policy: 'clinical',
      evalTools: { who: false, kor: true, naranjo: false, ctcae: true },
    });
    seedEvaluationProfileSettings([beta, alpha]);
    await act(async () => { render(<App />); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    openNewBlankInEditor();
    await openDetailedReportSettings();

    let savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    fireEvent.click(within(savedCard).getByRole('button', { name: '평가 방식 편집 Alpha' }));
    let editSection = screen.getByRole('region', { name: '기존 방식 수정' });
    fireEvent.change(within(editSection).getByRole('textbox', { name: '평가 방식 이름' }), { target: { value: ' beta ' } });
    fireEvent.click(within(editSection).getByRole('button', { name: '저장만' }));

    expect(screen.getByText('같은 이름의 평가 방식이 있습니다. 다른 이름을 입력하세요.')).toBeInTheDocument();
    expect(within(savedCard).getByRole('listitem', { name: '저장된 평가 방식 Beta' })).toBeInTheDocument();
    expect(within(savedCard).getByRole('listitem', { name: '저장된 평가 방식 Alpha' })).toBeInTheDocument();
    let saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(saved.reportConfig.evaluationProfiles.map((profile: EvaluationProfile) => profile.name)).toEqual(['Beta', 'Alpha']);
    expect(saved.reportConfig.evaluationProfiles[0]).toEqual(beta);
    expect(saved.reportConfig.evaluationProfiles[1]).toEqual(alpha);

    fireEvent.click(within(editSection).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('region', { name: '기존 방식 수정' })).not.toBeInTheDocument();
    savedCard = screen.getByRole('region', { name: '저장된 기존 방식' });
    const createCard = screen.getByRole('region', { name: '새 평가 방식 만들기' });
    fireEvent.click(within(createCard).getByRole('button', { name: '새 방식 만들기' }));
    fireEvent.change(within(createCard).getByRole('textbox', { name: '새 방식 이름' }), { target: { value: 'BETA' } });
    fireEvent.click(within(createCard).getByRole('button', { name: '저장' }));
    expect(screen.getByText('같은 이름의 평가 방식이 있습니다. 다른 이름을 입력하세요.')).toBeInTheDocument();
    saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
    expect(saved.reportConfig.evaluationProfiles.map((profile: EvaluationProfile) => profile.name)).toEqual(['Beta', 'Alpha']);
  });

  test('평가 방식 재계산 중 수정한 제목을 늦게 도착한 계산 결과가 덮어쓰지 않는다', async () => {
    let finish!: (value: null) => void;
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null)
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
      const title = document.querySelector('.a4-doc-title') as HTMLDivElement;
      title.textContent = '수정한 합성 제목';
      fireEvent.blur(title);
      await act(async () => { finish(null); await new Promise((resolve) => setTimeout(resolve, 0)); });
      await waitFor(() => expect(title.textContent).toBe('수정한 합성 제목'));
    } finally { evaluate.mockRestore(); }
  });

  test('평가 방식 재계산 중 evidence만 바뀌어도 늦은 결과를 버리고 다시 리뷰를 안내한다', async () => {
    let finishEvaluation: ((value: tauriBridge.CausalityEvaluationResult | null) => void) | undefined;
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishEvaluation = resolve; }))
      .mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([{
      drug: '가상약 A',
      role: '의심약 1순위',
      status: '허가사항 확인',
      quote: '새로 갱신된 합성 문헌 근거',
      sourceLabel: '합성 허가사항',
      url: 'https://example.test/synthetic-label',
    }]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '문헌 조회' }));
      expect(await within(rightPane).findByText('새로 갱신된 합성 문헌 근거')).toBeInTheDocument();

      await act(async () => {
        finishEvaluation?.({
          policy: 'strict',
          whoGrade: 'Strict stale',
          korScore: 99,
          korGrade: 'Stale',
          naranjoScore: 99,
          naranjoGrade: 'Stale',
          ctcaeSummary: 'stale',
          emrLabelAdvice: 'stale',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      const raceToast = await screen.findByText('평가 중 문서가 변경되어 결과를 반영하지 않았습니다. 다시 리뷰해 주세요.');
      expect(raceToast).toHaveAttribute('role', 'status');
      expect(within(rightPane).queryByText('Strict stale')).not.toBeInTheDocument();
      expect(within(rightPane).getByText('새로 갱신된 합성 문헌 근거')).toBeInTheDocument();
    } finally {
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('문헌 조회가 역순으로 완료되고 문서를 전환해도 최신 요청 결과만 evidence에 반영한다', async () => {
    type FinishLookup = (value: LiteratureItem[] | null) => void;
    let finishA: FinishLookup | undefined;
    let finishB: FinishLookup | undefined;
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishA = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishB = resolve; }));
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      let rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '문헌 조회' }));
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      fireEvent.click(screen.getByTestId('doc-card-c2').querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      fireEvent.click(screen.getByTestId('doc-card-c1').querySelector('.doc-card-open') as HTMLButtonElement);

      rightPane = document.getElementById('rightPane') as HTMLElement;
      const title = document.querySelector('.a4-doc-title') as HTMLDivElement;
      title.textContent = '문서 전환 뒤 수정한 합성 제목';
      fireEvent.blur(title);
      fireEvent.click(within(rightPane).getByRole('button', { name: '문헌 조회' }));
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));

      await act(async () => {
        finishB?.([{
          drug: '합성약 B',
          role: '최신 요청',
          status: '합성 근거',
          quote: '최신 B 합성 문헌 근거',
          sourceLabel: '합성 출처 B',
          url: 'https://example.test/b',
        }]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(within(rightPane).getByText('최신 B 합성 문헌 근거')).toBeInTheDocument());

      await act(async () => {
        finishA?.([{
          drug: '합성약 A',
          role: '오래된 요청',
          status: '합성 근거',
          quote: '오래된 A 합성 문헌 근거',
          sourceLabel: '합성 출처 A',
          url: 'https://example.test/a',
        }]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(within(rightPane).getByText('최신 B 합성 문헌 근거')).toBeInTheDocument();
      expect(within(rightPane).queryByText('오래된 A 합성 문헌 근거')).not.toBeInTheDocument();
    } finally {
      lookup.mockRestore();
    }
  });

  test('리뷰 중 별도 문헌 조회와 제목 수정이 있으면 최신 상태를 보존하고 다시 리뷰를 안내한다', async () => {
    let finishReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe')
      .mockResolvedValueOnce([{
        drug: '합성약 A',
        role: '리뷰 시작 시점',
        status: '오래된 근거',
        quote: '리뷰 시작 시점의 오래된 합성 문헌 근거',
        sourceLabel: '합성 출처 이전',
        url: 'https://example.test/synthetic-stale',
      }])
      .mockResolvedValueOnce([{
        drug: '합성약 A',
        role: '사용자 재조회',
        status: '합성 근거',
        quote: '사용자가 리뷰 중 새로 조회한 합성 문헌 근거',
        sourceLabel: '합성 출처 최신',
        url: 'https://example.test/synthetic-latest',
      }]);
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(within(rightPane).getByRole('button', { name: '문헌 조회' }));
      expect(await within(rightPane).findByText('사용자가 리뷰 중 새로 조회한 합성 문헌 근거')).toBeInTheDocument();

      const title = document.querySelector('.a4-doc-title') as HTMLDivElement;
      title.textContent = '리뷰 중 사용자가 수정한 합성 제목';
      fireEvent.blur(title);
      await waitFor(() => expect(title.textContent).toBe('리뷰 중 사용자가 수정한 합성 제목'));

      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"opinion":"리뷰 시작점 기준 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
      const raceNotice = await within(rightPane).findByText(
        '리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.',
      );
      expect(raceNotice).toBeInTheDocument();
      expect(title.textContent).toBe('리뷰 중 사용자가 수정한 합성 제목');
      expect(within(rightPane).getByText('사용자가 리뷰 중 새로 조회한 합성 문헌 근거')).toBeInTheDocument();
      expect(within(rightPane).queryByText('리뷰 시작 시점의 오래된 합성 문헌 근거')).not.toBeInTheDocument();
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('리뷰를 기다리는 동안 쓰기에서 추가한 메모가 리뷰 완료 뒤에도 남는다', async () => {
    let finishReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);

    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      const panel = document.getElementById('rightPane')!;
      fireEvent.click(within(panel).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      fireEvent.click(screen.getByRole('button', { name: '+메모' }));
      fireEvent.change(screen.getByRole('textbox', { name: '메모 1' }), {
        target: { value: '리뷰를 기다리며 작성한 합성 메모' },
      });

      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"opinion":"리뷰에서 새로 작성한 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
      });

      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('리뷰에서 새로 작성한 합성 검토의견'));
      expect(screen.getByRole('textbox', { name: '메모 1' })).toHaveValue('리뷰를 기다리며 작성한 합성 메모');
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('오래된 리뷰 요청이 최신 리뷰 결과를 덮어쓰지 않는다', async () => {
    const finishReviews: Array<(result: tauriBridge.LlmChatSafeResult) => void> = [];
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishReviews.push(resolve); }),
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const reviewResult = (title: string, opinion: string): tauriBridge.LlmChatSafeResult => ({
      ok: true,
      data: {
        reply: `\`\`\`adr-update\n${JSON.stringify({ title, opinion })}\n\`\`\``,
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detail = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detail.textContent = '합성 리뷰 요청 순서 확인용 본문입니다.';
      fireEvent.input(detail);
      fireEvent.blur(detail);

      const reviewStep = screen.getByRole('button', { name: '③ 리뷰' });
      fireEvent.click(reviewStep);
      fireEvent.click(reviewStep);
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));

      await act(async () => {
        finishReviews[1](reviewResult('최신 리뷰 합성 제목', '최신 리뷰 합성 검토의견'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(document.querySelector('.a4-doc-title')).toHaveTextContent('최신 리뷰 합성 제목'));
      expect(screen.getByTestId('opinion-editor')).toHaveTextContent('최신 리뷰 합성 검토의견');
      expect(screen.queryByText('리뷰 이후 변경됨')).not.toBeInTheDocument();

      await act(async () => {
        finishReviews[0](reviewResult('오래된 리뷰 합성 제목', '오래된 리뷰 합성 검토의견'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(document.querySelector('.a4-doc-title')).toHaveTextContent('최신 리뷰 합성 제목');
      expect(screen.getByTestId('opinion-editor')).toHaveTextContent('최신 리뷰 합성 검토의견');
      expect(document.querySelector('.a4-doc-title')).not.toHaveTextContent('오래된 리뷰 합성 제목');
      expect(screen.getByTestId('opinion-editor')).not.toHaveTextContent('오래된 리뷰 합성 검토의견');
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('리뷰 중 수동 평가를 바꾸면 늦은 리뷰 결과로 덮어쓰지 않는다', async () => {
    let finishReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ }));
      const evalModal = screen.getByTestId('eval-checklist-modal');
      fireEvent.change(within(evalModal).getByLabelText('WHO-UMC 수동 등급'), {
        target: { value: 'Certain (확실함)' },
      });
      await waitFor(() => {
        expect(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Certain');
      });

      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"opinion":"늦은 리뷰의 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Certain');
      expect(screen.getByTestId('opinion-editor')).not.toHaveTextContent('늦은 리뷰의 합성 검토의견');
      expect(await within(rightPane).findByText('리뷰 중 문서·평가·문헌 또는 제안이 변경되어 결과를 반영하지 않았습니다. 최신 상태로 다시 리뷰해 주세요.')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('리뷰보다 나중에 시작한 평가 방식 변경만 반영한다', async () => {
    let finishReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    let finishPolicy!: (value: tauriBridge.CausalityEvaluationResult | null) => void;
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishPolicy = resolve; }))
      .mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
      await waitFor(() => expect(evaluate).toHaveBeenCalledOnce());

      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"오래된 리뷰 합성 제목","opinion":"오래된 리뷰 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        finishPolicy({
          policy: 'strict',
          whoGrade: 'Strict latest',
          korScore: 2,
          korGrade: 'Possible',
          naranjoScore: 1,
          naranjoGrade: 'Possible',
          ctcaeSummary: 'latest',
          emrLabelAdvice: 'latest',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => expect(within(rightPane).getByText('Strict latest')).toBeInTheDocument());
      expect(document.querySelector('.a4-doc-title')).not.toHaveTextContent('오래된 리뷰 합성 제목');
      expect(screen.getByTestId('opinion-editor')).not.toHaveTextContent('오래된 리뷰 합성 검토의견');
      expect(within(rightPane).getByRole('button', { name: '자동 판정' })).toBeEnabled();
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('평가 방식 변경보다 나중에 시작한 리뷰만 반영한다', async () => {
    let finishReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    let finishPolicy!: (value: tauriBridge.CausalityEvaluationResult | null) => void;
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishPolicy = resolve; }))
      .mockResolvedValue(null);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
      await waitFor(() => expect(evaluate).toHaveBeenCalledOnce());
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      await act(async () => {
        finishPolicy({
          policy: 'strict',
          whoGrade: 'Strict stale',
          korScore: 99,
          korGrade: 'Stale',
          naranjoScore: 99,
          naranjoGrade: 'Stale',
          ctcaeSummary: 'stale',
          emrLabelAdvice: 'stale',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        finishReview({
          ok: true,
          data: {
            reply: '```adr-update\n{"title":"최신 리뷰 합성 제목","opinion":"최신 리뷰 합성 검토의견"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => expect(document.querySelector('.a4-doc-title')).toHaveTextContent('최신 리뷰 합성 제목'));
      expect(screen.getByTestId('opinion-editor')).toHaveTextContent('최신 리뷰 합성 검토의견');
      expect(within(rightPane).queryByText('Strict stale')).not.toBeInTheDocument();
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });
  test('평가 방식 요청이 역순으로 완료되면 최신 요청 결과만 반영한다', async () => {
    let finishStrict: ((value: tauriBridge.CausalityEvaluationResult | null) => void) | undefined;
    let finishClinical: ((value: tauriBridge.CausalityEvaluationResult | null) => void) | undefined;
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishStrict = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishClinical = resolve; }))
      .mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.change(getTopPolicySelect(), { target: { value: 'strict' } });
      await waitFor(() => expect(evaluate.mock.calls.length).toBe(1));
      fireEvent.change(getTopPolicySelect(), { target: { value: 'clinical' } });
      await waitFor(() => expect(evaluate.mock.calls.length).toBeGreaterThanOrEqual(2));

      await act(async () => {
        finishClinical?.({
          policy: 'clinical',
          whoGrade: 'Clinical latest',
          korScore: 2,
          korGrade: 'Possible',
          naranjoScore: 1,
          naranjoGrade: 'Possible',
          ctcaeSummary: 'latest',
          emrLabelAdvice: 'latest',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => expect(within(rightPane).getByText('Clinical latest')).toBeInTheDocument());

      await act(async () => {
        finishStrict?.({
          policy: 'strict',
          whoGrade: 'Strict stale',
          korScore: 99,
          korGrade: 'Stale',
          naranjoScore: 99,
          naranjoGrade: 'Stale',
          ctcaeSummary: 'stale',
          emrLabelAdvice: 'stale',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(within(rightPane).queryByText('Strict stale')).not.toBeInTheDocument();
      expect(within(rightPane).getByText('Clinical latest')).toBeInTheDocument();
    } finally {
      evaluate.mockRestore();
    }
  });

  test('supports full pharmacist workflow: editable KAERS tables, date validation, diff proofread + undo, review calculation, 8-tab helper, and confirm+undo delete', async () => {
    render(<App />);
    openNewBlankInEditor();

    // 1. Write free text with typos & colloquialisms -> run proofread -> apply & undo without premature overwrite
    const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
    detailEditor.textContent = 'vancomycin 1g 투여 후 발진 발생해 중단햇고 숨 안참, BP 괜찮, 입술혀 붓기 x.';
    fireEvent.blur(detailEditor);

    fireEvent.click(screen.getByRole('button', { name: '첨삭으로 →' }));
    await waitFor(() => {
      expect(screen.getByText('중단하였고 (적용)')).toBeInTheDocument();
    });
    // Original detail must remain intact before applying, and inline above-text ruby renders in-place
    expect(detailEditor.textContent).toContain('중단햇고');
    const rubyInline = screen.getByTestId('ruby-inline-editor');
    expect(within(rubyInline).getByText('중단하였고')).toHaveClass('hl-rt');
    expect(screen.queryByTestId('ruby-inline-diff')).not.toBeInTheDocument();

    // Clicking inline ruby applies it in-place and shows ↶ undo on <rt>
    fireEvent.click(within(rubyInline).getByRole('button', { name: '중단하였고 적용' }));
    expect(detailEditor.textContent).toContain('중단하였고');
    fireEvent.click(within(rubyInline).getByRole('button', { name: '중단햇고 되돌리기' }));
    expect(detailEditor.textContent).toContain('중단햇고');

    fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
    expect(detailEditor.textContent).toContain('중단하였고');
    expect(detailEditor.textContent).toContain('숨 안참');

    fireEvent.click(screen.getByRole('button', { name: '모두 되돌리기' }));
    expect(detailEditor.textContent).toContain('중단햇고');

    // Cmd+Z / Undo button also restores after 모두 적용
    fireEvent.click(screen.getByRole('button', { name: /모두 적용/ }));
    expect(detailEditor.textContent).toContain('중단하였고');
    fireEvent.click(screen.getByTitle('실행 취소'));
    expect(detailEditor.textContent).toContain('중단햇고');

    const workspaceToolbar = screen.getByRole('toolbar', { name: '문서 서식' }).parentElement!;
    const rightPane = document.getElementById('rightPane')!;
    const rerunEdit = within(workspaceToolbar).getByRole('button', { name: '다시 첨삭' });
    expect(within(rightPane).queryByRole('button', { name: '다시 첨삭' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(document.getElementById('workspaceGrid')).toHaveClass('right-hidden');
    const revisedBody = 'vancomycin 1g 투여 후 발진 발생해 중단햇음. 숨 안참.';
    fireEvent.click(screen.getByTestId('ruby-inline-editor'));
    detailEditor.textContent = revisedBody;
    fireEvent.input(detailEditor);
    fireEvent.blur(detailEditor);
    fireEvent.click(rerunEdit);
    await waitFor(() => {
      expect(within(screen.getByTestId('ruby-inline-editor')).getByText('중단하였음')).toHaveClass('hl-rt');
    });
    expect(detailEditor.textContent).toBe(revisedBody);
    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));

    // 2. Editable KAERS tables with clean empty defaults & invalid date warning
    fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
    await screen.findByRole('button', { name: '자동 판정' });
    await waitFor(() => expect(within(workspaceToolbar).getByRole('button', { name: '다시 리뷰' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));

    const adrTermInp = screen.getByLabelText('이상반응명 1') as HTMLInputElement;
    expect(adrTermInp.value).toBe('');
    fireEvent.change(adrTermInp, { target: { value: '전신 발진' } });

    const adrEndInp = screen.getByLabelText('이상반응 종료일 1') as HTMLInputElement;
    fireEvent.change(adrEndInp, { target: { value: '20261345' } });
    expect(screen.getByText('날짜 오류')).toBeInTheDocument();
    fireEvent.change(adrEndInp, { target: { value: '20261122' } });
    fireEvent.change(screen.getByLabelText('이상반응 발현일 1'), { target: { value: '20261115' } });
    fireEvent.change(screen.getByLabelText('이상반응 회복여부 1'), { target: { value: '회복됨' } });

    const suspDrugInp = screen.getByLabelText('의심약명 1') as HTMLTextAreaElement;
    expect(suspDrugInp.value).toBe('');
    fireEvent.change(suspDrugInp, { target: { value: 'Vancomycin 1g IV' } });
    fireEvent.change(screen.getByLabelText('의심약 용량 1'), { target: { value: '1g' } });
    fireEvent.change(screen.getByLabelText('의심약 시작일 1'), { target: { value: '20261105' } });
    fireEvent.change(screen.getByLabelText('의심약 종료일 1'), { target: { value: '20261115' } });

    // 3. Review calculation populates WHO-UMC, timeline, and KAERS 8-tab helper
    fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));
    await waitFor(() => {
      const rightPane = document.getElementById('rightPane')!;
      expect(within(rightPane).queryAllByText('미평가').length).toBe(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'KAERS 8탭 도우미' }));
    const kaersModal = screen.getByTestId('kaers-8tab-modal');
    expect(within(kaersModal).getByText(/탭 1 · 기본/)).toBeInTheDocument();
    expect(within(kaersModal).getByText(/탭 4 · 이상사례/)).toBeInTheDocument();
    expect(within(kaersModal).getByText(/\[의심약\] Vancomycin 1g IV/)).toBeInTheDocument();
    fireEvent.click(within(kaersModal).getByRole('button', { name: '✕' }));

    // 4. Return Home -> verifies no placeholder tag, search empty state + count, confirm + undo delete
    fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
    expect(screen.queryByText('이상반응 입력')).not.toBeInTheDocument();
    expect(screen.getByText('Vancomycin 1g IV')).toBeInTheDocument();

    const searchInp = screen.getByLabelText('문서 검색') as HTMLInputElement;
    fireEvent.change(searchInp, { target: { value: '존재하지않는단어XYZ' } });
    expect(screen.getByTestId('home-search-empty')).toBeInTheDocument();
    expect(screen.getByTestId('home-doc-count')).toHaveTextContent('검색결과 0 / 전체 1건');
    fireEvent.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(screen.getByTestId('home-doc-count')).toHaveTextContent('1건');

    fireEvent.click(screen.getByRole('button', { name: /삭제$/ }));
    expect(screen.getByRole('dialog', { name: '문서 삭제 확인' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    await waitFor(() => {
      expect(screen.queryByText('Vancomycin 1g IV')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await waitFor(() => {
      expect(screen.getByText('Vancomycin 1g IV')).toBeInTheDocument();
    });
  });

  it('renders interactive 4-tab causality checklist badges and syncs WHO-UMC select with row selection', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '예시 사례 불러오기' }));
    const cardC1 = await screen.findByTestId('doc-card-c1');
    fireEvent.click(within(cardC1).getByText(/다잘렉스주/));

    // Sample case opens at step 3 (review) with 4 eval rows in RightPanel
    const rightPane = document.getElementById('rightPane')!;

    expect(within(rightPane).queryByText('의견 반영')).not.toBeInTheDocument();
    expect(within(rightPane).getByRole('combobox', { name: '평가 방식' })).toHaveValue('clinical');

    // 1. Clicking "한국형 v2.0 체크" opens the modal directly on the kor tab with 8 items & chk-badges
    fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
    const evalModal = screen.getByTestId('eval-checklist-modal');
    expect(within(evalModal).getByRole('tab', { name: '한국형 v2.0 (8항목)' })).toHaveAttribute('aria-selected', 'true');
    const korBadge = within(evalModal).getByRole('button', { name: '1. 시간적 선후관계 판정' });
    expect(korBadge).toHaveClass('chk-badge', 'ok');
    expect(korBadge).toHaveTextContent('✓');

    // Toggle 1. 시간적 선후관계 (ok -> no: +3 becomes -3, total shifts by -6)
    const beforeKorVal = within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }).textContent || '';
    fireEvent.click(korBadge);
    expect(korBadge).toHaveClass('chk-badge', 'no');
    expect(korBadge).toHaveTextContent('✕');
    expect(within(evalModal).getByText('-3점')).toBeInTheDocument();
    const afterKorVal = within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }).textContent || '';
    expect(afterKorVal).not.toBe(beforeKorVal);

    // 2. Switch to 나란조 (10항목) tab & toggle a badge
    fireEvent.click(within(evalModal).getByRole('tab', { name: '나란조 (10항목)' }));
    const narBadge = within(evalModal).getByRole('button', { name: '2. 의심약 투여 후 발생 판정' });
    expect(narBadge).toHaveClass('chk-badge', 'ok');
    fireEvent.click(narBadge);
    expect(narBadge).toHaveClass('chk-badge', 'no');
    expect(narBadge).toHaveTextContent('✕');

    // Close and verify clicking WHO-UMC opens the who tab
    fireEvent.click(within(evalModal).getByRole('button', { name: '✕' }));
    fireEvent.click(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ }));
    const whoModal = screen.getByTestId('eval-checklist-modal');
    expect(within(whoModal).getByRole('tab', { name: 'WHO-UMC' })).toHaveAttribute('aria-selected', 'true');

    // Every category (even Unlikely) renders a non-empty case-specific reason right beside its badge
    const unlikelyReason = within(whoModal).getByLabelText('Unlikely 기준 1 근거') as HTMLInputElement;
    expect(unlikelyReason.value.trim().length).toBeGreaterThan(0);

    const whoSelect = within(whoModal).getByLabelText('WHO-UMC 수동 등급') as HTMLSelectElement;
    expect(whoSelect.value).toBe('Probable (상당히 확실함)');

    // Click "이 범주로 판정" on Certain row -> select syncs to 'Certain (확실함)' (never '미평가')
    const chooseBtns = within(whoModal).getAllByRole('button', { name: '이 범주로 판정' });
    fireEvent.click(chooseBtns[0]);
    expect(whoSelect.value).toBe('Certain (확실함)');
    expect((within(whoModal).getByLabelText('Unlikely 기준 1 근거') as HTMLInputElement).value.trim().length).toBeGreaterThan(0);

    // Toggle a WHO criterion badge: ok -> no -> na -> ok
    const whoCritBadge = within(whoModal).getByRole('button', { name: 'Certain 기준 1 판정' });
    expect(whoCritBadge).toHaveTextContent('✓');
    fireEvent.click(whoCritBadge);
    expect(whoCritBadge).toHaveTextContent('✕');
    fireEvent.click(whoCritBadge);
    expect(whoCritBadge).toHaveTextContent('—');
    fireEvent.click(whoCritBadge);
    expect(whoCritBadge).toHaveTextContent('✓');

    // Close and verify clicking CTCAE / 법정 SAE opens ctcae tab & updates summary
    fireEvent.click(within(whoModal).getByRole('button', { name: '✕' }));
    fireEvent.click(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ }));
    const ctcaeModal = screen.getByTestId('eval-checklist-modal');
    expect(within(ctcaeModal).getByRole('tab', { name: 'CTCAE / 법정 SAE' })).toHaveAttribute('aria-selected', 'true');
    const grade4Btn = within(ctcaeModal).getByRole('button', { name: 'Grade 4 (생명 위협) 선택' });
    fireEvent.click(grade4Btn);
    expect(grade4Btn).toHaveClass('chk-badge', 'ok');
    expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G4');

    // Close and verify RightPanel restored mockup cards (speech-bubble doubt-card, horizontal timeline, evidence cards)
    fireEvent.click(within(ctcaeModal).getByRole('button', { name: '✕' }));
    const doubtHeader = within(rightPane).getByText('선생님, 아래 항목을 한 번 확인해 보세요').parentElement!;
    expect(doubtHeader.querySelector('img')).toHaveAttribute('src', '/mascot/icon.svg');
    expect(within(doubtHeader).queryByText('AI', { exact: true })).not.toBeInTheDocument();
    expect(within(rightPane).getByText('의심약 · 병용약 문헌 근거')).toBeInTheDocument();

    // Open 가로 차트 horizontal timeline modal & inspect pin details
    fireEvent.click(within(rightPane).getByRole('button', { name: '가로 차트' }));
    const tlModal = screen.getByTestId('timeline-horizontal-modal');
    expect(within(tlModal).getByText(/투약 · 증상 타임라인/)).toBeInTheDocument();
    expect(within(tlModal).getByTestId('timeline-selected-detail')).toBeInTheDocument();
    const firstPin = within(tlModal).getAllByRole('button', { name: /시점 상세/ })[0];
    fireEvent.click(firstPin);
    expect(within(tlModal).getByTestId('timeline-selected-detail')).toHaveTextContent(/Bortezomib|Daratumumab/);
    fireEvent.click(within(tlModal).getByRole('button', { name: '✕' }));

    // Open 전체 근거표 from RightPanel evidence card
    fireEvent.click(within(rightPane).getByRole('button', { name: '전체 근거표' }));
    expect(screen.getByTestId('evidence-modal')).toBeInTheDocument();
  });

  test('review proposes splitting distinct-diagnosis events only on acceptance and eval cards keep one value each', async () => {
    const reviewReply =
      '```adr-update\n' +
      JSON.stringify({
        title: '합성 다중 사례 보고서',
        patient: { name: '김OO', regNo: '2405-0001', sexAge: '여/70세', dept: '내과' },
        adrRows: [
          { term: '저혈당', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)', action: '포도당 정맥주사' },
          { term: '횡문근융해', startDate: '2026-11-05', outcome: '회복중', sae: '중대 (입원/연장)', action: '수액 요법' },
          { term: '세로토닌 증후군', startDate: '2026-11-08', outcome: '회복됨', sae: '중대 (생명위협)', action: '약물 중단' },
        ],
        suspectRows: [
          { drug: '합성의심약A 500mg PO', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여하지 않음' },
          { drug: '합성의심약B 20mg PO', startDate: '2026-11-01', endDate: '2026-11-08', action: '투여중지', rechallenge: '재투여하지 않음' },
        ],
        concomRows: [{ drug: '합성병용약 5mg PO', startDate: '2026-11-01', action: '용량변경없음', note: '기저 복용약' }],
        reportSplit: {
          reason: '저혈당·횡문근융해·세로토닌 증후군은 서로 다른 진단이라 사건별 보고서가 필요함',
          events: [
            { term: '저혈당', drug: '합성의심약A 500mg PO' },
            { term: '횡문근융해', drug: '합성의심약B 20mg PO' },
            { term: '세로토닌 증후군', drug: '합성의심약B 20mg PO' },
          ],
        },
        causality: {
          pairs: [
            { term: '저혈당', drug: '합성의심약A 500mg PO', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'CTCAE G3', sae: '중대 (의학적으로 중요)', outcome: '회복됨' },
            { term: '횡문근융해', drug: '합성의심약B 20mg PO', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'CTCAE G3', sae: '중대 (입원/연장)', outcome: '회복중' },
            { term: '세로토닌 증후군', drug: '합성의심약B 20mg PO', who: 'Possible (가능함)', kor: '5점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'CTCAE G4', sae: '중대 (생명위협)', outcome: '회복됨' },
          ],
        },
      }) +
      '\n```';
    const chat = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '합성의심약 투여 후 저혈당, 횡문근융해, 세로토닌 증후군이 각각 발생하였다. 합성의심약A와 합성의심약B 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));

      const rightPane = document.getElementById('rightPane')!;
      // 리뷰가 끝나면 분리 제안 카드가 뜬다 (자동으로 나누지 않는다)
      await waitFor(() => {
        expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument();
      });
      expect(within(rightPane).getByRole('button', { name: /사건별 문서로 분리 \(적용\)/ })).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '거부' })).toBeInTheDocument();

      // 평가 카드는 카드마다 값 하나만 보여준다 (쌍별 나열 없음), 쌍별 목록은 유지된다
      const whoCard = within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ });
      expect(whoCard).toHaveTextContent('Possible (가능함)');
      expect(whoCard.textContent).not.toContain('건:');
      expect(within(rightPane).getByText(/쌍별 평가 \(3건\)/)).toBeInTheDocument();

      // 수락 전에는 여전히 한 문서에 이상반응 3행이 있다
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('저혈당');
      expect(screen.getByLabelText('이상반응명 3')).toBeInTheDocument();

      // 수락하면 사건마다 새 문서가 생긴다
      fireEvent.click(within(rightPane).getByRole('button', { name: /사건별 문서로 분리 \(적용\)/ }));
      await waitFor(() => {
        expect(screen.getByText(/사건 3건으로 보고서를 분리했습니다/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      expect(screen.getByTestId('home-doc-count')).toHaveTextContent('4건');
      expect(screen.getByText('합성 다중 사례 보고서 — 저혈당')).toBeInTheDocument();

      // 저혈당 문서는 그 사건의 의심약·평가만 따로 갖고 공통 정보는 복사된다
      const hypoglycemiaCard = screen.getByText('합성 다중 사례 보고서 — 저혈당').closest('article')!;
      fireEvent.click(hypoglycemiaCard.querySelector('.doc-card-open') as HTMLButtonElement);
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('저혈당');
      expect(screen.queryByLabelText('이상반응명 2')).not.toBeInTheDocument();
      expect((screen.getByLabelText('병용약명 1') as HTMLInputElement).value).toContain('합성병용약');
      const splitRightPane = document.getElementById('rightPane')!;
      expect(within(splitRightPane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Certain');

      // 원본 문서는 그대로 3행을 유지한다
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      const originalCard = screen.getByText('합성 다중 사례 보고서', { exact: true }).closest('article')!;
      fireEvent.click(originalCard.querySelector('.doc-card-open') as HTMLButtonElement);
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('저혈당');
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('횡문근융해');
      expect((screen.getByLabelText('이상반응명 3') as HTMLInputElement).value).toBe('세로토닌 증후군');
    } finally {
      chat.mockRestore();
    }
  });

  test('symptom grouping stays a from→to card and only merges ADR rows on apply', async () => {
    const reviewReply =
      '```adr-update\n' +
      JSON.stringify({
        title: '합성 주입 사례 보고서',
        adrRows: [
          { term: '발열', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' },
          { term: '오한', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' },
          { term: '저혈압', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)' },
        ],
        suspectRows: [
          { drug: '합성주입제 100mg IV', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여하지 않음' },
        ],
        symptomGroups: [
          { symptoms: ['발열', '오한', '저혈압'], diagnosis: '주입관련반응', reason: '주입 중 하나의 반응으로 설명됨' },
        ],
      }) +
      '\n```';
    const chat = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '주입 시작 1시간 뒤 발열 오한 저혈압이 함께 나타나 수액 부하 후 회복되었다.';
      fireEvent.blur(detailEditor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));

      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => {
        expect(within(rightPane).getByText('증상 묶기 제안 (진단명으로 보고)')).toBeInTheDocument();
      });
      // from→to 카드 형태: 증상 나열 → 진단명 (적용)
      expect(within(rightPane).getByText(/증상 행: "발열 · 오한 · 저혈압"/)).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '주입관련반응 (적용)' })).toBeInTheDocument();

      // 적용 전에는 자동 묶음 없이 증상 3행이 그대로다
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('발열');
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('오한');
      expect((screen.getByLabelText('이상반응명 3') as HTMLInputElement).value).toBe('저혈압');

      // 적용을 눌렀을 때만 증상 행이 진단명 한 행으로 묶인다
      fireEvent.click(within(rightPane).getByRole('button', { name: '주입관련반응 (적용)' }));
      await waitFor(() => {
        expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('주입관련반응');
      });
      expect(screen.queryByLabelText('이상반응명 2')).not.toBeInTheDocument();
      expect(within(rightPane).getByText('표 반영됨 ✓')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });

  test('rejecting the split keeps multiple events in one report as a normal flow with per-pair grades', async () => {
    const reviewReply =
      '```adr-update\n' +
      JSON.stringify({
        title: '합성 다중 사례 (미분리 흐름)',
        adrRows: [
          { term: '저혈당', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)' },
          { term: '횡문근융해', startDate: '2026-11-05', outcome: '회복중', sae: '비중대' },
        ],
        suspectRows: [
          { drug: '합성의심약C 10mg PO', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여하지 않음' },
          { drug: '합성의심약D 40mg PO', startDate: '2026-11-01', endDate: '2026-11-05', action: '투여중지', rechallenge: '재투여하지 않음' },
        ],
        reportSplit: {
          reason: '서로 다른 진단의 이상반응이라 사건별 보고서를 제안함',
          events: [
            { term: '저혈당', drug: '합성의심약C 10mg PO' },
            { term: '횡문근융해', drug: '합성의심약D 40mg PO' },
          ],
        },
        causality: {
          pairs: [
            { term: '저혈당', drug: '합성의심약C 10mg PO', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'CTCAE G3', sae: '중대 (의학적으로 중요)', outcome: '회복됨' },
            { term: '횡문근융해', drug: '합성의심약D 40mg PO', who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '2점 (Possible)', ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복중' },
          ],
        },
      }) +
      '\n```';
    const chat = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '합성의심약 투여 후 저혈당과 횡문근융해가 각각 발생하였다. 합성의심약C와 합성의심약D 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      // ③ 리뷰 탭을 누르면 미평가 문서는 리뷰가 자동으로 시작된다
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));

      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => {
        expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument();
      });
      // 카드 안내 문구가 강제가 아니라 선택임을 설명한다
      expect(within(rightPane).getByText(/나누지 않고 한 보고서에 여러 사건을 그대로 두어도 정상 흐름/)).toBeInTheDocument();

      // 거부하면 카드가 사라지고 두 사건은 한 보고서에 그대로 남는다
      fireEvent.click(within(rightPane).getAllByRole('button', { name: '거부' })[0]);
      await waitFor(() => {
        expect(within(rightPane).queryByText('보고서 분리 제안')).not.toBeInTheDocument();
      });
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('저혈당');
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('횡문근융해');

      // 쌍별 평가는 합치지 않고 각자의 등급과 중대성을 보여 준다
      expect(within(rightPane).getByText(/쌍별 평가 \(2건\)/)).toBeInTheDocument();
      const pairList = rightPane.querySelector('.pair-eval-list')!;
      expect(pairList.textContent).toContain('Certain');
      expect(pairList.textContent).toContain('Possible');
      expect(pairList.textContent).toContain('중대 (의학적으로 중요)');
      expect(pairList.textContent).toContain('비중대');

      // 재리뷰를 돌려도 거부한 제안은 같은 요약으로 다시 쌓이지 않는다
      const callsBeforeReReview = chat.mock.calls.length;
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      fireEvent.click(await screen.findByRole('button', { name: '미확인 상태로 리뷰' }));
      await waitFor(() => {
        expect(chat.mock.calls.length).toBe(callsBeforeReReview + 1);
      });
      // 리뷰가 완전히 끝난 뒤에도 카드는 다시 나타나지 않는다
      await waitFor(() => {
        expect(within(rightPane).getByRole('button', { name: '자동 판정' })).toBeEnabled();
      });
      expect(within(rightPane).queryByText('보고서 분리 제안')).not.toBeInTheDocument();
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('횡문근융해');
    } finally {
      chat.mockRestore();
    }
  });

  test('리뷰 중 거부한 확인 제안을 늦은 리뷰 결과가 되살리지 않는다', async () => {
    const reviewReply =
      '```adr-update\n' +
      JSON.stringify({
        title: '합성 다중 사례 (리뷰 중 거부)',
        adrRows: [
          { term: '저혈당', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)' },
          { term: '횡문근융해', startDate: '2026-11-05', outcome: '회복중', sae: '비중대' },
        ],
        suspectRows: [
          { drug: '합성의심약C 10mg PO', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여하지 않음' },
          { drug: '합성의심약D 40mg PO', startDate: '2026-11-01', endDate: '2026-11-05', action: '투여중지', rechallenge: '재투여하지 않음' },
        ],
        reportSplit: {
          reason: '서로 다른 진단의 이상반응이라 사건별 보고서를 제안함',
          events: [
            { term: '저혈당', drug: '합성의심약C 10mg PO' },
            { term: '횡문근융해', drug: '합성의심약D 40mg PO' },
          ],
        },
      }) +
      '\n```';
    let finishSecondReview!: (result: tauriBridge.LlmChatSafeResult) => void;
    const chat = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } })
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecondReview = resolve; }));
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '합성의심약 투여 후 저혈당과 횡문근융해가 각각 발생하였다. 합성의심약C와 합성의심약D 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument());
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      fireEvent.click(await screen.findByRole('button', { name: '미확인 상태로 리뷰' }));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));

      fireEvent.click(within(rightPane).getAllByRole('button', { name: '거부' })[0]);
      await waitFor(() => {
        expect(within(rightPane).queryByText('보고서 분리 제안')).not.toBeInTheDocument();
      });

      await act(async () => {
        finishSecondReview({
          ok: true,
          data: { reply: reviewReply, providerUsed: 'test', phiMasked: false },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(within(rightPane).getByRole('button', { name: '자동 판정' })).toBeEnabled());

      expect(within(rightPane).queryByText('보고서 분리 제안')).not.toBeInTheDocument();
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('저혈당');
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('횡문근융해');
    } finally {
      chat.mockRestore();
    }
  });
  test('모호한 정리 요청은 모델 호출 없이 선택 카드를 만들고 확정한 읽기 전용 요청만 전송한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '채팅에만 세 줄로 정리했습니다.', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '수정되면 안 되는 합성 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const card = await screen.findByTestId('chat-choice-card');
      expect(send).not.toHaveBeenCalled();
      const choices = within(card).getAllByRole('radio');
      expect(choices[0]).toHaveAccessibleName('채팅에서 세 줄로 요약');
      expect(choices[1]).toHaveAccessibleName('현재 보고서의 본문 초안 제안');
      expect(choices[choices.length - 1]).toHaveAccessibleName('직접 입력');
      expect(choices[0]).toBeChecked();

      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(
        '현재 보고서 내용을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.'
      );
      expect(await screen.findByText('채팅에만 세 줄로 정리했습니다.')).toBeInTheDocument();
      expect(editor.textContent).toBe('수정되면 안 되는 합성 본문');
    } finally {
      send.mockRestore();
    }
  });

  test('직접 입력은 빈 값과 한글 조합 중 Enter를 무시하고 작성 문장을 그대로 전송한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '직접 요청만 반영한 답변', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const card = await screen.findByTestId('chat-choice-card');

      fireEvent.click(within(card).getByRole('radio', { name: '직접 입력' }));
      const customInput = within(card).getByRole('textbox', { name: '직접 입력 문장' }) as HTMLTextAreaElement;
      await waitFor(() => expect(customInput).toHaveFocus());
      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      expect(send).not.toHaveBeenCalled();

      const customRequest = '규칙은 그대로 두고 시간순으로 정리해서 채팅에만 보여줘.';
      fireEvent.change(customInput, { target: { value: customRequest } });
      fireEvent.click(within(card).getByRole('radio', { name: '채팅에서 세 줄로 요약' }));
      fireEvent.click(within(card).getByRole('radio', { name: '직접 입력' }));
      expect(within(card).getByRole('textbox', { name: '직접 입력 문장' })).toHaveValue(
        customRequest
      );
      fireEvent.keyDown(within(card).getByRole('textbox', { name: '직접 입력 문장' }), {
        key: 'Enter',
        keyCode: 229,
        nativeEvent: { isComposing: true },
      });
      expect(send).not.toHaveBeenCalled();

      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(customRequest);
      const savedRules = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}')
        .reportConfig.customRules as unknown[];
      expect(savedRules).toEqual([]);
    } finally {
      send.mockRestore();
    }
  });

  test('본문 초안 선택은 채팅에 초안을 제안하고 현재 문서를 수정하지 않는다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '제안 초안: 합성 본문입니다.', providerUsed: 'test', phiMasked: false },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '기존 합성 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '이거 정리해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      const card = await screen.findByTestId('chat-choice-card');

      fireEvent.click(within(card).getByRole('radio', { name: '현재 보고서의 본문 초안 제안' }));
      fireEvent.click(within(card).getByRole('button', { name: '선택한 요청 보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].userPrompt).toBe(
        '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.'
      );
      expect(await screen.findByText('제안 초안: 합성 본문입니다.')).toBeInTheDocument();
      expect(editor.textContent).toBe('기존 합성 본문');
    } finally {
      send.mockRestore();
    }
  });

  test('과거 요청을 편집하면 원본 대화와 적용된 문서를 남기고 직전 기록만 쓴 새 버전을 만든다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(async ({ userPrompt }) => {
      if (userPrompt === '첫 번째 요청') {
        return { ok: true, data: { reply: '첫 응답 OLD_RESPONSE', providerUsed: 'test', phiMasked: false } };
      }
      if (userPrompt === '두 번째 요청') {
        return { ok: true, data: { reply: '둘째 응답 LATER_RESPONSE', providerUsed: 'test', phiMasked: false } };
      }
      return { ok: true, data: { reply: '수정 응답 NEW_RESPONSE', providerUsed: 'test', phiMasked: false } };
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '첫 번째 요청';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('첫 응답 OLD_RESPONSE')).toBeInTheDocument();
      composer.textContent = '두 번째 요청';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('둘째 응답 LATER_RESPONSE')).toBeInTheDocument();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '현재 적용된 수정';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      composer.textContent = '작성 중이던 메시지';
      fireEvent.click(screen.getByRole('button', { name: '첫 번째 요청 수정해서 다시 요청' }));
      expect(composer.textContent).toBe('첫 번째 요청');
      fireEvent.click(screen.getByRole('button', { name: '편집 취소' }));
      expect(composer.textContent).toBe('작성 중이던 메시지');
      expect(screen.getByText('첫 응답 OLD_RESPONSE')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '첫 번째 요청 수정해서 다시 요청' }));
      composer.textContent = '바뀐 첫 번째 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].userPrompt).toBe('바뀐 첫 번째 질문');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('OLD_RESPONSE');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('두 번째 요청');
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('LATER_RESPONSE');
      expect(await screen.findByText('수정 응답 NEW_RESPONSE')).toBeInTheDocument();
      expect(screen.queryByText('첫 응답 OLD_RESPONSE')).not.toBeInTheDocument();
      expect(editor.textContent).toBe('현재 적용된 수정');

      const savedThreads = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}').chatThreads as Array<{
        title: string;
        parentThreadId?: string;
        messages: Array<{ text: string }>;
      }>;
      expect(savedThreads).toHaveLength(2);
      expect(savedThreads.some((thread) => thread.title === '첫 번째 요청')).toBe(true);
      expect(savedThreads.some((thread) => thread.parentThreadId && thread.title === '수정본 · 바뀐 첫 번째 질문')).toBe(true);
      expect(savedThreads.find((thread) => thread.title === '첫 번째 요청')?.messages.map((message) => message.text)).toEqual([
        '첫 번째 요청',
        '첫 응답 OLD_RESPONSE',
        '두 번째 요청',
        '둘째 응답 LATER_RESPONSE',
      ]);
    } finally {
      send.mockRestore();
    }
  });

  test('실행 중에 과거 요청을 편집해 다시 보내면 이전 작업을 취소하고 늦은 문서 반영을 막는다', async () => {
    let finishOld!: (result: tauriBridge.LlmChatSafeResult) => void;
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementation(({ userPrompt }) => {
      if (userPrompt === '과거 명확한 질문') {
        return Promise.resolve({
          ok: true,
          data: { reply: '첫 응답', providerUsed: 'test', phiMasked: false },
        });
      }
      if (userPrompt === '보고서 본문을 새로 작성해줘') {
        return new Promise((resolve) => {
          finishOld = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        data: { reply: '새 질문 응답', providerUsed: 'test', phiMasked: false },
      });
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '기존 적용 본문';
      fireEvent.input(editor);
      fireEvent.blur(editor);
      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '과거 명확한 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      expect(await screen.findByText('첫 응답')).toBeInTheDocument();
      composer.textContent = '보고서 본문을 새로 작성해줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '과거 명확한 질문 수정해서 다시 요청' }));
      composer.textContent = '바뀐 빠른 질문';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[1][0].signal?.aborted).toBe(true);
      expect(await screen.findByText('새 질문 응답')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument());

      await act(async () => {
        finishOld({
          ok: true,
          data: {
            reply: '```adr-update\n{"detail":"늦게 도착한 응답이 적용되면 안 됨"}\n```',
            providerUsed: 'test',
            phiMasked: false,
          },
        });
      });
      expect(editor.textContent).toBe('기존 적용 본문');
      expect(screen.queryByText(/늦게 도착한 응답이 적용되면 안 됨/)).not.toBeInTheDocument();
    } finally {
      send.mockRestore();
    }
  });

  test('첨부가 있던 과거 메시지를 편집할 때 파일 내용이 저장되지 않았음을 알린다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"detail":"첨부 기반 합성 본문"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    try {
      const { container } = render(<App />);
      openNewBlankInEditor();
      const fileInput = container.querySelector('input[type="file"][accept*=".txt"]') as HTMLInputElement;
      const file = new File(['합성 첨부 내용'], 'synthetic-note.txt', { type: 'text/plain' });
      Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue('합성 첨부 내용') });
      fireEvent.change(fileInput, { target: { files: [file] } });
      await screen.findByText('파일: synthetic-note.txt');

      const composer = container.querySelector('#chatInput') as HTMLDivElement;
      composer.textContent = '첨부와 함께 확인';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: '첨부와 함께 확인 수정해서 다시 요청' }));

      const notice = screen.getByRole('region', { name: '메시지 편집' });
      expect(notice).toHaveTextContent('파일: synthetic-note.txt');
      expect(notice).toHaveTextContent('파일 내용은 저장되지 않았어요');
      expect(notice).toHaveTextContent('다시 첨부하거나 첨부 없이 요청');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  test('문헌 조회 시 괄호 안 영문 성분명과 kpicQuery를 보존해 전달한다', async () => {
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([{
      drug: 'daratumumab (PubMed)',
      role: '3순위 · PubMed (NCBI)',
      status: '학술 문헌',
      quote: 'Synthetic daratumumab infusion reaction study (Blood, 2024)',
      sourceLabel: 'PubMed 12345678 ↗',
      url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/',
    }]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '문헌 조회' }));
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      expect(lookup).toHaveBeenCalledWith(
        '다잘렉스주',
        'daratumumab',
        undefined,
        '주입관련반응',
        undefined
      );
      expect(await within(rightPane).findByText('Synthetic daratumumab infusion reaction study (Blood, 2024)')).toBeInTheDocument();
    } finally {
      lookup.mockRestore();
    }
  });

  test('리뷰 경로 A: 의심약이 있으면 문헌을 먼저 조회해 AI 프롬프트에 주입하고 새 의심약만 추가 조회한다', async () => {
    const callOrder: string[] = [];
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe')
      .mockImplementationOnce(async (drugName) => {
        callOrder.push(`lit:${drugName}`);
        return [{
          drug: 'daratumumab (PubMed)',
          role: '3순위 · PubMed (NCBI)',
          status: '학술 문헌',
          quote: 'First-dose infusion reactions occur in 37% (Blood, 2024)',
          sourceLabel: 'PubMed 88887777 ↗',
          url: 'https://pubmed.ncbi.nlm.nih.gov/88887777/',
        }];
      })
      .mockImplementationOnce(async (drugName) => {
        callOrder.push(`lit:${drugName}`);
        return [{
          drug: 'ceftriaxone (PubMed)',
          role: '3순위 · PubMed (NCBI)',
          status: '학술 문헌',
          quote: 'Ceftriaxone hypersensitivity reaction (Ann Allergy, 2023)',
          sourceLabel: 'PubMed 99990000 ↗',
          url: 'https://pubmed.ncbi.nlm.nih.gov/99990000/',
        }];
      });
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(async ({ systemPrompt }) => {
      callOrder.push('ai');
      expect(systemPrompt).toContain('[조회된 공식 문헌 근거]');
      expect(systemPrompt).toContain('First-dose infusion reactions occur in 37% (Blood, 2024)');
      return {
        ok: true,
        data: {
          reply: '```adr-update\n{"opinion":"PubMed 88887777 근거 기반 검토의견","suspectRows":[{"drug":"다잘렉스주 100mg/5mL (Daratumumab · IV)","kpicQuery":"다잘렉스주","dose":"8.8","freq":"1","interval":"7","startDate":"2026-05-21","endDate":"2026-05-21","indication":"다발성골수종","action":"용량변경없음","rechallenge":"재투여함 - 재발 안됨"},{"drug":"세프트리악손주 (Ceftriaxone · IV)","dose":"2","freq":"1","interval":"1","startDate":"2026-05-21","endDate":"2026-05-21","indication":"감염 예방","action":"투여중지","rechallenge":"재투여하지 않음"}]}\n```',
          providerUsed: 'test',
          phiMasked: false,
        },
      };
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
      expect(callOrder).toEqual(['lit:다잘렉스주', 'ai', 'lit:세프트리악손주']);
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      expect(await within(rightPane).findByText('First-dose infusion reactions occur in 37% (Blood, 2024)')).toBeInTheDocument();
      expect(await within(rightPane).findByText('Ceftriaxone hypersensitivity reaction (Ann Allergy, 2023)')).toBeInTheDocument();
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('리뷰 경로 B: 표가 비어 있는 새 보고서는 AI가 의심약을 먼저 추출한 뒤 문헌을 조회한다', async () => {
    const callOrder: string[] = [];
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockImplementationOnce(async ({ systemPrompt }) => {
      callOrder.push('ai');
      expect(systemPrompt).not.toContain('[조회된 공식 문헌 근거]');
      return {
        ok: true,
        data: {
          reply: '```adr-update\n{"opinion":"합성 빈표 리뷰 의견","adrRows":[{"term":"발진","startDate":"2026-12-01","endDate":"","outcome":"회복중","sae":"비중대","action":"투여중지"}],"suspectRows":[{"drug":"아세트아미노펜정 (Acetaminophen · PO)","dose":"1","freq":"1","interval":"1","startDate":"2026-12-01","endDate":"2026-12-01","indication":"발열","action":"투여중지","rechallenge":"재투여하지 않음"}]}\n```',
          providerUsed: 'test',
          phiMasked: false,
        },
      };
    });
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementationOnce(async (drugName, genericEn) => {
      callOrder.push(`lit:${drugName}:${genericEn}`);
      return [{
        drug: 'acetaminophen (PubMed)',
        role: '3순위 · PubMed (NCBI)',
        status: '학술 문헌',
        quote: 'Acetaminophen rash case (Clin Pharm, 2024)',
        sourceLabel: 'PubMed 55554444 ↗',
        url: 'https://pubmed.ncbi.nlm.nih.gov/55554444/',
      }];
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      openNewBlankInEditor();
      const detail = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detail.textContent = '아세트아미노펜 복용 후 발진 발생';
      fireEvent.blur(detail);
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      expect(callOrder).toEqual(['ai', 'lit:아세트아미노펜정:acetaminophen']);
      expect(await within(rightPane).findByText('Acetaminophen rash case (Clin Pharm, 2024)')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('문헌 선조회 단계에서 작업을 중단하면 AI 호출 없이 멈춘다', async () => {
    let finishLookup: (items: LiteratureItem[] | null) => void = () => {};
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishLookup = resolve; }),
    );
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe');
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: '작업 중단' }));
      await act(async () => {
        finishLookup([]);
        await Promise.resolve();
      });
      expect(chat).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
    }
  });

  test('검토의견에 PMID·DOI가 있으면 인용 감사를 실행하고 원문은 수정하지 않으며 재확인 버튼으로 다시 점검한다', async () => {
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"근거 문헌 PMID: 11111111, PMID: 22222222, PMID: 99999999 및 10.1056/synthetic.2024 참고"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const audit = vi.spyOn(tauriBridge, 'auditCitationsSafe')
      .mockResolvedValueOnce([
        {
          raw: 'PMID: 11111111',
          kind: 'pmid',
          normalizedId: '11111111',
          status: 'ok',
          resolvedTitle: 'Daratumumab infusion reaction study',
          resolvedYear: '2024',
          url: 'https://pubmed.ncbi.nlm.nih.gov/11111111/',
          reason: '공식 서지 DB에서 실존 문헌과 문맥을 확인했습니다.',
          checkedAt: '2026-12-01T00:00:00Z',
        },
        {
          raw: 'PMID: 22222222',
          kind: 'pmid',
          normalizedId: '22222222',
          status: 'mismatch',
          resolvedTitle: 'Unrelated dietary study',
          resolvedYear: '2021',
          url: 'https://pubmed.ncbi.nlm.nih.gov/22222222/',
          reason: '문헌 제목에서 사례의 의심약 또는 이상반응 관련 키워드가 확인되지 않습니다.',
          checkedAt: '2026-12-01T00:00:00Z',
        },
        {
          raw: 'PMID: 99999999',
          kind: 'pmid',
          normalizedId: '99999999',
          status: 'fabricated',
          url: 'https://pubmed.ncbi.nlm.nih.gov/99999999/',
          reason: 'PubMed에서 PMID 99999999 문헌을 찾을 수 없습니다.',
          checkedAt: '2026-12-01T00:00:00Z',
        },
      ])
      .mockResolvedValueOnce([
        {
          raw: '10.1056/synthetic.2024',
          kind: 'doi',
          normalizedId: '10.1056/synthetic.2024',
          status: 'unverified',
          url: 'https://doi.org/10.1056/synthetic.2024',
          reason: 'CrossRef 응답을 확인할 수 없어 추후 다시 확인해야 합니다.',
          checkedAt: '2026-12-01T00:01:00Z',
        },
      ]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));

      await waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
      const auditRegion = await screen.findByRole('region', { name: '검토의견 인용 확인' });
      expect(within(auditRegion).getByText('확인됨')).toBeInTheDocument();
      expect(within(auditRegion).getByText('불일치')).toBeInTheDocument();
      expect(within(auditRegion).getByText('미존재 (환각 의심)')).toBeInTheDocument();
      expect(within(auditRegion).getByText('Daratumumab infusion reaction study (2024)')).toBeInTheDocument();
      expect(screen.getByTestId('opinion-editor')).toHaveTextContent(
        '근거 문헌 PMID: 11111111, PMID: 22222222, PMID: 99999999 및 10.1056/synthetic.2024 참고',
      );

      fireEvent.click(within(auditRegion).getByRole('button', { name: '인용 다시 확인' }));
      await waitFor(() => expect(audit).toHaveBeenCalledTimes(2));
      expect(await within(auditRegion).findByText('확인 불가')).toBeInTheDocument();
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
      audit.mockRestore();
    }
  });

  test('검토의견과 본문에 PMID·DOI가 없으면 인용 감사를 호출하지 않고 감사 영역을 숨긴다', async () => {
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"인용 식별자가 없는 일반 합성 검토의견"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const audit = vi.spyOn(tauriBridge, 'auditCitationsSafe');
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));

      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('인용 식별자가 없는 일반 합성 검토의견'));
      expect(audit).not.toHaveBeenCalled();
      expect(screen.queryByRole('region', { name: '검토의견 인용 확인' })).not.toBeInTheDocument();
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
      audit.mockRestore();
    }
  });

  test('자세한 설정 AI 탭에서 전송 전 마스킹 확인창 토글과 현재 보고서 마스킹 미리보기·추가 단어를 지원한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    fireEvent.click(screen.getByRole('button', { name: '설정' }));
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    const settingsModal = screen.getByTestId('detailed-settings-modal');
    expect(within(settingsModal).getByRole('checkbox', { name: '외부 AI 전송 전 마스킹 대상 확인창 표시' })).toBeInTheDocument();

    fireEvent.click(within(settingsModal).getByRole('button', { name: '현재 보고서 마스킹 미리보기' }));
    const phiModal = await screen.findByTestId('phi-confirm-modal');
    expect(within(phiModal).getByText('박OO')).toBeInTheDocument();
    expect(within(phiModal).getByText('2405-8831')).toBeInTheDocument();

    const extraInput = within(phiModal).getByLabelText('추가로 가릴 단어');
    fireEvent.change(extraInput, { target: { value: '합성병원' } });
    fireEvent.click(within(phiModal).getByRole('button', { name: '추가' }));
    expect(within(phiModal).getByText('합성병원')).toBeInTheDocument();

    fireEvent.click(within(phiModal).getByRole('button', { name: '닫기' }));
    expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument();
  });

  test('전송 전 마스킹 확인이 켜진 클라우드 제공자는 취소 시 AI를 호출하지 않고 확인 시 추가 단어를 전달한다', async () => {
    window.localStorage.setItem(
      'adr_note_settings_v1',
      JSON.stringify({
        onboardingDone: true,
        llmConfig: {
          provider: 'openAiApi',
          maskPhiForCloud: true,
          confirmPhiBeforeSend: true,
        },
      })
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"합성 확인 통과 검토의견"}\n```',
        providerUsed: 'OpenAiApi',
        phiMasked: true,
      },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      const cancelModal = await screen.findByTestId('phi-confirm-modal');
      fireEvent.click(within(cancelModal).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument());
      expect(chat).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      const confirmModal = await screen.findByTestId('phi-confirm-modal');
      fireEvent.change(within(confirmModal).getByLabelText('추가로 가릴 단어'), { target: { value: '합성병원' } });
      fireEvent.click(within(confirmModal).getByRole('button', { name: '추가' }));
      fireEvent.click(within(confirmModal).getByRole('button', { name: '마스킹 적용 후 전송' }));

      await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
      expect(chat.mock.calls[0][0].extraMaskTerms).toEqual(['합성병원']);
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('전송 전 마스킹 확인이 켜져 있어도 Ollama 로컬 제공자는 확인창 없이 바로 전송한다', async () => {
    window.localStorage.setItem(
      'adr_note_settings_v1',
      JSON.stringify({
        onboardingDone: true,
        llmConfig: {
          provider: 'ollamaLocal',
          maskPhiForCloud: true,
          confirmPhiBeforeSend: true,
        },
      })
    );
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"로컬 즉시 전송 검토의견"}\n```',
        providerUsed: 'OllamaLocal',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('phi-confirm-modal')).not.toBeInTheDocument();
      expect(chat.mock.calls[0][0].extraMaskTerms).toEqual([]);
    } finally {
      lookup.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('리뷰 패널의 KAERS / ICH E2B(R3) 보고 완성도 감사 카드가 충족·부분·누락과 원문 근거를 표시하고 도우미 버튼 수를 유지한다', async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    loadSamplesAndOpenFirstFromHome();

    expect(screen.getAllByRole('button', { name: 'KAERS 8탭 도우미' })).toHaveLength(1);
    const auditSection = screen.getByRole('region', { name: 'KAERS / ICH E2B(R3) 보고 완성도 감사' });
    expect(within(auditSection).getByText(/완성도 \d+%/)).toBeInTheDocument();
    expect(within(auditSection).getByText(/충족 \d+/)).toBeInTheDocument();

    fireEvent.click(within(auditSection).getByRole('button', { name: '전체 (8)' }));
    expect(within(auditSection).getByText('식별 가능한 환자 정보')).toBeInTheDocument();
    expect(within(auditSection).getByText('이상사례명 · MedDRA · 중대성')).toBeInTheDocument();
    expect(within(auditSection).getByText(/근거 위치: 1\. 환자 정보 표/)).toBeInTheDocument();
  });

  test('빈 문서 리뷰에서 KAERS 필수 누락을 표시하고 항목 이동으로 표 입력칸에 초점을 옮긴 뒤 실시간 반영한다', async () => {
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

      const auditSection = await screen.findByRole('region', { name: 'KAERS / ICH E2B(R3) 보고 완성도 감사' });
      expect(within(auditSection).getByText('필수 누락 4건')).toBeInTheDocument();
      expect(within(auditSection).getAllByText('MISSING · 누락').length).toBeGreaterThanOrEqual(4);

      fireEvent.click(within(auditSection).getByRole('button', { name: '이상사례명 · MedDRA · 중대성 이동' }));
      const addAdrBtn = screen.getByRole('button', { name: '+ 이상반응 행 추가' });
      expect(addAdrBtn).toHaveFocus();

      fireEvent.click(addAdrBtn);
      const adrTermInput = screen.getByLabelText('이상반응명 1');
      fireEvent.change(adrTermInput, { target: { value: '두드러기' } });
      await waitFor(() => {
        expect(within(auditSection).getByText('필수 누락 3건')).toBeInTheDocument();
      });
    } finally {
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('복잡한 EMR 장문 붙여넣기 접기, 마크다운 표·복사, 임상 비율 배제 및 빈칸·날짜 동시 조회가 동작한다', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: [
          '핵심 요약 표입니다.',
          '',
          '| 항목 | 수치 | 날짜 |',
          '| --- | --- | --- |',
          '| BP | 85/50 | 26.11.03 |',
          '| 통증 | VAS 4/10 | 11/4 |',
        ].join('\n'),
        providerUsed: 'test',
        phiMasked: true,
      },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      const messyNarrative = [
        '[합성 응급실 경과기록]',
        '26.11.03 내원 당시 BP 85/50 mmHg, VAS 4/10 측정.',
        '가상약 알파 1/2정 투여 후 11/4 두드러기 및 소양감 악화 소견 보임.',
        '병용약 가상약 베타는 유지하였고 추가 경과 관찰 예정.',
        '기타 합성 검사 수치는 안정 범위로 유지되며 재투여는 보류함.',
      ].join('\n');
      editor.textContent = messyNarrative;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두드러기' } });
      fireEvent.change(screen.getByLabelText('이상반응 발현일 1'), { target: { value: '2026-11-05' } });

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = `${messyNarrative}\n이 내용 채팅에서만 표로 요약해줘. 보고서는 수정하지 마.`;
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const toggleBtn = await screen.findByRole('button', { name: '원문 전체 보기' });
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggleBtn);
      expect(screen.getByRole('button', { name: '접기' })).toHaveAttribute('aria-expanded', 'true');

      const mdTable = await waitFor(() => container.querySelector('.md-table'));
      expect(mdTable).not.toBeNull();
      expect(within(mdTable as HTMLElement).getByText('85/50')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '응답 복사' }));
      expect(writeText).toHaveBeenCalledTimes(1);

      composer.textContent = '빈칸이랑 날짜 불일치 둘 다 확인해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      expect(await screen.findByText(/확인이 필요한 날짜 차이/)).toBeInTheDocument();
      const chatPane = container.querySelector('.chat-pane') as HTMLElement;
      expect(within(chatPane).getByText(/표에는 2026-11-05/)).toBeInTheDocument();
      expect(within(chatPane).queryByText(/4월 10일/)).not.toBeInTheDocument();
      expect(within(chatPane).queryByText(/1월 2일/)).not.toBeInTheDocument();
      expect(within(chatPane).getByRole('button', { name: '이상반응 1 · 발현일 칸으로 이동' })).toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  test('문헌 일부 조회 실패 시 실패한 조회만 재시도 버튼으로 누락 약물만 다시 조회한다', async () => {
    let alphaAttempts = 0;
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementation(async (drugName) => {
      if (drugName.includes('알파') || drugName.includes('alpha')) {
        alphaAttempts += 1;
        if (alphaAttempts === 1) {
          throw new Error('synthetic lookup timeout');
        }
        return [
          {
            drug: '알파가상약',
            role: '의심약',
            status: '관련 보고',
            quote: 'Alpha excerpt recovered.',
            sourceLabel: 'PubMed · 2025',
            url: 'https://pubmed.ncbi.nlm.nih.gov/9990001/',
          } satisfies LiteratureItem,
        ];
      }
      return [
        {
          drug: '베타가상약',
          role: '의심약',
          status: '라벨 기재',
          quote: 'Beta excerpt ok.',
          sourceLabel: 'OpenFDA · 2024',
          url: 'https://open.fda.gov/beta',
        } satisfies LiteratureItem,
      ];
    });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두드러기' } });
      fireEvent.change(screen.getByLabelText('이상반응 발현일 1'), { target: { value: '2026-11-04' } });

      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '알파가상약' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 2'), { target: { value: '베타가상약' } });

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
      const chatPane = document.getElementById('chatPane') as HTMLElement;
      await waitFor(() => {
        expect(within(chatPane).getByText(/리뷰 완료/)).toBeInTheDocument();
      }, { timeout: 3000 });
      const retryBtn = await within(chatPane).findByRole('button', { name: '실패한 조회만 재시도' });
      expect(within(chatPane).getByText(/조회 실패: 알파가상약/)).toBeInTheDocument();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const betaCountBefore = within(rightPane).getAllByText('Beta excerpt ok.').length;
      expect(betaCountBefore).toBeGreaterThanOrEqual(1);

      fireEvent.click(retryBtn);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: '실패한 조회만 재시도' })).not.toBeInTheDocument();
      });
      expect(lookup).toHaveBeenCalledTimes(3);
      expect(await within(rightPane).findByText('Alpha excerpt recovered.')).toBeInTheDocument();
      expect(within(rightPane).getAllByText('Beta excerpt ok.')).toHaveLength(betaCountBefore);
    } finally {
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('리뷰 진행 중 문헌 제외를 지시하면 규칙 저장 없이 남은 문헌 조회만 건너뛰고 검토를 완료한다', async () => {
    const resolvers: Array<(items: LiteratureItem[] | null) => void> = [];
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementation(
      () => new Promise<LiteratureItem[] | null>((resolve) => { resolvers.push(resolve); })
    );
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두드러기' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '가상약 알파' } });

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '잠깐, 문헌은 빼줘';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      expect(
        await screen.findByText(/진행 중인 리뷰에서 남은 문헌 조회를 제외하고 AI·규칙 검토를 계속합니다/)
      ).toBeInTheDocument();
      expect(
        await screen.findByText(/사용자 요청에 따라 남은 문헌 조회를 제외하고 AI·규칙 검토를 완료했습니다/)
      ).toBeInTheDocument();
      expect(screen.queryByText(/작성 규칙에 추가/)).not.toBeInTheDocument();
    } finally {
      resolvers.forEach((resolve) => resolve(null));
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('제안 카드는 생성 시점의 제안 ID에 고정되어 앞 제안이 적용돼도 두 번째 번호가 밀리지 않고 되돌릴 수 있다', async () => {
    const response = '```adr-update\n' + JSON.stringify({
      edits: [
        { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기 1' },
        { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기 2' },
        { orig: '평가안됨', sugg: '평가 안 됨', type: 'spell', desc: '띄어쓰기 3' },
      ],
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: response, providerUsed: 'test', phiMasked: true } })
      .mockResolvedValue({ ok: false, offlinePreview: false, error: '후속 조작은 AI를 호출하면 안 됩니다' });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성 기록: 추적보고 및 확인후 평가안됨.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '첨삭까지' }));
      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '첨삭 제안 만들어줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      const applyCard1 = await screen.findByRole('button', { name: '제안 1 적용: 추적보고 → 추적 보고' });
      expect(screen.getByRole('button', { name: '제안 2 적용: 확인후 → 확인 후' })).toBeInTheDocument();
      fireEvent.click(applyCard1);
      await waitFor(() => expect(applyCard1).toBeDisabled());
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      await waitFor(() => expect(editor.textContent).toContain('추적 보고'));

      composer.textContent = '두 번째 것만 적용해줘.';
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));
      await waitFor(() => expect(editor.textContent).toContain('확인 후'));
      expect(editor.textContent).toContain('평가안됨');
      expect(editor.textContent).not.toContain('평가 안 됨');

      const undoButtons = screen.getAllByRole('button', { name: '되돌리기' });
      fireEvent.click(undoButtons[undoButtons.length - 1]);
      await waitFor(() => expect(editor.textContent).toContain('확인후'));
      expect(editor.textContent).toContain('추적 보고');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });

  test('리뷰 패널은 인과성·중증도 판정 카드를 최상단에 두고 동일 약물 쌍별 그룹·인라인 분리 제안·상시 변동 조건·통합 점검 카드를 렌더링한다', async () => {
    const splitResponse = '```adr-update\n' + JSON.stringify({
      causality: { who: 'Possible (가능함)', kor: '가능함 (Possible)', kaersBox: '유해사례 보고', emrBox: 'EMR 확인 필요' },
      reportSplit: {
        recommended: true,
        reason: '서로 다른 임상 발현 사건으로 분리 보고 가능',
        events: [
          { term: '합성 저혈압', drug: '합성약 알파 50mg' },
          { term: '합성 오심', drug: '합성약 알파 50mg' },
        ],
      },
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: splitResponse, providerUsed: 'test', phiMasked: true },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 저혈압' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 2'), { target: { value: '합성 오심' } });

      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '합성약 알파 50mg' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 병용약 추가' }));
      fireEvent.change(screen.getByLabelText('병용약명 1'), { target: { value: '합성 병용약' } });
      fireEvent.change(screen.getByLabelText('병용약 비고 1'), { target: { value: '상호작용·감별 주의' } });

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => {
        expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument();
      });

      const causalityCard = container.querySelector('.review-causality-card') as HTMLElement;
      const checkCard = within(rightPane).getByRole('region', { name: 'KAERS / ICH E2B(R3) 보고 완성도 감사' });
      expect(causalityCard).not.toBeNull();
      expect(causalityCard.compareDocumentPosition(checkCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const endingCard = within(rightPane).getByText('확인 상태 검토 필요').closest('.card') as HTMLElement;
      expect(checkCard.compareDocumentPosition(endingCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      expect(within(causalityCard).getAllByText('합성약 알파 50mg')).toHaveLength(1);
      expect(within(causalityCard).getByText('2건')).toBeInTheDocument();
      expect(within(causalityCard).getByText('보고서 분리 제안')).toBeInTheDocument();
      expect(within(causalityCard).getByText(/판단 기준별 변동 조건/)).toBeInTheDocument();

      expect(within(checkCard).getByText('선생님, 아래 항목을 한 번 확인해 보세요')).toBeInTheDocument();
      expect(within(checkCard).queryByText('추가 확인이 필요한 누락 사항이 없습니다.')).not.toBeInTheDocument();
    } finally {
      send.mockRestore();
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('참고 문헌 근거 카드는 약품당 한 카드로 묶이고 기본 접힘 상태에서 클릭으로 펼쳐 본문·복사를 표시한다', async () => {
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementation(async (drugName) => {
      if (drugName.includes('알파')) {
        return [
          {
            drug: '알파가상약',
            role: '1순위 의심약',
            status: '라벨 기재 확인',
            quote: 'Alpha label synthetic note.',
            sourceLabel: 'OpenFDA · 2025',
            url: 'https://open.fda.gov/alpha',
          },
          {
            drug: '알파가상약',
            role: '1순위 의심약',
            status: '증례 보고 확인',
            quote: 'Alpha PubMed synthetic report.',
            sourceLabel: 'PubMed · 2024',
            url: 'https://pubmed.ncbi.nlm.nih.gov/9990002/',
          },
        ];
      }
      return [
        {
          drug: '베타가상약',
          role: '병용약',
          status: '보조 근거',
          quote: 'Beta synthetic interaction note.',
          sourceLabel: 'MFDS · 2024',
          url: 'https://nedrug.mfds.go.kr/beta',
        },
      ];
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 두드러기' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '알파가상약' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 2'), { target: { value: '베타가상약' } });

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => {
        expect(within(rightPane).getByText('Alpha label synthetic note.')).toBeInTheDocument();
      });

      const drugGroups = Array.from(container.querySelectorAll('#rightPane details.lit-drug-group')) as HTMLDetailsElement[];
      expect(drugGroups).toHaveLength(2);
      expect(within(drugGroups[0]).getByText('알파가상약')).toBeInTheDocument();
      expect(within(drugGroups[0]).getByText('2건')).toBeInTheDocument();
      expect(drugGroups[0].open).toBe(false);
      expect(within(drugGroups[1]).getByText('베타가상약')).toBeInTheDocument();
      expect(within(drugGroups[1]).getByText('1건')).toBeInTheDocument();
      expect(drugGroups[1].open).toBe(false);

      fireEvent.click(drugGroups[0].querySelector('summary') as HTMLElement);
      expect(drugGroups[0].open).toBe(true);
      expect(within(drugGroups[0]).getByText('Alpha PubMed synthetic report.')).toBeInTheDocument();
      expect(within(drugGroups[0]).getAllByTitle('문헌 인용 복사')).toHaveLength(2);
    } finally {
      evaluate.mockRestore();
      lookup.mockRestore();
    }
  });

  test('예시 사례 c1에서 동일 제품·성분 문헌(KPIC + DailyMed)이 제품명 카드 1건(2건)으로 통합된다', async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: '예시 사례 불러오기' })).toBeInTheDocument());
    loadSamplesAndOpenFirstFromHome();

    const drugGroups = Array.from(container.querySelectorAll('#rightPane details.lit-drug-group')) as HTMLDetailsElement[];
    expect(drugGroups).toHaveLength(2);
    expect(within(drugGroups[0]).getByText('다잘렉스주 100mg/5mL (Daratumumab · IV)')).toBeInTheDocument();
    expect(within(drugGroups[0]).getByText('2건')).toBeInTheDocument();
    expect(within(drugGroups[1]).getByText('벨케이드주 3.5mg (Bortezomib · SC)')).toBeInTheDocument();
    expect(within(drugGroups[1]).getByText('1건')).toBeInTheDocument();

    fireEvent.click(drugGroups[0].querySelector('summary') as HTMLElement);
    expect(within(drugGroups[0]).getByText('동일 제품')).toBeInTheDocument();
    expect(within(drugGroups[0]).getByText('성분 공통')).toBeInTheDocument();
  });

  test('문헌 조회 버튼은 처리 중 비활성화(조회 중…)되고 완료 후에만 결과 토스트를 띄운다', async () => {
    let resolveLookup!: (items: LiteratureItem[]) => void;
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockImplementation(
      () => new Promise<LiteratureItem[]>((resolve) => { resolveLookup = resolve; })
    );
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 오심' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '합성트라마돌주 50mg/1ml (Tramadol)' } });
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
      lookup.mockClear();

      await act(async () => {
        resolveLookup([]);
        await Promise.resolve();
      });

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const litBtn = within(rightPane).getByRole('button', { name: '문헌 조회' });
      fireEvent.click(litBtn);

      expect(within(rightPane).getByRole('button', { name: '조회 중…' })).toBeDisabled();
      fireEvent.click(within(rightPane).getByRole('button', { name: '조회 중…' }));
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/문헌 근거 \d+건을 갱신했습니다/)).not.toBeInTheDocument();

      await act(async () => {
        resolveLookup([
          {
            drug: '합성트라마돌주 50mg/1ml (Tramadol)',
            role: '1순위 의심약',
            status: '라벨 기재 확인',
            quote: 'Nausea synthetic label excerpt.',
            sourceLabel: 'MFDS · 합성제약 ↗',
            url: 'https://nedrug.mfds.go.kr/synthetic',
          },
        ]);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(within(rightPane).getByRole('button', { name: '문헌 조회' })).toBeEnabled();
      });
      expect(screen.getByText(/의심약별 문헌 근거 \d+건을 갱신했습니다/)).toBeInTheDocument();
      expect(within(rightPane).getByText('Nausea synthetic label excerpt.')).toBeInTheDocument();
    } finally {
      lookup.mockRestore();
      evaluate.mockRestore();
    }
  });

  test('첨삭 단계는 선택지 질문으로 모호한 제품명을 반영해 재첨삭하고 본문 정리 제안을 원문 보존 하에 개별 적용·되돌리기 한다', async () => {
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            edits: [
              { orig: '합성진통약오타', sugg: '합성진통서방정 세미', type: 'spell', desc: '하단 처방 기준 제품명 교정' },
            ],
            revisedDetail: '2026-11-26 합성진통서방정 세미 투약 후 어지러움 및 발한이 발생하여 투여를 중단하였다.',
            questions: [
              {
                question: '상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?',
                reason: '상단은 약식 표기(합성진통)이고 하단 투약기록은 합성진통서방정 세미입니다.',
                options: [
                  { label: '합성진통서방정 세미', value: '합성진통서방정 세미', replaceOrig: '합성진통', target: 'suspect' },
                  { label: '합성진통정', value: '합성진통정', replaceOrig: '합성진통', target: 'suspect' },
                ],
              },
            ],
            suspectRows: [
              {
                drug: '합성진통',
                dose: '1',
                freq: '1',
                interval: '1',
                startDate: '2026-11-26',
                endDate: '2026-11-26',
                indication: '통증',
                action: '투여중지',
                rechallenge: '재투여하지 않음',
              },
            ],
          }) + '\n```',
          providerUsed: 'OpenAI',
          phiMasked: true,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            edits: [],
            questions: [],
            suspectRows: [
              {
                drug: '합성진통서방정 세미',
                dose: '1',
                freq: '1',
                interval: '1',
                startDate: '2026-11-26',
                endDate: '2026-11-26',
                indication: '통증',
                action: '투여중지',
                rechallenge: '재투여하지 않음',
              },
            ],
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
      const originalEmr = '의심약: 합성진통 (합성진통약오타)\n# 2026-11-26 투약\n합성진통서방정 세미 1T PO 복용 후 어지럼';
      editor.textContent = originalEmr;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const rightExpand = await within(rightPane).findByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 펼치기' });
      expect(rightExpand).toHaveAttribute('aria-expanded', 'false');
      expect(within(rightPane).getByText('상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?')).not.toBeVisible();
      fireEvent.click(rightExpand);
      expect(await within(rightPane).findByRole('button', { name: '합성진통서방정 세미' })).toBeVisible();
      expect(within(rightPane).getByText('상단 의심약 표기와 본문 처방 중 어떤 제품명이 맞나요?')).toBeVisible();
      const dock = container.querySelector('.a4-clarification-dock') as HTMLElement;
      expect(dock).not.toBeNull();
      expect(within(dock).queryByRole('button', { name: '질문 펼치기' })).not.toBeInTheDocument();
      expect(within(dock).getByRole('button', { name: '질문 접기' })).toBeInTheDocument();
      expect(within(dock).getByText('1/1')).toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '직접 입력' }));
      const draft = within(dock).getByRole('textbox', { name: /직접 입력/ });
      fireEvent.change(draft, { target: { value: '합성 답변 초안' } });
      fireEvent.click(within(dock).getByRole('button', { name: '질문 접기' }));
      expect(within(dock).queryByRole('textbox', { name: /직접 입력/ })).not.toBeInTheDocument();
      expect(within(dock).getByRole('button', { name: '질문 펼치기' })).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(within(dock).getByRole('button', { name: '질문 펼치기' }));
      expect(within(dock).getByRole('textbox', { name: /직접 입력/ })).toHaveValue('합성 답변 초안');
      expect(within(rightPane).getByText('본문 정리 제안 (EMR → ADR 보고서)')).toBeInTheDocument();

      // 모두 적용은 본문 정리 제안을 자동으로 덮어쓰지 않고 구절/표 제안만 적용한다
      fireEvent.click(within(rightPane).getByRole('button', { name: /모두 적용/ }));
      expect(within(rightPane).getByRole('button', { name: '정리본 적용' })).toBeInTheDocument();
      const a4Sheet = container.querySelector('.a4-sheet') as HTMLElement;
      expect(within(a4Sheet).getByText(/5\. 의심의약품/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const reviewGate = screen.getByRole('dialog', { name: '리뷰 전 확인' });
      expect(reviewGate).toBeInTheDocument();
      expect(chat).toHaveBeenCalledTimes(1);
      const beforeAnswer = container.querySelector('[data-asec="detail"] .a4-editor')?.textContent;
      fireEvent.click(within(reviewGate).getByRole('button', { name: '합성진통서방정 세미' }));
      expect(within(reviewGate).getByRole('button', { name: '확인 후 리뷰' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '확인 창 닫기' }));

      // 선택지 클릭 시 확정 표시 + 재첨삭 버튼 활성화
      expect(within(rightPane).getByRole('button', { name: '합성진통서방정 세미', pressed: true })).toBeInTheDocument();
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toBe(beforeAnswer);

      // 본문 정리 제안 수동 적용 -> A4 상세내용 반영, 되돌리기 시 원문 복원
      fireEvent.click(within(rightPane).getByRole('button', { name: '정리본 적용' }));
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toContain('2026-11-26 합성진통서방정 세미 투약 후');

      fireEvent.click(within(rightPane).getByRole('button', { name: '↶ 원문으로 되돌리기' }));
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toContain(originalEmr);

      // 확인한 내용 반영해 다시 첨삭 -> 사용자 확인 완료 컨텍스트 포함 재호출
      fireEvent.click(within(rightPane).getByRole('button', { name: '확인한 내용 반영해 다시 첨삭' }));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
      expect(chat.mock.calls[1][0].userPrompt).toContain('[사용자 확인 완료]');
      expect(chat.mock.calls[1][0].userPrompt).toContain('합성진통서방정 세미');
    } finally {
      chat.mockRestore();
    }
  });

  test('의심약 후보를 여러 개 선택해 저장하고 다음 질문으로 이동한다', async () => {
    const reply = {
      questions: [
        { slot: 'attribution', question: '어느 약을 의심약으로 확인했나요?', candidates: ['합성약 A', '합성약 B'],
          impact: 'grade', whyItMatters: '의심약을 확인해야 약물별로 평가할 수 있습니다.',
          evidenceQuote: '합성약 A와 합성약 B 투여 중 발진이 발생했다.' },
        { slot: 'rechallenge', question: '두 약을 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
      ],
      suspectRows: [{ drug: '합성약 A' }],
      concomRows: [{ drug: '합성약 B' }],
    };
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = reply.questions[0].evidenceQuote!;
      fireEvent.input(editor);
      fireEvent.blur(editor);
      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      await waitFor(() => expect(within(getDock()).getByText('1/2')).toBeInTheDocument());
      const dock = getDock();
      const pane = document.getElementById('rightPane') as HTMLElement;
      const detailBefore = container.querySelector('[data-asec="detail"] .a4-editor')?.textContent;

      expect(within(dock).getByRole('link', { name: 'WHO-UMC 인과성 평가' })).toBeInTheDocument();
      expect(within(within(dock).getByRole('button', { name: '직접 입력' })).getByText('3')).toBeInTheDocument();
      expect(within(pane).queryByText(/5. 의심의약품 표|6. 병용의약품 표/)).not.toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '합성약 A' }));
      fireEvent.click(within(dock).getByRole('button', { name: '합성약 B' }));
      expect(within(dock).queryByRole('button', { name: '다음 확인 항목' })).not.toBeInTheDocument();
      fireEvent.click(within(dock).getByRole('button', { name: '선택 저장' }));
      const rightSummary = within(pane).getByRole('button', { name: '확인 질문 2건 (선택·응답 1/2) 펼치기' });
      fireEvent.click(rightSummary);
      expect(within(pane).getByRole('button', { name: '합성약 A, 합성약 B', pressed: true })).toBeVisible();
      expect(container.querySelector('[data-asec="detail"] .a4-editor')?.textContent).toBe(detailBefore);
      fireEvent.click(within(dock).getByRole('button', { name: '다음 확인 항목' }));
      expect(within(dock).getByText('2/2')).toBeInTheDocument();
      expect(within(dock).getByText('두 약을 다시 투여했나요?')).toBeInTheDocument();
      fireEvent.click(within(getDock()).getByRole('button', { name: '이전' }));
      expect(within(getDock()).getByText('1/2')).toBeInTheDocument();
      expect(within(getDock()).getByText('어느 약을 의심약으로 확인했나요?')).toBeInTheDocument();
    } finally {
      chat.mockRestore();
    }
  });

  test('마지막 확인 질문에 답하면 플로팅 카드에 답변 제출 버튼이 나타나고 제출 시 확인 내용을 반영해 다시 첨삭한다', async () => {
    const reply1 = {
      questions: [
        { slot: 'dechallenge', question: '합성약 투약을 중단한 뒤 증상이 호전됐나요?', options: ['호전됨', '호전 안 됨'] },
        { slot: 'rechallenge', question: '합성약을 다시 투여했나요?', options: ['재투여함', '재투여하지 않음'] },
      ],
      suspectRows: [{ drug: '합성약' }],
    };
    const reply2 = { fixes: [], questions: [], adrRows: [{ term: '발진' }], suspectRows: [{ drug: '합성약' }] };
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply1) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
      })
      .mockResolvedValueOnce({
        ok: true, data: { reply: '```adr-update\n' + JSON.stringify(reply2) + '\n```', providerUsed: '합성 제공자', phiMasked: true },
      });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '합성약 복용 후 발진이 발생하여 투약을 중단했다.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '② 첨삭' }));
      const getDock = () => container.querySelector('.a4-clarification-dock') as HTMLElement;
      await waitFor(() => expect(getDock()).not.toBeNull());
      const expandDock = within(getDock()).queryByRole('button', { name: '질문 펼치기' });
      if (expandDock) fireEvent.click(expandDock);
      await waitFor(() => expect(within(getDock()).getByText('1/2')).toBeInTheDocument());

      fireEvent.click(within(getDock()).getByRole('button', { name: '호전됨' }));
      await waitFor(() => expect(within(getDock()).getByText('2/2')).toBeInTheDocument());

      fireEvent.click(within(getDock()).getByRole('button', { name: '재투여하지 않음' }));
      const submitBtn = await within(getDock()).findByRole('button', { name: '답변 제출 · 다시 첨삭' });
      expect(within(getDock()).getByRole('button', { name: '닫기' })).toBeInTheDocument();

      fireEvent.click(submitBtn);
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
      expect(chat.mock.calls[1][0].userPrompt).toContain('[사용자 확인 완료]');
      expect(chat.mock.calls[1][0].userPrompt).toContain('재투여하지 않음');
      const pane = within(document.getElementById('rightPane') as HTMLElement);
      fireEvent.click(await pane.findByRole('button', { name: '표·문장 모두 적용 (2)' }));
      expect(pane.getByRole('button', { name: /확인 질문 2건 \(선택·응답 2\/2\)/ })).toBeVisible();
    } finally {
      chat.mockRestore();
    }
  });

  test('합성 타임라인은 실제 동시 투여만 묶고 시각 미기록을 구분한다', async () => {
    const event = (time: string, label: string, tag: string, adr = false) => ({
      time, label, tag, adr, role: adr ? 'adr' as const : tag === '병용' ? 'concom' as const : 'suspect' as const,
      pct: 50, single: true, detail: '',
    });
    const synthetic = { ...createBlankCase(), id: 'timeline_synthetic', isBlank: false, lastStep: 3 as const,
      title: '합성 타임라인', timeline: [
        event('2026-11-26 07:10', '가상약 A', '의심약 · 투약 개시'),
        event('2026-11-26 07:10', '가상약 B', '병용'),
        event('2026-11-26 07:10', '가상약 A', '의심약 · 투약 개시'),
        event('2026-11-26 07:10', '가상약 C', '의심약 · 투여중지'),
        event('2026-11-26 07:10', '합성 증상', '이상반응 발현', true),
        event('2026-11-26', '가상약 D', '병용'),
        event('2026-11-26', '가상약 E', '병용'),
      ] };
    const spy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthetic)]);
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-timeline_synthetic');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const timeline = await screen.findByTestId('vertical-timeline');
      expect(within(timeline).getAllByText('동시 투여 2건')).toHaveLength(1);
      expect(timeline.querySelectorAll('.tl-node')).toHaveLength(6);
      expect(within(timeline).getAllByText('시각 미기록')).toHaveLength(2);
      expect(timeline.querySelector('.tl-clock')).toHaveTextContent('07:10');
      fireEvent.click(within(document.getElementById('rightPane') as HTMLElement).getByRole('button', { name: '가로 차트' }));
      const modal = screen.getByTestId('timeline-horizontal-modal');
      expect(within(modal).getAllByText('동시 투여 2건')).toHaveLength(1);
      const pins = within(modal).getAllByRole('button', { name: /07:10 시점 상세/ });
      expect(pins[0].getAttribute('style')).toBe(pins[1].getAttribute('style'));
      expect(within(modal).getAllByRole('button', { name: /2026-11-26 시점 상세/ })).toHaveLength(2);
      fireEvent.click(pins[1]);
      expect(within(modal).getByTestId('timeline-selected-detail')).toHaveTextContent('가상약 B');
    } finally { spy.mockRestore(); }
  });

  test('날짜만 있는 합성 가로 차트는 날짜 축의 마커와 상세를 유지한다', async () => {
    const synthetic = { ...createBlankCase(), id: 'timeline_dates', isBlank: false, lastStep: 3 as const,
      title: '합성 날짜', timeline: [
        { time: '2026-11-26', label: '가상약 A', tag: '병용', adr: false, pct: 50, single: true, detail: '' },
        { time: '2026-11-27', label: '합성 증상', tag: '회복됨', adr: true, pct: 50, single: true, detail: '' },
      ] };
    const spy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthetic)]);
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-timeline_dates');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(within(document.getElementById('rightPane') as HTMLElement).getByRole('button', { name: '가로 차트' }));
      const modal = screen.getByTestId('timeline-horizontal-modal');
      expect(modal.querySelectorAll('.tl-pin.day-only')).toHaveLength(2);
      const pin = within(modal).getByRole('button', { name: '가상약 A 2026-11-26 시각 미기록 시점 상세' });
      fireEvent.click(pin);
      expect(within(modal).getByTestId('timeline-selected-detail')).toHaveTextContent('가상약 A');
    } finally { spy.mockRestore(); }
  });

  test('renders KAERS highlights, time-grouped suspect timeline, clean link-only literature links, and Settings version footer', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());

    // 홈 -> 설정 (카드형 마지막 항목 버전 표시 + 자세한 설정 전환 후 마지막 항목 버전 표시)
    fireEvent.click(screen.getByRole('button', { name: /설정/ }));
    expect(await screen.findByTestId('card-settings-version-footer')).toHaveTextContent(/ADR Note v\d+\.\d+\.\d+/);
    fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    const detailedFooter = await screen.findByTestId('settings-version-footer');
    expect(detailedFooter).toHaveTextContent(/ADR Note v\d+\.\d+\.\d+/);
    expect(detailedFooter).toHaveTextContent(/마지막 업데이트:/);
    fireEvent.click(screen.getByRole('button', { name: '업데이트 확인' }));
    expect(await screen.findByTestId('update-version-info')).toHaveTextContent(/현재 버전/);
    fireEvent.click(screen.getByRole('button', { name: '설정 닫기' }));

    // 합성 c1 리뷰 화면에서 KAERS 강조·타임라인 그룹·문헌 링크 필터 확인
    loadSamplesAndOpenFirstFromHome();
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    const step3Btn = within(rightPane).queryByRole('button', { name: '③ 리뷰' });
    if (step3Btn) fireEvent.click(step3Btn);

    const kaersBox = await within(rightPane).findByTestId('kaers-summary-box');
    expect(kaersBox.querySelectorAll('.kaers-hl').length).toBeGreaterThan(0);

    const vertTl = within(rightPane).getByTestId('vertical-timeline');
    expect(vertTl.querySelector('.tl-entry.suspect')).toBeInTheDocument();
  });

  test('검토의견 직접 수정 후 이 표현을 규칙으로 저장 → 범위 선택·미리보기·적용·되돌리기가 전체 리뷰 없이 동작한다', async () => {
    const initialOpinion = [
      '오구멘틴 625mg 중단 뒤 10/20 재복용 후 두드러기와 혈관부종이 재발하였다.',
      '록소프로펜 60mg은 대체 원인으로 배제할 수 없으나 동시 중단 영향이 있으며 2016년 병력은 미상이다.',
      '오구멘틴은 WHO-UMC Certain (확실함), 록소프로펜은 WHO-UMC Possible (가능함)으로 판단된다.',
    ].join(' ');
    const synthCase = {
      ...createBlankCase(),
      id: 'synth_aug_manual',
      isBlank: false,
      lastStep: 3 as const,
      reviewedAt: '2026-12-02T00:00:00.000Z',
      title: '합성 오구멘틴·록소프로펜 사례',
      detail: '합성 경과기록: 오구멘틴 재노출 후 재발, 록소프로펜 동시 중단, 2016년 항생제 병력 미상.',
      opinion: initialOpinion,
      adrRows: [
        { term: '전신 두드러기 및 혈관부종', meddra: '', startDate: '2026-10-16', endDate: '2026-10-21', timeNote: '', outcome: '회복중', sae: '중대 (의학적으로 중요)', action: '약물 중단' },
      ],
      suspectRows: [
        { drug: '오구멘틴 625mg PO', kpicQuery: '오구멘틴', dose: '1', doseNote: '625mg', freq: '3', interval: '1', startDate: '2026-10-15', endDate: '2026-10-17', indication: '감염', meddraCode: '', action: '투여중지', rechallenge: '재투여함 - 이상사례 재발', lot: '' },
        { drug: '록소프로펜 60mg PO', kpicQuery: '록소프로펜', dose: '1', doseNote: '60mg', freq: '3', interval: '1', startDate: '2026-10-14', endDate: '2026-10-17', indication: '통증', meddraCode: '', action: '투여중지', rechallenge: '재투여하지 않음', lot: '' },
      ],
      evalSummary: {
        who: 'Probable (상당히 확실함)',
        kor: '9점 (Probable)',
        naranjo: '6점 (Probable)',
        ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당',
        conditions: [],
        kaersBox: '',
        emrBox: 'EMR 이상반응 알레르기 등록 권고',
        doubts: [],
        pairEvals: [
          { id: 'p1', term: '전신 두드러기 및 혈관부종', drug: '오구멘틴 625mg PO', who: 'Certain (확실함)', kor: '12점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당', sae: '중대 (의학적으로 중요)', outcome: '회복중' },
          { id: 'p2', term: '전신 두드러기 및 혈관부종', drug: '록소프로펜 60mg PO', who: 'Possible (가능함)', kor: '5점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당', sae: '중대 (의학적으로 중요)', outcome: '회복중' },
        ],
      },
    };
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe');
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-synth_aug_manual');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      const opinionEditor = await screen.findByTestId('opinion-editor');
      expect(opinionEditor.textContent).toBe(initialOpinion);

      const editedOpinion = initialOpinion.replace(/판단된다\.$/, '평가합니다.');
      fireEvent.focus(opinionEditor);
      opinionEditor.textContent = editedOpinion;
      fireEvent.blur(opinionEditor);

      const savePromptBtn = await screen.findByRole('button', { name: '이 표현을 규칙으로 저장' });
      fireEvent.click(savePromptBtn);

      const drawer = await screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });
      const ruleInput = within(drawer).getByRole('textbox', { name: '표현 규칙 내용' }) as HTMLInputElement;
      expect(ruleInput.value).toBe("검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다.");

      expect(within(drawer).getByRole('heading', { name: '문장 미리보기 · 규칙 저장' })).toBeVisible();
      const scope = within(drawer).getByRole('group', { name: '저장 범위' });
      fireEvent.click(within(scope).getByRole('radio', { name: '이 보고서' }));
      expect(scope).toHaveAccessibleDescription('앱을 열어 둔 동안 이 보고서에서만 규칙을 사용합니다.');
      expect(within(drawer).getByText('변경 전')).toBeInTheDocument();
      expect(within(drawer).getByText('변경 후')).toBeInTheDocument();
      expect(within(drawer).getByRole('status')).toHaveTextContent('사실·약물별 등급·불확실성 유지 확인됨');

      fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));
      expect(llmSpy).not.toHaveBeenCalled();
      expect(screen.getByText('규칙 1')).toBeInTheDocument();

      // 표와 쌍별 인과성 등급은 그대로 유지되어야 한다.
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      expect(within(rightPane).getByRole('button', { name: /WHO-UMC 등급/ })).toHaveTextContent('Probable (상당히 확실함)');
      expect(screen.getByDisplayValue('오구멘틴 625mg PO')).toBeInTheDocument();
      expect(screen.getByDisplayValue('록소프로펜 60mg PO')).toBeInTheDocument();

      // 되돌리기를 누르면 검토의견과 이번 문서 규칙이 함께 원복된다.
      fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(opinionEditor.textContent).toBe(initialOpinion);
      expect(screen.queryByText('규칙 1')).not.toBeInTheDocument();
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  test('문장 다듬기는 등급 변경·미상 누락 응답을 차단하고, 안전한 재작성만 현재 평가 방식에 저장한다', async () => {
    const initialOpinion = [
      '오구멘틴 625mg은 재복용 후 두드러기가 재발하여 WHO-UMC Certain (확실함), 록소프로펜 60mg은 동시 중단과 대체원인 배제 한계로 WHO-UMC Possible (가능함)로 판단된다.',
      '2016년 과거 항생제 병력은 약명이 미상이다.',
    ].join(' ');
    const synthCase = {
      ...createBlankCase(),
      id: 'synth_aug_guard',
      isBlank: false,
      lastStep: 3 as const,
      reviewedAt: '2026-12-02T00:00:00.000Z',
      title: '합성 가드 사례',
      detail: '오구멘틴 재복용 후 재발, 록소프로펜 동시 중단, 2016년 항생제 병력 미상.',
      opinion: initialOpinion,
      adrRows: [
        { term: '두드러기', meddra: '', startDate: '2026-10-16', endDate: '2026-10-21', timeNote: '', outcome: '회복중', sae: '비중대', action: '중단' },
      ],
      suspectRows: [
        { drug: '오구멘틴 625mg PO', kpicQuery: '오구멘틴', dose: '1', doseNote: '625mg', freq: '3', interval: '1', startDate: '2026-10-15', endDate: '2026-10-17', indication: '감염', meddraCode: '', action: '투여중지', rechallenge: '재투여함 - 이상사례 재발', lot: '' },
        { drug: '록소프로펜 60mg PO', kpicQuery: '록소프로펜', dose: '1', doseNote: '60mg', freq: '3', interval: '1', startDate: '2026-10-14', endDate: '2026-10-17', indication: '통증', meddraCode: '', action: '투여중지', rechallenge: '재투여하지 않음', lot: '' },
      ],
      evalSummary: {
        who: 'Probable (상당히 확실함)',
        kor: '9점 (Probable)',
        naranjo: '6점 (Probable)',
        ctcae: 'CTCAE 미평가 · 비중대',
        conditions: [],
        kaersBox: '',
        emrBox: '경과 관찰',
        doubts: [],
        pairEvals: [
          { id: 'p1', term: '두드러기', drug: '오구멘틴 625mg PO', who: 'Certain (확실함)', kor: '12점', naranjo: '9점', ctcae: '미평가', sae: '비중대', outcome: '회복중' },
          { id: 'p2', term: '두드러기', drug: '록소프로펜 60mg PO', who: 'Possible (가능함)', kor: '5점', naranjo: '4점', ctcae: '미평가', sae: '비중대', outcome: '회복중' },
        ],
      },
    };
    const profile = syntheticProfile({
      id: 'style_profile_1',
      name: '외래 표현 방식',
      criteria: '동시 중단 한계를 명시한다.',
      policy: 'clinical',
      ending: 'concise',
    });
    seedEvaluationProfileSettings([profile], 'style_profile_1');
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const llmSpy = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      // 1회차: Possible 누락 및 미상 삭제 → 가드가 적용 차단해야 함
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n{"opinion":"오구멘틴과 록소프로펜 모두 WHO-UMC Certain (확실함)으로 평가합니다."}\n```',
          providerUsed: 'ollama',
          modelUsed: 'synthetic-luna',
          phiMasked: false,
        },
      })
      // 2회차: 표/등급 변경 페이로드가 섞여 있어도 opinion만 채택하고 등급·미상 유지 시 통과해야 함
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            opinion: '오구멘틴 625mg은 재노출 재발로 WHO-UMC Certain (확실함), 록소프로펜 60mg은 동시 중단과 대체원인 배제 한계로 WHO-UMC Possible (가능함)이며 2016년 병력은 미상으로 평가합니다.',
            adrRows: [{ term: '덮어쓰기 금지 이상반응' }],
          }) + '\n```',
          providerUsed: 'ollama',
          modelUsed: 'synthetic-luna',
          phiMasked: false,
        },
      });
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-synth_aug_guard');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      const opinionEditor = await screen.findByTestId('opinion-editor');
      fireEvent.click(screen.getByRole('button', { name: '문장 다듬기' }));
      const drawer = await screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });
      fireEvent.change(within(drawer).getByRole('textbox', { name: '표현 규칙 내용' }), {
        target: { value: '검토의견을 1문장 존댓말로 간결하게 다듬어 주세요.' },
      });

      // 1) 위험한 재작성 차단 확인
      fireEvent.click(within(drawer).getByRole('button', { name: '미리보기' }));
      await waitFor(() => expect(within(drawer).getByRole('status')).toHaveTextContent('적용 차단'));
      expect(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' })).toBeDisabled();
      expect(opinionEditor.textContent).toBe(initialOpinion);

      // 2) 안전한 재작성 미리보기 후 '현재 평가 방식'에 저장
      fireEvent.click(within(drawer).getByRole('button', { name: '미리보기' }));
      await waitFor(() =>
        expect(within(drawer).getByRole('status')).toHaveTextContent('사실·약물별 등급·불확실성 유지 확인됨'),
      );
      const scope = within(drawer).getByRole('group', { name: '저장 범위' });
      fireEvent.click(within(scope).getByRole('radio', { name: '공통 작성 규칙' }));
      expect(scope).toHaveAccessibleDescription('평가 방식과 관계없이 사용합니다. 평가 방식 · 규칙에서 수정할 수 있습니다.');
      fireEvent.click(within(scope).getByRole('radio', { name: '현재 평가 방식' }));
      expect(scope).toHaveAccessibleDescription('이 평가 방식에 규칙을 저장하고, 이 방식을 사용할 때 적용합니다.');
      fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));

      expect(opinionEditor.textContent).toContain('미상으로 평가합니다.');
      expect(screen.queryByDisplayValue('덮어쓰기 금지 이상반응')).not.toBeInTheDocument();
      expect(screen.getByDisplayValue('두드러기')).toBeInTheDocument();

      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].styleRules).toEqual([
          '검토의견을 1문장 존댓말로 간결하게 다듬어 주세요.',
        ]);
        expect(saved.reportConfig.activeEvaluationStyleRules).toEqual([
          '검토의견을 1문장 존댓말로 간결하게 다듬어 주세요.',
        ]);
      });

      // 되돌리기로 평가 방식 styleRules와 검토의견 모두 원복
      fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(opinionEditor.textContent).toBe(initialOpinion);
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].styleRules).toBeUndefined();
      });
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('3단계 수정 차이 기반 AI 규칙 후보 제안 시 등급 고정 규칙을 걸러내고 평가 확인 질문 저장 및 되돌리기를 지원한다', async () => {
    const initialOpinion =
      '오구멘틴과 록소프로펜 투여 후 발진이 발생했으나 재투여 미시행 및 호전 여부 미상 사유로 Possible(가능함)로 판단된다.';
    const editedOpinion =
      '오구멘틴과 록소프로펜을 동시 중단하여 어느 약의 중단 효과인지 구분 한계가 있으며, 재투여 미시행 및 호전 여부 미상 사유로 Possible(가능함)로 평가합니다.';
    const synthCase = {
      ...createBlankCase(),
      id: 'synth_phase3_suggest',
      isBlank: false,
      lastStep: 3 as const,
      reviewedAt: '2026-12-02T00:00:00.000Z',
      title: '합성 3단계 규칙 제안 검증',
      detail: '오구멘틴과 록소프로펜 병용 후 발진, 동시 중단.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-10-18',
          endDate: '2026-10-21',
          timeNote: '',
          outcome: '알려지지 않음',
          sae: '비중대',
          action: '투여중지',
        },
      ],
      suspectRows: [
        {
          drug: '오구멘틴 625mg',
          kpicQuery: '오구멘틴',
          dose: '1정',
          doseNote: '625mg',
          freq: '3',
          interval: '1',
          startDate: '2026-10-15',
          endDate: '2026-10-19',
          indication: '감염',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
        {
          drug: '록소프로펜 60mg',
          kpicQuery: '록소프로펜',
          dose: '1정',
          doseNote: '60mg',
          freq: '3',
          interval: '1',
          startDate: '2026-10-15',
          endDate: '2026-10-19',
          indication: '통증',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
      evalSummary: {
        who: 'Possible (가능함)',
        kor: '가능함',
        naranjo: 'Possible (3점)',
        ctcae: 'Grade 2',
        conditions: [],
        kaersBox: '',
        emrBox: 'Possible (가능함)',
        doubts: [],
      },
      opinion: initialOpinion,
      showOpinion: true,
    };

    const baseCriteria = '병용 약물을 함께 기록한다.';
    const profile = syntheticProfile({
      id: 'phase3_profile_1',
      name: '내과 확인 기준',
      criteria: baseCriteria,
      policy: 'clinical',
      ending: 'concise',
    });
    seedEvaluationProfileSettings([profile], 'phase3_profile_1');
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const safeCriteriaRule = '두 약을 동시에 중단한 경우 어느 약의 중단 효과인지 구분 가능 여부를 설명에 포함합니다.';
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply:
          '```adr-rule-suggestions\n' +
          JSON.stringify({
            suggestions: [
              {
                kind: 'criteria',
                rule: '오구멘틴은 항상 확실함(Certain)으로 고정한다.',
                rationale: '차단되어야 하는 등급 고정 규칙',
              },
              {
                kind: 'criteria',
                rule: safeCriteriaRule,
                rationale: '동시 중단 약물 구분 질문',
              },
            ],
          }) +
          '\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-luna',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-synth_phase3_suggest');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      const opinionEditor = await screen.findByTestId('opinion-editor');
      fireEvent.focus(opinionEditor);
      opinionEditor.textContent = editedOpinion;
      fireEvent.blur(opinionEditor);

      fireEvent.click(await screen.findByRole('button', { name: '이 표현을 규칙으로 저장' }));
      const drawer = await screen.findByRole('region', { name: '문장 미리보기 · 규칙 저장' });

      // 결정론적 후보가 이미 표시되며, AI 후보 제안 클릭 시 안전하지 않은 등급 고정 규칙은 걸러진다
      fireEvent.click(within(drawer).getByRole('button', { name: 'AI로 규칙 후보 제안' }));
      await waitFor(() =>
        expect(within(drawer).getByRole('button', { name: new RegExp(safeCriteriaRule) })).toBeInTheDocument(),
      );
      expect(within(drawer).queryByText(/항상 확실함/)).not.toBeInTheDocument();

      fireEvent.click(within(drawer).getByRole('button', { name: new RegExp(safeCriteriaRule) }));
      const scope = within(drawer).getByRole('group', { name: '저장 범위' });
      expect(within(scope).getByRole('radio', { name: '이 보고서' })).toBeDisabled();
      expect(within(scope).getByRole('radio', { name: '현재 평가 방식' })).toBeChecked();
      expect(within(drawer).getByRole('textbox', { name: '평가 확인 질문 내용' })).toHaveValue(safeCriteriaRule);
      expect(within(drawer).getByText('저장한 질문은 다음 리뷰에서 사용합니다.')).toBeVisible();
      fireEvent.click(within(drawer).getByRole('button', { name: '문장 적용 및 규칙 저장' }));

      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].criteria).toContain(safeCriteriaRule);
        expect(saved.reportConfig.activeEvaluationCriteria).toContain(safeCriteriaRule);
      });

      // 되돌리기로 criteria와 검토의견 원복
      fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(opinionEditor.textContent).toBe(initialOpinion);
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.evaluationProfiles[0].criteria).toBe(baseCriteria);
        expect(saved.reportConfig.activeEvaluationCriteria).toBe(baseCriteria);
      });
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('새 평가 방식 만들기에서 긴 글 후보를 추출해 기존 기준을 보존하고 저장한다', async () => {
    const syntheticLongText =
      '합성 과거 검토의견 모음입니다. 중단 후 호전 여부가 확인되지 않으면 미상으로 표시하고, 검토의견의 마지막 문장은 평가합니다.로 끝냅니다. '.repeat(3);
    const safeCriteria = '중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.';
    const safeStyle = '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.';
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply:
          '```adr-rule-extraction\n' +
          JSON.stringify({
            criteria: [
              {
                rule: '스타틴 근육통은 무조건 Probable로 판정한다.',
                rationale: '차단되어야 하는 등급 고정 규칙',
              },
              { rule: safeCriteria, rationale: '중단 후 호전 미상 원칙' },
            ],
            style: [{ rule: safeStyle, rationale: '종결 어미 통일' }],
            ending: 'polite',
          }) +
          '\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-luna',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      openReportSettingsFromHeader();
      const modal = document.getElementById('modalReportConfig') as HTMLElement;

      fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
      fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 평가 기준' }), {
        target: { value: '기존 판정 원칙' },
      });
      const longTextInput = within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' });
      fireEvent.change(longTextInput, { target: { value: syntheticLongText } });
      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));

      const candidateGroup = await within(modal).findByRole('group', { name: '추출된 규칙 후보 목록' });
      expect(within(candidateGroup).queryByText(/무조건 Probable/)).not.toBeInTheDocument();
      expect(within(modal).getByRole('status')).toHaveTextContent('안전 기준(등급 고정·개인정보·날짜 포함)으로 1건 제외됨');

      const styleCheckbox = within(candidateGroup).getByRole('checkbox', { name: '후보 선택 표현 규칙 2' });
      expect(styleCheckbox).toBeChecked();
      fireEvent.click(styleCheckbox);
      expect(styleCheckbox).not.toBeChecked();
      fireEvent.click(styleCheckbox);
      expect(styleCheckbox).toBeChecked();

      fireEvent.click(within(candidateGroup).getByRole('checkbox', { name: '추천 문장 어미 반영' }));
      fireEvent.click(within(candidateGroup).getByRole('button', { name: '선택한 후보 채우기' }));
      const criteriaInput = within(modal).getByRole('textbox', { name: '새 방식 평가 기준' });
      expect(criteriaInput).toHaveValue(`기존 판정 원칙\n- ${safeCriteria}`);
      const styleRuleList = within(modal).getByRole('list', { name: '평가 방식 표현 규칙' });
      expect(within(styleRuleList).getByText(safeStyle)).toBeInTheDocument();

      fireEvent.change(within(modal).getByRole('textbox', { name: '새 방식 이름' }), {
        target: { value: '긴 글 학습 방식' },
      });
      fireEvent.click(within(modal).getByRole('button', { name: '저장' }));

      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        const profile = (saved.reportConfig.evaluationProfiles || []).find(
          (item: EvaluationProfile) => item.name === '긴 글 학습 방식',
        );
        expect(profile).toBeTruthy();
        expect(profile.criteria).toBe(`기존 판정 원칙\n- ${safeCriteria}`);
        expect(profile.styleRules).toEqual([safeStyle]);
        expect(profile.ending).toBe('polite');
      });
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('기존 방식 수정에서 긴 글 후보를 채우고 저장 후 적용하면 새 보고서에도 유지된다', async () => {
    const safeCriteria = '중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.';
    const safeStyle = '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.';
    const profile = syntheticProfile({ id: 'profile_default', name: '합성 프로필', criteria: '기존 판정 원칙' });
    seedEvaluationProfileSettings([profile], profile.id);
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply:
          '```adr-rule-extraction\n' +
          JSON.stringify({
            criteria: [{ rule: safeCriteria, rationale: '중단 후 호전 미상 원칙' }],
            style: [{ rule: safeStyle, rationale: '종결 어미 통일' }],
          }) +
          '\n```',
        providerUsed: 'ollama',
        modelUsed: 'synthetic-luna',
        phiMasked: false,
      },
    });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      openReportSettingsFromHeader();
      const modal = document.getElementById('modalReportConfig') as HTMLElement;

      fireEvent.click(within(modal).getByRole('button', { name: '평가 방식 편집 합성 프로필' }));
      const longTextInput = within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' });
      fireEvent.change(longTextInput, {
        target: { value: '합성 과거 검토의견과 가이드라인입니다. 중단 후 호전 미상 표시와 종결 어미 규칙을 확인합니다. '.repeat(3) },
      });
      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));

      const candidateGroup = await within(modal).findByRole('group', { name: '추출된 규칙 후보 목록' });
      fireEvent.click(within(candidateGroup).getByRole('button', { name: '선택한 후보 채우기' }));
      fireEvent.click(within(modal).getByRole('button', { name: '저장 후 적용' }));

      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
        expect(saved.reportConfig.activeEvaluationProfileId).toBe(profile.id);
        expect(saved.reportConfig.activeEvaluationCriteria).toContain(safeCriteria);
        expect(saved.reportConfig.activeEvaluationStyleRules).toEqual([safeStyle]);
        const savedProfile = saved.reportConfig.evaluationProfiles[0] as EvaluationProfile;
        expect(savedProfile.criteria).toContain(safeCriteria);
        expect(savedProfile.styleRules).toEqual([safeStyle]);
      });

      fireEvent.click(within(modal).getByRole('button', { name: '설정 닫기' }));
      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      openNewBlankInEditor();
      const activeValue = getTopPolicySelect().value;
      expect(activeValue).toBe(`profile:${profile.id}`);
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('긴 글 추출이 오프라인 미리보기로 실패해도 폼 입력을 유지한다', async () => {
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({ ok: false, offlinePreview: true });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      openReportSettingsFromHeader();
      const modal = document.getElementById('modalReportConfig') as HTMLElement;

      fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
      const criteriaInput = within(modal).getByRole('textbox', { name: '새 방식 평가 기준' });
      fireEvent.change(criteriaInput, { target: { value: '보존할 기존 기준' } });
      fireEvent.change(within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' }), {
        target: { value: '합성 과거 검토의견과 가이드라인입니다. 중단 후 호전 미상 표시와 종결 어미 규칙을 확인합니다. '.repeat(3) },
      });
      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));

      await waitFor(() =>
        expect(within(modal).getByRole('alert')).toHaveTextContent(
          '오프라인 미리보기 모드에서는 AI 규칙 후보 추출을 호출할 수 없습니다.',
        ),
      );
      expect(criteriaInput).toHaveValue('보존할 기존 기준');
      expect(within(modal).getByRole('textbox', { name: '새 방식 이름' })).toHaveValue('');
      expect(within(modal).queryByRole('group', { name: '추출된 규칙 후보 목록' })).not.toBeInTheDocument();
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('긴 글 추출의 PHI 전송 확인을 취소해도 폼 입력을 유지한다', async () => {
    window.localStorage.setItem(
      'adr_note_settings_v1',
      JSON.stringify({
        onboardingDone: true,
        llmConfig: {
          provider: 'openAiApi',
          maskPhiForCloud: true,
          confirmPhiBeforeSend: true,
        },
      }),
    );
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValueOnce({
      ok: true,
      data: {
        reply: '```adr-rule-extraction\n{"criteria":[],"style":[]}\n```',
        providerUsed: 'openAiApi',
        modelUsed: 'synthetic-luna',
        phiMasked: true,
      },
    });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      openReportSettingsFromHeader();
      const modal = document.getElementById('modalReportConfig') as HTMLElement;

      fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));
      const criteriaInput = within(modal).getByRole('textbox', { name: '새 방식 평가 기준' });
      fireEvent.change(criteriaInput, { target: { value: '보존할 PHI 기준' } });
      fireEvent.change(within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' }), {
        target: { value: '합성 과거 검토의견과 가이드라인입니다. 중단 후 호전 미상 표시와 종결 어미 규칙을 확인합니다. '.repeat(3) },
      });
      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));

      const phiModal = await screen.findByTestId('phi-confirm-modal');
      fireEvent.click(within(phiModal).getByRole('button', { name: '취소' }));
      await waitFor(() =>
        expect(within(modal).getByRole('alert')).toHaveTextContent('사용자가 외부 전송을 취소했습니다.'),
      );
      expect(llmSpy).not.toHaveBeenCalled();
      expect(criteriaInput).toHaveValue('보존할 PHI 기준');
      expect(within(modal).queryByRole('group', { name: '추출된 규칙 후보 목록' })).not.toBeInTheDocument();
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  it('긴 글 추출이 추천 어미만 반환해도 반영 UI를 표시하고 편집 시 환자 실명 입력을 차단한다', async () => {
    const loadSpy = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi
      .spyOn(tauriBridge, 'sendLlmChatSafe')
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-rule-extraction\n{"criteria":[],"style":[],"ending":"polite"}\n```',
          providerUsed: 'ollama',
          modelUsed: 'synthetic-luna',
          phiMasked: false,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          reply:
            '```adr-rule-extraction\n' +
            JSON.stringify({
              criteria: [{ rule: '중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.', rationale: '원칙' }],
              style: [],
            }) +
            '\n```',
          providerUsed: 'ollama',
          modelUsed: 'synthetic-luna',
          phiMasked: false,
        },
      });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      openReportSettingsFromHeader();
      const modal = document.getElementById('modalReportConfig') as HTMLElement;
      fireEvent.click(within(modal).getByRole('button', { name: '새 방식 만들기' }));

      const criteriaInput = within(modal).getByRole('textbox', { name: '새 방식 평가 기준' });
      fireEvent.change(criteriaInput, { target: { value: '기존 판정 원칙' } });

      const longTextInput = within(modal).getByRole('textbox', { name: '규칙 후보를 뽑을 긴 글' });
      fireEvent.change(longTextInput, {
        target: { value: '성명: 홍가명 포함 합성 과거 검토의견과 가이드라인입니다. 정중한 종결 어미 패턴을 확인합니다. '.repeat(2) },
      });
      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));

      const endingOnlyGroup = await within(modal).findByRole('group', { name: '추출된 규칙 후보 목록' });
      fireEvent.click(within(endingOnlyGroup).getByRole('checkbox', { name: '추천 문장 어미 반영' }));
      fireEvent.click(within(endingOnlyGroup).getByRole('button', { name: '선택한 후보 채우기' }));

      expect(criteriaInput).toHaveValue('기존 판정 원칙');
      const endingSelects = within(modal).getAllByRole('combobox', { name: '검토의견 문장 어미' });
      expect(endingSelects[endingSelects.length - 1]).toHaveValue('polite');

      fireEvent.click(within(endingOnlyGroup).getByRole('button', { name: '후보 지우기' }));
      expect(within(modal).queryByRole('group', { name: '추출된 규칙 후보 목록' })).not.toBeInTheDocument();

      fireEvent.click(within(modal).getByRole('button', { name: 'AI로 규칙 후보 추출' }));
      const secondGroup = await within(modal).findByRole('group', { name: '추출된 규칙 후보 목록' });
      const candidateTextarea = within(secondGroup).getByRole('textbox', { name: '규칙 후보 내용 1' });
      fireEvent.change(candidateTextarea, { target: { value: '홍가명 환자 사례에서는 기준을 달리 적는다.' } });
      fireEvent.click(within(secondGroup).getByRole('button', { name: '선택한 후보 채우기' }));

      expect(within(modal).getByRole('alert')).toHaveTextContent('안전 기준에 맞지 않는 1건은 적용하지 않았습니다.');
      expect(criteriaInput).toHaveValue('기존 판정 원칙');
    } finally {
      loadSpy.mockRestore();
      llmSpy.mockRestore();
    }
  });

  test('화면 · UI/UX 설정 탭에서 AI 작동 효과와 강도를 선택하면 저장된다', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /설정/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
    });
    const modal = screen.getByTestId('detailed-settings-modal');
    fireEvent.click(within(modal).getByRole('button', { name: '화면 · UI/UX' }));

    expect(within(modal).getByTestId('uiux-aura-preview')).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('radio', { name: /3D 프리즘 파편/ }));
    fireEvent.click(within(modal).getByRole('radio', { name: '선명함' }));
    fireEvent.click(within(modal).getByRole('radio', { name: '세이지' }));

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('adr_note_settings_v1') || '{}');
      expect(saved.uiSettings).toEqual({ aiAuraStyle: 'shards', aiAuraIntensity: 'vivid' });
      expect(saved.theme).toBe('sage');
    });
  });

  test('질문 버튼으로 전환하면 긴 EMR 붙여넣기도 문서를 수정하지 않고 채팅으로만 답한다', async () => {
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '임상 기록의 핵심 경과를 설명해 드렸습니다.', providerUsed: 'test', phiMasked: true },
    });
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      const askBtn = screen.getByRole('button', { name: '질문' });
      fireEvent.click(askBtn);
      expect(askBtn).toHaveAttribute('aria-pressed', 'true');
      expect(container.querySelector('.composer-box')).toHaveClass('is-ask-mode');

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = [
        '# IBS',
        '2024 IGRA (-)',
        '2026-02-10 Calprotectin 20.0',
        '2026.11 MAYO 3, MES 1, Bleeding 1 -> AZA 복용마다 고열',
        '이거 설명만해줘',
      ].join('\n');
      fireEvent.click(screen.getByRole('button', { name: '보내기' }));

      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('읽기 전용');
      expect(await screen.findByText('임상 기록의 핵심 경과를 설명해 드렸습니다.')).toBeInTheDocument();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      expect(editor.textContent).toBe('');
    } finally {
      send.mockRestore();
    }
  });

  test('리뷰의 CTCAE v6.0 판정 결과와 근거를 유지하고 설정에서 CTCAE v6.0 가이드라인을 볼 수 있다', async () => {
    const reply = '```adr-update\n' + JSON.stringify({
      title: '합성 CTCAE 평가 보고서',
      opinion: '합성약 투여 후 발열이 발생해 투약을 중단하고 외래 관찰하여 Possible로 평가됩니다.',
      adrRows: [{ term: '발열', startDate: '2026-11-10', endDate: '2026-11-12', outcome: '회복됨', sae: '비중대', action: '투여중지' }],
      suspectRows: [{ drug: '합성약 A 100mg', startDate: '2026-11-01', endDate: '2026-11-10', action: '투여중지', rechallenge: '재투여하지 않음' }],
      causality: {
        who: 'Possible (가능함)',
        kor: '5점 (Possible)',
        naranjo: '4점 (Possible)',
        ctcae: 'CTCAE G2',
        ctcaeReason: 'CTCAE v6.0 기준 약물 중단 및 외래 대증 관찰 필요(Grade 2)',
      },
    }) + '\n```';
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply, providerUsed: 'test', phiMasked: true },
    });
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '2026-11-01 합성약 A 투여 후 2026-11-10 체온 39.4℃ 발열이 발생하여 투약 중단 후 회복됨.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G2')
      );
      expect(within(rightPane).getByText('v6.0')).toBeInTheDocument();

      fireEvent.click(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ }));
      const evalModal = screen.getByTestId('eval-checklist-modal');
      expect(within(evalModal).getByText(/CTCAE v6\.0 기준 약물 중단 및 외래 대증 관찰 필요/)).toBeInTheDocument();
      expect(within(evalModal).getByText(/CTCAE v6\.0 \(2025\.07 · MedDRA v28\.0\)/)).toBeInTheDocument();
      fireEvent.click(within(evalModal).getByRole('button', { name: 'Grade 4 (생명 위협) 선택' }));
      expect(within(evalModal).queryByText(/CTCAE v6\.0 기준 약물 중단 및 외래 대증 관찰 필요/)).not.toBeInTheDocument();
      fireEvent.click(within(evalModal).getByRole('button', { name: '✕' }));

      // 수동으로 G4를 확정한 상태에서 리뷰 AI가 미평가를 반환해도 기존 G4가 지워지지 않는다.
      send.mockResolvedValueOnce({
        ok: true,
        data: {
          reply: '```adr-update\n' + JSON.stringify({
            opinion: '재검토 의견',
            causality: { who: 'Possible (가능함)', kor: '5점 (Possible)', naranjo: '4점 (Possible)', ctcae: '미평가' },
          }) + '\n```',
          providerUsed: 'test',
          phiMasked: true,
        },
      });
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G4');

      fireEvent.click(screen.getByRole('button', { name: /설정/ }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '자세한 설정' }));
      });
      const settingsModal = screen.getByTestId('detailed-settings-modal');
      fireEvent.click(within(settingsModal).getByRole('button', { name: '평가 방식 · 규칙' }));
      const guidelineSection = within(settingsModal).getByRole('region', { name: 'CTCAE v6.0 가이드라인' });
      expect(within(guidelineSection).getByText('NCI CTCAE v6.0')).toBeInTheDocument();
      expect(within(guidelineSection).getByText('발표 2025-07-22')).toBeInTheDocument();
      expect(within(guidelineSection).getByText('MedDRA v28.0 연계')).toBeInTheDocument();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
    }
  });

  test('자동 추론된 CTCAE 등급은 본문 객관 근거가 바뀌면 다시 계산된다', async () => {
    const initialCase = {
      ...createBlankCase(),
      id: 'blank_ctcae_recalc',
      isBlank: false,
      lastStep: 1 as const,
      detail: '2026-11-01 합성약 A 투여 후 체온 39.4℃ 발열 발생.',
      adrRows: [{ term: '발열', meddra: '', startDate: '2026-11-01', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '투여중지' }],
      suspectRows: [{ drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1', startDate: '2026-11-01', endDate: '2026-11-01', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' }],
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(initialCase)]);
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    });
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-blank_ctcae_recalc');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G2')
      );

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      const writeEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      writeEditor.textContent = '2026-11-01 합성약 A 투여 후 체온 40.5℃ 발열이 30시간 지속됨.';
      fireEvent.input(writeEditor);
      fireEvent.blur(writeEditor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G4')
      );

      // 객관적 등급 근거(고열 등)가 빠지면 auto 출처 등급은 미평가로 돌아간다.
      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      const clearedEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      clearedEditor.textContent = '2026-11-01 합성약 A 투여 후 경미한 오심만 관찰되었으며 발열은 없었음.';
      fireEvent.input(clearedEditor);
      fireEvent.blur(clearedEditor);

      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE 미평가')
      );

      // 객관 근거가 없어도 AI 응답의 pairs[].ctcae가 새로 오면 그 AI 쌍 등급은 보존한다.
      send.mockResolvedValueOnce({
        ok: true,
        data: {
          reply:
            '```adr-update\n' +
            JSON.stringify({
              opinion: '재평가 의견',
              causality: {
                who: 'Possible (가능함)',
                kor: '3점 (Possible)',
                naranjo: '3점 (Possible)',
                pairs: [
                  {
                    term: '발열',
                    drug: '합성약 A',
                    who: 'Possible (가능함)',
                    kor: '3점 (Possible)',
                    naranjo: '3점 (Possible)',
                    ctcae: 'CTCAE G2 · 비중대',
                    sae: '비중대',
                    outcome: '회복중',
                  },
                ],
              },
            }) +
            '\n```',
          providerUsed: 'test',
          phiMasked: true,
        },
      });
      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G2')
      );
    } finally {
      load.mockRestore();
      send.mockRestore();
      lookup.mockRestore();
    }
  });

  test('KAERS 감사 누락 항목과 임상 확인 항목이 모두 없으면 두 완료 안내 문구를 함께 표시한다', async () => {
    const { rebuildCaseTexts } = await import('../utils/ruleEngine');
    const { SAMPLE_CASES } = await import('../data/seedCases');
    const base = rebuildCaseTexts(SAMPLE_CASES[0], (await import('../data/seedCases')).DEFAULT_REPORT_CONFIG, true);
    const completeCase = {
      ...base,
      id: 'kaers_all_clear_synth',
      meta: [...base.meta, { k: '보고자', v: '김약사(합성)' }],
      evalSummary: {
        ...base.evalSummary,
        doubts: [],
      },
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(completeCase)]);
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    });
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-kaers_all_clear_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() =>
        expect(within(rightPane).getByText('KAERS / E2B(R3) 보고 항목이 모두 충족되었습니다.')).toBeInTheDocument()
      );
      expect(within(rightPane).getByText('제출 전 확인할 누락·보완 사항이 없습니다.')).toBeInTheDocument();
    } finally {
      load.mockRestore();
      send.mockRestore();
      lookup.mockRestore();
    }
  });

  test('적용된 제안을 본문에서 직접 지운 뒤 되돌리기를 눌러도 applied 상태를 거짓으로 바꾸지 않고 알림을 띄운다', async () => {
    const base = createBlankCase();
    const fixCase = {
      ...base,
      id: 'undo_missing_target_synth',
      isBlank: false,
      lastStep: 2 as const,
      originalDetail: '투여 중단하였고 경과 관찰함.',
      detail: '투여 중단하였고 경과 관찰함.',
      fixes: [
        {
          id: 'fx_1',
          type: 'spell' as const,
          typeLabel: '맞춤법',
          orig: '중단햇고',
          sugg: '중단하였고',
          desc: '맞춤법 교정',
          applied: true,
          dictAdded: false,
          appliedTo: '중단하였고',
          offset: 3,
        },
      ],
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(fixCase)]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-undo_missing_target_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: '본문 수정' }));
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '완전히 새로 작성된 본문 내용.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '↶ 되돌리기' }));
      expect(screen.getByText('원래 문구를 찾을 수 없어 되돌리지 못했습니다.')).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '↶ 되돌리기' })).toBeInTheDocument();
    } finally {
      load.mockRestore();
    }
  });

  test('한글 IME 조합 중에는 외부 리렌더가 상세내용 편집 DOM을 덮어쓰지 않으며 blur 후 다시 입력이 반영된다', async () => {
    const imeCase = {
      ...createBlankCase(),
      id: 'ime_guard_synth',
      isBlank: false,
      lastStep: 2 as const,
      originalDetail: '초기 상세내용',
      detail: '초기 상세내용',
      pendingProposals: [
        {
          id: 'prop_detail_ime',
          kind: 'detail' as const,
          title: '본문 정리 제안',
          summary: '외부 정리본 적용',
          payload: { detail: '외부에서 반영된 정리본' },
          applied: false,
        },
      ],
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(imeCase)]);
    const send = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({ ok: false, offlinePreview: true });
    const lookup = vi.spyOn(tauriBridge, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-ime_guard_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;

      // 조합 중 외부 제안 적용으로 displayedDetail이 바뀌어도 조합 중인 DOM 텍스트는 덮어쓰지 않는다.
      fireEvent.focus(editor);
      fireEvent.compositionStart(editor);
      editor.textContent = 'ㄱ';
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: '정리본 적용' }));
      expect(editor.textContent).toBe('ㄱ');

      // 조합 취소 등으로 compositionend 없이 blur가 발생해도 composing 상태가 해제되어 다음 입력이 실제 상태에 저장된다.
      fireEvent.blur(editor);
      editor.textContent = '복구 후 저장된 본문';
      fireEvent.input(editor);

      // 단계 이동 후 돌아와도 DOM이 아닌 저장 상태('복구 후 저장된 본문')가 유지되는지 검증한다.
      fireEvent.click(screen.getByRole('button', { name: '③ 리뷰' }));
      await waitFor(() =>
        expect((container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement).textContent).toBe('복구 후 저장된 본문')
      );
    } finally {
      load.mockRestore();
      send.mockRestore();
      lookup.mockRestore();
    }
  });
});

describe('checklist lock preservation', () => {
  beforeEach(() => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function toggleFirstKorItemAndReevaluate(description: string) {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
    const evalModal = screen.getByTestId('eval-checklist-modal');
    fireEvent.click(within(evalModal).getByRole('button', { name: '1. 시간적 선후관계 판정' }));
    fireEvent.change(within(evalModal).getByLabelText('1. 시간적 선후관계 근거'), {
      target: { value: '수동 잠금 메모' },
    });
    expect(
      within(evalModal).getByRole('button', { name: '1. 시간적 선후관계 판정' }),
    ).toHaveClass('chk-badge', 'no');
    fireEvent.click(within(evalModal).getByRole('button', { name: '✕' }));
    const lockedText = within(rightPane)
      .getByRole('button', { name: /한국형 v2.0 체크/ })
      .textContent || '';

    fireEvent.change(within(rightPane).getByRole('combobox', { name: '평가 방식' }), {
      target: { value: 'strict' },
    });
    await waitFor(() => {
      expect(within(rightPane).getByRole('combobox', { name: '평가 방식' })).toHaveValue('strict');
    });
    await waitFor(() => {
      expect(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ })).toHaveTextContent(lockedText);
    });

    fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
    const reopened = screen.getByTestId('eval-checklist-modal');
    expect(
      within(reopened).getByRole('button', { name: '1. 시간적 선후관계 판정' }),
      description,
    ).toHaveClass('chk-badge', 'no');
    expect(within(reopened).getByLabelText('1. 시간적 선후관계 근거')).toHaveValue('수동 잠금 메모');
  }

  test('keeps a manually locked Korean item after the web fallback re-evaluation', async () => {
    await toggleFirstKorItemAndReevaluate('web fallback');
  });

  test('keeps a manually locked Korean item when the desktop call fails', async () => {
    vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockRejectedValueOnce(new Error('desktop failed'));
    await toggleFirstKorItemAndReevaluate('desktop failure fallback');
  });

  test('locks a Korean item when only its evidence note is edited', async () => {
    await act(async () => { render(<App />); });
    loadSamplesAndOpenFirstFromHome();
    const rightPane = document.getElementById('rightPane') as HTMLElement;
    fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
    const evalModal = screen.getByTestId('eval-checklist-modal');
    fireEvent.change(within(evalModal).getByLabelText('1. 시간적 선후관계 근거'), {
      target: { value: '메모만 수정한 잠금' },
    });
    fireEvent.click(within(evalModal).getByRole('button', { name: '✕' }));

    fireEvent.change(within(rightPane).getByRole('combobox', { name: '평가 방식' }), {
      target: { value: 'strict' },
    });
    await waitFor(() => {
      expect(within(rightPane).getByRole('combobox', { name: '평가 방식' })).toHaveValue('strict');
    });
    fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
    const reopened = screen.getByTestId('eval-checklist-modal');
    expect(within(reopened).getByLabelText('1. 시간적 선후관계 근거')).toHaveValue('메모만 수정한 잠금');
  });

  test('opens a saved document with its locked checklist item intact', async () => {
    const base: AdrCase = {
      ...createBlankCase(),
      id: 'blank_lock_saved',
      title: '저장된 잠금 문서',
      isBlank: false,
      lastStep: 3 as const,
      detail: '2026-11-01 합성약 A 투여 후 발진이 발생했고 투여 중단 후 회복되었다.',
      adrRows: [
        {
          term: '발진',
          meddra: '',
          startDate: '2026-11-02',
          endDate: '',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '',
        },
      ],
      suspectRows: [
        {
          drug: '합성약 A',
          kpicQuery: '',
          dose: '',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-11-01',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        },
      ],
    };
    const facts = deriveClinicalFacts(base);
    expect(facts).not.toBeNull();
    if (!facts) return;
    const items = buildDefaultKorItems(facts, base).map((item, idx) =>
      idx === 0
        ? { ...item, state: 'no' as const, score: -3, note: '저장된 잠금 메모', locked: true }
        : item,
    );
    const saved: AdrCase = {
      ...base,
      evalSummary: { ...base.evalSummary, korItems: items },
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(saved)]);
    try {
      await act(async () => { render(<App />); });
      await screen.findByTestId('doc-card-blank_lock_saved');
      fireEvent.click(
        screen.getByTestId('doc-card-blank_lock_saved').querySelector('.doc-card-open') as HTMLButtonElement,
      );
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      fireEvent.click(within(rightPane).getByRole('button', { name: /한국형 v2.0 체크/ }));
      const modal = screen.getByTestId('eval-checklist-modal');
      expect(
        within(modal).getByRole('button', { name: '1. 시간적 선후관계 판정' }),
      ).toHaveClass('chk-badge', 'no');
      expect(within(modal).getByLabelText('1. 시간적 선후관계 근거')).toHaveValue('저장된 잠금 메모');
    } finally {
      load.mockRestore();
    }
  });
});

describe('SAE input provenance in the review summary', () => {
  beforeEach(() => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test('an untouched SAE selection is summarized as SAE 미확인 instead of 비중대', async () => {
    const synthCase = {
      ...createBlankCase(),
      id: 'synth_sae_unconfirmed',
      isBlank: false,
      lastStep: 3 as const,
      title: '합성 SAE 미확인 사례',
      detail: '합성약 A 투여 후 발진. 발현일 2026-12-01.',
      rawEmr: '합성약 A 투여 후 발진. 발현일 2026-12-01.',
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-30', endDate: '2026-12-02', indication: '', meddraCode: '', action: '투여중지',
        rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: '',
        outcome: '회복중', sae: '', action: '',
      }],
    };
    const load = vi.spyOn(tauriBridge, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const chat = vi.spyOn(tauriBridge, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '```adr-update\n{}\n```', providerUsed: 'synthetic', phiMasked: false },
    });
    const evaluate = vi.spyOn(tauriBridge, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      await act(async () => { render(<App />); });
      await screen.findByTestId('doc-card-synth_sae_unconfirmed');
      fireEvent.click(
        screen.getByTestId('doc-card-synth_sae_unconfirmed').querySelector('.doc-card-open') as HTMLButtonElement,
      );
      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => expect(within(rightPane).getByText(/SAE 미확인/)).toBeInTheDocument(), { timeout: 5000 });
      expect(within(rightPane).queryByText('CTCAE 미평가 · 비중대')).not.toBeInTheDocument();
    } finally {
      load.mockRestore();
      chat.mockRestore();
      evaluate.mockRestore();
    }
  });
});
