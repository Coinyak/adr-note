import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4AiAura } from '../components/A4AiAura';
import { UiUxSettingsTab } from '../components/UiUxSettingsTab';
import { AURA_EDGE_FEATHER, applyAuraEdgeFeather } from '../utils/auraFeather';
import {
  DEFAULT_UI_SETTINGS,
  createAuraPools,
  isDocumentAuraActivity,
  normalizeDeskTheme,
  normalizeUiSettings,
  renderAuraFrame,
} from '../utils/aiEffects';

interface GradientStop {
  offset: number;
  color: string;
}

function createMockCanvasContext() {
  const gradients: GradientStop[][] = [];
  const createGradient = () => {
    const stops: GradientStop[] = [];
    gradients.push(stops);
    return {
      addColorStop: vi.fn((offset: number, color: string) => {
        stops.push({ offset, color });
      }),
    };
  };
  const compositeOps: string[] = [];
  let composite = 'source-over';
  const ctx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    createRadialGradient: vi.fn(createGradient),
    createLinearGradient: vi.fn(createGradient),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    setTransform: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    compositeOps,
    gradients,
    get globalCompositeOperation() {
      return composite;
    },
    set globalCompositeOperation(value: string) {
      compositeOps.push(value);
      composite = value;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D & { compositeOps: string[]; gradients: GradientStop[][] };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('aiEffects', () => {
  test('normalizes uiSettings and desk theme with safe defaults', () => {
    expect(normalizeUiSettings(undefined)).toEqual(DEFAULT_UI_SETTINGS);
    expect(DEFAULT_UI_SETTINGS.originTransition).toBe('deck');
    expect(normalizeUiSettings({ aiAuraStyle: 'shards', aiAuraIntensity: 'vivid' })).toEqual({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'vivid',
      originTransition: 'deck',
    });
    expect(normalizeUiSettings({ aiAuraStyle: 'wave', aiAuraIntensity: 'subtle' })).toEqual({
      aiAuraStyle: 'wave',
      aiAuraIntensity: 'subtle',
      originTransition: 'deck',
    });
    expect(normalizeUiSettings({ aiAuraStyle: 'off' })).toEqual({
      aiAuraStyle: 'off',
      aiAuraIntensity: 'subtle',
      originTransition: 'deck',
    });
    for (const originTransition of ['deck', 'peel', 'slide', 'lift', 'hinge'] as const) {
      expect(normalizeUiSettings({ originTransition }).originTransition).toBe(originTransition);
    }
    expect(normalizeUiSettings({ originTransition: 'spin' as never })).toEqual(DEFAULT_UI_SETTINGS);
    expect(normalizeUiSettings({ aiAuraStyle: 'unknown' as never, aiAuraIntensity: 'bad' as never })).toEqual(
      DEFAULT_UI_SETTINGS,
    );
    expect(normalizeDeskTheme('clean')).toBe('clean');
    expect(normalizeDeskTheme('warm')).toBe('clean');
    expect(normalizeDeskTheme('sage')).toBe('clean');
    expect(normalizeDeskTheme('invalid')).toBeNull();
  });

  test('renders mist, shards, wave, and off frames cleanly with edge feather masks', () => {
    const pools = createAuraPools(0.5);
    for (const style of ['mist', 'shards', 'wave', 'off'] as const) {
      const backCtx = createMockCanvasContext();
      const frontCtx = createMockCanvasContext();
      renderAuraFrame({
        backCtx,
        frontCtx,
        width: 500,
        height: 300,
        rect: { x: 128, y: 128, w: 412, h: 212 },
        time: 1.5,
        style,
        intensity: style === 'shards' ? 'vivid' : 'subtle',
        activity: 'review',
        pools,
      });
      expect(backCtx.clearRect).toHaveBeenCalledWith(0, 0, 500, 300);
      expect(frontCtx.clearRect).toHaveBeenCalledWith(0, 0, 500, 300);
      if (style === 'off') {
        expect(backCtx.arc).not.toHaveBeenCalled();
        expect(backCtx.fillRect).not.toHaveBeenCalled();
        expect(frontCtx.fillRect).not.toHaveBeenCalled();
      } else if (style === 'shards') {
        expect(backCtx.lineTo).toHaveBeenCalled();
      } else {
        expect(backCtx.arc).toHaveBeenCalled();
      }
      if (style !== 'off') {
        expect(backCtx.fillRect).toHaveBeenCalledTimes(2);
        expect(frontCtx.fillRect).toHaveBeenCalledTimes(2);
        expect(backCtx.compositeOps).toContain('destination-in');
        expect(frontCtx.compositeOps).toContain('destination-in');
        expect(backCtx.globalCompositeOperation).toBe('source-over');
        expect(frontCtx.globalCompositeOperation).toBe('source-over');
      }
    }
  });

  test('keeps the aura edge feather soft and monotonic when narrow side margins shrink the canvas', () => {
    for (const [width, height] of [[320, 528], [96, 140]] as const) {
      const ctx = createMockCanvasContext();
      applyAuraEdgeFeather(ctx, width, height);
      expect(ctx.fillRect).toHaveBeenCalledTimes(2);
      expect(ctx.fillRect).toHaveBeenNthCalledWith(1, 0, 0, width, height);
      expect(ctx.fillRect).toHaveBeenNthCalledWith(2, 0, 0, width, height);
      expect(ctx.compositeOps).toEqual(['destination-in', 'source-over']);
      expect(ctx.globalCompositeOperation).toBe('source-over');
      expect(ctx.gradients).toHaveLength(2);
      const feather = Math.min(AURA_EDGE_FEATHER, width / 2, height / 2);
      for (const [index, stops] of ctx.gradients.entries()) {
        const span = index === 0 ? width : height;
        expect(stops.map((stop) => stop.offset)).toEqual([0, feather / span, 1 - feather / span, 1]);
        expect(stops.map((stop) => stop.color)).toEqual([
          'rgba(0,0,0,0)',
          'rgba(0,0,0,1)',
          'rgba(0,0,0,1)',
          'rgba(0,0,0,0)',
        ]);
      }
    }
  });

  test('A4AiAura clamps right padding to a narrow pane so the layer cannot overflow horizontally', async () => {
    const pane = document.createElement('section');
    const sheet = document.createElement('article');
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 320 });
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 500 });
    pane.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 320, bottom: 500, width: 320, height: 500, x: 0, y: 0, toJSON: () => ({}),
    });
    sheet.getBoundingClientRect = () => ({
      left: 16, top: 20, right: 304, bottom: 400, width: 288, height: 380, x: 16, y: 20, toJSON: () => ({}),
    });
    render(
      <A4AiAura
        active
        activity="review"
        style="mist"
        intensity="subtle"
        paneRef={{ current: pane }}
        sheetRef={{ current: sheet }}
      />,
    );
    const layer = screen.getByTestId('a4-ai-aura');
    await waitFor(() => expect(layer.style.width).toBe('320px'));
    expect(layer.style.left).toBe('0px');
    expect(parseFloat(layer.style.left) + parseFloat(layer.style.width)).toBeLessThanOrEqual(320);
  });

  test('UiUxSettingsTab switches styles and intensity under single Glass theme', () => {    const onChangeUiSettings = vi.fn();
    const { rerender } = render(
      <UiUxSettingsTab
        uiSettings={DEFAULT_UI_SETTINGS}
        onChangeUiSettings={onChangeUiSettings}
      />,
    );

    expect(screen.queryByRole('radiogroup', { name: '화면 배경 톤' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /3D 프리즘 파편/ }));
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'subtle',
      originTransition: 'deck',
    });

    fireEvent.click(screen.getByRole('radio', { name: '선명함' }));
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'mist',
      aiAuraIntensity: 'vivid',
      originTransition: 'deck',
    });

    rerender(
      <UiUxSettingsTab
        uiSettings={{ aiAuraStyle: 'off', aiAuraIntensity: 'subtle', originTransition: 'deck' }}
        onChangeUiSettings={onChangeUiSettings}
      />,
    );
    expect(screen.getByRole('radio', { name: '선명함' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /끄기/ })).toBeChecked();
  });

  test('UiUxSettingsTab selects origin transition motion and previews it immediately', () => {
    const onChangeUiSettings = vi.fn();
    const { rerender } = render(
      <UiUxSettingsTab
        uiSettings={DEFAULT_UI_SETTINGS}
        onChangeUiSettings={onChangeUiSettings}
      />,
    );
    for (const label of [
      '카드 덱 스윕 & 착지',
      '종이 넘김 와이프',
      '양방향 패럴랙스 슬라이드',
      '수직 리프트 & 착지',
      '책등 소프트 힌지',
    ]) {
      expect(screen.getByRole('radio', { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }))
        .toBeInTheDocument();
    }
    const stage = screen.getByTestId('uiux-transition-stage');
    expect(stage).toHaveAttribute('data-transition', 'deck');
    expect(stage).not.toHaveClass('is-flipped');

    fireEvent.click(screen.getByRole('radio', { name: /책등 소프트 힌지/ }));
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'mist',
      aiAuraIntensity: 'subtle',
      originTransition: 'hinge',
    });
    expect(stage).toHaveClass('is-flipped');
    expect(stage).toHaveAttribute('data-motion', 'to-back');

    rerender(
      <UiUxSettingsTab
        uiSettings={{ ...DEFAULT_UI_SETTINGS, originTransition: 'hinge' }}
        onChangeUiSettings={onChangeUiSettings}
      />,
    );
    expect(screen.getByTestId('uiux-transition-stage')).toHaveAttribute('data-transition', 'hinge');

    fireEvent.click(screen.getByRole('button', { name: /보고서로 돌아가기/ }));
    expect(screen.getByTestId('uiux-transition-stage')).not.toHaveClass('is-flipped');
    expect(screen.getByTestId('uiux-transition-stage')).toHaveAttribute('data-motion', 'to-front');
  });

  test('UiUxSettingsTab supports arrow-key navigation in radiogroups', () => {
    const onChangeUiSettings = vi.fn();
    render(
      <UiUxSettingsTab
        uiSettings={DEFAULT_UI_SETTINGS}
        onChangeUiSettings={onChangeUiSettings}
      />,
    );

    const mistRadio = screen.getByRole('radio', { name: /오로라 안개/ });
    expect(mistRadio).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: /3D 프리즘 파편/ })).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(mistRadio, { key: 'ArrowRight' });
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'subtle',
      originTransition: 'deck',
    });
  });

  test('A4AiAura renders only when active and style is not off', () => {
    const paneRef = { current: document.createElement('section') };
    const sheetRef = { current: document.createElement('article') };

    const { rerender } = render(
      <A4AiAura
        active={false}
        activity="review"
        style="mist"
        intensity="subtle"
        paneRef={paneRef}
        sheetRef={sheetRef}
      />,
    );
    expect(screen.queryByTestId('a4-ai-aura')).not.toBeInTheDocument();

    rerender(
      <A4AiAura
        active
        activity="edit"
        style="wave"
        intensity="vivid"
        paneRef={paneRef}
        sheetRef={sheetRef}
      />,
    );
    const aura = screen.getByTestId('a4-ai-aura');
    expect(aura).toHaveAttribute('data-aura-style', 'wave');
    expect(aura).toHaveAttribute('data-aura-intensity', 'vivid');
    expect(aura).toHaveAttribute('data-aura-activity', 'edit');

    rerender(
      <A4AiAura
        active
        activity="edit"
        style="off"
        intensity="vivid"
        paneRef={paneRef}
        sheetRef={sheetRef}
      />,
    );
    expect(screen.queryByTestId('a4-ai-aura')).not.toBeInTheDocument();
  });

  test('isDocumentAuraActivity allows only draft, edit, and review', () => {
    expect(isDocumentAuraActivity('draft')).toBe(true);
    expect(isDocumentAuraActivity('edit')).toBe(true);
    expect(isDocumentAuraActivity('review')).toBe(true);
    expect(isDocumentAuraActivity('answer')).toBe(false);
    expect(isDocumentAuraActivity(undefined)).toBe(false);
    expect(isDocumentAuraActivity(null)).toBe(false);
  });
});
