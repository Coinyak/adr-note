import { continuedActionState } from './clarificationApply';
import { clarificationCoverageFingerprint, deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from './clarification';
import type { AdrCase, EditQuestionItem } from '../types/adr';
import { computeReviewHash } from '../utils/adrUpdate';
import { getTodayIsoLocal } from '../utils/dateValidation';
import { deriveDechallengeImproved } from '../utils/evalChecklist';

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

type QuestionRow = AdrCase['adrRows'][number] | AdrCase['suspectRows'][number];
const normalizedText = (value?: string) => (value ?? '').trim().normalize('NFKC').toLowerCase();
const rowName = (row: QuestionRow) => normalizedText('drug' in row ? row.drug : row.term);
const findUniqueRow = (rows: QuestionRow[], name?: string): QuestionRow | undefined => {
  const target = normalizedText(name);
  if (!target) return undefined;
  const matches = rows.filter(row => rowName(row) === target);
  return matches.length === 1 ? matches[0] : undefined;
};

function dateAnswerValue(q: EditQuestionItem): { kind: 'date'; value: string } | { kind: 'empty' } | null {
  if (q.status === 'unknown' || q.status === 'not_applicable') return { kind: 'empty' };
  const raw = (q.selectedOption ?? '').trim().replace(/\./g, '-').replace(/\//g, '-');
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (iso) return { kind: 'date', value: `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}` };
  const yearMonth = /^(\d{4})-(\d{1,2})$/.exec(raw);
  if (yearMonth) return { kind: 'date', value: `${yearMonth[1]}-${yearMonth[2].padStart(2, '0')}` };
  const monthDay = /^(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (monthDay) return { kind: 'date', value: `${monthDay[1].padStart(2, '0')}-${monthDay[2].padStart(2, '0')}` };
  return null;
}

function finalDateMatches(answer: { kind: 'date'; value: string } | { kind: 'empty' }, current: string): boolean {
  const value = current.trim().replace(/\./g, '-').replace(/\//g, '-');
  if (answer.kind === 'empty') return !value;
  if (!value) return false;
  if (answer.value.length === 10) return value.slice(0, 10) === answer.value;
  if (answer.value.length === 7) return value.slice(0, 7) === answer.value;
  return value.slice(5, 10) === answer.value;
}

/**
 * 적용된 답변이 리뷰 결과와 실제로 같은 값을 가리키는지 확인한다.
 * `false`는 최종 문서가 답변과 충돌한다는 뜻이므로 질문을 다시 연다.
 * `null`은 비교할 문서 대상이 없어 기존처럼 답변을 유지한다.
 */
export function clarificationAnswerMatchesCase(q: EditQuestionItem, c: AdrCase): boolean | null {
  // AI가 dateField 없이 onset/exposure 슬롯만 준 질문도, 대상 행이 하나로 특정되면
  // 표의 시작일과 비교한다. 특정할 수 없거나 답변이 날짜가 아니면 null로 돌려
  // 호출부가 기존 변경 감지로 판단하게 한다.
  const inferredDateField = q.dateField ?? (
    q.slot === 'onset' && q.targetAdr ? 'startDate' :
    q.slot === 'exposure' && q.targetDrug ? 'startDate' :
    undefined
  );
  if (inferredDateField) {
    const answer = dateAnswerValue(q);
    if (!answer) return null;
    // exposure는 의심약 시작일, onset은 이상반응 발현일이다. 두 대상이 모두 적혀 있어도
    // 슬롯에 맞는 행을 골라야 약 시작일과 증상 발현일을 혼동하지 않는다.
    const slotKind = q.slot === 'exposure' ? 'suspect' : q.slot === 'onset' ? 'adr' : undefined;
    const kind = q.targetRowKind ?? slotKind ?? (q.targetAdr ? 'adr' : q.targetDrug ? 'suspect' : undefined);
    if (!kind) return null;
    const rows = kind === 'suspect' ? c.suspectRows : c.adrRows;
    const name = kind === 'suspect' ? q.targetDrug : q.targetAdr;
    const row = findUniqueRow(rows, name);
    if (!row) return q.dateField && name ? false : null;
    return finalDateMatches(answer, row[inferredDateField] ?? '');
  }
  if (q.slot === 'attribution' && q.status === 'answered') {
    const selected = q.selectedOptions?.length ? q.selectedOptions : q.selectedOption ? [q.selectedOption] : [];
    const drugs = c.suspectRows.map(row => normalizedText(row.drug)).filter(Boolean);
    if (!selected.length || !drugs.length) return null;
    return selected.every(value => drugs.includes(normalizedText(value)));
  }
  if (q.slot === 'sae' && q.targetAdr) {
    const row = findUniqueRow(c.adrRows, q.targetAdr);
    if (!row || !('sae' in row)) return false;
    const current = normalizedText((row as AdrCase['adrRows'][number]).sae);
    const answer = normalizedText(q.selectedOption);
    return current && answer ? current === answer : null;
  }
  if ((q.slot === 'drug_action' || q.slot === 'withdrawal') && q.answerValue?.kind === 'drug_action') {
    const row = findUniqueRow(c.suspectRows, q.targetDrug);
    if (!row) return false;
    const action = normalizedText(row.action);
    if (!action) return null;
    if (q.answerValue.value === 'continued') return action !== '투여중지' && action !== '용량감소';
    if (q.answerValue.value === 'stopped') return action === '투여중지';
    if (q.answerValue.value === 'reduced') return action === '용량감소';
  }
  if (q.slot === 'rechallenge' && q.answerValue?.kind === 'rechallenge') {
    const row = findUniqueRow(c.suspectRows, q.targetDrug);
    if (!row || !('rechallenge' in row)) return false;
    const rechallenge = normalizedText((row as AdrCase['suspectRows'][number]).rechallenge);
    if (!rechallenge) return null;
    return q.answerValue.value === 'yes' ? /재투여함/.test(rechallenge) : /재투여하지\s*않/.test(rechallenge);
  }
  if ((q.slot === 'dechallenge' || q.slot === 'dechallenge_result') && q.answerValue?.kind === 'dechallenge') {
    const adr = findUniqueRow(c.adrRows, q.targetAdr);
    if (!adr || !('outcome' in adr)) return false;
    const suspect = findUniqueRow(c.suspectRows, q.targetDrug);
    const action = normalizedText(suspect && 'action' in suspect ? suspect.action : '');
    const hasStopped = action === '투여중지' || action === '용량감소' || /중단|중지|감량/.test(c.detail);
    const improved = deriveDechallengeImproved(hasStopped, (adr as AdrCase['adrRows'][number]).outcome, c.detail);
    return improved === null ? null : improved === (q.answerValue.value === 'yes');
  }
  return null;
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
    if (appliedIds.has(q.id) && previous.detail === next.detail && previous.rawEmr === next.rawEmr) {
      // 리뷰가 반영한 답변이라도 최종 문서 값이 답변과 충돌하면 다시 확인한다.
      const match = clarificationAnswerMatchesCase(prior, next);
      if (match === true) return { ...q, status: prior.status, resolved: prior.resolved };
      if (match === false) return { ...q, status: 'reopened' as const, resolved: false };
      // 날짜 질문을 비교할 수 없으면(대상이 여러 개이거나 답변이 날짜가 아님)
      // 기존 행 변경 감지에 맡긴다. 그 외 비교 불가 항목은 답변을 유지한다.
      if (!prior.dateField && prior.slot !== 'onset' && prior.slot !== 'exposure') {
        return { ...q, status: prior.status, resolved: prior.resolved };
      }
    }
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
