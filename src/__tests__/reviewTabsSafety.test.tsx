import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { App } from '../App';
import { KaersTabPanel } from '../components/rightpanel/KaersTabPanel';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { createBlankCase } from '../data/seedCases';
import { getCaseStepLabel } from '../domain/adrUpdate';
import * as tauriAi from '../services/tauri/ai';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriSave from '../services/tauri/save';
import type { AdrCase } from '../types/adr';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { auditDetailH1Coverage } from '../utils/detailDistill';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { installWorkspaceTestHooks } from './support/workspaceTestHarness';

function loadSavedCase(doc: AdrCase) {
  return vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(doc)]);
}

function mockReviewBackends() {
  const lookup = vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
  const evaluate = vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
  return { lookup, evaluate };
}

function openReviewFromToolbar() {
  const toolbar = document.querySelector('.workspace-toolbar') as HTMLElement;
  fireEvent.click(within(toolbar).getByRole('button', { name: '리뷰 →' }));
}

describe('우측 패널 크롬형 탭 · 레거시 단계 호환 · 사후 안전 표시', { timeout: 15000 }, () => {
  installWorkspaceTestHooks();
  afterEach(() => vi.restoreAllMocks());

  function tabCase(over: Partial<AdrCase> = {}): AdrCase {
    return {
      ...createBlankCase(),
      id: 'chrome_tabs_synth',
      isBlank: false,
      lastStep: 3,
      title: '합성 탭 검증',
      detail: '합성약 A QD 처방 후 PO 투여, 발진 발생.',
      opinion: '합성 검토의견',
      fixes: [{
        id: 'fx_tab_1', type: 'spell', typeLabel: '맞춤법 교정', orig: '추적보고', sugg: '추적 보고',
        desc: '띄어쓰기', applied: false, dictAdded: false, appliedTo: null, offset: 0,
      }],
      adrRows: [{
        term: '발진', meddra: '10037844', startDate: '2026-03-05', endDate: '', timeNote: '',
        outcome: '회복중', sae: '비중대', action: '투여중지',
      }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        kor: '5점 (Possible)',
        naranjo: '4점 (Possible)',
      },
      ...over,
    };
  }

  test('탭 전환만으로 AI를 호출하지 않고 교정 실행 클릭 시에만 호출하며 금지약어 경고는 교정 탭에만 보여 준다', async () => {
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const load = loadSavedCase(tabCase({ detail: 'Cr 1.0 mg/dL, 합성약 A QD 처방 후 PO 투여, 발진 발생.' }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '```adr-update\n{"edits":[]}\n```', providerUsed: 'test', phiMasked: false },
    });
    const { lookup, evaluate } = mockReviewBackends();
    try {
      render(createElement(App));
      const card = await screen.findByTestId('doc-card-chrome_tabs_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const rightPane = document.getElementById('rightPane') as HTMLElement;

      const reviewTab = within(rightPane).getByRole('tab', { name: '리뷰' });
      const proofreadTab = within(rightPane).getByRole('tab', { name: /교정/ });
      expect(reviewTab).toHaveAttribute('aria-selected', 'true');
      expect(proofreadTab).toHaveTextContent(/교정\s*1/);
      expect(within(rightPane).queryByText(/금지약어 경고/)).toBeNull();
      expect(within(rightPane).queryByRole('button', { name: /안전 표기/ })).toBeNull();
      expect(within(rightPane).getByText(/MedDRA 표준 용어/)).toBeInTheDocument();

      fireEvent.click(proofreadTab);
      expect(proofreadTab).toHaveAttribute('aria-selected', 'true');
      expect(reviewTab).toHaveAttribute('aria-selected', 'false');
      expect(send).not.toHaveBeenCalled();
      expect(within(rightPane).getByRole('button', { name: /예외 단어/ })).toBeInTheDocument();
      expect(within(rightPane).getByText(/표준 의학용어/)).toBeInTheDocument();
      expect(within(rightPane).getByText(/MedDRA 표준 용어/)).toBeInTheDocument();
      expect(within(rightPane).getByText(/금지약어 경고/)).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: /안전 표기 "1일 1회\(매일\)"/ })).toBeInTheDocument();
      expect(within(rightPane).queryByText(/1\.0 mg/)).toBeNull();
      expect(within(rightPane).getByRole('button', { name: '추적 보고' })).toBeInTheDocument();

      fireEvent.click(within(rightPane).getByRole('button', { name: '다시 교정' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0][0].proofread).toBe(true);
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
      save.mockRestore();
    }
  });

  test('리뷰 오류 화면에서도 KOPS·ISMP 금지약어 경고를 중복 표시하지 않는다', async () => {
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const load = loadSavedCase(tabCase({ id: 'review_error_no_kops_synth', lastStep: 1, detail: '합성약 A QD 복용 후 발진.' }));
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: false,
      offlinePreview: false,
      error: '선택한 Ollama 모델(clef:27b)은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)',
    });
    const { lookup, evaluate } = mockReviewBackends();
    try {
      render(createElement(App));
      const card = await screen.findByTestId('doc-card-review_error_no_kops_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      openReviewFromToolbar();
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      await waitFor(() => expect(within(rightPane).getByText(/의사결정 전용/)).toBeInTheDocument());
      expect(within(rightPane).queryByText(/금지약어 경고/)).toBeNull();
      expect(within(rightPane).queryByRole('button', { name: /안전 표기/ })).toBeNull();
      fireEvent.click(within(rightPane).getByRole('tab', { name: /교정/ }));
      expect(within(rightPane).getByText(/금지약어 경고/)).toBeInTheDocument();
      expect(within(rightPane).getByRole('button', { name: /안전 표기 "1일 1회\(매일\)"/ })).toBeInTheDocument();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
      save.mockRestore();
    }
  });

  test('구 저장 문서의 lastStep: 2는 리뷰(3)로 정규화되고 미적용 교정이 있으면 교정 탭을 연다', async () => {
    const legacy = tabCase({
      id: 'legacy_step2_synth',
      lastStep: 2,
      reviewedAt: undefined,
      evalSummary: { ...createBlankCase().evalSummary },
    });
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const load = loadSavedCase(legacy);
    try {
      render(createElement(App));
      const card = await screen.findByTestId('doc-card-legacy_step2_synth');
      expect(getCaseStepLabel(legacy)).toBe('리뷰 완료');
      expect(getCaseStepLabel({ ...legacy, lastStep: 1, detail: '초안' })).toBe('쓰기 중');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      expect(screen.getByRole('button', { name: '② 리뷰' })).toHaveClass('active');
      const rightPane = document.getElementById('rightPane') as HTMLElement;
      expect(within(rightPane).getByRole('tab', { name: /교정/ })).toHaveAttribute('aria-selected', 'true');
      expect(within(rightPane).getByRole('button', { name: /예외 단어/ })).toBeInTheDocument();
    } finally {
      load.mockRestore();
      save.mockRestore();
    }
  });

  test('리뷰 도구줄의 글 위 제안 토글은 교정 제안이 있을 때만 다시 리뷰 앞에 보인다', async () => {
    const save = vi.spyOn(tauriSave, 'saveCaseSafe').mockResolvedValue(undefined);
    const load = loadSavedCase(tabCase({
      id: 'toolbar_ruby_synth',
      fixes: [{
        id: 'fx_ruby_1', type: 'clinical', typeLabel: '임상 표현 교정', orig: '합성약 A', sugg: '합성약 A(의심)',
        desc: '합성', applied: false, dictAdded: false, appliedTo: null, offset: 0,
      }],
    }));
    try {
      const { container } = render(createElement(App));
      const card = await screen.findByTestId('doc-card-toolbar_ruby_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      const ctaGroup = container.querySelector('.step-cta-group') as HTMLElement;
      const toggle = within(ctaGroup).getByRole('button', { name: '글 위 제안 1건' });
      const rerun = within(ctaGroup).getByRole('button', { name: '다시 리뷰' });
      expect(toggle.compareDocumentPosition(rerun) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      load.mockRestore();
      save.mockRestore();
    }
  });

  test('미확인 질문이 있어도 리뷰 전 확인 모달 없이 바로 리뷰를 실행한다', async () => {
    const openQuestionCase = tabCase({
      id: 'direct_review_synth',
      lastStep: 1,
      detail: '합성약 복용 후 발진이 발생하였다.',
      fixes: [],
      editQuestionItems: [{
        id: 'q_attr', question: '어느 약이 의심약인가요?', slot: 'attribution', status: 'open',
        options: [{ label: '합성약 A', value: '합성약 A' }],
      }],
      editQuestions: ['어느 약이 의심약인가요?'],
    });
    const load = loadSavedCase(openQuestionCase);
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockResolvedValue({
      ok: true,
      data: { reply: '```adr-update\n{"opinion":"직행 리뷰 의견"}\n```', providerUsed: 'test', phiMasked: false },
    });
    const { lookup, evaluate } = mockReviewBackends();
    try {
      render(createElement(App));
      const card = await screen.findByTestId('doc-card-direct_review_synth');
      fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
      openReviewFromToolbar();
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: '리뷰 전 확인' })).toBeNull();
      await waitFor(() => expect(screen.getByTestId('opinion-editor')).toHaveTextContent('직행 리뷰 의견'));
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      evaluate.mockRestore();
      load.mockRestore();
    }
  });

  test('KAERS 탭은 미확정 attribution·SAE 미확인·V5 치명 오류를 1줄 경고 배너로 표시한다', () => {
    const risky = tabCase({
      id: 'kaers_banner_synth',
      editQuestionItems: [{
        id: 'q_attr_banner', question: '의심약 역할을 확인했나요?', slot: 'attribution', status: 'open',
        options: [{ label: '합성약 A', value: '합성약 A' }],
      }],
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
      }],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Certain (확실함)' },
    });
    const { container } = render(createElement(KaersTabPanel, {
      curCase: risky, audit: auditKaersCompleteness(risky), onCopyText: vi.fn(),
    }));
    const banner = container.querySelector('.kaers-safety-banner') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner).toHaveTextContent('복사 전 확인:');
    expect(banner).toHaveTextContent('의심약 역할 미확인');
    expect(banner).toHaveTextContent('SAE(중대성) 미확인');
    expect(banner).toHaveTextContent('V5 치명');
    expect(within(container).getByRole('button', { name: '전체 복사' })).toBeEnabled();
  });

  test('깨끗한 리뷰 완료 사례에서는 H.1 누락만으로 VerificationSummaryCard를 렌더링하지 않는다', () => {
    const cleanCase: AdrCase = {
      ...createBlankCase(),
      id: 'clean_review_h1_synth',
      isBlank: false,
      lastStep: 3,
      reviewedAt: '2026-12-17T00:00:00.000Z',
      detail: '발진이 생겼다.',
      adrRows: [],
      suspectRows: [],
      concomRows: [],
    };
    expect(auditDetailH1Coverage(cleanCase.detail, cleanCase).some((item) => !item.present)).toBe(true);
    const cleanSummary: ReviewVerificationSummary = {
      caseId: cleanCase.id, source: 'single', violations: [], questions: [],
      repullHits: [], blockedRowKeys: [], causalityConflicts: [],
    };
    const { container } = render(createElement(VerificationSummaryCard, { summary: cleanSummary, curCase: cleanCase }));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('region', { name: '검증 요약' })).toBeNull();
  });

  test('VerificationSummaryCard는 가정·예외 칩과 1클릭 답변 반영 버튼을 보여 준다', () => {
    const onRerunReview = vi.fn();
    const onOpenSpan = vi.fn();
    const curCase = tabCase({
      id: 'assumption_chip_synth',
      detail: '발진이 생겼다.',
      editQuestionItems: [
        { id: 'q_open', question: '발현일을 확인했나요?', slot: 'onset', status: 'open', options: [] },
        { id: 'q_done', question: '투여를 중단했나요?', slot: 'withdrawal', status: 'answered', selectedOption: '중단함', options: [{ label: '중단함', value: '중단함' }] },
      ],
    });
    const summary: ReviewVerificationSummary = {
      caseId: curCase.id, source: 'single', violations: [], blockedRowKeys: [], causalityConflicts: [], repullHits: [],
      questions: [],
    };
    render(createElement(VerificationSummaryCard, {
      summary, curCase, onRerunReview, onOpenSpan,
    }));
    const card = screen.getByRole('region', { name: '검증 요약' });
    expect(card).toHaveTextContent('가정 · 예외');
    expect(card).toHaveTextContent('미확인 질문 · 발현일을 확인했나요?');
    expect(card).toHaveTextContent('상세내용 누락');
    fireEvent.click(within(card).getByRole('button', { name: '답변 반영 · 다시 리뷰' }));
    expect(onRerunReview).toHaveBeenCalledTimes(1);
  });
});
