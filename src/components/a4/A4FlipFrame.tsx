import React, { useEffect, useRef } from 'react';

export interface A4FlipFrameProps {
  rawEmr: string;
  flipped: boolean;
  onFlipToBack: () => void;
  children: React.ReactNode;
  back: React.ReactNode;
}

/** A4 용지를 세로축 3D로 뒤집어 앞면 보고서와 뒷면 원문 현황을 전환한다. */
export const A4FlipFrame: React.FC<A4FlipFrameProps> = ({
  rawEmr,
  flipped,
  onFlipToBack,
  children,
  back,
}) => {
  const hasOrigin = rawEmr.trim().length > 0;
  const isFlipped = flipped && hasOrigin;
  const frontRef = useRef<HTMLDivElement | null>(null);
  const backRef = useRef<HTMLDivElement | null>(null);
  const flipBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasFlippedRef = useRef(isFlipped);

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
    >
      <div className="a4-flip-inner">
        <div ref={frontRef} className="a4-flip-face a4-flip-face--front">
          {hasOrigin && (
            <div className="a4-flip-topbar">
              <button
                ref={flipBtnRef}
                type="button"
                className="a4-flip-btn"
                aria-label="원문 보기"
                onClick={onFlipToBack}
              >
                <span aria-hidden="true">⇄</span> 원문 보기
              </button>
            </div>
          )}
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
