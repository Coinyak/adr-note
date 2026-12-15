import React, { useEffect, useRef, useState } from 'react';
import { getCanvas2dContext } from '../utils/aiEffects';
import { delay } from '../utils/timing';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import {
  createPrismIntroRenderer,
  PRISM_INTRO_MAX_DT,
  PRISM_INTRO_STORY_DURATION,
  PRISM_INTRO_TIME_SCALE,
  PRISM_INTRO_TIMEOUT_MS,
} from './prismIntroRenderer';
import './PrismIntro.css';

export { PRISM_INTRO_STORY_DURATION, PRISM_INTRO_TIME_SCALE };

export interface IntroGateInput {
  reducedMotion: boolean;
}

/**
 * 동작 줄이기가 꺼져 있으면 앱을 켤 때마다 오프닝을 재생한다(클릭 또는 Esc로 건너뛸 수 있다).
 */
export function shouldPlayPrismIntro({
  reducedMotion,
}: IntroGateInput): boolean {
  return !reducedMotion;
}

interface PrismIntroProps {
  onComplete: () => void;
  readyToPlay?: boolean;
}

/**
 * 앱 시작 시 종이 위 무지개 프리즘 잉크 궤적이 로고와 문서 화면으로 이어지는 오프닝.
 */
export const PrismIntro: React.FC<PrismIntroProps> = ({ onComplete, readyToPlay = true }) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wordRef = useRef<HTMLDivElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const renderFrameRef = useRef<((t: number) => void) | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const animTimeRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const layer = layerRef.current;
    const backdrop = backdropRef.current;
    const canvas = canvasRef.current;
    const spot = wordRef.current;
    const ctx = getCanvas2dContext(canvas);

    const reduced =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    if (!layer || !canvas || !spot || !ctx || reduced?.matches) {
      onCompleteRef.current();
      return;
    }

    const homeShell = document.querySelector<HTMLElement>('.home-shell');
    const prevHomeInert = homeShell?.inert ?? false;
    if (homeShell) homeShell.inert = true;
    homeShell?.classList.add('prism-intro-active');
    const restoreHomeShell = () => {
      if (homeShell) homeShell.inert = prevHomeInert;
      homeShell?.classList.remove('prism-intro-active');
    };

    const keyListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeEarly();
      }
    };
    let closedEarly = false;
    let cleanupBody: (() => void) | null = null;
    const closeEarly = () => {
      if (closedEarly) return;
      closedEarly = true;
      cleanupBody?.();
      restoreHomeShell();
      window.removeEventListener('keydown', keyListener, true);
      reduced?.removeEventListener('change', closeEarly);
      setRunning(false);
      onCompleteRef.current();
    };
    window.addEventListener('keydown', keyListener, true);
    reduced?.addEventListener('change', closeEarly);

    if (!readyToPlay) {
      setReady(false);
      return () => {
        restoreHomeShell();
        window.removeEventListener('keydown', keyListener, true);
        reduced?.removeEventListener('change', closeEarly);
      };
    }

    let active = true;
    const abortController = new AbortController();
    animTimeRef.current = 0;

    const renderer = createPrismIntroRenderer({ backdrop, canvas, spot, ctx });

    const cleanupAnimation = () => {
      abortController.abort();
      active = false;
      renderFrameRef.current = null;
      closeRef.current = null;
      renderer.cleanup();
      window.removeEventListener('resize', renderer.resize);
      restoreHomeShell();
      window.removeEventListener('keydown', keyListener, true);
      reduced?.removeEventListener('change', closeEarly);
    };
    cleanupBody = cleanupAnimation;

    const close = () => {
      if (!active) return;
      cleanupAnimation();
      setRunning(false);
      onCompleteRef.current();
    };

    renderFrameRef.current = renderer.render;
    closeRef.current = close;

    window.addEventListener('resize', renderer.resize);
    renderer.resize();
    void document.fonts?.ready?.then(() => {
      if (active) renderer.measureWord();
    });
    setReady(true);
    void delay(PRISM_INTRO_TIMEOUT_MS, abortController.signal).then(() => {
      if (active) close();
    });

    return cleanupAnimation;
  }, [readyToPlay]);

  useAnimationFrame(
    running && ready && readyToPlay,
    (dt) => {
      const dtSec = Math.min(Math.max(0, dt), PRISM_INTRO_MAX_DT);
      const nextT = animTimeRef.current + dtSec * PRISM_INTRO_TIME_SCALE;
      animTimeRef.current = nextT;
      if (nextT >= PRISM_INTRO_STORY_DURATION) {
        closeRef.current?.();
        return;
      }
      renderFrameRef.current?.(nextT);
    },
    undefined,
    { maxDtSeconds: PRISM_INTRO_MAX_DT },
  );

  return (
    <div
      id="arrival"
      ref={layerRef}
      className="prism-arrival"
      aria-hidden="true"
      onClick={(e) => {
        e.stopPropagation();
        if (closeRef.current) closeRef.current();
        else onCompleteRef.current();
      }}
    >
      <div ref={backdropRef} className="prism-backdrop" />
      <div id="word" ref={wordRef} className="prism-word">
        <img alt="" src="/mascot/icon.svg" />
        <span>ADR Note</span>
      </div>
      <canvas ref={canvasRef} />
    </div>
  );
};
