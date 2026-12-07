import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { A4AiAura } from '../components/A4AiAura';
import { UiUxSettingsTab } from '../components/UiUxSettingsTab';
import {
  DEFAULT_UI_SETTINGS,
  createAuraPools,
  isDocumentAuraActivity,
  normalizeDeskTheme,
  normalizeUiSettings,
  renderAuraFrame,
} from '../utils/aiEffects';

function createMockCanvasContext() {
  const gradient = { addColorStop: vi.fn() };
  return {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setTransform: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('aiEffects', () => {
  test('normalizes uiSettings and desk theme with safe defaults', () => {
    expect(normalizeUiSettings(undefined)).toEqual(DEFAULT_UI_SETTINGS);
    expect(normalizeUiSettings({ aiAuraStyle: 'shards', aiAuraIntensity: 'vivid' })).toEqual({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'vivid',
    });
    expect(normalizeUiSettings({ aiAuraStyle: 'wave', aiAuraIntensity: 'subtle' })).toEqual({
      aiAuraStyle: 'wave',
      aiAuraIntensity: 'subtle',
    });
    expect(normalizeUiSettings({ aiAuraStyle: 'off' })).toEqual({
      aiAuraStyle: 'off',
      aiAuraIntensity: 'subtle',
    });
    expect(normalizeUiSettings({ aiAuraStyle: 'unknown' as never, aiAuraIntensity: 'bad' as never })).toEqual(
      DEFAULT_UI_SETTINGS,
    );
    expect(normalizeDeskTheme('warm')).toBe('warm');
    expect(normalizeDeskTheme('sage')).toBe('sage');
    expect(normalizeDeskTheme('invalid')).toBeNull();
  });

  test('renders mist, shards, wave, and off frames cleanly', () => {
    const pools = createAuraPools(0.5);
    for (const style of ['mist', 'shards', 'wave', 'off'] as const) {
      const backCtx = createMockCanvasContext();
      const frontCtx = createMockCanvasContext();
      renderAuraFrame({
        backCtx,
        frontCtx,
        width: 500,
        height: 300,
        rect: { x: 44, y: 44, w: 412, h: 212 },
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
      } else if (style === 'shards') {
        expect(backCtx.lineTo).toHaveBeenCalled();
      } else {
        expect(backCtx.arc).toHaveBeenCalled();
      }
    }
  });

  test('UiUxSettingsTab switches styles, intensity, and desk theme', () => {
    const onChangeUiSettings = vi.fn();
    const onChangeTheme = vi.fn();
    const { rerender } = render(
      <UiUxSettingsTab
        uiSettings={DEFAULT_UI_SETTINGS}
        onChangeUiSettings={onChangeUiSettings}
        theme="clean"
        onChangeTheme={onChangeTheme}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: /3D 프리즘 파편/ }));
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'subtle',
    });

    fireEvent.click(screen.getByRole('radio', { name: '선명함' }));
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'mist',
      aiAuraIntensity: 'vivid',
    });

    fireEvent.click(screen.getByRole('radio', { name: '따뜻한 종이' }));
    expect(onChangeTheme).toHaveBeenCalledWith('warm');

    rerender(
      <UiUxSettingsTab
        uiSettings={{ aiAuraStyle: 'off', aiAuraIntensity: 'subtle' }}
        onChangeUiSettings={onChangeUiSettings}
        theme="warm"
        onChangeTheme={onChangeTheme}
      />,
    );
    expect(screen.getByRole('radio', { name: '선명함' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /끄기/ })).toBeChecked();
  });

  test('UiUxSettingsTab supports arrow-key navigation in radiogroups', () => {
    const onChangeUiSettings = vi.fn();
    const onChangeTheme = vi.fn();
    render(
      <UiUxSettingsTab
        uiSettings={DEFAULT_UI_SETTINGS}
        onChangeUiSettings={onChangeUiSettings}
        theme="clean"
        onChangeTheme={onChangeTheme}
      />,
    );

    const mistRadio = screen.getByRole('radio', { name: /오로라 안개/ });
    expect(mistRadio).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: /3D 프리즘 파편/ })).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(mistRadio, { key: 'ArrowRight' });
    expect(onChangeUiSettings).toHaveBeenCalledWith({
      aiAuraStyle: 'shards',
      aiAuraIntensity: 'subtle',
    });

    const cleanTheme = screen.getByRole('radio', { name: '깔끔' });
    fireEvent.keyDown(cleanTheme, { key: 'ArrowLeft' });
    expect(onChangeTheme).toHaveBeenCalledWith('sage');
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
