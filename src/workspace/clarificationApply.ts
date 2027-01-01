import type { AdrCase, ClarificationPreview, EditQuestionItem } from '../types/adr';

/** Apply only to a single unchanged, explicitly identified field. */
export function applyClarificationPreview(c: AdrCase, p: ClarificationPreview): AdrCase {
  if (!p.before || p.before === p.after) return c;
  if ((p.target === 'detail' || p.target === 'opinion') && p.field === p.target) {
    const current = c[p.target];
    const first = current.indexOf(p.before);
    if (first < 0 || current.indexOf(p.before, first + p.before.length) >= 0) return c;
    const next = current.slice(0, first) + p.after + current.slice(first + p.before.length);
    return p.target === 'detail' ? { ...c, originalDetail: c.originalDetail ?? c.detail, detail: next, customDetailEdited: true } : { ...c, opinion: next, customOpinionEdited: true };
  }
  const keys = { suspect: ['suspectRows', 'drug'], concom: ['concomRows', 'drug'], adr: ['adrRows', 'term'] } as const;
  if (!(p.target in keys) || !p.rowKey) return c;
  const [collection, key] = keys[p.target as keyof typeof keys];
  const allowed = collection === 'adrRows' ? ['term', 'startDate', 'endDate', 'timeNote', 'outcome', 'sae', 'action'] : ['drug', 'dose', 'freq', 'interval', 'startDate', 'endDate', 'indication', 'action', ...(collection === 'suspectRows' ? ['rechallenge'] : ['note'])];
  if (!allowed.includes(p.field)) return c;
  const rows = c[collection] as unknown as Record<string, string>[];
  const matches = rows.filter(row => row[key] === p.rowKey);
  if (matches.length !== 1 || matches[0][p.field] !== p.before) return c;
  return { ...c, [collection]: rows.map(row => row === matches[0] ? { ...row, [p.field]: p.after } : row) };
}

import type { FactAnswerOverrides, TriAnswerOverride } from '../domain/clinicalFactAuthority';
import { applyFactAnswerOverrides, NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import { STOP_ACTION_TOKEN_RE } from '../domain/temporalFacts';
import { continuedActionState } from '../utils/continuedAction';
import { normalizeDrugAction } from '../utils/kaersValues';
import { normalizeModelText } from '../utils/modelText';
export { continuedActionState } from '../utils/continuedAction';

export type DechallengeQuestionScope = 'dose_reduction' | 'discontinuation' | 'ambiguous';

function scopeFromActionTokens(text?: string): DechallengeQuestionScope | null {
  if (!text) return null;
  const tokens = Array.from(text.matchAll(STOP_ACTION_TOKEN_RE), (m) => m[1]);
  const hasReduction = tokens.includes('감량');
  const hasStop = tokens.includes('중단') || tokens.includes('중지');
  if (hasReduction && !hasStop) return 'dose_reduction';
  if (hasStop && !hasReduction) return 'discontinuation';
  if (hasReduction && hasStop) return 'ambiguous';
  return null;
}

/**
 * 확인 질문 자체의 구조화 미리보기와 선택지/질문 문구만으로 처치 범위(감량/중단/모호)를 판별한다.
 * 표의 최종 조치, 목적 설명, 인용문을 합쳐 과거 답변의 귀속을 소급 확정하지 않는다.
 */
export function classifyDechallengeQuestionScope(q: EditQuestionItem): DechallengeQuestionScope {
  const selected = q.options?.find((o) => o.value === q.selectedOption);
  if (selected?.preview?.field === 'action') {
    const normalized = normalizeDrugAction(selected.preview.after);
    if (normalized === '용량감소') return 'dose_reduction';
    if (normalized === '투여중지') return 'discontinuation';
  }
  return scopeFromActionTokens(q.selectedOption)
    ?? scopeFromActionTokens(q.question)
    ?? 'ambiguous';
}

function resolveTriGroup(
  questions: readonly EditQuestionItem[],
  kind: 'dechallenge' | 'rechallenge',
  verifiedAnswer: (q: EditQuestionItem) => boolean,
): TriAnswerOverride {
  if (questions.length === 0) return 'none';
  if (questions.some((q) => q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'
    || q.status === 'unknown' || q.status === 'not_applicable')) {
    return 'clear';
  }
  const candidates = questions.filter((q) => verifiedAnswer(q) && q.answerValue?.kind === kind);
  if (candidates.length === 0) return 'clear';
  const distinct = new Set(candidates.map((q) => q.answerValue!.value));
  if (distinct.size !== 1) return 'clear';
  return candidates[0].answerValue!.value === 'yes' ? 'yes' : 'no';
}

/** Resolve unambiguous, verified user answers scoped to a single (drug, adr) pair. */
export function resolveScopedAnswerOverrides(c: AdrCase, drug: string, adr: string): FactAnswerOverrides {
  const clean = (value: string) => normalizeModelText(value).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const matchedDrugs = [
    ...c.suspectRows.filter(r => clean(r.drug) === clean(drug)),
    ...c.concomRows.filter(r => clean(r.drug) === clean(drug)),
  ];
  const matchedAdrs = c.adrRows.filter(r => clean(r.term) === clean(adr));
  if (!drug || !adr || matchedDrugs.length !== 1 || matchedAdrs.length !== 1) {
    return NO_ANSWER_OVERRIDES;
  }
  const scoped = (c.editQuestionItems || []).filter(q => clean(q.targetDrug || '') === clean(drug) && clean(q.targetAdr || '') === clean(adr));
  if (scoped.length === 0) return NO_ANSWER_OVERRIDES;
  const action = continuedActionState(c, drug, adr);
  const slotQuestions = (slot: 'dechallenge' | 'rechallenge' | 'alternative_cause') => scoped.filter(q =>
    q.slot === slot || (slot === 'dechallenge' && q.slot === 'dechallenge_result'));
  const verifiedAnswer = (q: EditQuestionItem) =>
    q.status === 'answered'
    && Boolean(q.answerValue)
    && q.options.some(o => o.value === q.selectedOption && JSON.stringify(o.structuredValue) === JSON.stringify(q.answerValue));

  const dechQuestions = slotQuestions('dechallenge');
  const discGroup = dechQuestions.filter((q) => classifyDechallengeQuestionScope(q) === 'discontinuation');
  const redGroup = dechQuestions.filter((q) => classifyDechallengeQuestionScope(q) === 'dose_reduction');
  const ambigGroup = dechQuestions.filter((q) => classifyDechallengeQuestionScope(q) === 'ambiguous');

  const discontinuation: TriAnswerOverride = action.continued ? 'clear' : resolveTriGroup(discGroup, 'dechallenge', verifiedAnswer);
  const doseReduction: TriAnswerOverride = action.continued ? 'none' : resolveTriGroup(redGroup, 'dechallenge', verifiedAnswer);
  const ambiguousDech: TriAnswerOverride = action.continued ? 'none' : resolveTriGroup(ambigGroup, 'dechallenge', verifiedAnswer);

  // K2(감량 또는 중단) 합산: 완전 중단 확정 > 감량/모호 답변 순으로 충돌을 보존한다.
  let dechallenge: TriAnswerOverride;
  if (action.continued) {
    dechallenge = 'clear';
  } else if (dechQuestions.length === 0) {
    dechallenge = 'none';
  } else if (discontinuation === 'yes') {
    dechallenge = 'yes';
  } else if (discontinuation === 'no') {
    dechallenge = [doseReduction, ambiguousDech].every(answer => answer === 'none' || answer === 'no') ? 'no' : 'clear';
  } else if (doseReduction === 'yes' || ambiguousDech === 'yes') {
    dechallenge = 'yes';
  } else if (discontinuation === 'clear') {
    dechallenge = 'clear';
  } else if (doseReduction === 'no' && (ambiguousDech === 'none' || ambiguousDech === 'no')) {
    dechallenge = 'no';
  } else if (ambiguousDech === 'no' && doseReduction === 'none') {
    dechallenge = 'no';
  } else {
    dechallenge = 'clear';
  }

  const rechallenge = resolveTriGroup(slotQuestions('rechallenge'), 'rechallenge', verifiedAnswer);
  const altQuestions = slotQuestions('alternative_cause');
  const alt = (() => {
    if (altQuestions.length === 0) return null;
    if (altQuestions.some(q => q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'
      || q.status === 'unknown' || q.status === 'not_applicable')) {
      return 'clear' as const;
    }
    const candidates = altQuestions.filter(q => verifiedAnswer(q) && q.answerValue?.kind === 'alternative_cause');
    if (candidates.length === 0) return 'clear' as const;
    const distinctValues = new Set(candidates.map(q => JSON.stringify(q.answerValue!.value)));
    if (distinctValues.size !== 1) return 'clear' as const;
    return candidates[0].answerValue!;
  })();
  return {
    continued: action.continued,
    dechallenge,
    discontinuation,
    doseReduction,
    rechallenge,
    alternativeCause: !alt ? 'none'
      : alt === 'clear' ? 'clear'
        : {
            nonDrug: alt.value === 'disease' || alt.value === 'procedure' || alt.value === 'other',
            concom: alt.value === 'other_drug',
          },
  };
}

/** Apply only explicit user answers whose target and typed option are unambiguous. */
export function applyScopedAnswers<T extends { dechallengeImproved?: boolean | null; discontinuationImproved?: boolean | null; doseDependent?: boolean | null; rechallengeRecurred?: boolean | null; nonDrugExplain?: boolean | null; concomCanExplain?: boolean | null }>(c: AdrCase, drug: string, adr: string, facts: T): T {
  return applyFactAnswerOverrides(facts, resolveScopedAnswerOverrides(c, drug, adr));
}
