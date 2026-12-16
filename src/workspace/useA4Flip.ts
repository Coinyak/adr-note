import { useEffect, useState } from 'react';

/** A4 앞면(보고서)과 뒷면(원문 · AI 반영 현황)의 뒤집기 상태를 관리한다. */
export function useA4Flip(params: {
  caseId: string;
  rawEmr: string;
  focusSpanId?: string | null;
  focusSpanNonce?: number;
  onOpenSpan?: (spanId: string) => void;
}) {
  const { caseId, rawEmr, focusSpanId = null, focusSpanNonce, onOpenSpan } = params;
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    setFlipped(false);
  }, [caseId]);

  useEffect(() => {
    if (!rawEmr.trim()) setFlipped(false);
  }, [rawEmr]);

  useEffect(() => {
    if (focusSpanId) setFlipped(true);
  }, [focusSpanId, focusSpanNonce]);

  const openOriginSpan = (spanId: string) => {
    setFlipped(true);
    onOpenSpan?.(spanId);
  };

  return {
    flipped,
    flipToFront: () => setFlipped(false),
    flipToBack: () => setFlipped(true),
    openOriginSpan,
  };
}
