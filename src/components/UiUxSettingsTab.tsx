import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DeskTheme, OriginTransitionStyle, UiSettings } from '../types/adr';
import {
  AI_AURA_INTENSITY_OPTIONS,
  AI_AURA_STYLE_OPTIONS,
  ORIGIN_TRANSITION_OPTIONS,
  createAuraPools,
  getCanvas2dContext,
  renderAuraFrame,
  type AuraActivity,
} from '../utils/aiEffects';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import './UiUxSettingsTab.css';

interface UiUxSettingsTabProps {
  uiSettings: UiSettings;
  onChangeUiSettings: (next: UiSettings) => void;
  theme?: DeskTheme;
  onChangeTheme?: (next: DeskTheme) => void;
}

const PREVIEW_ACTIVITY_LABELS: Record<Exclude<AuraActivity, 'answer'>, string> = {
  review: '리뷰',
  edit: '교정',
  draft: 'AI 작성',
};

function handleRadioKeyDown<T extends string>(
  event: React.KeyboardEvent<HTMLButtonElement>,
  ids: readonly T[],
  currentIndex: number,
  onSelect: (id: T) => void,
  disabled = false,
): void {
  if (disabled || ids.length === 0) return;
  let nextIndex: number | null = null;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = (currentIndex + 1) % ids.length;
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = (currentIndex - 1 + ids.length) % ids.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = ids.length - 1;
  }
  if (nextIndex === null) return;
  event.preventDefault();
  onSelect(ids[nextIndex]);
  const container = event.currentTarget.parentElement;
  const radios = container?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)');
  radios?.[nextIndex]?.focus();
}

/** 설정 모달의 `화면 · UI/UX` 탭. AI 작동 시각 효과를 선택하고 즉시 미리 본다. */
export const UiUxSettingsTab: React.FC<UiUxSettingsTabProps> = ({
  uiSettings,
  onChangeUiSettings,
}) => {
  const [previewActivity, setPreviewActivity] = useState<Exclude<AuraActivity, 'answer'>>('review');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const backCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const timeRef = useRef(0);
  const pools = useMemo(() => createAuraPools(0.65), []);
  const previewActive = uiSettings.aiAuraStyle !== 'off';
  const styleIds = useMemo(() => AI_AURA_STYLE_OPTIONS.map((item) => item.id), []);
  const intensityIds = useMemo(() => AI_AURA_INTENSITY_OPTIONS.map((item) => item.id), []);
  const transitionIds = useMemo(() => ORIGIN_TRANSITION_OPTIONS.map((item) => item.id), []);
  const [transitionPreviewFlipped, setTransitionPreviewFlipped] = useState(false);
  const [transitionPreviewMotion, setTransitionPreviewMotion] = useState<'idle' | 'to-back' | 'to-front'>('idle');

  const toggleTransitionPreview = () => {
    const next = !transitionPreviewFlipped;
    setTransitionPreviewFlipped(next);
    setTransitionPreviewMotion(next ? 'to-back' : 'to-front');
  };

  const selectOriginTransition = (id: OriginTransitionStyle) => {
    onChangeUiSettings({ ...uiSettings, originTransition: id });
    toggleTransitionPreview();
  };

  useEffect(() => {
    if (previewActive) return;
    const backCtx = getCanvas2dContext(backCanvasRef.current);
    const frontCtx = getCanvas2dContext(frontCanvasRef.current);
    backCtx?.clearRect(0, 0, backCanvasRef.current?.width ?? 0, backCanvasRef.current?.height ?? 0);
    frontCtx?.clearRect(0, 0, frontCanvasRef.current?.width ?? 0, frontCanvasRef.current?.height ?? 0);
  }, [previewActive]);

  useAnimationFrame(
    previewActive,
    (dt, elapsed) => {
      timeRef.current = dt === 0 && elapsed > 0 ? elapsed : timeRef.current + dt;
      const stageRect = stageRef.current?.getBoundingClientRect();
      const width = stageRect && stageRect.width > 0 ? stageRect.width : 420;
      const height = stageRect && stageRect.height > 0 ? stageRect.height : 176;
      const paperW = Math.min(width * 0.74, 300);
      const paperH = 112;
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      const backCtx = getCanvas2dContext(backCanvasRef.current);
      const frontCtx = getCanvas2dContext(frontCanvasRef.current);

      for (const [canvas, ctx] of [
        [backCanvasRef.current, backCtx],
        [frontCanvasRef.current, frontCtx],
      ] as const) {
        if (!canvas || !ctx) continue;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      renderAuraFrame({
        backCtx,
        frontCtx,
        width,
        height,
        rect: {
          x: (width - paperW) / 2,
          y: (height - paperH) / 2,
          w: paperW,
          h: paperH,
        },
        time: timeRef.current,
        style: uiSettings.aiAuraStyle,
        intensity: uiSettings.aiAuraIntensity,
        activity: previewActivity,
        pools,
      });
    },
    `${uiSettings.aiAuraStyle}:${uiSettings.aiAuraIntensity}:${previewActivity}`,
  );

  return (
    <div className="uiux-settings">
      <section className="uiux-card" aria-label="AI 작동 시각 효과">
        <div className="uiux-card-head">
          <h3>AI 작동 시각 효과</h3>
          <p className="uiux-card-desc">
            리뷰·교정·AI 작성·채팅이 실행되는 동안 A4 용지 주변에 표시되는 3D 효과를 선택합니다.
          </p>
        </div>

        <div className="uiux-option-grid" role="radiogroup" aria-label="AI 작동 시각 효과">
          {AI_AURA_STYLE_OPTIONS.map((option, index) => {
            const selected = uiSettings.aiAuraStyle === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                className={`uiux-style-card ${selected ? 'active' : ''}`}
                onClick={() => onChangeUiSettings({ ...uiSettings, aiAuraStyle: option.id })}
                onKeyDown={(event) =>
                  handleRadioKeyDown(event, styleIds, index, (id) =>
                    onChangeUiSettings({ ...uiSettings, aiAuraStyle: id }),
                  )
                }
              >
                <span className="uiux-style-card-title">
                  <span>{option.label}</span>
                  {option.badge && <span className="uiux-style-badge">{option.badge}</span>}
                </span>
                <span className="uiux-style-card-desc">{option.description}</span>
              </button>
            );
          })}
        </div>

        <div className="uiux-row">
          <span className="uiux-row-label">효과 강도</span>
          <div className="uiux-segmented" role="radiogroup" aria-label="효과 강도">
            {AI_AURA_INTENSITY_OPTIONS.map((item, index) => {
              const selected = uiSettings.aiAuraIntensity === item.id;
              const disabled = uiSettings.aiAuraStyle === 'off';
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={!disabled && selected ? 0 : -1}
                  disabled={disabled}
                  className={`uiux-pill ${selected ? 'active' : ''}`}
                  onClick={() => onChangeUiSettings({ ...uiSettings, aiAuraIntensity: item.id })}
                  onKeyDown={(event) =>
                    handleRadioKeyDown(
                      event,
                      intensityIds,
                      index,
                      (id) => onChangeUiSettings({ ...uiSettings, aiAuraIntensity: id }),
                      disabled,
                    )
                  }
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="uiux-preview-head">
          <span className="uiux-row-label">실시간 미리보기</span>
          <select
            className="field-inp"
            aria-label="미리보기 작업 단계"
            value={previewActivity}
            onChange={(event) => setPreviewActivity(event.target.value as Exclude<AuraActivity, 'answer'>)}
            style={{ width: 'auto', minWidth: 108, padding: '3px 8px', fontSize: 11.5 }}
          >
            {Object.entries(PREVIEW_ACTIVITY_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>

        <div ref={stageRef} className="uiux-preview-stage" data-testid="uiux-aura-preview">
          <canvas ref={backCanvasRef} className="uiux-preview-canvas uiux-preview-canvas--back" />
          <div className={`uiux-preview-paper ${previewActive ? 'is-aura' : ''}`}>
            <span className="uiux-preview-chip">
              <span className="uiux-preview-dot" aria-hidden="true" />
              <span>AI {PREVIEW_ACTIVITY_LABELS[previewActivity]} 중</span>
            </span>
            <div className="uiux-preview-line" />
            <div className="uiux-preview-line short" />
            <div className="uiux-preview-line" />
          </div>
          <canvas ref={frontCanvasRef} className="uiux-preview-canvas uiux-preview-canvas--front" />
        </div>
      </section>

      <section className="uiux-card" aria-label="원문 전환 모션">
        <div className="uiux-card-head">
          <h3>원문 전환 모션</h3>
          <p className="uiux-card-desc">
            ‘원문 보기’와 ‘보고서로 돌아가기’ 전환 동작을 선택합니다. 선택하면 바로 미리 보여 줍니다.
          </p>
        </div>

        <div className="uiux-option-grid uiux-transition-grid" role="radiogroup" aria-label="원문 전환 모션">
          {ORIGIN_TRANSITION_OPTIONS.map((option, index) => {
            const selected = uiSettings.originTransition === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                className={`uiux-style-card ${selected ? 'active' : ''}`}
                onClick={() => selectOriginTransition(option.id)}
                onKeyDown={(event) =>
                  handleRadioKeyDown(event, transitionIds, index, selectOriginTransition)
                }
              >
                <span className="uiux-style-card-title">
                  <span>{option.label}</span>
                  {option.badge && <span className="uiux-style-badge">{option.badge}</span>}
                </span>
                <span className="uiux-style-card-desc">{option.description}</span>
              </button>
            );
          })}
        </div>

        <div className="uiux-transition-preview" data-testid="uiux-origin-transition-preview">
          <div
            className={`a4-flip-stage uiux-transition-stage${transitionPreviewFlipped ? ' is-flipped' : ''}`}
            data-transition={uiSettings.originTransition}
            data-motion={transitionPreviewMotion}
            data-testid="uiux-transition-stage"
          >
            <div className="a4-flip-inner">
              <div className="a4-flip-face a4-flip-face--front">
                <div className="uiux-transition-paper">
                  <span className="uiux-transition-kicker">보고서</span>
                  <div className="uiux-preview-line" />
                  <div className="uiux-preview-line short" />
                </div>
              </div>
              <div className="a4-flip-face a4-flip-face--back">
                <div className="uiux-transition-paper is-origin">
                  <span className="uiux-transition-kicker">원문 · AI 반영 현황</span>
                  <div className="uiux-preview-line" />
                  <div className="uiux-preview-line short" />
                </div>
              </div>
            </div>
          </div>
          <button type="button" className="btn-xs uiux-transition-toggle" onClick={toggleTransitionPreview}>
            <span aria-hidden="true">⇄</span> {transitionPreviewFlipped ? '보고서로 돌아가기' : '원문 보기'}
          </button>
        </div>
      </section>

      <p className="uiux-footnote">
        설정은 즉시 저장되어 앱을 다시 열어도 유지됩니다. OS의 동작 줄이기(reduced motion)가 켜져 있으면 정적 효과만 표시합니다.
      </p>
    </div>
  );
};
