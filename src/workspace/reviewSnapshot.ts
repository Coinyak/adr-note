import { classifyDechallengeQuestionScope, continuedActionState } from './clarificationApply';
import { clarificationCoverageFingerprint, deriveDateGapQuestions, mergeDerivedClarifications, normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from './clarification';
import type { AdrCase, EditQuestionItem, ReportConfig } from '../types/adr';
import { computeReviewHash } from '../domain/adrUpdate';
import { getTodayIsoLocal } from '../utils/dateValidation';
import { deriveDechallengeEvidence } from '../domain/dechallengeFacts';
import { isKeptValue } from '../utils/kaersValues';
import { evidenceFingerprint } from '../domain/labelQuote';
import { buildDechallengeDrugScope, deriveHasStopped } from '../domain/temporalFacts';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { drugNameMatchesExactOrParticle } from '../utils/drugNameMatch';

/** Capture all user-editable inputs that a review may otherwise overwrite. */
export function captureReviewSnapshot(source: AdrCase): (current: AdrCase) => boolean {
  const hash = computeReviewHash(source);
  const rawEmr = source.rawEmr;
  const evaluation = JSON.stringify(source.evalSummary);
  const proposals = JSON.stringify(source.pendingProposals || []);
  const evidence = evidenceFingerprint(source.evidence);
  const questions = JSON.stringify([source.editQuestionItems || [], source.editQuestions || []]);
  return (current) => computeReviewHash(current) !== hash || current.rawEmr !== rawEmr ||
    JSON.stringify(current.evalSummary) !== evaluation ||
    JSON.stringify(current.pendingProposals || []) !== proposals ||
    evidenceFingerprint(current.evidence) !== evidence ||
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
 * 대체원인 질문에서 확인하려는 약물명을 찾는다. targetDrug가 의심약이면 질문 문장에서
 * "병용약 B"처럼 명시된 대체원인 약물을 찾고, 특정할 수 없으면 undefined를 돌려
 * 호출부가 행 변경 감지로 판단하게 한다.
 */
function alternativeCauseTarget(q: EditQuestionItem, c: AdrCase): string | undefined {
  const target = normalizedText(q.targetDrug);
  if (target && !c.suspectRows.some(row => normalizedText(row.drug) === target)) return target;
  const question = q.question.normalize('NFKC');
  const named = /병용약\s*([A-Za-z0-9가-힣]+)/.exec(question) ??
    /([A-Za-z0-9가-힣]+)\s*(?:가|이|는)?\s*(?:다른\s*)?(?:원인|대체\s*원인)/.exec(question);
  return named ? normalizedText(named[0]) : undefined;
}

/**
 * 대체원인 답변을 '약물이 없다'와 '약물은 있으나 원인이 아니다'로 구분한다.
 * 존재 부정은 표에 약물이 생기면 답변 근거가 달라지지만, 인과성 부정은 약물
 * 존재를 이미 전제하므로 무관한 약물 추가로 다시 열지 않는다.
 */
function alternativeCauseAnswerKind(
  q: EditQuestionItem,
): 'absent' | 'present_excluded' | 'present_cause' | null {
  const structured = q.answerValue?.kind === 'alternative_cause' ? q.answerValue.value : undefined;
  const text = (q.selectedOption ?? '').normalize('NFKC');
  if (text) {
    const causalExclusion =
      /(?:배제|원인\s*(?:아님|아니|에서\s*제외)|인과(?:성)?\s*(?:없|아님)|관련\s*없|대체\s*원인\s*아님)/.test(text);
    const presence =
      /(?:복용|투여|처방|섭취)\s*(?:했|하였|함|중)|복용\s*중|있(?:었|음|으나|지만)/.test(text);
    // '없음'이 약물 자체의 부재인지 발진과의 관계 부재인지 구분한다. '병용약 B 없음'과
    // '복용하지 않음'만 존재 부정이고, '관련 없음'·'원인 아님'은 약물 존재를 전제한
    // 인과성 부정이다. 저장된 structuredValue가 none이어도 문구 판정을 우선한다.
    const drugAbsence =
      /(?:미복용|(?:복용|투여|섭취|처방)(?:은|는|도|을|를)?\s*(?:하지\s*않|안\s*(?:했|함|했다|했습니다)|하지\s*못)|(?:병용약|약물|약)\s*[A-Za-z0-9가-힣]{1,12}\s*(?:은|는|이|가)?\s*(?:없|미사용|사용하지\s*않))/.test(text);
    if (drugAbsence) return 'absent';
    if (causalExclusion) return 'present_excluded';
    if (presence) return 'present_cause';
    if (/(?:없|미복용)/.test(text)) return 'absent';
    if (structured === 'none') return 'absent';
    if (structured === 'other_drug') return 'present_cause';
    if (structured) return null;
    if (/(?:병용|다른\s*약|약물)/.test(text)) return 'present_cause';
    return null;
  }
  if (structured === 'none') return 'absent';
  if (structured === 'other_drug') return 'present_cause';
  return null;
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
  if (q.slot === 'alternative_cause') {
    // 답변이 문서의 대체원인 상태와 맞는지 비교한다. 대상 약물을 특정할 수 없으면
    // null을 돌려 호출부가 기존 행 변경 감지로 판단하게 한다.
    const kind = alternativeCauseAnswerKind(q);
    if (!kind) return null;
    const target = alternativeCauseTarget(q, c);
    if (!target) return null;
    const exists = [...c.suspectRows, ...c.concomRows].some(row => drugNameMatchesExactOrParticle(row.drug, target));
    if (kind === 'absent') return !exists;
    // 약물 존재를 인정하고 원인에서만 배제한 답변은 표의 다른 약물 존재와 충돌하지 않는다.
    if (kind === 'present_excluded') return true;
    return exists;
  }
  if (q.slot === 'sae' && q.targetAdr) {
    const row = findUniqueRow(c.adrRows, q.targetAdr);
    if (!row || !('sae' in row)) return false;
    const sae = (row as AdrCase['adrRows'][number]).sae;
    if (isKeptValue('sae', sae)) return null;
    const current = normalizedText(sae);
    const answer = normalizedText(q.selectedOption);
    return current && answer ? current === answer : null;
  }
  if ((q.slot === 'drug_action' || q.slot === 'withdrawal') && q.answerValue?.kind === 'drug_action') {
    const row = findUniqueRow(c.suspectRows, q.targetDrug);
    if (!row) return false;
    const action = normalizedText(row.action);
    if (!action || isKeptValue('action', row.action)) return null;
    if (q.answerValue.value === 'continued') return action !== '투여중지' && action !== '용량감소';
    if (q.answerValue.value === 'stopped') return action === '투여중지';
    if (q.answerValue.value === 'reduced') return action === '용량감소';
  }
  if (q.slot === 'rechallenge' && q.answerValue?.kind === 'rechallenge') {
    const row = findUniqueRow(c.suspectRows, q.targetDrug);
    if (!row || !('rechallenge' in row)) return false;
    const rechallenge = normalizedText((row as AdrCase['suspectRows'][number]).rechallenge);
    if (!rechallenge || isKeptValue('rechallenge', rechallenge)) return null;
    return q.answerValue.value === 'yes' ? /재투여함/.test(rechallenge) : /재투여하지\s*않/.test(rechallenge);
  }
  if ((q.slot === 'dechallenge' || q.slot === 'dechallenge_result') && q.answerValue?.kind === 'dechallenge') {
    const adr = findUniqueRow(c.adrRows, q.targetAdr);
    if (!adr || !('outcome' in adr)) return false;
    const suspect = findUniqueRow(c.suspectRows, q.targetDrug);
    const adrRow = adr as AdrCase['adrRows'][number];
    const action = suspect && 'action' in suspect ? suspect.action : '';
    const hasStopped = deriveHasStopped(action, c.detail);
    const allowGenericSubject = new Set(
      c.adrRows.filter((r) => !isPlaceholderText(r.term)).map((r) => normalizedText(r.term)).filter(Boolean),
    ).size <= 1;
    const drugScope = buildDechallengeDrugScope(c, suspect && 'drug' in suspect ? suspect.drug : undefined, c.detail);
    const evidence = deriveDechallengeEvidence(hasStopped, adrRow.outcome, c.detail, adrRow.term, allowGenericSubject, drugScope, action);
    const qScope = classifyDechallengeQuestionScope(q);
    const improved = qScope === 'dose_reduction'
      ? evidence.doseReductionImproved
      : qScope === 'discontinuation'
        ? evidence.discontinuationImproved
        : evidence.anyDechallengeImproved;
    return improved === null ? null : improved === (q.answerValue.value === 'yes');
  }
  return null;
}

/**
 * 이번 문서 변경이 실제로 건드린 답변만 고른다. '답변 완료' 전체를 적용 답변으로 넘기면
 * 관계없는 충돌 답변까지 변경 감지에서 면제되므로, 대상 행·본문 서명이 달라진 답변만 반환한다.
 */
export function appliedClarificationAnswerIds(previous: AdrCase, next: AdrCase): string[] {
  const stripMeddra = (rows: AdrCase['adrRows']) => rows.map(({ meddra: _meddra, meddraLabel: _label, ...rest }) => rest);
  const signature = (q: EditQuestionItem, c: AdrCase) => {
    // 대체원인 질문은 targetDrug가 없어도 질문 문장이 지목한 병용약을 비교 대상에 넣는다.
    // 그렇지 않으면 병용약 B를 추가해도 답변의 서명이 그대로여서 적용 답변으로 잡히지 않는다.
    const drug = normalizedText(q.targetDrug) ||
      (q.slot === 'alternative_cause' ? alternativeCauseTarget(q, c) : undefined) ||
      '';
    const adr = normalizedText(q.targetAdr);
    if (drug || adr) {
      return JSON.stringify([
        drug ? [...c.suspectRows, ...c.concomRows].filter(row => drugNameMatchesExactOrParticle(row.drug, drug)) : [],
        adr ? c.adrRows.filter(row => normalizedText(row.term) === adr) : [],
      ]);
    }
    // 대상이 없는 질문은 보고서 본문·표 전체를 답변 근거로 본다.
    return JSON.stringify([c.detail, c.rawEmr, c.suspectRows, c.concomRows, stripMeddra(c.adrRows)]);
  };
  return normalizeClarificationQuestions(previous.editQuestionItems, previous.editQuestions)
    .filter(q => (q.status === 'answered' || q.status === 'unknown' || q.status === 'not_applicable') &&
      signature(q, previous) !== signature(q, next))
    .map(q => q.id);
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
  const matchingRows = (c: AdrCase, drug: string, adr: string) => {
    // 대상이 하나만 지정된 질문은 그 대상 행만 비교한다. 예를 들어 발현일 질문이
    // 병용약 행 추가만으로 다시 열리거나, 약물 질문이 무관한 이상반응 행 변경으로
    // 다시 열리지 않게 한다. 둘 다 없을 때만 보고서 전체 행을 비교한다.
    const drugRows = drug
      ? [...c.suspectRows, ...c.concomRows].filter(r => key(r.drug) === key(drug))
      : adr ? [] : [...c.suspectRows, ...c.concomRows];
    const adrRows = adr
      ? stripMeddra(c.adrRows).filter(r => key(r.term) === key(adr))
      : drug ? [] : stripMeddra(c.adrRows);
    return JSON.stringify([drugRows, adrRows]);
  };
  questions = questions.map(q => {
    const prior = before.find(item => item.id === q.id);
    if (!prior || (prior.status !== 'answered' && prior.status !== 'unknown' && prior.status !== 'not_applicable')) return q;
    // 대체원인 답변은 대상 약물의 존재 여부로 직접 검증한다. 적용 ID가 없어도
    // 병용약이 새로 생기면 답과 충돌하므로 다시 연다.
    if (q.slot === 'alternative_cause') {
      const match = clarificationAnswerMatchesCase(prior, next);
      if (match === false) return { ...q, status: 'reopened' as const, resolved: false };
      if (match === true) return q;
    }
    if (appliedIds.has(q.id)) {
      // 이번 작업이 실제로 반영한 답변은 최종 문서 값과 대조한다. 값이 같으면 유지하고,
      // 값이 충돌하면 다시 연다. 비교할 수 없는 날짜 질문은 기존 행 변경 감지에 맡긴다.
      const match = clarificationAnswerMatchesCase(prior, next);
      if (match === false) return { ...q, status: 'reopened' as const, resolved: false };
      if (q.status === 'reopened') return q;
      if (match === null && (prior.dateField || prior.slot === 'onset' || prior.slot === 'exposure')) {
        // 대상이 없는 날짜 질문처럼 표의 날짜 변화로 확인해야 하는 경우 아래 행 비교로 내려간다.
      } else {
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
/** 버튼 없이 알려 줄 리뷰의 한계. 열린 질문은 질문 카드가 따로 보여 주므로 여기 담지 않는다. */
export function reviewClarificationNotices(c: AdrCase): string[] {
  const questions = normalizeClarificationQuestions(c.editQuestionItems, c.editQuestions);
  const notices: string[] = [];
  const pairs = new Set(questions.filter(q => q.targetDrug && q.targetAdr).map(q => JSON.stringify([q.targetDrug, q.targetAdr])));
  for (const pair of pairs) { const [drug, adr] = JSON.parse(pair) as [string, string]; if (continuedActionState(c, drug, adr).conflict) notices.push(`${drug} / ${adr}: 투여 조치와 확인 내용이 충돌합니다.`); }
  const coverage = c.clarificationCoverage?.review;
  // 답변을 저장하거나 표를 고쳐도 다시 리뷰하기 전까지는 불완전한 검토다.
  if (coverage && coverage.status !== 'present' && coverage.status !== 'explicit_empty') notices.unshift('확인 질문 검토가 완전하지 않습니다.');
  return notices;
}

/** Clones mutable review settings so later edits cannot change a sent request. */
export function cloneReviewConfig(config: ReportConfig): ReportConfig {
  return {
    ...config,
    customRules: config.customRules.map((rule) => ({ ...rule })),
    evaluationProfiles: config.evaluationProfiles?.map((profile) => ({
      ...profile,
      styleRules: profile.styleRules ? [...profile.styleRules] : profile.styleRules,
    })),
    activeEvaluationStyleRules: config.activeEvaluationStyleRules
      ? [...config.activeEvaluationStyleRules]
      : config.activeEvaluationStyleRules,
  };
}

export interface ReviewBaseline {
  hash: string;
  evalSummary: string;
  evidence: string;
  proposals: string;
  questions: string;
}

/** Freezes the review's own metadata so only review results may change it. */
export function createReviewBaseline(source: AdrCase): {
  baseline: ReviewBaseline;
  onlyMetadataChanged: (current: AdrCase) => boolean;
} {
  const initialRawEmr = source.rawEmr;
  const baseline: ReviewBaseline = {
    hash: computeReviewHash(source),
    evalSummary: JSON.stringify(source.evalSummary),
    evidence: evidenceFingerprint(source.evidence),
    proposals: JSON.stringify(source.pendingProposals || []),
    questions: JSON.stringify([source.editQuestionItems || [], source.editQuestions || []]),
  };
  const onlyMetadataChanged = (current: AdrCase): boolean =>
    current.rawEmr === initialRawEmr &&
    computeReviewHash(current) === baseline.hash &&
    JSON.stringify(current.evalSummary) === baseline.evalSummary &&
    evidenceFingerprint(current.evidence) === baseline.evidence &&
    JSON.stringify(current.pendingProposals || []) === baseline.proposals &&
    JSON.stringify([current.editQuestionItems || [], current.editQuestions || []]) === baseline.questions;
  return { baseline, onlyMetadataChanged };
}

/** Returns false when the user asked for a checkpoint and it could not be stored. */
export function createReviewCheckpointGuard(
  createCheckpoint: ((targetId: string, reason: 'ai_full_review', label: string) => string | undefined) | undefined,
  caseId: string,
  showToast: (message: string) => void,
): boolean {
  if (!createCheckpoint) return true;
  if (createCheckpoint(caseId, 'ai_full_review', 'AI 전체 리뷰 반영 전')) return true;
  showToast('복원 지점을 저장하지 못해 리뷰를 시작하지 않았습니다.');
  return false;
}
