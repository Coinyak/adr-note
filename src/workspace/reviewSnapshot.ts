import { continuedActionState } from './clarificationApply';
import { clarificationCoverageFingerprint, normalizeClarificationQuestions } from './clarification';
import type { AdrCase, EditQuestionItem } from '../types/adr';
import { computeReviewHash } from '../utils/adrUpdate';

/** Capture all user-editable inputs that a review may otherwise overwrite. */
export function captureReviewSnapshot(source: AdrCase): (current: AdrCase) => boolean {
  const hash = computeReviewHash(source);
  const evaluation = JSON.stringify(source.evalSummary);
  const proposals = JSON.stringify(source.pendingProposals || []);
  const evidence = JSON.stringify(source.evidence);
  const questions = JSON.stringify([source.editQuestionItems || [], source.editQuestions || []]);
  return (current) => computeReviewHash(current) !== hash ||
    JSON.stringify(current.evalSummary) !== evaluation ||
    JSON.stringify(current.pendingProposals || []) !== proposals ||
    JSON.stringify(current.evidence) !== evidence ||
    JSON.stringify([current.editQuestionItems || [], current.editQuestions || []]) !== questions;
}

export function reviewOpenQuestions(items: EditQuestionItem[]): EditQuestionItem[] {
  return items.filter(q => q.status === 'open' || q.status === 'reopened' || (!q.status && !q.resolved));
}

export function clarificationBasis(c: AdrCase): string {
  return clarificationCoverageFingerprint(JSON.stringify([c.detail, c.rawEmr, c.opinion, c.meta, c.adrRows, c.suspectRows, c.concomRows, (c.editQuestionItems || []).filter(q => q.status === 'answered' || q.status === 'unknown').map(q => [q.id, q.selectedOption, q.answerValue, q.answerSource, q.supplementalQuote, q.status])]));
}
/** Facts extracted against an earlier report must not survive edits to that report. */
export function invalidateChangedClarificationFacts(previous: AdrCase, next: AdrCase): AdrCase {
  if (previous.clarificationFacts !== next.clarificationFacts) return next;
  const report = (c: AdrCase) => JSON.stringify([c.detail, c.rawEmr, c.opinion, c.meta, c.adrRows, c.suspectRows, c.concomRows]);
  return report(previous) === report(next) ? next : { ...next, clarificationFacts: undefined };
}
export function reviewClarificationGaps(c: AdrCase): string[] {
  const questions = normalizeClarificationQuestions(c.editQuestionItems, c.editQuestions);
  const gaps = questions.filter(q => {
    if (q.status === 'answered' || q.status === 'unknown' || q.status === 'not_applicable') return false;
    const action = continuedActionState(c, q.targetDrug || '', q.targetAdr || '');
    return !((q.slot === 'dechallenge' || q.slot === 'dechallenge_result') && action.continued && !action.conflict);
  }).map(q => q.question);
  const pairs = new Set(questions.filter(q => q.targetDrug && q.targetAdr).map(q => JSON.stringify([q.targetDrug, q.targetAdr])));
  for (const pair of pairs) { const [drug, adr] = JSON.parse(pair) as [string, string]; if (continuedActionState(c, drug, adr).conflict) gaps.push(`${drug} / ${adr}: 투여 조치와 확인 내용이 충돌합니다.`); }
  const coverage = c.clarificationCoverage?.review;
  if (!coverage || coverage.basis !== clarificationBasis(c)) gaps.unshift('현재 보고서 기준의 리뷰가 필요합니다.');
  else if (coverage.status !== 'present' && coverage.status !== 'explicit_empty') gaps.unshift('확인 질문 검토가 완전하지 않습니다.');
  return gaps;
}
