import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OriginTransitionStyle } from '../../types/adr';
import { usePrefersReducedMotion } from '../../workspace/useAnimationFrame';

export interface A4FlipFrameProps {
  rawEmr: string;
  flipped: boolean;
  transition?: OriginTransitionStyle;
  onFlipToBack: () => void;
  onFlipToFront: () => void;
  children: React.ReactNode;
  back: React.ReactNode;
}

type FlipMotion = 'idle' | 'to-back' | 'to-front';

/** A4 용지 바깥 상단 토글로 앞면 보고서와 뒷면 원문 현황을 부드럽게 전환한다. */
export const A4FlipFrame: React.FC<A4FlipFrameProps> = ({
  rawEmr,
  flipped,
  transition = 'deck',
  onFlipToBack,
  onFlipToFront,
  children,
  back,
}) => {
  const hasOrigin = rawEmr.trim().length > 0;
  const isFlipped = flipped && hasOrigin;
  const frontRef = useRef<HTMLDivElement | null>(null);
  const backRef = useRef<HTMLDivElement | null>(null);
  const flipBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasFlippedRef = useRef(isFlipped);
  const prevFlippedRef = useRef(isFlipped);
  const reducedMotion = usePrefersReducedMotion();
  const [motion, setMotion] = useState<FlipMotion>('idle');

  useLayoutEffect(() => {
    if (reducedMotion) {
      prevFlippedRef.current = isFlipped;
      setMotion('idle');
      return;
    }
    if (prevFlippedRef.current === isFlipped) return;
    prevFlippedRef.current = isFlipped;
    setMotion(isFlipped ? 'to-back' : 'to-front');
  }, [isFlipped, reducedMotion]);

  const handleAnimationEnd = (event: React.AnimationEvent<HTMLDivElement>) => {
    if (motion === 'idle') return;
    const incomingFace = isFlipped ? backRef.current : frontRef.current;
    if (event.target === incomingFace) setMotion('idle');
  };

  useEffect(() => {
    frontRef.current?.toggleAttribute('inert', isFlipped);
    backRef.current?.toggleAttribute('inert', !isFlipped);
  }, [isFlipped, hasOrigin]);

  useEffect(() => {
    if (wasFlippedRef.current === isFlipped) return;
    wasFlippedRef.current = isFlipped;
    if (isFlipped) {
      const target = backRef.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]');
      target?.focus();
    } else if (hasOrigin) {
      flipBtnRef.current?.focus();
    }
  }, [isFlipped, hasOrigin]);

  return (
    <div
      className={`a4-flip-stage${isFlipped ? ' is-flipped' : ''}${hasOrigin ? ' has-origin' : ''}`}
      data-flipped={isFlipped ? 'true' : 'false'}
      data-transition={transition}
      data-motion={motion}
      onAnimationEnd={handleAnimationEnd}
    >
      {hasOrigin && (
        <div className="a4-flip-topbar">
          <button
            ref={flipBtnRef}
            type="button"
            className={`a4-flip-btn${isFlipped ? ' is-back' : ''}`}
            aria-label={isFlipped ? '보고서로 돌아가기' : '원문 보기'}
            aria-pressed={isFlipped}
            onClick={isFlipped ? onFlipToFront : onFlipToBack}
          >
            <span aria-hidden="true">⇄</span> {isFlipped ? '보고서로 돌아가기' : '원문 보기'}
          </button>
        </div>
      )}
      <div className="a4-flip-inner">
        <div ref={frontRef} className="a4-flip-face a4-flip-face--front">
          {children}
        </div>
        {hasOrigin && (
          <div
            ref={backRef}
            className="a4-flip-face a4-flip-face--back"
            aria-hidden={!isFlipped}
            data-testid="a4-origin-back-face"
          >
            {isFlipped ? back : null}
          </div>
        )}
      </div>
    </div>
  );
};
