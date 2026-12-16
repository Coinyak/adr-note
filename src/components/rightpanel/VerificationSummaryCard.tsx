import React from 'react';

import type { EmrSpanSearchHit } from '../../types/emrIndex';
import { POOL_LABELS, formatSpanId } from '../../domain/emrIndex/index';
import type { ReviewVerificationSummary } from '../../workspace/ai/reviewVerification';

const POOL_ORDER: Record<string, number> = { flagged: 0, folded: 1, active: 2 };

export interface VerificationSummaryCardProps {
  summary: ReviewVerificationSummary | null;
  onApplyCausalityFix?: (caseId: string) => void;
  onPromoteSpan?: (hit: EmrSpanSearchHit) => void;
}

/** 장문·단문 리뷰 모두의 V1~V6 검증 결과·비교 카드·확인 질문·Re-pull 스팬을 보여 준다. */
export const VerificationSummaryCard: React.FC<VerificationSummaryCardProps> = ({
  summary,
  onApplyCausalityFix,
  onPromoteSpan,
}) => {
  if (!summary) return null;
  const { violations, comparisonCards, questions, repullHits, blockedRowKeys, causalityConflicts } = summary;
  const errorCount = violations.filter((item) => item.severity === 'error').length;
  const pendingConflicts = causalityConflicts.filter((item) => !item.applied);
  const sortedHits = [...repullHits].sort(
    (a, b) => (POOL_ORDER[a.pool] ?? 9) - (POOL_ORDER[b.pool] ?? 9) || a.span.seq - b.span.seq,
  );
  const nothingToShow = violations.length === 0 && comparisonCards.length === 0
    && questions.length === 0 && sortedHits.length === 0 && causalityConflicts.length === 0;
  return (
    <section className="card verification-summary-card" role="region" aria-label="교차검증 · 검증 요약">
      <div className="card-head">
        <div className="card-title"><span className={`dot-ind ${errorCount > 0 ? 'amber' : 'green'}`} />교차검증 결과</div>
        <span className="rule-badge-pill">
          {summary.source === 'decomposed' ? '분해 리뷰' : '단일 리뷰'} · 위반 {violations.length}
        </span>
      </div>
      {nothingToShow && <p className="clarification-empty-note">V1~V6 교차검증에서 추가 확인 사항이 없습니다.</p>}
      {blockedRowKeys.length > 0 && (
        <div role="status" className="rule-conflict-note">
          V1 근거 검증에서 차단된 표 행: {blockedRowKeys.join(', ')} — 원문 스팬이 부정·과거력·미투약·예정 문맥인지 확인하세요.
        </div>
      )}
      {violations.length > 0 && (
        <details className="rule-status-details" open={errorCount > 0}>
          <summary>검증 위반 {violations.length}건 (치명 {errorCount}건)</summary>
          <ul>
            {violations.map((item, index) => (
              <li key={`${item.code}-${index}`}>
                <span>[{item.code}{item.severity === 'error' ? ' · 차단' : ' · 주의'}]</span>
                {' '}{item.message}
                {item.rowKey ? <em> · 대상: {item.rowKey}</em> : null}
                {item.spanId ? <em> · 스팬: {formatSpanId(item.spanId)}</em> : null}
              </li>
            ))}
          </ul>
        </details>
      )}
      {comparisonCards.length > 0 && (
        <details className="rule-status-details" open>
          <summary>AI 추론 vs 공식 규칙 비교 카드 {comparisonCards.length}건</summary>
          {comparisonCards.map((card, index) => (
            <div key={`${card.kind}-${index}`} className="confirm-inline-strip">
              <div className="confirm-inline-summary">
                AI: <strong>{card.llmGrade}</strong> · 공식 규칙: <strong>{card.ruleGrade}</strong>
              </div>
              {card.missingCriteria.length > 0 && (
                <div className="confirm-inline-warn">미충족 기준: {card.missingCriteria.join(', ')}</div>
              )}
              {card.whatIf.length > 0 && (
                <details className="confirm-more-details">
                  <summary>What-If 민감도 {card.whatIf.length}건</summary>
                  <ul>
                    {card.whatIf.map((item, idx) => (
                      <li key={idx}>
                        {item.condition} → {item.ifSatisfied}
                        {item.missingCriteria.length > 0 ? ` (필요: ${item.missingCriteria.join(', ')})` : ''}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
        </details>
      )}
      {causalityConflicts.length > 0 && (
        <details className="rule-status-details" open={pendingConflicts.length > 0}>
          <summary>검토의견 등급 불일치 {causalityConflicts.length}건</summary>
          <ul>
            {causalityConflicts.map((conflict, index) => (
              <li key={`${conflict.pairKey}-${conflict.field}-${index}`}>
                <strong>{conflict.drug || conflict.term}</strong> · {conflict.field.toUpperCase()}: {conflict.found} → {conflict.expected}
                {conflict.applied ? ' (적용됨)' : ''}
                {conflict.reason ? <em> · {conflict.reason}</em> : null}
              </li>
            ))}
          </ul>
          {pendingConflicts.length > 0 && onApplyCausalityFix && (
            <button
              type="button"
              className="btn-xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onApplyCausalityFix(summary.caseId)}
            >
              평가표 등급으로 검토의견 동기화
            </button>
          )}
        </details>
      )}
      {questions.length > 0 && (
        <details className="rule-status-details">
          <summary>추가 확인 질문 {questions.length}건</summary>
          <ul>
            {questions.map((item, index) => (
              <li key={index}>{item.question}{item.reason ? <em> · {item.reason}</em> : null}</li>
            ))}
          </ul>
        </details>
      )}
      {sortedHits.length > 0 && (
        <details className="rule-status-details" open={sortedHits.some((hit) => hit.pool !== 'active')}>
          <summary>온디맨드 원문 재조회 {sortedHits.length}건</summary>
          <ul>
            {sortedHits.map((hit) => (
              <li key={`${hit.span.sourceId}-${hit.span.spanId}`}>
                <span>{formatSpanId(hit.span.spanId)} · {POOL_LABELS[hit.pool]}</span>
                {' '}{hit.snippet}
                {hit.pool !== 'active' && onPromoteSpan && (
                  <button
                    type="button"
                    className="btn-xs"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onPromoteSpan(hit)}
                  >
                    보고서에 편입
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};
