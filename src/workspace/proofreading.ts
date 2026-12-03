import type { AdrCase } from '../types/adr';
import { buildFixSuggestionsFromDiff, buildStructuredProposals, detectDrugVariantMismatchQuestions, detectLocalStyleAndTypoFixes, type ParseAdrUpdateResult } from '../utils/adrUpdate';

export function buildLocalProofreading(source: string, snapshot: AdrCase, dictionary: string[]) {
  return {
    fixes: detectLocalStyleAndTypoFixes(source, dictionary).filter((fix) => fix.type === 'spell' && fix.orig !== fix.sugg),
    questions: detectDrugVariantMismatchQuestions(source, snapshot.rawEmr, []),
  };
}

export function buildAiProofreading(source: string, snapshot: AdrCase, dictionary: string[], parsed: Extract<ParseAdrUpdateResult, { ok: true }>) {
  const fixes = buildFixSuggestionsFromDiff(source, undefined, parsed.data.edits || [], dictionary)
    .filter((fix) => fix.orig !== fix.sugg && (fix.type === 'spell' || fix.id.startsWith('fx_ai_')))
    .map((fix) => fix.type === 'clinical'
      ? { ...fix, typeLabel: '임상 맥락 · 근거 확인', desc: `${fix.desc} 원문과 표의 근거를 확인한 후 적용해 주세요.` }
      : fix);
  const proposals = buildStructuredProposals({ ...parsed.data, opinion: undefined }, snapshot, parsed.warnings, { includeDetailProposal: true });
  const questions = [
    ...(parsed.data.questionItems || []),
    ...detectDrugVariantMismatchQuestions(source, snapshot.rawEmr, parsed.data.questionItems || []),
  ];
  return { fixes, proposals, questions };
}
