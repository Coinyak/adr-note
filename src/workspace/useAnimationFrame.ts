import { useEffect, useRef, useState } from 'react';

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** OS 또는 브라우저의 동작 줄이기(`prefers-reduced-motion`) 설정을 구독한다. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(readReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    sync();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);

  return reduced;
}

/**
 * 시각 효과 캔버스 전용 `requestAnimationFrame` 루프.
 * `prefers-reduced-motion`이 켜져 있으면 연속 루프 없이 `redrawKey` 변경 시마다 정적 대표 프레임을 한 번 그린다.
 */
export function useAnimationFrame(
  active: boolean,
  onFrame: (dtSeconds: number, elapsedSeconds: number) => void,
  redrawKey?: string | number,
  options?: { maxDtSeconds?: number },
): boolean {
  const reducedMotion = usePrefersReducedMotion();
  const callbackRef = useRef(onFrame);
  callbackRef.current = onFrame;
  const maxDtSeconds = options?.maxDtSeconds ?? 0.05;

  useEffect(() => {
    if (!active) return;
    if (reducedMotion) {
      callbackRef.current(0, 1.2);
      return;
    }

    let rafId = 0;
    let firstTimestamp = 0;
    let prevTimestamp = 0;
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;
      if (firstTimestamp === 0) {
        firstTimestamp = now;
        prevTimestamp = now;
      }
      const dt = Math.min(maxDtSeconds, Math.max(0, (now - prevTimestamp) / 1000));
      const elapsed = Math.max(0, (now - firstTimestamp) / 1000);
      prevTimestamp = now;
      callbackRef.current(dt, elapsed);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [active, reducedMotion, maxDtSeconds]);

  useEffect(() => {
    if (!active || !reducedMotion) return;
    callbackRef.current(0, 1.2);
  }, [active, reducedMotion, redrawKey]);

  return reducedMotion;
}
