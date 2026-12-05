import type { AdrCase, EditQuestionItem } from '../types/adr';

const cleanScope = (value: string) => value.trim().normalize('NFKC').toLowerCase();
const verifiedAnswer = (q: EditQuestionItem) =>
  q.status === 'answered' &&
  q.answerValue &&
  q.options.some(o => o.value === q.selectedOption && JSON.stringify(o.structuredValue) === JSON.stringify(q.answerValue));

export function continuedActionState(c: AdrCase, drug: string, adr: string): { continued: boolean; conflict: boolean } {
  if (!drug || !adr || c.suspectRows.filter(r => cleanScope(r.drug) === cleanScope(drug)).length !== 1 || c.adrRows.filter(r => cleanScope(r.term) === cleanScope(adr)).length !== 1) return { continued: false, conflict: false };
  const scoped = (c.editQuestionItems || []).filter(q => cleanScope(q.targetDrug || '') === cleanScope(drug) && cleanScope(q.targetAdr || '') === cleanScope(adr));
  const actions = scoped.filter(q => (q.slot === 'drug_action' || q.slot === 'withdrawal') && verifiedAnswer(q) && q.answerValue?.kind === 'drug_action');
  const hasContinued = actions.some(q => q.answerValue?.value === 'continued');
  const opposing = hasContinued && actions.some(q => q.answerValue?.value === 'stopped');
  const continued = (actions.length === 1 && hasContinued) || opposing;
  if (!continued) return { continued: false, conflict: false };
  const row = c.suspectRows.find(r => cleanScope(r.drug) === cleanScope(drug))!;
  const explicitConflict = scoped.some(q => q.slot === 'conflict' && q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable');
  const positive = scoped.some(q => (q.slot === 'dechallenge' || q.slot === 'dechallenge_result') && verifiedAnswer(q) && q.answerValue?.kind === 'dechallenge' && q.answerValue.value === 'yes');
  return { continued, conflict: opposing || row.action === '투여중지' || positive || explicitConflict };
}
