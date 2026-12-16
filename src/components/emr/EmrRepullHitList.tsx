import React, { useState } from 'react';

import type { EmrSpanSearchHit } from '../../types/emrIndex';
import { POOL_LABELS } from '../../domain/emrIndex/index';
import { SpanEvidenceChip } from './SpanEvidenceChip';

export interface EmrRepullHitListProps {
  hits: readonly EmrSpanSearchHit[];
  onOpenSpan?: (spanId: string) => void;
  onPromoteSpan?: (hit: EmrSpanSearchHit) => void | Promise<void>;
}

/** 채팅·리뷰에서 온디맨드 재조회한 원문 스팬을 칩과 1클릭 편입 버튼으로 보여 준다. */
export const EmrRepullHitList: React.FC<EmrRepullHitListProps> = ({
  hits,
  onOpenSpan,
  onPromoteSpan,
}) => {
  const [promotedIds, setPromotedIds] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!hits.length) return null;
  return (
    <div className="emr-repull-hits" role="group" aria-label="온디맨드 원문 재조회 스팬">
      {hits.map((hit) => {
        const spanId = hit.span.spanId;
        const isActive = hit.pool === 'active' || promotedIds.has(spanId);
        return (
          <div key={`${hit.span.sourceId}-${spanId}`} className="emr-repull-hit">
            <SpanEvidenceChip
              spanId={spanId}
              quote={hit.snippet}
              pool={isActive ? 'active' : hit.pool}
              onClick={onOpenSpan}
            />
            <span className="emr-repull-pool">{promotedIds.has(spanId) ? '편입됨' : POOL_LABELS[hit.pool]}</span>
            {!isActive && onPromoteSpan && (
              <button
                type="button"
                className="btn-xs primary"
                disabled={busyId === spanId}
                onMouseDown={(event) => event.preventDefault()}
                onClick={async () => {
                  setBusyId(spanId);
                  try {
                    await onPromoteSpan(hit);
                    setPromotedIds((prev) => new Set(prev).add(spanId));
                  } finally {
                    setBusyId(null);
                  }
                }}
              >
                보고서에 편입
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
};
