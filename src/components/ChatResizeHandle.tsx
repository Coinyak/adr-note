import { useLayoutEffect, useRef, useState } from 'react';

interface WidthRange {
  min: number;
  max: number;
  width: number;
}

function measureWidth(handle: HTMLDivElement): WidthRange | undefined {
  const pane = handle.parentElement;
  const workspace = pane?.parentElement;
  if (!pane || !workspace) return;

  const style = getComputedStyle(workspace);
  const pixels = (variable: string) => Number.parseFloat(style.getPropertyValue(variable));
  const min = pixels('--chat-min');
  const max = Math.max(min, Math.min(
    pixels('--chat-limit'),
    workspace.clientWidth - pixels('--analysis-width') - pixels('--document-reserve'),
  ));
  const width = Math.round(pane.getBoundingClientRect().width);
  if (Number.isFinite(max) && width > 0) return { min, max, width };
}

interface ChatResizeHandleProps {
  onResize: (width: number) => void;
}

export function ChatResizeHandle({ onResize }: ChatResizeHandleProps) {
  const handleRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; origin: number; range: WidthRange }>(null);
  const [range, setRange] = useState<WidthRange>();

  useLayoutEffect(() => {
    const handle = handleRef.current;
    const pane = handle?.parentElement;
    const workspace = pane?.parentElement;
    if (!handle || !pane || !workspace) return;

    const syncRange = () => {
      const next = measureWidth(handle);
      if (next) {
        setRange((current) =>
          current?.min === next.min && current.max === next.max && current.width === next.width ? current : next
        );
      }
    };

    syncRange();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncRange);
    observer.observe(workspace);
    observer.observe(pane);
    const analysis = workspace.querySelector('.right-pane');
    if (analysis) observer.observe(analysis);
    return () => observer.disconnect();
  }, []);

  const resize = (width: number, { min, max }: WidthRange) => {
    onResize(Math.max(min, Math.min(max, width)));
  };

  return (
    <div
      ref={handleRef}
      className="chat-resize-handle"
      role="separator"
      aria-label="AI 도우미 창 너비 조절"
      aria-orientation="vertical"
      aria-controls="chatPane"
      aria-valuemin={range?.min}
      aria-valuemax={range?.max}
      aria-valuenow={range?.width}
      tabIndex={0}
      title="드래그하여 AI 도우미 창 너비 조절"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        const bounds = measureWidth(event.currentTarget);
        if (!bounds) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, origin: event.clientX, range: bounds };
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        resize(active.range.width + event.clientX - active.origin, active.range);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
      onKeyDown={(event) => {
        const bounds = measureWidth(event.currentTarget);
        if (!bounds) return;
        switch (event.key) {
          case 'ArrowLeft': resize(bounds.width - 24, bounds); break;
          case 'ArrowRight': resize(bounds.width + 24, bounds); break;
          case 'Home': resize(bounds.min, bounds); break;
          case 'End': resize(bounds.max, bounds); break;
          default: return;
        }
        event.preventDefault();
      }}
    />
  );
}
