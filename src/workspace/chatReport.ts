import type { AdrCase, ChatScope } from '../types/adr';
import { applyWritingDraftWithClarifications } from './writingDraft';
import {
  applyStructuredProposal,
  buildStructuredProposals,
  isConfirmOnlyProposal,
  type ParseAdrUpdateResult,
} from '../utils/adrUpdate';
import { parsePatientMetaFromText } from '../utils/ruleEngine';
import { reconcileOpinionSeverity } from '../utils/evalChecklist';
import { preserveProposedSymptoms } from './chatProposals';
import { dedupePairEvals } from './pairEvaluation';

export function prepareChatReport(
  source: AdrCase,
  scope: ChatScope,
  parsed: Extract<ParseAdrUpdateResult, { ok: true }>,
) {
  const { data, warnings } = parsed;
  const appliedFields: string[] = [];
  let working = source;
  if (data.title) {
    working = { ...working, title: data.title, isBlank: false };
    appliedFields.push('제목');
  }
  if (data.detail) {
    working = scope === 'write'
      ? applyWritingDraftWithClarifications(working, data.detail)
      : { ...working, detail: data.detail, customDetailEdited: true, isBlank: false };
    appliedFields.push('상세내용');
  }
  if (scope === 'write') {
    return { working: { ...working, pendingProposals: [...(working.pendingProposals || [])] }, appliedFields };
  }

  if (data.opinion) {
    working = { ...working, opinion: data.opinion, showOpinion: true, customOpinionEdited: true, isBlank: false };
    appliedFields.push('검토의견');
  }
  const proposals = buildStructuredProposals({ ...data, title: undefined, opinion: undefined }, working, warnings);
  for (const item of proposals.filter(entry => !isConfirmOnlyProposal(entry.kind))) {
    const proposal = preserveProposedSymptoms(item, proposals, working);
    working = applyStructuredProposal(working, proposal);
    appliedFields.push(proposal.label);
  }
  const confirmations = proposals.filter(item => isConfirmOnlyProposal(item.kind));
  working = { ...working, pendingProposals: [...(working.pendingProposals || []), ...confirmations] };
  if (!data.patient && working.detail) {
    working = { ...working, showMeta: true, meta: parsePatientMetaFromText(working.detail, working.meta) };
  }
  if (data.causality?.pairs?.length) {
    working = {
      ...working,
      evalSummary: {
        ...working.evalSummary,
        pairEvals: dedupePairEvals(data.causality.pairs.map((pair, index) => ({ ...pair, id: `ai_pair_${index}_${pair.term}` }))),
      },
    };
  }
  if (working.opinion) {
    working = { ...working, opinion: reconcileOpinionSeverity(working.opinion, working) };
  }
  return { working, appliedFields };
}
