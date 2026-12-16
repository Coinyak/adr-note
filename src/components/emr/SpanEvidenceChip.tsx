import React from 'react';
import type { EmrSpanPool } from '../../types/emrIndex';

export interface SpanEvidenceChipProps {
  spanId: string;
  quote?: string;
  pool?: EmrSpanPool;
  title?: string;
  onClick?: (spanId: string) => void;
}

/** 표 행 옆에 두는 절제된 '원문' 링크. 클릭하면 A4 뒷면의 해당 원문 위치로 이동한다. */
export const SpanEvidenceChip: React.FC<SpanEvidenceChipProps> = ({
  spanId,
  quote,
  pool,
  title,
  onClick,
}) => {
  const poolLabel = pool === 'flagged' ? '확인 필요' : pool === 'folded' ? '제외됨' : pool === 'active' ? '반영됨' : '';
  const accessibleName = quote
    ? `원문 보기: ${quote.slice(0, 40)}`
    : poolLabel ? `원문 보기 (${poolLabel})` : '원문 보기';
  return (
    <button
      type="button"
      className={`span-evidence-chip no-print${pool ? ` is-${pool}` : ''}`}
      data-span-id={spanId}
      title={title || quote || '원문에서 확인'}
      aria-label={accessibleName}
      onClick={() => onClick?.(spanId)}
    >
      원문
    </button>
  );
};

export default SpanEvidenceChip;
