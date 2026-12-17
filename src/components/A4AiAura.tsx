import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiAuraIntensity, AiAuraStyle } from '../types/adr';
import {
  createAuraPools,
  getCanvas2dContext,
  renderAuraFrame,
  type AuraActivity,
  type AuraRect,
} from '../utils/aiEffects';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import './A4AiAura.css';

interface A4AiAuraProps {
  active: boolean;
  activity?: AuraActivity;
  style: AiAuraStyle;
  intensity: AiAuraIntensity;
  paneRef: React.RefObject<HTMLElement | null>;
  sheetRef: React.RefObject<HTMLElement | null>;
}

interface AuraBox {
  left: number;
  top: number;
  width: number;
  height: number;
  rect: AuraRect;
}

const AURA_PAD = 128;
const FALLBACK_BOX: AuraBox = {
  left: 0,
  top: 0,
  width: 856,
  height: 576,
  rect: { x: AURA_PAD, y: AURA_PAD, w: 600, h: 320 },
};

function measureAuraBox(pane: HTMLElement | null, sheet: HTMLElement | null): AuraBox {
  if (!pane || !sheet) return FALLBACK_BOX;
  const paneRect = pane.getBoundingClientRect();
  const sheetRect = sheet.getBoundingClientRect();
  if (sheetRect.width <= 0 || sheetRect.height <= 0) return FALLBACK_BOX;

  const sheetLeft = sheetRect.left - paneRect.left + pane.scrollLeft;
  const sheetTop = sheetRect.top - paneRect.top + pane.scrollTop;
  const paneVisibleBottom = pane.scrollTop + (pane.clientHeight || sheetRect.height);
  const visTop = Math.max(sheetTop, pane.scrollTop);
  const visBottom = Math.min(sheetTop + sheetRect.height, paneVisibleBottom);
  const visHeight = Math.max(180, visBottom - visTop);
  const clampedTop = Math.min(visTop, sheetTop + Math.max(0, sheetRect.height - visHeight));

  const boxLeft = Math.max(0, sheetLeft - AURA_PAD);
  const boxTop = Math.max(0, clampedTop - AURA_PAD);
  const sheetRight = sheetLeft + sheetRect.width;
  const availableRight = Math.max(0, pane.clientWidth + pane.scrollLeft - sheetRight);
  const rightPad = Math.min(AURA_PAD, Math.max(0, pane.clientWidth), availableRight);
  const bottomPad = AURA_PAD;
  const boxWidth = Math.max(120, sheetLeft - boxLeft + sheetRect.width + rightPad);
  const boxHeight = Math.max(220, clampedTop - boxTop + visHeight + bottomPad);

  return {
    left: boxLeft,
    top: boxTop,
    width: boxWidth,
    height: boxHeight,
    rect: {
      x: sheetLeft - boxLeft,
      y: clampedTop - boxTop,
      w: sheetRect.width,
      h: visHeight,
    },
  };
}

/** A4 용지 앞·뒤 레이어에 선택된 3D 무지개 안개/파편/물결 효과를 그린다. */
export const A4AiAura: React.FC<A4AiAuraProps> = ({
  active,
  activity = 'review',
  style,
  intensity,
  paneRef,
  sheetRef,
}) => {
  const enabled = active && style !== 'off';
  const backCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const timeRef = useRef(0);
  const [box, setBox] = useState<AuraBox>(FALLBACK_BOX);
  const boxRef = useRef<AuraBox>(FALLBACK_BOX);
  const pools = useMemo(() => createAuraPools(1), []);

  const syncBox = useCallback(() => {
    const next = measureAuraBox(paneRef.current, sheetRef.current);
    const prev = boxRef.current;
    if (
      Math.abs(prev.left - next.left) < 1 &&
      Math.abs(prev.top - next.top) < 1 &&
      Math.abs(prev.width - next.width) < 1 &&
      Math.abs(prev.height - next.height) < 1 &&
      Math.abs(prev.rect.x - next.rect.x) < 1 &&
      Math.abs(prev.rect.y - next.rect.y) < 1
    ) {
      return;
    }
    boxRef.current = next;
    setBox(next);
  }, [paneRef, sheetRef]);

  useEffect(() => {
    if (!enabled) return;
    syncBox();
    const pane = paneRef.current;
    const sheet = sheetRef.current;
    const onViewportChange = () => syncBox();

    pane?.addEventListener('scroll', onViewportChange, { passive: true });
    window.addEventListener('resize', onViewportChange);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onViewportChange);
      if (pane) observer.observe(pane);
      if (sheet) observer.observe(sheet);
    }

    return () => {
      pane?.removeEventListener('scroll', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
      observer?.disconnect();
    };
  }, [enabled, paneRef, sheetRef, syncBox]);

  useAnimationFrame(
    enabled,
    (dt, elapsed) => {
      timeRef.current = dt === 0 && elapsed > 0 ? elapsed : timeRef.current + dt;
      const currentBox = boxRef.current;
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
      const targetW = Math.round(currentBox.width * dpr);
      const targetH = Math.round(currentBox.height * dpr);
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
        width: currentBox.width,
        height: currentBox.height,
        rect: currentBox.rect,
        time: timeRef.current,
        style,
        intensity,
        activity,
        pools,
      });
    },
    `${style}:${intensity}:${activity}:${box.width}x${box.height}`,
  );

  if (!enabled) return null;

  const layerStyle: React.CSSProperties = {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  };

  return (
    <>
      <div
        className="a4-ai-aura-layer a4-ai-aura-layer--back"
        style={layerStyle}
        aria-hidden="true"
        data-testid="a4-ai-aura"
        data-aura-style={style}
        data-aura-intensity={intensity}
        data-aura-activity={activity}
      >
        <canvas ref={backCanvasRef} className="a4-ai-aura-canvas" />
      </div>
      <div
        className="a4-ai-aura-layer a4-ai-aura-layer--front"
        style={layerStyle}
        aria-hidden="true"
      >
        <canvas ref={frontCanvasRef} className="a4-ai-aura-canvas" />
      </div>
    </>
  );
};
