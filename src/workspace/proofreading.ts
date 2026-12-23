import type { AdrCase } from '../types/adr';
import { deriveDateGapQuestions, mergeClarificationQuestions } from './clarification';
import { buildFixSuggestionsFromDiff, buildStructuredProposals, detectDrugVariantMismatchQuestions, detectLocalStyleAndTypoFixes, type ParseAdrUpdateResult } from '../domain/adrUpdate';
import { clearedCellLabels } from '../domain/verification/previousRows';
import { getTodayIsoLocal } from '../utils/dateValidation';

export function buildLocalProofreading(source: string, snapshot: AdrCase, dictionary: string[], todayIso: string = getTodayIsoLocal()) {
  return {
    fixes: detectLocalStyleAndTypoFixes(source, dictionary).filter((fix) => fix.type === 'spell' && fix.orig !== fix.sugg),
    questions: [...detectDrugVariantMismatchQuestions(source, snapshot.rawEmr, []), ...deriveDateGapQuestions(snapshot, todayIso)],
  };
}

export function buildAiProofreading(source: string, snapshot: AdrCase, dictionary: string[], parsed: Extract<ParseAdrUpdateResult, { ok: true }>, todayIso: string = getTodayIsoLocal()) {
  const fixes = buildFixSuggestionsFromDiff(source, undefined, parsed.data.edits || [], dictionary)
    .filter((fix) => fix.orig !== fix.sugg && (fix.type === 'spell' || fix.id.startsWith('fx_ai_')))
    .map((fix) => fix.type === 'clinical'
      ? { ...fix, typeLabel: '임상 맥락 · 근거 확인', desc: `${fix.desc} 원문과 표의 근거를 확인한 후 적용해 주세요.` }
      : fix);
  const questions = [
    ...(parsed.data.questionItems || []),
    ...detectDrugVariantMismatchQuestions(source, snapshot.rawEmr, [
      ...(snapshot.editQuestionItems || []),
      ...(parsed.data.questionItems || []),
    ]),
    ...deriveDateGapQuestions(snapshot, todayIso),
  ];
  const attribution = mergeClarificationQuestions(snapshot.editQuestionItems || [], questions).filter(q => q.slot === 'attribution');
  const hasConfirmedSelection = (q: typeof attribution[number]) => q.status === 'answered' && q.allowMultiple && !!q.selectedOptions?.length && q.selectedOptions.every(value => q.options.some(option => option.value === value));
  const unresolved = attribution.filter(q => !hasConfirmedSelection(q));
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const uncertain = unresolved.flatMap(q => [...q.options.map(option => option.value), ...(q.targetDrug ? [q.targetDrug] : [])]).map(normalize).filter(Boolean);
  const confirmed = attribution.filter(q => q.status === 'answered' && q.allowMultiple).flatMap(q => (q.selectedOptions || []).filter(value => q.options.some(option => option.value === value))).map(normalize);
  const matches = (name: string, candidate: string) => !!name && (name.includes(candidate) || candidate.includes(name));
  const proposals = buildStructuredProposals({ ...parsed.data, opinion: undefined }, snapshot, parsed.warnings, { includeDetailProposal: true }).filter(proposal => {
    if (proposal.kind !== 'suspect' && proposal.kind !== 'concom') return true;
    const rows = (proposal.payload[proposal.kind === 'suspect' ? 'suspectRows' : 'concomRows'] || []) as { drug: string }[];
    // Table proposals replace the whole table. Preserve it when a row has an unresolved or contradictory role.
    if (proposal.kind === 'concom' && rows.some(row => confirmed.some(candidate => matches(normalize(row.drug || ''), candidate)))) return false;
    if (!unresolved.length) return true;
    if (unresolved.some(q => !q.allowMultiple && q.options.some(option => /(?:만$|모두|둘 다|보류)/.test(option.value)))) return false;
    return uncertain.length > 0 && !rows.some(row => uncertain.some(candidate => {
      const name = normalize(row.drug || '');
      return matches(name, candidate);
    }));
  }).map((proposal) => {
    const cleared = clearedCellLabels(proposal.payload);
    return cleared.length > 0 ? { ...proposal, summary: `${proposal.summary} · 비움: ${cleared.join(', ')}` } : proposal;
  });
  return { fixes, proposals, questions };
}
