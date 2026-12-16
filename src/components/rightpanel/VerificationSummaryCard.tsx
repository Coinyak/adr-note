import React from 'react';

import type { ReviewVerificationSummary } from '../../workspace/ai/reviewVerification';
import type { VerificationViolation } from '../../domain/verification/types';
import { EmrRepullHitList } from '../emr/EmrRepullHitList';

const POOL_ORDER: Record<string, number> = { flagged: 0, folded: 1, active: 2 };
const FIELD_LABELS: Record<string, string> = {
  who: '인과성 등급',
  kor: '한국형',
  naranjo: '나란조',
  severity: '중대성',
  outcome: '회복 결과',
};

export interface VerificationSummaryCardProps {
  summary: ReviewVerificationSummary | null;
  onApplyCausalityFix?: (caseId: string) => void;
  onOpenSpan?: (spanId: string) => void;
}

function sanitizeMessage(message: string): string {
  return message
    .replace(/\s*(?:원문\s*)?스팬\s*S\d{3,}/g, ' 원문 구간')
    .replace(/\bS\d{3,}\b/g, '원문 구간')
    .replace(/\bendDate\b/g, '종료일')
    .replace(/\bstartDate\b/g, '시작일')
    .replace(/\s*\((?:ordered_only|scheduled_future|not_administered|held|administered|discontinued|switched|unknown|negated|historical|current|conditional|uncertain|affirmed)\)/g, '')
    .replace(/\b(?:ordered_only|scheduled_future|not_administered|held|administered|discontinued|switched)\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function describeViolation(item: VerificationViolation): string {
  const row = item.rowKey ? `‘${item.rowKey}’` : '';
  const message = item.message;
  if (item.code === 'V1') {
    if (message.includes('인덱스에 존재하지') || message.includes('찾을 수 없습니다')) {
      return row ? `${row}의 근거 원문을 찾지 못했습니다.` : '근거로 지정한 원문을 찾지 못했습니다.';
    }
    if (message.includes('일치하지 않습니다')) {
      return `${row || '인용 항목'}의 인용 근거가 원문 내용과 일치하지 않습니다.`;
    }
    if (message.includes('승격할 수 없습니다')) {
      return `${row || '표 항목'}이(가) 부정·과거력 문맥의 원문만 근거로 포함되어 있습니다.`;
    }
    if (message.includes('실제 투약이 확인되지 않은')) {
      return `${row || '표 항목'}이(가) 실제 투약이 확인되지 않은 원문을 근거로 포함되어 있습니다.`;
    }
    return sanitizeMessage(message);
  }
  return sanitizeMessage(message);
}

function violationHeadline(violations: readonly VerificationViolation[], blockedRowKeys: readonly string[]): string {
  const codes = new Set(violations.map((item) => item.code));
  const labels: string[] = [];
  if (codes.has('V1') || blockedRowKeys.length > 0) labels.push('원문 문맥 확인 필요');
  if (codes.has('V6')) labels.push('근거·인용 확인 필요');
  if (codes.has('V3')) labels.push('수치·표기 확인 필요');
  if (codes.has('V4') || codes.has('V2') || codes.has('V5')) labels.push('문맥·등급 확인 필요');
  if (labels.length === 0) labels.push('확인 필요');
  return labels.join(' · ');
}

/** 장문·단문 리뷰의 검증 결과를 자연어 요약과 1단계 상세로만 보여 준다. */
export const VerificationSummaryCard: React.FC<VerificationSummaryCardProps> = ({
  summary,
  onApplyCausalityFix,
  onOpenSpan,
}) => {
  if (!summary) return null;
  const { violations, comparisonCards, questions, repullHits, blockedRowKeys, causalityConflicts } = summary;
  const sortedHits = [...repullHits].sort(
    (a, b) => (POOL_ORDER[a.pool] ?? 9) - (POOL_ORDER[b.pool] ?? 9) || a.span.seq - b.span.seq,
  );
  const nothingToShow = violations.length === 0 && comparisonCards.length === 0
    && questions.length === 0 && sortedHits.length === 0 && causalityConflicts.length === 0
    && blockedRowKeys.length === 0;
  if (nothingToShow) return null;
  const errorCount = violations.filter((item) => item.severity === 'error').length;
  const perspectiveOnly = errorCount === 0;
  const pendingConflicts = causalityConflicts.filter((item) => !item.applied);
  const firstCard = comparisonCards[0];
  return (
    <section className="card verification-summary-card" role="region" aria-label="검증 요약">
      <div className="card-head">
        <div className="card-title"><span className={`dot-ind ${errorCount > 0 ? 'amber' : 'green'}`} />확인할 내용</div>
      </div>
      <ul className="verify-summary-list">
        {firstCard && (
          <li>
            {perspectiveOnly ? '평가 관점 참고' : 'AI 판단과 공식 규칙 차이'} · 보수적 규칙 계산 {firstCard.ruleGrade} · AI 임상 판단 {firstCard.llmGrade}
            {comparisonCards.length > 1 ? ` 외 ${comparisonCards.length - 1}건` : ''}
          </li>
        )}
        {violations.length > 0 && (
          <li>{violationHeadline(violations, blockedRowKeys)} {violations.length}건</li>
        )}
        {causalityConflicts.length > 0 && (
          <li>검토의견 등급 표기 확인 {causalityConflicts.length}건</li>
        )}
        {questions.length > 0 && (
          <li>추가 확인 질문 {questions.length}건</li>
        )}
        {sortedHits.length > 0 && (
          <li>
            <button
              type="button"
              className="verify-repull-link"
              onClick={() => onOpenSpan?.(sortedHits[0].span.spanId)}
            >
              원문에서 추가로 확인한 내용 {sortedHits.length}건
            </button>
          </li>
        )}
      </ul>
      <details className="verify-details">
        <summary>상세 내용 보기</summary>
        <div className="verify-detail-body">
          {comparisonCards.map((card, index) => (
            <div key={`${card.kind}-${index}`} className="verify-compare-card">
              <div className="verify-compare-line">
                <span>보수적 규칙 계산</span>
                <strong>{card.ruleGrade}</strong>
              </div>
              <div className="verify-compare-line">
                <span>AI 임상 판단</span>
                <strong>{card.llmGrade}</strong>
              </div>
              {card.missingCriteria.length > 0 && (
                <div className="verify-compare-missing">부족한 기준: {card.missingCriteria.join(', ')}</div>
              )}
              {card.whatIf.length > 0 && (
                <ul className="verify-whatif-list">
                  {card.whatIf.map((item, idx) => (
                    <li key={idx}>
                      {item.condition} → {item.ifSatisfied}
                      {item.missingCriteria.length > 0 ? ` (필요: ${item.missingCriteria.join(', ')})` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {blockedRowKeys.length > 0 && (
            <p className="verify-blocked-note">
              원문 문맥을 확인해야 하는 표 항목: {blockedRowKeys.join(', ')}
            </p>
          )}
          {violations.length > 0 && (
            <ul className="verify-detail-list">
              {violations.map((item, index) => (
                <li key={`${item.code}-${index}`}>
                  {describeViolation(item)}
                  {item.rowKey && !describeViolation(item).includes(item.rowKey) ? ` · 대상: ${item.rowKey}` : ''}
                </li>
              ))}
            </ul>
          )}
          {causalityConflicts.length > 0 && (
            <div>
              <ul className="verify-detail-list">
                {causalityConflicts.map((conflict, index) => (
                  <li key={`${conflict.pairKey}-${conflict.field}-${index}`}>
                    <strong>{[conflict.drug, conflict.term].filter(Boolean).join(' — ') || conflict.pairKey}</strong>
                    {' · '}{FIELD_LABELS[conflict.field] ?? '등급'}: {conflict.found} → {conflict.expected}
                    {conflict.applied ? ' (적용됨)' : ''}
                    {conflict.reason ? <em> · {conflict.reason}</em> : null}
                  </li>
                ))}
              </ul>
              {pendingConflicts.length > 0 && onApplyCausalityFix && (
                <div className="verify-detail-actions">
                  <button
                    type="button"
                    className="btn-xs"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onApplyCausalityFix(summary.caseId)}
                  >
                    평가표 등급으로 검토의견 동기화
                  </button>
                </div>
              )}
            </div>
          )}
          {questions.length > 0 && (
            <ul className="verify-detail-list">
              {questions.map((item, index) => (
                <li key={index}>{item.question}{item.reason ? <em> · {item.reason}</em> : null}</li>
              ))}
            </ul>
          )}
          {sortedHits.length > 0 && (
            <EmrRepullHitList hits={sortedHits} onOpenSpan={onOpenSpan} showSummary={false} />
          )}
        </div>
      </details>
    </section>
  );
};

export default VerificationSummaryCard;
