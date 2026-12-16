import React from 'react';

import type { EmrSpanSearchHit } from '../../types/emrIndex';

export interface EmrRepullHitListProps {
  hits: readonly EmrSpanSearchHit[];
  onOpenSpan?: (spanId: string) => void;
  showSummary?: boolean;
}

/** 채팅·리뷰에서 온디맨드 재조회한 원문을 간결한 요약과 이동 링크로 보여 준다. */
export const EmrRepullHitList: React.FC<EmrRepullHitListProps> = ({
  hits,
  onOpenSpan,
  showSummary = true,
}) => {
  if (!hits.length) return null;
  return (
    <div className="emr-repull-hits" role="group" aria-label="원문에서 추가로 확인한 내용">
      {showSummary && (
        <button
          type="button"
          className="emr-repull-summary-btn"
          onClick={() => onOpenSpan?.(hits[0].span.spanId)}
        >
          원문에서 추가로 확인한 내용 {hits.length}건
        </button>
      )}
      <ul className="emr-repull-list">
        {hits.map((hit) => {
          const spanId = hit.span.spanId;
          const snippet = (hit.snippet || hit.span.rawExcerpt).trim().slice(0, 160);
          return (
            <li key={`${hit.span.sourceId}-${spanId}`}>
              <button
                type="button"
                className="emr-repull-item"
                data-span-id={spanId}
                aria-label={`원문 위치로 이동: ${snippet.slice(0, 40)}`}
                onClick={() => onOpenSpan?.(spanId)}
              >
                <span className="emr-repull-snippet">{snippet}</span>
                <span className="emr-repull-go" aria-hidden="true">원문 보기</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default EmrRepullHitList;
