import type { AdrCase, ClarificationPreview } from '../types/adr';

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

import type { FactAnswerOverrides } from '../domain/clinicalFactAuthority';
import { applyFactAnswerOverrides, NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import { continuedActionState } from '../utils/continuedAction';
import { normalizeModelText } from '../utils/modelText';
export { continuedActionState } from '../utils/continuedAction';

/** Resolve unambiguous, verified user answers scoped to a single (drug, adr) pair. */
export function resolveScopedAnswerOverrides(c: AdrCase, drug: string, adr: string): FactAnswerOverrides {
  const clean = (value: string) => normalizeModelText(value).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const drugRowCount = c.suspectRows.filter(r => clean(r.drug) === clean(drug)).length
    + c.concomRows.filter(r => clean(r.drug) === clean(drug)).length;
  if (!drug || !adr || drugRowCount !== 1 || c.adrRows.filter(r => clean(r.term) === clean(adr)).length !== 1) {
    return NO_ANSWER_OVERRIDES;
  }
  const scoped = (c.editQuestionItems || []).filter(q => clean(q.targetDrug || '') === clean(drug) && clean(q.targetAdr || '') === clean(adr));
  if (scoped.length === 0) return NO_ANSWER_OVERRIDES;
  const action = continuedActionState(c, drug, adr);
  const slotQuestions = (slot: 'dechallenge' | 'rechallenge' | 'alternative_cause') => scoped.filter(q =>
    q.slot === slot || (slot === 'dechallenge' && q.slot === 'dechallenge_result'));
  const verifiedAnswer = (q: (typeof scoped)[number]) =>
    q.status === 'answered'
    && Boolean(q.answerValue)
    && q.options.some(o => o.value === q.selectedOption && JSON.stringify(o.structuredValue) === JSON.stringify(q.answerValue));
  const resolveSlot = (slot: 'dechallenge' | 'rechallenge' | 'alternative_cause') => {
    const questions = slotQuestions(slot);
    if (questions.length === 0) return null;
    if (questions.some(q => q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'
      || q.status === 'unknown' || q.status === 'not_applicable')) {
      return 'clear' as const;
    }
    const candidates = questions.filter(q => verifiedAnswer(q) && q.answerValue?.kind === slot);
    if (candidates.length === 0) return 'clear' as const;
    const distinctValues = new Set(candidates.map(q => JSON.stringify(q.answerValue!.value)));
    if (distinctValues.size !== 1) return 'clear' as const;
    return candidates[0].answerValue!;
  };
  const dech = action.continued ? null : resolveSlot('dechallenge');
  const rech = resolveSlot('rechallenge');
  const alt = resolveSlot('alternative_cause');
  return {
    continued: action.continued,
    dechallenge: action.continued
      ? 'clear'
      : !dech ? 'none'
        : dech === 'clear' ? 'clear'
          : dech.value === 'yes' ? 'yes' : 'no',
    rechallenge: !rech ? 'none'
      : rech === 'clear' ? 'clear'
        : rech.value === 'yes' ? 'yes' : 'no',
    alternativeCause: !alt ? 'none'
      : alt === 'clear' ? 'clear'
        : {
            nonDrug: alt.value === 'disease' || alt.value === 'procedure' || alt.value === 'other',
            concom: alt.value === 'other_drug',
          },
  };
}

/** Apply only explicit user answers whose target and typed option are unambiguous. */
export function applyScopedAnswers<T extends { dechallengeImproved?: boolean | null; rechallengeRecurred?: boolean | null; nonDrugExplain?: boolean | null; concomCanExplain?: boolean | null }>(c: AdrCase, drug: string, adr: string, facts: T): T {
  return applyFactAnswerOverrides(facts, resolveScopedAnswerOverrides(c, drug, adr));
}
