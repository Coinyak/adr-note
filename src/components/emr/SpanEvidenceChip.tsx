import React from 'react';
import type { EmrSpanPool } from '../../types/emrIndex';

export interface SpanEvidenceChipProps {
  spanId: string;
  quote?: string;
  pool?: EmrSpanPool;
  title?: string;
  onClick?: (spanId: string) => void;
}

/** 표 행·문장 옆에 표시하는 원문 스팬 근거 칩. 클릭하면 원문 오프셋으로 점프한다. */
export const SpanEvidenceChip: React.FC<SpanEvidenceChipProps> = ({
  spanId,
  quote,
  pool,
  title,
  onClick,
}) => {
  const refLabel = `[${spanId}]`;
  const poolLabel = pool === 'flagged' ? '검토 후보' : pool === 'folded' ? '접힘' : pool === 'active' ? '활성' : '';
  return (
    <button
      type="button"
      className={`span-evidence-chip${pool ? ` is-${pool}` : ''}`}
      data-span-id={spanId}
      title={title || quote || `원문 스팬 ${refLabel}`}
      aria-label={`원문 근거 ${refLabel}${poolLabel ? ` (${poolLabel})` : ''}`}
      onClick={() => onClick?.(spanId)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        maxWidth: '100%',
        padding: '1px 6px',
        border: '1px solid var(--border, #d0d7de)',
        borderRadius: 999,
        background: 'var(--surface-sub, #f6f8fa)',
        fontSize: 11,
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <span className="span-evidence-ref" style={{ fontFamily: 'monospace' }}>{refLabel}</span>
      {quote && (
        <span
          className="span-evidence-quote"
          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}
        >
          {quote}
        </span>
      )}
    </button>
  );
};

export default SpanEvidenceChip;
