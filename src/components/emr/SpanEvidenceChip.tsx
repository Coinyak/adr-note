import React, { useState } from 'react';

export interface SpanEvidenceChipProps {
  spans?: readonly { spanId: string; quote?: string }[];
  onClick?: (spanId: string) => void;
}

/** 표 행의 '원문' 링크. 행마다 하나만 두고, 근거가 여러 곳이면 누를 때마다 A4 뒷면의 다음 위치로 간다. */
export const SpanEvidenceChip: React.FC<SpanEvidenceChipProps> = ({ spans = [], onClick }) => {
  const [visits, setVisits] = useState(0);
  if (spans.length === 0) return null;
  const position = visits % spans.length;
  const { spanId, quote } = spans[position];
  const place = spans.length > 1 ? ` (${spans.length}곳 중 ${position + 1}번째)` : '';
  return (
    <button
      type="button"
      className="span-evidence-chip no-print"
      data-span-id={spanId}
      title={`원문에서 확인${place}${quote ? `: ${quote}` : ''}`}
      aria-label={`원문 보기${place}${quote ? `: ${quote.slice(0, 40)}` : ''}`}
      onClick={() => {
        onClick?.(spanId);
        setVisits(visits + 1);
      }}
    >
      원문
    </button>
  );
};
