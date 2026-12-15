import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { HomeLibrary } from '../components/HomeLibrary';
import {
  PrismIntro,
  shouldPlayPrismIntro,
} from '../components/PrismIntro';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import { ChatComposer } from '../components/chat/ChatComposer';
import { createBlankCase } from '../data/seedCases';
import * as aiEffects from '../utils/aiEffects';
import { diffFixText } from '../utils/fixDiff';
import { computeSingleBendConnector } from '../utils/jumpConnector';
import { appendChatQuote } from '../utils/chatComposer';
import type { ChatScope, LlmConfig } from '../types/adr';

afterEach(cleanup);

describe('H17 Glass UI enhancements', () => {
  test('PrismIntro bounds backing-store resolution at 1.25x and 1440px CSS width', () => {
    const previousWidth = window.innerWidth;
    const previousRatio = window.devicePixelRatio;
    const setViewport = (width: number, ratio: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: ratio });
    };
    const stubCtx = new Proxy(
      {
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === 'string' && prop in target) return target[prop];
          return vi.fn();
        },
      },
    );
    const ctxSpy = vi
      .spyOn(aiEffects, 'getCanvas2dContext')
      .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
    setViewport(1280, 2);
    try {
      const { container } = render(<PrismIntro onComplete={vi.fn()} />);
      const canvas = container.querySelector('canvas') as HTMLCanvasElement;
      expect(canvas.width).toBe(1440);
      expect(canvas.width).toBeLessThanOrEqual(1440);
      expect(canvas.width / Math.max(1, window.innerWidth)).toBeLessThanOrEqual(1.25);
      expect(canvas.height).toBeGreaterThan(0);
    } finally {
      setViewport(previousWidth, previousRatio);
      ctxSpy.mockRestore();
    }
  });


  test('shouldPlayPrismIntro plays on every launch unless reduced motion is enabled', () => {
    expect(shouldPlayPrismIntro({ reducedMotion: false })).toBe(true);
    expect(shouldPlayPrismIntro({ reducedMotion: true })).toBe(false);
  });

  test('HomeLibrary opens previewed case by clicking folder without extra open button and toggles pop phase on hover', () => {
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
    expect(screen.queryByRole('button', { name: '이 문서 열기 →' })).not.toBeInTheDocument();

    const preview = screen.getByRole('complementary', { name: '선택한 보고서 미리보기' });
    const folder = within(preview).getByRole('button', { name: '합성 첫 보고서 열기' });
    expect(within(preview).getByText('합성 첫 보고서')).toBeInTheDocument();
    expect(within(preview).getByText(/약물 중단 후 호전되었다/)).toBeInTheDocument();
    expect(folder).toHaveAttribute('data-pop', 'idle');

    fireEvent.mouseEnter(screen.getByTestId('doc-card-c_synth_2'));
    expect(within(preview).getByText('합성 둘째 보고서')).toBeInTheDocument();
    expect(within(preview).getByText(/조영제 투여 직후 구역감을 호소했다/)).toBeInTheDocument();
    expect(folder).toHaveAttribute('data-pop', 'a');
    expect(onOpenCase).not.toHaveBeenCalled();

    fireEvent.mouseEnter(screen.getByTestId('doc-card-c_synth_1'));
    expect(folder).toHaveAttribute('data-pop', 'b');

    fireEvent.mouseEnter(screen.getByTestId('doc-card-c_synth_2'));
    expect(folder).toHaveAttribute('data-pop', 'a');

    fireEvent.click(within(preview).getByRole('button', { name: '합성 둘째 보고서 열기' }));
    expect(onOpenCase).toHaveBeenCalledWith('c_synth_2');

    fireEvent.keyDown(folder, { key: 'Enter' });
    expect(onOpenCase).toHaveBeenCalledTimes(2);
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
    expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument();

    rerender(
      <ChatComposer
        {...baseProps}
        chatScope={currentScope}
        setChatScope={setChatScope}
        activity="review"
      />,
    );
    expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '보내기' })).not.toBeInTheDocument();

    const chatInput = document.getElementById('chatInput')!;
    chatInput.textContent = '추가 설명을 해줘';
    fireEvent.input(chatInput);
    expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '보내기' })).not.toBeInTheDocument();

    chatInput.textContent = '문헌 조회 제외';
    fireEvent.input(chatInput);
    expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument();

    rerender(
      <ChatComposer
        {...baseProps}
        chatScope={currentScope}
        setChatScope={setChatScope}
        activity="review"
        attachments={[{ label: '파일: note.txt' }]}
      />,
    );
    expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();

    rerender(<ChatComposer {...baseProps} chatScope={currentScope} setChatScope={setChatScope} activity="review" />);
    chatInput.textContent = '';
    fireEvent.input(chatInput);
    expect(screen.getByRole('button', { name: '작업 중단' })).toBeInTheDocument();

    act(() => {
      appendChatQuote(chatInput, '문헌 조회 제외');
    });
    expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument();

    rerender(
      <ChatComposer {...baseProps} chatScope={currentScope} setChatScope={setChatScope} activity="review" editingMessageId="m1" />,
    );
    expect(screen.getByRole('button', { name: '보내기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '작업 중단' })).not.toBeInTheDocument();
  });

  test('PrismIntro completes immediately when reduced motion skips playback', () => {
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
    } finally {
      window.matchMedia = prevMatchMedia;
    }
  });

  test('PrismIntro starts drawing immediately from t=0, animates late-mounted .folio, and closes cleanly on Escape', () => {
    const prevRaf = window.requestAnimationFrame;
    const prevCancel = window.cancelAnimationFrame;
    const stubCtx = new Proxy(
      {
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === 'string' && prop in target) return target[prop];
          return vi.fn();
        },
      },
    );
    let rafId = 0;
    let nextFrame: FrameRequestCallback | undefined;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      nextFrame = cb;
      return ++rafId;
    });
    window.cancelAnimationFrame = vi.fn();
    const ctxSpy = vi
      .spyOn(aiEffects, 'getCanvas2dContext')
      .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
    const onComplete = vi.fn();
    const homeShell = document.createElement('div');
    homeShell.className = 'home-shell';
    const leaf = document.createElement('div');
    leaf.className = 'folio';
    try {
      document.body.appendChild(homeShell);
      const { container } = render(<PrismIntro onComplete={onComplete} />);
      expect(onComplete).not.toHaveBeenCalled();
      expect(rafId).toBeGreaterThan(0);
      expect(homeShell.classList.contains('prism-intro-active')).toBe(true);

      // First rAF tick arrives with dt = 0; intro must stay at t = 0 rather than skipping ahead.
      act(() => { nextFrame?.(1000); });
      const word = container.querySelector<HTMLElement>('#word');
      expect(word?.style.opacity).toBe('0');

      // Dynamically mount .folio after async case loading and advance into the reveal window (~1.6s wall-clock).
      document.body.appendChild(leaf);
      for (let ts = 1040; ts <= 2640; ts += 40) {
        act(() => { nextFrame?.(ts); });
      }
      expect(onComplete).not.toHaveBeenCalled();
      expect(leaf.style.transform).not.toBe('');
      expect(leaf.style.opacity).not.toBe('');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(homeShell.classList.contains('prism-intro-active')).toBe(false);
      expect(leaf.style.transform).toBe('');
      expect(leaf.style.opacity).toBe('');
    } finally {
      homeShell.remove();
      leaf.remove();
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancel;
      ctxSpy.mockRestore();
    }
  });

  test('PrismIntro completes within ~2s without per-frame gradient allocations', () => {
    const prevRaf = window.requestAnimationFrame;
    const prevCancel = window.cancelAnimationFrame;
    const createLinearGradient = vi.fn(() => ({ addColorStop: vi.fn() }));
    const createRadialGradient = vi.fn(() => ({ addColorStop: vi.fn() }));
    const drawImage = vi.fn();
    const stubCtx = new Proxy(
      {
        createLinearGradient,
        createRadialGradient,
        drawImage,
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === 'string' && prop in target) return target[prop];
          return vi.fn();
        },
      },
    );
    let nextFrame: FrameRequestCallback | undefined;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      nextFrame = cb;
      return 1;
    });
    window.cancelAnimationFrame = vi.fn();
    const ctxSpy = vi
      .spyOn(aiEffects, 'getCanvas2dContext')
      .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
    const onComplete = vi.fn();
    try {
      render(<PrismIntro onComplete={onComplete} />);
      createLinearGradient.mockClear();
      createRadialGradient.mockClear();
      drawImage.mockClear();

      act(() => { nextFrame?.(1000); });
      for (let ts = 1040; ts <= 3040; ts += 40) {
        if (onComplete.mock.calls.length > 0) break;
        act(() => { nextFrame?.(ts); });
      }
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(createLinearGradient).not.toHaveBeenCalled();
      expect(createRadialGradient).not.toHaveBeenCalled();
      expect(drawImage).toHaveBeenCalled();
    } finally {
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancel;
      ctxSpy.mockRestore();
    }
  });

  test.each([16, 40, 100])(
    'PrismIntro completes normally around ~2s at %ims frame intervals and skips cleanly on click',
    (stepMs) => {
      const prevRaf = window.requestAnimationFrame;
      const prevCancel = window.cancelAnimationFrame;
      const stubCtx = new Proxy(
        {
          createLinearGradient: () => ({ addColorStop: vi.fn() }),
          createRadialGradient: () => ({ addColorStop: vi.fn() }),
        } as Record<string, unknown>,
        {
          get(target, prop) {
            if (typeof prop === 'string' && prop in target) return target[prop];
            return vi.fn();
          },
        },
      );
      let nextFrame: FrameRequestCallback | undefined;
      window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        nextFrame = cb;
        return 1;
      });
      window.cancelAnimationFrame = vi.fn();
      const ctxSpy = vi
        .spyOn(aiEffects, 'getCanvas2dContext')
        .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
      const onComplete = vi.fn();
      try {
        render(<PrismIntro onComplete={onComplete} />);
        let ts = 1000;
        act(() => { nextFrame?.(ts); });
        while (ts < 3200 && onComplete.mock.calls.length === 0) {
          ts += stepMs;
          act(() => { nextFrame?.(ts); });
        }
        expect(onComplete).toHaveBeenCalledTimes(1);
        expect(ts - 1000).toBeGreaterThanOrEqual(1900);
        expect(ts - 1000).toBeLessThanOrEqual(2100);
      } finally {
        window.requestAnimationFrame = prevRaf;
        window.cancelAnimationFrame = prevCancel;
        ctxSpy.mockRestore();
      }

      const clickComplete = vi.fn();
      const ctxSpy2 = vi
        .spyOn(aiEffects, 'getCanvas2dContext')
        .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
      try {
        const { container } = render(<PrismIntro onComplete={clickComplete} />);
        fireEvent.click(container.querySelector('#arrival')!);
        expect(clickComplete).toHaveBeenCalledTimes(1);
      } finally {
        window.requestAnimationFrame = prevRaf;
        window.cancelAnimationFrame = prevCancel;
        ctxSpy2.mockRestore();
      }
    },
  );

  test('PrismIntro caps a long mid-animation pause at 0.1s per tick and useAnimationFrame keeps its 0.05s default cap', () => {
    const prevRaf = window.requestAnimationFrame;
    const prevCancel = window.cancelAnimationFrame;
    const stubCtx = new Proxy(
      {
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === 'string' && prop in target) return target[prop];
          return vi.fn();
        },
      },
    );
    let nextFrame: FrameRequestCallback | undefined;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      nextFrame = cb;
      return 1;
    });
    window.cancelAnimationFrame = vi.fn();
    const ctxSpy = vi
      .spyOn(aiEffects, 'getCanvas2dContext')
      .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
    const onComplete = vi.fn();
    try {
      render(<PrismIntro onComplete={onComplete} />);
      act(() => { nextFrame?.(1000); });
      act(() => { nextFrame?.(2500); });
      expect(onComplete).not.toHaveBeenCalled();

      let ts = 2500;
      for (let i = 1; i <= 46; i += 1) {
        ts += 40;
        act(() => { nextFrame?.(ts); });
        expect(onComplete).not.toHaveBeenCalled();
      }
      ts += 40;
      act(() => { nextFrame?.(ts); });
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancel;
      ctxSpy.mockRestore();
    }

    const dts: number[] = [];
    const Probe: React.FC = () => {
      useAnimationFrame(true, (dt) => { dts.push(dt); });
      return null;
    };
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      nextFrame = cb;
      return 1;
    });
    try {
      render(<Probe />);
      act(() => { nextFrame?.(1000); });
      act(() => { nextFrame?.(2500); });
      expect(dts).toEqual([0, 0.05]);
    } finally {
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancel;
    }
  });

  test('diffFixText isolates changed tokens in a sentence and handles spacing edits', () => {
    const sentence = diffFixText(
      'vancomycin 1g 투여 후 발진 발생해 중단햇고',
      'vancomycin 1g 투여 후 발진 발생해 중단하였고',
    );
    expect(sentence.origParts.filter((p) => p.changed).map((p) => p.text)).toEqual(['중단햇고']);
    expect(sentence.suggParts.filter((p) => p.changed).map((p) => p.text)).toEqual(['중단하였고']);

    const spacing = diffFixText('추적보고', '추적 보고');
    expect(spacing.origParts).toEqual([{ text: '추적보고', changed: true }]);
    expect(spacing.suggParts).toEqual([{ text: '추적 보고', changed: true }]);

    const identical = diffFixText('동일 문장', '동일 문장');
    expect(identical.origParts).toEqual([{ text: '동일 문장', changed: false }]);
    expect(identical.suggParts).toEqual([{ text: '동일 문장', changed: false }]);
  });

  test('computeSingleBendConnector draws a single-bend dashed polyline between pin and target', () => {
    const rect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });

    const bent = computeSingleBendConnector(rect(900, 300, 26, 24), rect(400, 180, 180, 28));
    expect(bent).toEqual({
      points: '900,312 580,312 580,194',
      startX: 900,
      startY: 312,
      endX: 580,
      endY: 194,
    });

    const flat = computeSingleBendConnector(rect(900, 182, 26, 24), rect(400, 180, 180, 28));
    expect(flat?.points).toBe('900,194 580,194');

    expect(computeSingleBendConnector(rect(0, 0, 0, 0), rect(400, 180, 180, 28))).toBeNull();
  });

  test('PrismIntro holds playback while readyToPlay is false and starts cleanly when readyToPlay becomes true', () => {
    const prevRaf = window.requestAnimationFrame;
    const prevCancel = window.cancelAnimationFrame;
    const stubCtx = new Proxy(
      {
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (typeof prop === 'string' && prop in target) return target[prop];
          return vi.fn();
        },
      },
    );
    const rafSpy = vi.fn(() => 1);
    window.requestAnimationFrame = rafSpy;
    window.cancelAnimationFrame = vi.fn();
    const ctxSpy = vi
      .spyOn(aiEffects, 'getCanvas2dContext')
      .mockReturnValue(stubCtx as unknown as CanvasRenderingContext2D);
    const onComplete = vi.fn();
    try {
      const { rerender } = render(<PrismIntro onComplete={onComplete} readyToPlay={false} />);
      expect(rafSpy).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();

      rerender(<PrismIntro onComplete={onComplete} readyToPlay={true} />);
      expect(rafSpy).toHaveBeenCalled();
    } finally {
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancel;
      ctxSpy.mockRestore();
    }
  });
});
