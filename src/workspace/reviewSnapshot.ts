import { continuedActionState } from './clarificationApply';
import { clarificationCoverageFingerprint, deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from './clarification';
import type { AdrCase, EditQuestionItem } from '../types/adr';
import { computeReviewHash } from '../utils/adrUpdate';
import { getTodayIsoLocal } from '../utils/dateValidation';

/** Capture all user-editable inputs that a review may otherwise overwrite. */
export function captureReviewSnapshot(source: AdrCase): (current: AdrCase) => boolean {
  const hash = computeReviewHash(source);
  const rawEmr = source.rawEmr;
  const evaluation = JSON.stringify(source.evalSummary);
  const proposals = JSON.stringify(source.pendingProposals || []);
  const evidence = JSON.stringify(source.evidence);
  const questions = JSON.stringify([source.editQuestionItems || [], source.editQuestions || []]);
  return (current) => computeReviewHash(current) !== hash || current.rawEmr !== rawEmr ||
    JSON.stringify(current.evalSummary) !== evaluation ||
    JSON.stringify(current.pendingProposals || []) !== proposals ||
    JSON.stringify(current.evidence) !== evidence ||
    JSON.stringify([current.editQuestionItems || [], current.editQuestions || []]) !== questions;
}

/** Reopen prior answers affected by edits from any document mutation path. */
export function reconcileCaseClarifications(
  previous: AdrCase,
  next: AdrCase,
  appliedQuestionId?: string | readonly string[],
  todayIso: string = getTodayIsoLocal(),
): AdrCase {
  const stripMeddra = (rows: AdrCase['adrRows']) => rows.map(({ meddra: _meddra, meddraLabel: _label, ...rest }) => rest);
  if (previous.detail === next.detail && previous.rawEmr === next.rawEmr && JSON.stringify([previous.suspectRows, previous.concomRows, stripMeddra(previous.adrRows)]) === JSON.stringify([next.suspectRows, next.concomRows, stripMeddra(next.adrRows)])) return next;
  const before = normalizeClarificationQuestions(previous.editQuestionItems, previous.editQuestions);
  if (!before.length) return next;
  // 수동 적용이나 리뷰가 실제로 사용한 답변은 그 결과로 문서가 바뀌어도 다시 열지 않는다.
  const appliedIds = new Set(
    typeof appliedQuestionId === 'string' ? [appliedQuestionId] : appliedQuestionId ?? [],
  );
  let questions = normalizeClarificationQuestions(next.editQuestionItems, next.editQuestions);
  for (const field of ['detail', 'rawEmr'] as const) {
    questions = reconcileClarificationsForDocumentChange(questions, previous[field], next[field]).questions;
  }
  const key = (value: string) => value.trim().normalize('NFKC').toLowerCase();
  const matchingRows = (c: AdrCase, drug: string, adr: string) => JSON.stringify([
    drug ? [...c.suspectRows, ...c.concomRows].filter(r => key(r.drug) === key(drug)) : [...c.suspectRows, ...c.concomRows],
    adr ? stripMeddra(c.adrRows).filter(r => key(r.term) === key(adr)) : stripMeddra(c.adrRows),
  ]);
  questions = questions.map(q => {
    const prior = before.find(item => item.id === q.id);
    if (!prior || (prior.status !== 'answered' && prior.status !== 'unknown' && prior.status !== 'not_applicable')) return q;
    if (appliedIds.has(q.id)) return { ...q, status: prior.status, resolved: prior.resolved };
    return matchingRows(previous, q.targetDrug || '', q.targetAdr || '') !== matchingRows(next, q.targetDrug || '', q.targetAdr || '')
      ? { ...q, status: 'reopened' as const, resolved: false } : q;
  });
  questions = mergeDerivedClarifications(questions, [], deriveDateGapQuestions(next, todayIso), { keepReopened: true, addDerived: false });
  return { ...next, editQuestionItems: questions };
}

export function reviewOpenQuestions(items: EditQuestionItem[]): EditQuestionItem[] {
  return items.filter(q => q.status === 'open' || q.status === 'reopened' || (!q.status && !q.resolved));
}

export function clarificationBasis(c: AdrCase): string {
  return clarificationCoverageFingerprint(JSON.stringify([c.detail, c.rawEmr, c.opinion, c.meta, c.adrRows, c.suspectRows, c.concomRows, (c.editQuestionItems || []).filter(q => q.status === 'answered' || q.status === 'unknown' || q.status === 'not_applicable').map(q => [q.id, q.selectedOption, q.selectedOptions, q.answerValue, q.answerSource, q.supplementalQuote, q.status])]));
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
