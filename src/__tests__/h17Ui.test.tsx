import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HomeLibrary } from '../components/HomeLibrary';
import {
  INTRO_SEEN_STORAGE_KEY,
  PrismIntro,
  readIntroSeenSafe,
  shouldPlayPrismIntro,
} from '../components/PrismIntro';
import { ChatComposer } from '../components/chat/ChatComposer';
import { createBlankCase } from '../data/seedCases';
import type { ChatScope, LlmConfig } from '../types/adr';

afterEach(cleanup);

describe('H17 Glass UI enhancements', () => {
  test('shouldPlayPrismIntro only allows brand-new profile with motion enabled', () => {
    expect(
      shouldPlayPrismIntro({
        introSeen: false,
        onboardingDone: false,
        hasSavedCases: false,
        reducedMotion: false,
      }),
    ).toBe(true);
    expect(
      shouldPlayPrismIntro({
        introSeen: true,
        onboardingDone: false,
        hasSavedCases: false,
        reducedMotion: false,
      }),
    ).toBe(false);
    expect(
      shouldPlayPrismIntro({
        introSeen: false,
        onboardingDone: true,
        hasSavedCases: false,
        reducedMotion: false,
      }),
    ).toBe(false);
    expect(
      shouldPlayPrismIntro({
        introSeen: false,
        onboardingDone: false,
        hasSavedCases: true,
        reducedMotion: false,
      }),
    ).toBe(false);
    expect(
      shouldPlayPrismIntro({
        introSeen: false,
        onboardingDone: false,
        hasSavedCases: false,
        reducedMotion: true,
      }),
    ).toBe(false);
  });

  test('HomeLibrary shows left detailed folder preview without opening and removes 3-theme dots', () => {
    const c1 = {
      ...createBlankCase(),
      id: 'c_synth_1',
      title: '합성 첫 보고서',
      dept: '감염내과',
      suspectedDrug: '합성약 알파',
      detail: '투여 후 15분 뒤 발진이 나타났다.\n\n약물 중단 후 호전되었다.',
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
    };
    const c2 = {
      ...createBlankCase(),
      id: 'c_synth_2',
      title: '합성 둘째 보고서',
      dept: '영상의학과',
      suspectedDrug: '합성약 베타',
      detail: '조영제 투여 직후 구역감을 호소했다.',
      adrRows: [{ term: '구역', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
    };
    const onOpenCase = vi.fn();

    render(
      <HomeLibrary
        cases={[c1, c2]}
        onCreateNew={vi.fn()}
        onOpenCase={onOpenCase}
        onDeleteCase={vi.fn()}
        onLoadSamples={vi.fn()}
        onOpenModal={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /테마 / })).not.toBeInTheDocument();

    const preview = screen.getByRole('complementary', { name: '선택한 보고서 미리보기' });
    expect(within(preview).getByText('합성 첫 보고서')).toBeInTheDocument();
    expect(within(preview).getByText(/약물 중단 후 호전되었다/)).toBeInTheDocument();

    fireEvent.mouseEnter(screen.getByTestId('doc-card-c_synth_2'));
    expect(within(preview).getByText('합성 둘째 보고서')).toBeInTheDocument();
    expect(within(preview).getByText(/조영제 투여 직후 구역감을 호소했다/)).toBeInTheDocument();
    expect(onOpenCase).not.toHaveBeenCalled();

    fireEvent.click(within(preview).getByRole('button', { name: '이 문서 열기 →' }));
    expect(onOpenCase).toHaveBeenCalledWith('c_synth_2');
  });

  test('ChatComposer toggles cleanly between 질문 and 실행 scopes', () => {
    let currentScope: ChatScope = 'review';
    const setChatScope = vi.fn((next: ChatScope) => {
      currentScope = next;
    });
    const baseProps = {
      composerRef: { current: null },
      composerWrapRef: { current: null },
      fileInputRef: { current: null },
      imageInputRef: { current: null },
      pop: null as null,
      setPop: vi.fn(),
      attachments: [],
      setAttachments: vi.fn(),
      editingMessageId: null,
      editingAttachments: [],
      cancelEditing: vi.fn(),
      cancelCurrentWork: vi.fn(),
      submit: vi.fn(),
      llmConfig: {
        provider: 'auto',
        model: '',
        reasoningEffort: 'auto',
        maskPhiForCloud: true,
        confirmPhiBeforeSend: false,
      } as LlmConfig,
      providerStatuses: [],
      onSelectLlm: vi.fn(),
      onChangeReasoningEffort: vi.fn(),
      onRefreshProviders: vi.fn().mockResolvedValue(undefined),
      onOpenLlmSettings: vi.fn(),
      onOpenWiki: vi.fn(),
      workspacePath: '~/synthetic',
    };

    const { rerender } = render(
      <ChatComposer {...baseProps} chatScope={currentScope} setChatScope={setChatScope} />,
    );

    expect(screen.getByRole('button', { name: '실행' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '리뷰까지 한 번에' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '질문' }));
    expect(setChatScope).toHaveBeenCalledWith('ask');

    rerender(<ChatComposer {...baseProps} chatScope={currentScope} setChatScope={setChatScope} />);
    expect(screen.getByRole('button', { name: '질문' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '쓰기만' })).not.toBeInTheDocument();
    expect(screen.getByText('문서 수정 없이 답변만')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '실행' }));
    expect(setChatScope).toHaveBeenLastCalledWith('review');
  });

  test('PrismIntro records seen flag when reduced motion skips playback', () => {
    window.localStorage.removeItem(INTRO_SEEN_STORAGE_KEY);
    const prevMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as typeof window.matchMedia;
    const onComplete = vi.fn();
    try {
      render(<PrismIntro onComplete={onComplete} />);
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(readIntroSeenSafe()).toBe(true);
    } finally {
      window.matchMedia = prevMatchMedia;
      window.localStorage.removeItem(INTRO_SEEN_STORAGE_KEY);
    }
  });
});
