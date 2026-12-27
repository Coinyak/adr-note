import React from 'react';

import type { AdrCase } from '../../types/adr';
import type { ReviewVerificationSummary } from '../../workspace/ai/reviewVerification';
import type { VerificationViolation } from '../../domain/verification/types';
import { deriveDateGapQuestions, normalizeClarificationQuestions } from '../../workspace/clarification';
import { needsGradeCheck } from '../../domain/gradeStatus';
import { auditDetailH1Coverage } from '../../utils/detailDistill';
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
  curCase?: AdrCase;
  onApplyCausalityFix?: (caseId: string) => void;
  onOpenSpan?: (spanId: string) => void;
  onRerunReview?: () => void;
  reviewBusy?: boolean;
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

interface AssumptionChip {
  id: string;
  label: string;
  title?: string;
  onClick?: () => void;
}

function scrollToQuestionCard(): void {
  const target = document.querySelector('.right-pane-body .edit-questions, .a4-clarification-dock .edit-questions') as HTMLElement | null;
  if (!target) return;
  const expand = target.querySelector<HTMLButtonElement>('.eq-collapse[aria-expanded="false"]');
  expand?.click();
  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}

/** 장문·단문 리뷰의 검증 결과를 자연어 요약과 1단계 상세로만 보여 준다. */
export const VerificationSummaryCard: React.FC<VerificationSummaryCardProps> = ({
  summary,
  curCase,
  onApplyCausalityFix,
  onOpenSpan,
  onRerunReview,
  reviewBusy = false,
}) => {
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const violations = summary?.violations ?? [];
  const comparisonCards = summary?.comparisonCards ?? [];
  const questions = summary?.questions ?? [];
  const repullHits = summary?.repullHits ?? [];
  const blockedRowKeys = summary?.blockedRowKeys ?? [];
  const causalityConflicts = summary?.causalityConflicts ?? [];
  const sortedHits = [...repullHits].sort(
    (a, b) => (POOL_ORDER[a.pool] ?? 9) - (POOL_ORDER[b.pool] ?? 9) || a.span.seq - b.span.seq,
  );

  const normalizedQuestions = React.useMemo(
    () => (curCase ? normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions) : []),
    [curCase],
  );
  const openQuestions = normalizedQuestions.filter(
    (q) => q.status === 'open' || q.status === 'reopened' || (!q.status && !q.resolved),
  );
  const answeredQuestions = normalizedQuestions.filter(
    (q) => q.status === 'answered' || q.status === 'unknown' || q.status === 'not_applicable' || (!q.status && q.resolved),
  );
  const dateGaps = React.useMemo(() => (curCase ? deriveDateGapQuestions(curCase) : []), [curCase]);
  const openQuestionTexts = new Set(openQuestions.map((q) => q.question.trim()));
  const dateGapQuestions = dateGaps.filter((gap) => !openQuestionTexts.has(gap.question.trim()));
  const h1Missing = React.useMemo(
    () => (curCase?.detail.trim() && (curCase.reviewedAt || summary)
      ? auditDetailH1Coverage(curCase.detail, curCase).filter((item) => !item.present)
      : []),
    [curCase, summary],
  );
  const pairConflicts = React.useMemo(
    () => (curCase?.evalSummary.pairEvals ?? []).filter((pe) => Boolean(pe.scaleConflict) || needsGradeCheck(pe)),
    [curCase],
  );
  const hasNonH1Chips = openQuestions.length > 0 || dateGapQuestions.length > 0 || comparisonCards.length > 0;
  const hasAnsweredAction = answeredQuestions.length > 0 && Boolean(onRerunReview);
  const fallbackSpanId = sortedHits[0]?.span.spanId
    ?? (curCase
      ? [...curCase.adrRows, ...curCase.suspectRows, ...curCase.concomRows]
        .flatMap((row) => row.evidenceSpans ?? [])
        .map((ref) => ref.spanId)[0]
      : undefined);

  const openSourceSpan = () => {
    if (fallbackSpanId && onOpenSpan) onOpenSpan(fallbackSpanId);
    else setDetailsOpen(true);
  };
  const chips: AssumptionChip[] = [
    ...openQuestions.map((question, index) => ({
      id: `q_${question.id || 'question'}_${index}`,
      label: `미확인 질문 · ${question.question}`,
      title: '질문 카드로 이동',
      onClick: scrollToQuestionCard,
    })),
    ...dateGapQuestions.map((gap, index) => ({
      id: `d_${gap.id || 'gap'}_${index}`,
      label: `날짜 공백 · ${gap.question}`,
      title: '질문 카드로 이동',
      onClick: scrollToQuestionCard,
    })),
    ...comparisonCards.map((card, index) => ({
      id: `c_${card.kind}_${index}`,
      label: `평가 관점 · 보수적 ${card.ruleGrade} / AI ${card.llmGrade}`,
      title: card.whatIf.length > 0 ? `변동 조건 ${card.whatIf.length}건` : '비교 카드 보기',
      onClick: openSourceSpan,
    })),
    ...h1Missing.map((item) => ({
      id: `h1_${item.id}`,
      label: `상세내용 누락 · ${item.label}`,
      title: item.hint,
      onClick: openSourceSpan,
    })),
  ];

  if (!summary && !hasNonH1Chips && !hasAnsweredAction && pairConflicts.length === 0) return null;
  const nothingToShow = violations.length === 0 && comparisonCards.length === 0
    && questions.length === 0 && sortedHits.length === 0 && causalityConflicts.length === 0
    && blockedRowKeys.length === 0 && pairConflicts.length === 0 && !hasNonH1Chips && !hasAnsweredAction;
  if (nothingToShow) return null;
  const errorCount = violations.filter((item) => item.severity === 'error').length;
  const hasActionableCheck =
    violations.length > 0
    || blockedRowKeys.length > 0
    || causalityConflicts.length > 0
    || questions.length > 0
    || openQuestions.length > 0
    || dateGapQuestions.length > 0
    || h1Missing.length > 0
    || pairConflicts.length > 0;
  const perspectiveOnly = errorCount === 0 && !hasActionableCheck;
  const firstCard = comparisonCards[0];
  const hasSummaryContent = pairConflicts.length > 0 || (Boolean(summary) && (
    violations.length > 0 || comparisonCards.length > 0 || questions.length > 0
    || sortedHits.length > 0 || causalityConflicts.length > 0 || blockedRowKeys.length > 0
  ));
  return (
    <section className="card verification-summary-card" role="region" aria-label="검증 요약">
      <div className="card-head">
        <div className="card-title"><span className={`dot-ind ${hasActionableCheck ? 'amber' : 'green'}`} />확인할 내용</div>
      </div>
      {(chips.length > 0 || hasAnsweredAction) && (
        <div className="verify-assumption-box" aria-label="가정 · 예외">
          <div className="verify-assumption-title">가정 · 예외</div>
          <div className="verify-assumption-chips">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                className="verify-assumption-chip"
                title={chip.title}
                onClick={chip.onClick}
              >
                {chip.label}
              </button>
            ))}
            {hasAnsweredAction && (
              <button
                type="button"
                className="verify-assumption-action"
                disabled={reviewBusy}
                onClick={onRerunReview}
              >
                {reviewBusy ? '리뷰 중…' : '답변 반영 · 다시 리뷰'}
              </button>
            )}
          </div>
        </div>
      )}
      {hasSummaryContent && (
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
        {pairConflicts.map((pair) => (
          <li key={`pc_${pair.id}`}>
            {[pair.drug, pair.term].filter(Boolean).join(' — ')}: {pair.whoLocked && pair.scaleConflict ? pair.scaleConflict : pair.gradeConflict}
          </li>
        ))}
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
      )}
      {hasSummaryContent && (
      <details
        className="verify-details"
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
      >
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
                    {conflict.sentence ? <span> · 원문: “{conflict.sentence}”</span> : null}
                    {conflict.applied ? ' (적용됨)' : ''}
                    {conflict.reason ? <em> · {conflict.reason}</em> : null}
                  </li>
                ))}
              </ul>
              {causalityConflicts.filter((item) => !item.applied).length > 0 && onApplyCausalityFix && (
                <div className="verify-detail-actions">
                  <button
                    type="button"
                    className="btn-xs"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onApplyCausalityFix(summary!.caseId)}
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
      )}
    </section>
  );
};
