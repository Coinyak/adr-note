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
  const allowed = collection === 'adrRows' ? ['term', 'startDate', 'endDate', 'outcome', 'sae', 'action'] : ['drug', 'dose', 'freq', 'interval', 'startDate', 'endDate', 'indication', 'action', ...(collection === 'suspectRows' ? ['rechallenge'] : ['note'])];
  if (!allowed.includes(p.field)) return c;
  const rows = c[collection] as unknown as Record<string, string>[];
  const matches = rows.filter(row => row[key] === p.rowKey);
  if (matches.length !== 1 || matches[0][p.field] !== p.before) return c;
  return { ...c, [collection]: rows.map(row => row === matches[0] ? { ...row, [p.field]: p.after } : row) };
}

import { continuedActionState } from '../utils/continuedAction';
export { continuedActionState } from '../utils/continuedAction';

/** Apply only explicit user answers whose target and typed option are unambiguous. */
export function applyScopedAnswers<T extends { dechallengeImproved?: boolean | null; rechallengeRecurred?: boolean | null; nonDrugExplain?: boolean | null; concomCanExplain?: boolean | null; interactionContribution?: import('../services/tauri/clinical').InteractionContribution }>(c: AdrCase, drug: string, adr: string, facts: T): T {
  const clean = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!drug || !adr || c.suspectRows.filter(r => clean(r.drug) === clean(drug)).length !== 1 || c.adrRows.filter(r => clean(r.term) === clean(adr)).length !== 1) return facts;
  const scoped = (c.editQuestionItems || []).filter(q => clean(q.targetDrug || '') === clean(drug) && clean(q.targetAdr || '') === clean(adr));
  const candidates = scoped.filter(q => q.status === 'answered' && q.answerValue && q.options.some(o => o.value === q.selectedOption && JSON.stringify(o.structuredValue) === JSON.stringify(q.answerValue)));
  const next = { ...facts };
  const action = continuedActionState(c, drug, adr);
  if (action.continued) next.dechallengeImproved = null;
  if (scoped.some(q => (q.slot === 'dechallenge' || q.slot === 'dechallenge_result') && q.status !== 'answered')) next.dechallengeImproved = null;
  if (scoped.some(q => q.slot === 'rechallenge' && q.status !== 'answered')) next.rechallengeRecurred = null;
  if (scoped.some(q => q.slot === 'alternative_cause' && q.status !== 'answered')) { next.nonDrugExplain = null; next.concomCanExplain = null; }
  for (const slot of ['dechallenge', 'rechallenge', 'alternative_cause'] as const) {
    const matches = candidates.filter(q => (q.slot === slot || (slot === 'dechallenge' && q.slot === 'dechallenge_result')) && q.answerValue?.kind === slot);
    if (matches.length !== 1 || scoped.some(q => q.slot === slot && q.status !== 'answered')) continue;
    const value = matches[0].answerValue!;
    if (slot === 'dechallenge' && !action.continued) next.dechallengeImproved = value.value === 'yes';
    if (slot === 'rechallenge') next.rechallengeRecurred = value.value === 'yes';
    if (slot === 'alternative_cause') {
      next.nonDrugExplain = value.value === 'disease' || value.value === 'procedure' || value.value === 'other';
      next.concomCanExplain = value.value === 'other_drug';
      // 사용자 답변으로 확인된 상호작용은 suspected까지만 올린다. known은 허가사항·문헌 근거가 필요하다.
      if (value.value === 'interaction' && next.interactionContribution !== 'known') {
        next.interactionContribution = 'suspected';
      }
    }
  }
  return next;
}
