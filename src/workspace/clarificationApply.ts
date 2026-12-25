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

import { continuedActionState } from '../utils/continuedAction';
import { normalizeModelText } from '../utils/modelText';
export { continuedActionState } from '../utils/continuedAction';

/** Apply only explicit user answers whose target and typed option are unambiguous. */
export function applyScopedAnswers<T extends { dechallengeImproved?: boolean | null; rechallengeRecurred?: boolean | null; nonDrugExplain?: boolean | null; concomCanExplain?: boolean | null }>(c: AdrCase, drug: string, adr: string, facts: T): T {
  const clean = (value: string) => normalizeModelText(value).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const drugRowCount = c.suspectRows.filter(r => clean(r.drug) === clean(drug)).length
    + c.concomRows.filter(r => clean(r.drug) === clean(drug)).length;
  if (!drug || !adr || drugRowCount !== 1 || c.adrRows.filter(r => clean(r.term) === clean(adr)).length !== 1) return facts;
  const scoped = (c.editQuestionItems || []).filter(q => clean(q.targetDrug || '') === clean(drug) && clean(q.targetAdr || '') === clean(adr));
  if (scoped.length === 0) return facts;
  const next = { ...facts };
  const action = continuedActionState(c, drug, adr);
  if (action.continued) next.dechallengeImproved = null;
  const slotQuestions = (slot: 'dechallenge' | 'rechallenge' | 'alternative_cause') => scoped.filter(q =>
    q.slot === slot || (slot === 'dechallenge' && q.slot === 'dechallenge_result'));
  const verifiedAnswer = (q: (typeof scoped)[number]) =>
    q.status === 'answered'
    && Boolean(q.answerValue)
    && q.options.some(o => o.value === q.selectedOption && JSON.stringify(o.structuredValue) === JSON.stringify(q.answerValue));
  // 결론이 나지 않은 질문은 등급을 올릴 근거를 없앨 수는 있어도, 기록된 낮출 근거(호전 없음, 재발 없음, 대체 원인)를 없애지 못한다.
  const clearSlot = (slot: 'dechallenge' | 'rechallenge' | 'alternative_cause') => {
    if (slot === 'dechallenge') next.dechallengeImproved = next.dechallengeImproved === false ? false : null;
    else if (slot === 'rechallenge') next.rechallengeRecurred = next.rechallengeRecurred === false ? false : null;
    else {
      next.nonDrugExplain = next.nonDrugExplain || null;
      next.concomCanExplain = next.concomCanExplain || null;
    }
  };
  for (const slot of ['dechallenge', 'rechallenge', 'alternative_cause'] as const) {
    const questions = slotQuestions(slot);
    if (questions.length === 0) continue;
    if (questions.some(q => q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'
      || q.status === 'unknown' || q.status === 'not_applicable')) {
      clearSlot(slot);
      continue;
    }
    const candidates = questions.filter(q => verifiedAnswer(q) && q.answerValue?.kind === slot);
    if (candidates.length === 0) {
      clearSlot(slot);
      continue;
    }
    const distinctValues = new Set(candidates.map(q => JSON.stringify(q.answerValue!.value)));
    if (distinctValues.size !== 1) {
      // 같은 대상·회차에 서로 다른 확정 답변이 있으면 공통 사실 모순으로 차단한다.
      clearSlot(slot);
      continue;
    }
    const value = candidates[0].answerValue!;
    if (slot === 'dechallenge') {
      if (action.continued) continue;
      next.dechallengeImproved = value.value === 'yes';
    } else if (slot === 'rechallenge') {
      next.rechallengeRecurred = value.value === 'yes';
    } else {
      next.nonDrugExplain = value.value === 'disease' || value.value === 'procedure' || value.value === 'other';
      next.concomCanExplain = value.value === 'other_drug';
    }
  }
  return next;
}
