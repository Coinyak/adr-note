import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { A4OpinionStyleEditor, useOpinionStyleDrawer } from '../components/a4/A4OpinionStyleEditor';
import type { OpinionStylePreviewResult } from '../utils/opinionStyle';
import type { RuleSuggestionCandidate } from '../utils/ruleSuggestion';
import * as tauriAi from '../services/tauri/ai';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriSave from '../services/tauri/save';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { Modals } from '../components/Modals';
import { buildDefaultKorItems } from '../domain/evalChecklist';
import { deriveClinicalFacts } from '../domain/evalChecklist';
import { getMascotStatus, getTopPolicySelect, openNewBlankInEditor, loadSamplesAndOpenFirstFromHome, openReportSettingsFromHeader, openDetailedReportSettings, syntheticProfile, seedEvaluationProfileSettings, installWorkspaceTestHooks, waitForChatPaneTextGone, startReviewFromWrite, startProofreadInReview } from './support/workspaceTestHarness';
import type { AdrCase, EvaluationProfile, LiteratureItem, LlmConfig } from '../types/adr';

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

describe('ADR Note workspace & home library integration', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();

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
  test('상단과 A4 하단의 KAERS 8탭 진입을 제거한다', async () => {
    let container!: HTMLElement;
    await act(async () => { ({ container } = render(<App />)); });
    openNewBlankInEditor();

    const topShell = container.querySelector('.top-shell') as HTMLElement;
    expect(within(topShell).queryByRole('button', { name: 'KAERS 8탭' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'KAERS 8탭 도우미' })).not.toBeInTheDocument();
  });

test('리뷰 단계 상단 도구줄은 교정 제안이 없으면 글 위 제안을 숨기고 KAERS 8탭 도우미를 유지한다', async () => {
    const { container } = render(<App />);
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));

    const rightPane = document.getElementById('rightPane') as HTMLElement;
    expect(within(rightPane).queryByRole('button', { name: 'KAERS 8탭 도우미' })).not.toBeInTheDocument();

    const ctaGroup = container.querySelector('.step-cta-group') as HTMLElement;
    const openKaers = await within(ctaGroup).findByRole('button', { name: 'KAERS 8탭 도우미' });
    expect(openKaers).toHaveClass('btn-kaers-crimson');
    expect(within(ctaGroup).queryByRole('button', { name: /글 위 제안/ })).not.toBeInTheDocument();
    const rerunReview = within(ctaGroup).getByRole('button', { name: /다시 리뷰|리뷰 중/ });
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

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 리뷰' })); });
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

test('Gemini 3 Pro effort popover explains medium is sent as high, while 3.1 Pro keeps medium', async () => {
    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: {
        provider: 'geminiApi',
        model: 'gemini-3-pro',
        reasoningEffort: 'medium',
        maskPhiForCloud: true,
        confirmPhiBeforeSend: false,
        enabledProviders: [],
        visibleModels: {},
      },
    }));
    const first = render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '추론 강도 선택' }));
    expect(screen.getByTestId('gemini-medium-note')).toHaveTextContent('Gemini 3 Pro(구형 ID)');
    await act(async () => { first.unmount(); });

    window.localStorage.setItem('adr_note_settings_v1', JSON.stringify({
      onboardingDone: true,
      llmConfig: {
        provider: 'geminiApi',
        model: 'gemini-3.1-pro',
        reasoningEffort: 'medium',
        maskPhiForCloud: true,
        confirmPhiBeforeSend: false,
        enabledProviders: [],
        visibleModels: {},
      },
    }));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
    openNewBlankInEditor();
    fireEvent.click(screen.getByRole('button', { name: '추론 강도 선택' }));
    expect(screen.queryByTestId('gemini-medium-note')).not.toBeInTheDocument();
  });

test('renders every timestamped review stage and keeps the finished flow visible', async () => {
    const finishReplies: Array<(reply: tauriAi.LlmChatSafeResult) => void> = [];
    const request = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(({ onProgress }) => {
      onProgress?.('연결된 AI와 모델 확인 중');
      onProgress?.('AI 응답 대기 중 · 합성 모델');
      onProgress?.('AI 검토 항목 확인 중 1');
      onProgress?.('AI 검토 항목 확인 중 2');
      onProgress?.('AI 검토 항목 확인 중 3');
      return new Promise((resolve) => { finishReplies.push(resolve); });
    });
    let finishLookup: (items: []) => void = () => {};
    let reportLookup: ((message: string) => void) | undefined;
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementation((_, __, ___, ____, onProgress) => {
      reportLookup = onProgress;
      return new Promise((resolve) => { finishLookup = resolve; });
    });
    let finishEvaluation: (result: null) => void = () => {};
    const evaluation = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockImplementationOnce(() =>
      new Promise((resolve) => { finishEvaluation = resolve; }),
    ).mockResolvedValue(null);

    try {
      render(<App />);
      loadSamplesAndOpenFirstFromHome();
      const status = within(screen.getByRole('complementary', { name: 'AI 도우미' })).getByRole('status');
      const aiResult = (reply: string): tauriAi.LlmChatSafeResult => ({
        ok: true, data: { reply, providerUsed: 'test', phiMasked: false },
      });

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      expect(status).toHaveTextContent('문헌 조회 (1/1) · 다잘렉스주 100mg/5mL · 주입관련반응');
      expect(lookup).toHaveBeenCalledOnce();
      expect(request).not.toHaveBeenCalled();

      act(() => { reportLookup?.('약학정보원 조회 · 다잘렉스주 100mg/5mL · https://www.health.kr/drug/2017110300001'); });
      expect(status).toHaveTextContent('약학정보원 조회 · 다잘렉스주 100mg/5mL');
      expect(status).toHaveTextContent('health.kr/drug/2017110300001');
      expect(within(status).queryAllByRole('listitem')).toHaveLength(0);

      await act(async () => { finishLookup([]); });
      expect(status).toHaveTextContent('AI 요청');
      expect(status).toHaveTextContent('AI 검토 항목 확인 중 3');
      expect(status).not.toHaveTextContent('연결된 AI와 모델 확인 중');
      expect(within(status).queryAllByRole('listitem')).toHaveLength(0);
      await act(async () => { finishReplies[0](aiResult('형식이 빠진 합성 답변')); });
      fireEvent.click(within(status).getByRole('button', { expanded: false }));
      const liveDrawer = screen.getByRole('region', { name: '작업 상세 로그' });
      expect(liveDrawer).toHaveTextContent('보고서 응답 형식을 다시 요청하는 중');
      expect(within(liveDrawer).getByRole('link')).toHaveAttribute('href', 'https://www.health.kr/drug/2017110300001');

      await act(async () => { finishReplies[1](aiResult('```adr-update\n{"opinion":"합성 검토의견"}\n```')); });
      expect(status).toHaveTextContent('로컬 규칙');
      expect(status).toHaveTextContent(/규칙 평가 · 시간관계 .*중단 후 호전 .*대체 원인/);
      await act(async () => { finishEvaluation(null); });
      expect(status).toBeEmptyDOMElement();
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      expect(recentFlow).toHaveTextContent('로컬 규칙 완료');
      expect(recentFlow).toHaveTextContent(/규칙 평가 · 시간관계 .*중단 후 호전 .*대체 원인/);
      const completedDrawer = screen.getByRole('region', { name: '작업 상세 로그' });
      expect(completedDrawer).toHaveTextContent('AI 검토의견 수신 · 합성 검토의견');
      expect(completedDrawer).toHaveTextContent('로컬 규칙');
      expect(screen.getByText(/문헌 조회 (?:<)?[\d.]+초 · AI (?:<)?[\d.]+초 · 규칙 판정 (?:<)?[\d.]+초/)).toBeInTheDocument();
    } finally {
      request.mockRestore();
      lookup.mockRestore();
      evaluation.mockRestore();
    }
  });

test('explains provider rate limits when an AI review receives HTTP 429', async () => {
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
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
      startReviewFromWrite();
      expect(await screen.findByText(/제공자의 사용량 또는 요청 빈도 제한을 확인해 주세요/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '최근 리뷰 흐름' })).toHaveTextContent('실패'),
      );
      const recentFlow = screen.getByRole('region', { name: '최근 리뷰 흐름' });
      expect(recentFlow).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);
      expect(recentFlow).toHaveTextContent('실패');
      expect(recentFlow).toHaveTextContent('요청을 완료하지 못했습니다.');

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
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '② 리뷰' })); });
    const rightPane = document.getElementById('rightPane')!;
    expect(within(rightPane).getAllByText('미평가').length).toBeGreaterThanOrEqual(4);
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
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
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

      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      const rightSelect = within(rightPane).getByRole('combobox', { name: '평가 방식' }) as HTMLSelectElement;
      expect(Array.from(rightSelect.options).some((option) => option.textContent === '외래 신속 검토')).toBe(true);

      // 우측 패널 드롭다운에서 사용자 정의 방식을 선택하면 상단 드롭다운과 동기화되고 기준이 표시된다.
      fireEvent.change(rightSelect, { target: { value: customOption!.value } });
      await waitFor(() => expect(topSelect.value).toBe(customOption!.value));
      expect(within(rightPane).getAllByText(/재투여력이 없으면 불확실성을 명시/).length).toBeGreaterThanOrEqual(1);

      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].systemPrompt).toContain('[선택한 평가 방식: 외래 신속 검토]');
      expect(send.mock.calls[0][0].systemPrompt).toContain('재투여력이 없으면 불확실성을 명시하고 첫 투여 반응 여부를 우선 구분한다.');

      // 기본 방식(표준 보고)으로 되돌리면 사용자 정의 방식이 해제되고 프롬프트에서도 빠진다.
      fireEvent.change(topSelect, { target: { value: 'clinical' } });
      await waitFor(() => expect(rightSelect.value).toBe('clinical'));
      expect(within(rightPane).queryAllByText(/재투여력이 없으면 불확실성을 명시/)).toHaveLength(0);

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
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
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
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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

    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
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
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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

test('버튼 리뷰와 채팅 리뷰가 긴 본문을 중복 없이 끝까지 한 번씩 전송한다', async () => {
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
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

      startReviewFromWrite();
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
      expect(chatCall.userPrompt).toContain('현재 보고서를 리뷰해 주세요.');
      expect(chatCall.userPrompt).toContain('[구조화된 대화 맥락]');
      expect(chatCall.userPrompt.split(tailMarker)).toHaveLength(1);
      expect(chatCall.systemPrompt).toContain(tailMarker);
      expect(chatCall.systemPrompt.split(tailMarker)).toHaveLength(2);

      // 앱 자체 길이 상한 없이 12,000자 이후의 꼬리 표식까지 전달한다.
      const overLimitBody = `${'A'.repeat(12000)}${'B'.repeat(250)}`;
      editor.textContent = overLimitBody;
      fireEvent.input(editor);
      fireEvent.blur(editor);

      fireEvent.click(screen.getByRole('button', { name: '다시 리뷰' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2][0].systemPrompt).toContain(overLimitBody);
      expect(send.mock.calls[2][0].systemPrompt).not.toContain('입력 길이 제한');
      await waitForChatPaneTextGone(/12,001~12,250자 생략/);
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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null)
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
    let finishEvaluation: ((value: tauriClinical.CausalityEvaluationResult | null) => void) | undefined;
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishEvaluation = resolve; }))
      .mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([{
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
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe')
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
    let finishReview!: (result: tauriAi.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe')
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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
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

test('오래된 리뷰 요청이 최신 리뷰 결과를 덮어쓰지 않는다', async () => {
    const finishReviews: Array<(result: tauriAi.LlmChatSafeResult) => void> = [];
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(
      () => new Promise((resolve) => { finishReviews.push(resolve); }),
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const reviewResult = (title: string, opinion: string): tauriAi.LlmChatSafeResult => ({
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

      const reviewCta = within(document.querySelector('.workspace-toolbar') as HTMLElement).getByRole('button', { name: '리뷰 →' });
      act(() => { reviewCta.dispatchEvent(new MouseEvent('click', { bubbles: true })); reviewCta.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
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
    let finishReview!: (result: tauriAi.LlmChatSafeResult) => void;
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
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
    let finishReview!: (result: tauriAi.LlmChatSafeResult) => void;
    let finishPolicy!: (value: tauriClinical.CausalityEvaluationResult | null) => void;
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishPolicy = resolve; }))
      .mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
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
    let finishReview!: (result: tauriAi.LlmChatSafeResult) => void;
    let finishPolicy!: (value: tauriClinical.CausalityEvaluationResult | null) => void;
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishPolicy = resolve; }))
      .mockResolvedValue(null);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishReview = resolve; }),
    );
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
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
    let finishStrict: ((value: tauriClinical.CausalityEvaluationResult | null) => void) | undefined;
    let finishClinical: ((value: tauriClinical.CausalityEvaluationResult | null) => void) | undefined;
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe')
      .mockImplementationOnce(() => new Promise((resolve) => { finishStrict = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishClinical = resolve; }))
      .mockResolvedValue(null);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      loadSamplesAndOpenFirstFromHome();
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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

    startProofreadInReview();
    const rightPane = document.getElementById('rightPane')!;
    await waitFor(() => {
      expect(within(rightPane).getByRole('button', { name: '중단하였고' })).toBeInTheDocument();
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
    const rerunEdit = within(rightPane).getByRole('button', { name: '다시 교정' });
    expect(within(workspaceToolbar).queryByRole('button', { name: '다시 첨삭' })).not.toBeInTheDocument();
    expect(within(workspaceToolbar).getByRole('button', { name: '다시 리뷰' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    expect(document.getElementById('workspaceGrid')).toHaveClass('right-hidden');
    const revisedBody = 'vancomycin 1g 투여 후 발진 발생해 중단햇음. 숨 안참.';
    const inlineForDrag = screen.getByTestId('ruby-inline-editor');
    fireEvent.mouseDown(inlineForDrag, { clientX: 20, clientY: 20, buttons: 1 });
    fireEvent.mouseMove(inlineForDrag, { clientX: 90, clientY: 20, buttons: 1 });
    fireEvent.doubleClick(inlineForDrag, { clientX: 90, clientY: 20 });
    expect(screen.getByTestId('ruby-inline-editor')).toBeInTheDocument();

    const inlineTextNode = inlineForDrag.firstChild;
    if (inlineTextNode && inlineTextNode.nodeType === Node.TEXT_NODE) {
      const wordRange = document.createRange();
      wordRange.setStart(inlineTextNode, 0);
      wordRange.setEnd(inlineTextNode, Math.min(4, inlineTextNode.textContent?.length ?? 0));
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(wordRange);
    }
    fireEvent.mouseDown(inlineForDrag, { clientX: 20, clientY: 20, buttons: 1 });
    fireEvent.doubleClick(inlineForDrag, { clientX: 20, clientY: 20 });
    window.getSelection()?.removeAllRanges();
    detailEditor.textContent = revisedBody;
    fireEvent.input(detailEditor);
    fireEvent.blur(detailEditor);
    fireEvent.click(screen.getByRole('button', { name: /분석 패널/ }));
    fireEvent.click(rerunEdit);
    await waitFor(() => {
      expect(within(screen.getByTestId('ruby-inline-editor')).getByText('중단하였음')).toHaveClass('hl-rt');
    });
    expect(detailEditor.textContent).toBe(revisedBody);

    // 2. Editable KAERS tables with clean empty defaults & invalid date warning
    fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
    expect(screen.queryByText('이상반응 입력')).not.toBeInTheDocument();
    expect(within(homeGrid).getByText('Vancomycin 1g IV')).toBeInTheDocument();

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
      const restoredGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
      expect(within(restoredGrid).getByText('Vancomycin 1g IV')).toBeInTheDocument();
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
          { drug: '합성의심약A 500mg PO', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여함 - 이상사례 재발' },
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
            { term: '저혈당', drug: '합성의심약A 500mg PO', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', korItems:[3,3,1,2,1,3,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), naranjoItems:[1,2,1,2,2,1,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), ctcae: 'CTCAE G3', sae: '중대 (의학적으로 중요)', outcome: '회복됨' },
            { term: '횡문근융해', drug: '합성의심약B 20mg PO', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '6점 (Probable)', korItems:[3,3,1,0,0,2,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), naranjoItems:[1,2,1,0,2,0,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), ctcae: 'CTCAE G3', sae: '중대 (입원/연장)', outcome: '회복중' },
            { term: '세로토닌 증후군', drug: '합성의심약B 20mg PO', who: 'Possible (가능함)', kor: '5점 (Possible)', naranjo: '4점 (Possible)', korItems:[3,0,0,0,0,2,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), naranjoItems:[1,2,1,0,0,0,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), ctcae: 'CTCAE G4', sae: '중대 (생명위협)', outcome: '회복됨' },
          ],
        },
      }) +
      '\n```';
    const chat = vi
      .spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '2026-11-01 합성의심약A 500mg PO, 합성의심약B 20mg PO, 합성병용약 5mg PO 투여를 시작하였다. 2026-11-02 저혈당이 발생해 합성의심약A 투여를 중단했고, 2026-11-05 횡문근융해, 2026-11-08 세로토닌 증후군이 발생해 합성의심약B 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));

      const rightPane = document.getElementById('rightPane')!;
      // 리뷰가 끝나면 분리 제안 카드가 뜬다 (자동으로 나누지 않는다)
      await waitFor(() => {
        expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument();
      });
      expect(within(rightPane).getByRole('button', { name: '사건별 문서로 분리' })).toBeInTheDocument();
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
      fireEvent.click(within(rightPane).getByRole('button', { name: '사건별 문서로 분리' }));
      await waitFor(() => {
        expect(screen.getByText(/사건 3건으로 보고서를 분리했습니다/)).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: '문서 목록' }));
      expect(screen.getByTestId('home-doc-count')).toHaveTextContent('4건');
      const homeGrid = screen.getByTestId('home-library').querySelector('.home-grid') as HTMLElement;
      expect(within(homeGrid).getByText('합성 다중 사례 보고서 — 저혈당')).toBeInTheDocument();

      // 저혈당 문서는 그 사건의 의심약·평가만 따로 갖고 공통 정보는 복사된다
      const hypoglycemiaCard = within(homeGrid).getByText('합성 다중 사례 보고서 — 저혈당').closest('article')!;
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
      .spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '주입 시작 1시간 뒤 발열 오한 저혈압이 함께 나타나 수액 부하 후 회복되었다.';
      fireEvent.blur(detailEditor);

      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
      fireEvent.click(await screen.findByRole('button', { name: '자동 판정' }));

      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => {
        expect(within(rightPane).getByText('증상 묶기 제안 (진단명으로 보고)')).toBeInTheDocument();
      });
      // from→to 카드 형태: 증상 나열 → 진단명
      expect(within(rightPane).getByText(/증상 행: "발열 · 오한 · 저혈압"/)).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: '주입관련반응' })).toBeInTheDocument();

      // 적용 전에는 자동 묶음 없이 증상 3행이 그대로다
      expect((screen.getByLabelText('이상반응명 1') as HTMLInputElement).value).toBe('발열');
      expect((screen.getByLabelText('이상반응명 2') as HTMLInputElement).value).toBe('오한');
      expect((screen.getByLabelText('이상반응명 3') as HTMLInputElement).value).toBe('저혈압');

      // 적용을 눌렀을 때만 증상 행이 진단명 한 행으로 묶인다
      fireEvent.click(within(rightPane).getByRole('button', { name: '주입관련반응' }));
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
          { drug: '합성의심약C 10mg PO', startDate: '2026-11-01', endDate: '2026-11-02', action: '투여중지', rechallenge: '재투여함 - 이상사례 재발' },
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
            { term: '저혈당', drug: '합성의심약C 10mg PO', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', korItems:[3,3,1,2,1,3,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), naranjoItems:[1,2,1,2,2,1,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), ctcae: 'CTCAE G3', sae: '중대 (의학적으로 중요)', outcome: '회복됨' },
            { term: '횡문근융해', drug: '합성의심약D 40mg PO', who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '2점 (Possible)', korItems:[3,0,0,0,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), naranjoItems:[0,2,0,0,0,0,0,0,0,0].map((score,i)=>({label:`${i+1}`,state:score>0?'ok':'na',score,note:'합성'})), ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복중' },
          ],
        },
      }) +
      '\n```';
    const chat = vi
      .spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValue({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } });
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '2026-11-01 합성의심약C 10mg PO와 합성의심약D 40mg PO 투여를 시작하였다. 2026-11-02 저혈당이 발생해 합성의심약C 투여를 중단했고, 2026-11-05 횡문근융해가 발생해 합성의심약D 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      startReviewFromWrite();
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
    let finishSecondReview!: (result: tauriAi.LlmChatSafeResult) => void;
    const chat = vi
      .spyOn(tauriAi, 'sendLlmChatSafe')
      .mockResolvedValueOnce({ ok: true, data: { reply: reviewReply, providerUsed: 'test', phiMasked: false } })
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecondReview = resolve; }));
    try {
      render(<App />);
      openNewBlankInEditor();
      const detailEditor = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detailEditor.textContent = '2026-11-01 합성의심약C 10mg PO와 합성의심약D 40mg PO 투여를 시작하였다. 2026-11-02 저혈당이 발생해 합성의심약C 투여를 중단했고, 2026-11-05 횡문근융해가 발생해 합성의심약D 투여를 중단하였다.';
      fireEvent.blur(detailEditor);

      startReviewFromWrite();
      const rightPane = document.getElementById('rightPane')!;
      await waitFor(() => expect(within(rightPane).getByText('보고서 분리 제안')).toBeInTheDocument());
      await waitFor(() => expect(chat).toHaveBeenCalledOnce());

      fireEvent.click(within(rightPane).getByRole('button', { name: '자동 판정' }));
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

test('문헌 조회 시 괄호 안 영문 성분명과 kpicQuery를 보존해 전달한다', async () => {
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([{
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
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe')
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
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(async ({ systemPrompt }) => {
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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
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
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementationOnce(async ({ systemPrompt }) => {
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementationOnce(async (drugName, genericEn) => {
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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      openNewBlankInEditor();
      const detail = document.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      detail.textContent = '아세트아미노펜 복용 후 발진 발생';
      fireEvent.blur(detail);
      startReviewFromWrite();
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementationOnce(
      () => new Promise((resolve) => { finishLookup = resolve; }),
    );
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe');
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"근거 문헌 PMID: 11111111, PMID: 22222222, PMID: 99999999 및 10.1056/synthetic.2024 참고"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const audit = vi.spyOn(tauriLiterature, 'auditCitationsSafe')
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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: {
        reply: '```adr-update\n{"opinion":"인용 식별자가 없는 일반 합성 검토의견"}\n```',
        providerUsed: 'test',
        phiMasked: false,
      },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const audit = vi.spyOn(tauriLiterature, 'auditCitationsSafe');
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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      await act(async () => { await Promise.resolve(); });
      openNewBlankInEditor();
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));

      const auditSection = await screen.findByRole('region', { name: 'KAERS / ICH E2B(R3) 보고 완성도 감사' });
      expect(within(auditSection).getByText('필수 누락 4건')).toBeInTheDocument();
      expect(within(auditSection).getAllByText('MISSING · 누락').length).toBeGreaterThanOrEqual(4);

      const addAdrBtn = screen.getByRole('button', { name: '+ 이상반응 행 추가' });
      const jumpBtn = within(auditSection).getByRole('button', { name: '이상사례명 · MedDRA · 중대성 이동' });
      const btnRectSpy = vi.spyOn(jumpBtn, 'getBoundingClientRect').mockReturnValue({
        x: 900, y: 300, top: 300, left: 900, right: 926, bottom: 324, width: 26, height: 24, toJSON: () => ({}),
      });
      const targetRectSpy = vi.spyOn(addAdrBtn, 'getBoundingClientRect').mockReturnValue({
        x: 200, y: 420, top: 420, left: 200, right: 320, bottom: 450, width: 120, height: 30, toJSON: () => ({}),
      });
      fireEvent.mouseEnter(jumpBtn);
      expect(document.querySelector('.kaers-jump-connector')).toBeInTheDocument();
      fireEvent.click(jumpBtn);
      expect(addAdrBtn).toHaveFocus();
      fireEvent.blur(jumpBtn);
      fireEvent.mouseLeave(jumpBtn);
      await waitFor(() => {
        expect(document.querySelector('.kaers-jump-connector')).not.toBeInTheDocument();
      });
      btnRectSpy.mockRestore();
      targetRectSpy.mockRestore();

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

test('문헌 일부 조회 실패 시 실패한 조회만 재시도 버튼으로 누락 약물만 다시 조회한다', async () => {
    let alphaAttempts = 0;
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementation(async (drugName) => {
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

      startReviewFromWrite();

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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementation(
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

      startReviewFromWrite();
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));

      const composer = container.querySelector('#chatInput')!;
      composer.textContent = '잠깐, 문헌은 빼줘';
      fireEvent.input(composer);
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
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: splitResponse, providerUsed: 'test', phiMasked: true },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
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

      startReviewFromWrite();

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
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementation(async (drugName) => {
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

      startReviewFromWrite();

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
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockImplementation(
      () => new Promise<LiteratureItem[]>((resolve) => { resolveLookup = resolve; })
    );
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    try {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();

      fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
      fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '합성 오심' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 의심약 추가' }));
      fireEvent.change(screen.getByLabelText('의심약명 1'), { target: { value: '합성트라마돌주 50mg/1ml (Tramadol)' } });
      startReviewFromWrite();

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
    const spy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthetic)]);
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
    const spy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthetic)]);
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
    const step3Btn = within(rightPane).queryByRole('button', { name: '② 리뷰' });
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe');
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const llmSpy = vi
      .spyOn(tauriAi, 'sendLlmChatSafe')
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

it('새 평가 방식 만들기에서 긴 글 후보를 추출해 기존 기준을 보존하고 저장한다', async () => {
    const syntheticLongText =
      '합성 과거 검토의견 모음입니다. 중단 후 호전 여부가 확인되지 않으면 미상으로 표시하고, 검토의견의 마지막 문장은 평가합니다.로 끝냅니다. '.repeat(3);
    const safeCriteria = '중단 후 호전 여부가 확인되지 않으면 미상으로 표시한다.';
    const safeStyle = '검토의견의 마지막 문장은 "평가합니다."로 끝낸다.';
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({ ok: false, offlinePreview: true });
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValueOnce({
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
    const loadSpy = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([]);
    const llmSpy = vi
      .spyOn(tauriAi, 'sendLlmChatSafe')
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
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply, providerUsed: 'test', phiMasked: true },
    });
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      await waitFor(() => expect(screen.getByTestId('home-new-doc')).toBeInTheDocument());
      openNewBlankInEditor();
      const editor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      editor.textContent = '2026-11-01 합성약 A 투여 후 2026-11-10 체온 39.4℃ 발열이 발생하여 투약 중단 후 회복됨.';
      fireEvent.input(editor);
      fireEvent.blur(editor);

      startReviewFromWrite();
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
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(initialCase)]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    });
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      const { container } = render(<App />);
      const card = await screen.findByTestId('doc-card-blank_ctcae_recalc');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);

      startReviewFromWrite();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() =>
        expect(within(rightPane).getByRole('button', { name: /CTCAE \/ 법정 SAE/ })).toHaveTextContent('CTCAE G2')
      );

      fireEvent.click(screen.getByRole('button', { name: '① 쓰기' }));
      const writeEditor = container.querySelector('[data-asec="detail"] .a4-editor') as HTMLDivElement;
      writeEditor.textContent = '2026-11-01 합성약 A 투여 후 체온 40.5℃ 발열이 30시간 지속됨.';
      fireEvent.input(writeEditor);
      fireEvent.blur(writeEditor);

      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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

      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(completeCase)]);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: true,
    });
    const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
    try {
      render(<App />);
      const card = await screen.findByTestId('doc-card-kaers_all_clear_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: '② 리뷰' }));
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
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockRejectedValueOnce(new Error('desktop failed'));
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
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(saved)]);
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
    const load = vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(synthCase)]);
    const chat = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '```adr-update\n{}\n```', providerUsed: 'synthetic', phiMasked: false },
    });
    const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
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

describe('A4OpinionStyleEditor async race and stale-opinion guards', () => {
  function EditorHarness({
    casesById,
    onPreviewOpinionStyle,
    onSuggestRulesFromDiff,
    onApplyOpinionStyle,
  }: {
    casesById: Record<string, AdrCase>;
    onPreviewOpinionStyle?: (ruleText: string, baseOpinion: string) => Promise<OpinionStylePreviewResult>;
    onSuggestRulesFromDiff?: (before: string, after: string) => Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }>;
    onApplyOpinionStyle: (params: Record<string, unknown>) => boolean | void;
  }) {
    const [caseId, setCaseId] = useState(Object.keys(casesById)[0]);
    const [updatedCases, setUpdatedCases] = useState(casesById);
    const curCase = updatedCases[caseId];
    const drawer = useOpinionStyleDrawer({ curCase, reportConfig: DEFAULT_REPORT_CONFIG });
    return (
      <div>
        {Object.keys(updatedCases).map((id) => (
          <button key={id} type="button" onClick={() => setCaseId(id)}>{`switch-${id}`}</button>
        ))}
        <button
          type="button"
          onClick={() =>
            setUpdatedCases((prev) => ({
              ...prev,
              [caseId]: { ...prev[caseId], opinion: '직접 추가 수정된 최신 검토의견입니다.' },
            }))
          }
        >
          edit-opinion-directly
        </button>
        <button type="button" onClick={drawer.togglePolishDrawer}>
          문장 다듬기
        </button>
        <button
          type="button"
          onClick={() => drawer.setManualEditDiff({ before: '수동 전 의견입니다.', after: curCase.opinion })}
        >
          set-manual-diff
        </button>
        <A4OpinionStyleEditor
          drawer={drawer}
          curCase={curCase}
          activeProfile={null}
          opinionStyleBusy={false}
          ruleSuggestBusy={false}
          canUndoOpinionStyle={false}
          onPreviewOpinionStyle={onPreviewOpinionStyle}
          onSuggestRulesFromDiff={onSuggestRulesFromDiff}
          onApplyOpinionStyle={onApplyOpinionStyle as never}
        />
      </div>
    );
  }

  test('discards late preview from previous case after switching cases', async () => {
    let resolvePreview!: (res: OpinionStylePreviewResult) => void;
    const onPreview = vi.fn(() => new Promise<OpinionStylePreviewResult>((resolve) => {
      resolvePreview = resolve;
    }));
    const caseA = { ...createBlankCase(), id: 'case_a', opinion: '보고서 A 검토의견입니다.' };
    const caseB = { ...createBlankCase(), id: 'case_b', opinion: '보고서 B 검토의견입니다.' };

    render(
      <EditorHarness
        casesById={{ case_a: caseA, case_b: caseB }}
        onPreviewOpinionStyle={onPreview}
        onApplyOpinionStyle={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /문장 다듬기/ }));
    const drawer = screen.getByRole('region', { name: '문장 미리보기 · 규칙 저장' });
    fireEvent.change(within(drawer).getByRole('textbox', { name: '표현 규칙 내용' }), {
      target: { value: '간결한 어미' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: '미리보기' }));

    fireEvent.click(screen.getByRole('button', { name: 'switch-case_b' }));
    fireEvent.click(screen.getByRole('button', { name: /문장 다듬기/ }));

    await act(async () => {
      resolvePreview({
        ok: true,
        beforeOpinion: '보고서 A 검토의견입니다.',
        afterOpinion: '늦게 도착한 보고서 A 결과입니다.',
        source: 'ai',
        check: { ok: true, violations: [], warnings: [], metrics: { beforeChars: 15, afterChars: 17, beforeSentences: 1, afterSentences: 1 } },
      });
    });

    expect(screen.queryByText('늦게 도착한 보고서 A 결과입니다.')).not.toBeInTheDocument();
  });

  test('preserves user rule input edited while AI rule suggestion is in flight', async () => {
    let resolveSuggest!: (res: { candidates: RuleSuggestionCandidate[]; error?: string }) => void;
    const caseA = { ...createBlankCase(), id: 'case_suggest', opinion: '수동 후 의견입니다.' };

    render(
      <EditorHarness
        casesById={{ case_suggest: caseA }}
        onSuggestRulesFromDiff={() => new Promise((resolve) => { resolveSuggest = resolve; })}
        onApplyOpinionStyle={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'set-manual-diff' }));
    fireEvent.click(screen.getByRole('button', { name: '이 표현을 규칙으로 저장' }));
    const drawer = screen.getByRole('region', { name: '문장 미리보기 · 규칙 저장' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'AI로 규칙 후보 제안' }));

    const ruleInput = within(drawer).getByRole('textbox', { name: '표현 규칙 내용' }) as HTMLInputElement;
    fireEvent.change(ruleInput, { target: { value: '사용자가 수정 중인 규칙' } });

    await act(async () => {
      resolveSuggest({
        candidates: [{ id: 'c1', kind: 'style', rule: 'AI 제안 규칙', rationale: '사유', source: 'ai' }],
      });
    });

    expect(ruleInput.value).toBe('사용자가 수정 중인 규칙');
    expect(within(drawer).getByRole('button', { name: /AI 제안 규칙/ })).toBeInTheDocument();
  });

  test('passes manual diff saved opinion baseline so stale opinion edits are blocked before applying', () => {
    const caseA = { ...createBlankCase(), id: 'case_manual', opinion: '수동 편집 직후 의견입니다.' };
    const onApply = vi.fn(() => true);

    render(
      <EditorHarness
        casesById={{ case_manual: caseA }}
        onApplyOpinionStyle={onApply}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'set-manual-diff' }));
    fireEvent.click(screen.getByRole('button', { name: '이 표현을 규칙으로 저장' }));
    const drawer = screen.getByRole('region', { name: '문장 미리보기 · 규칙 저장' });
    fireEvent.click(within(drawer).getByRole('button', { name: /문장 적용/ }));

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      expectedCaseId: 'case_manual',
      expectedCurrentOpinion: '수동 편집 직후 의견입니다.',
      prevOpinion: '수동 전 의견입니다.',
      nextOpinion: '수동 편집 직후 의견입니다.',
    }));
  });

  test('re-preview after rejected stale manual apply uses latest opinion instead of outdated manualEditDiff.before', async () => {
    const caseA = { ...createBlankCase(), id: 'case_retry_preview', opinion: '1차 수동 편집 의견입니다.' };
    const onPreview = vi.fn(async (_rule: string, base: string): Promise<OpinionStylePreviewResult> => ({
      ok: true,
      beforeOpinion: base,
      afterOpinion: `${base} (다듬음)`,
      source: 'local',
      check: { ok: true, violations: [], warnings: [], metrics: { beforeChars: base.length, afterChars: base.length + 6, beforeSentences: 1, afterSentences: 1 } },
    }));
    const onApply = vi.fn(() => false);

    render(
      <EditorHarness
        casesById={{ case_retry_preview: caseA }}
        onPreviewOpinionStyle={onPreview}
        onApplyOpinionStyle={onApply}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'set-manual-diff' }));
    fireEvent.click(screen.getByRole('button', { name: '이 표현을 규칙으로 저장' }));
    fireEvent.click(screen.getByRole('button', { name: 'edit-opinion-directly' }));

    const drawer = screen.getByRole('region', { name: '문장 미리보기 · 규칙 저장' });
    fireEvent.click(within(drawer).getByRole('button', { name: /문장 적용/ }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(within(drawer).getByRole('button', { name: '미리보기' })).toBeInTheDocument();

    fireEvent.change(within(drawer).getByRole('textbox', { name: '표현 규칙 내용' }), {
      target: { value: '간결하게 끝냅니다.' },
    });
    await act(async () => {
      fireEvent.click(within(drawer).getByRole('button', { name: '미리보기' }));
    });
    expect(onPreview).toHaveBeenCalledWith('간결하게 끝냅니다.', '직접 추가 수정된 최신 검토의견입니다.');
  });
});
