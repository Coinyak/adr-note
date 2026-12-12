import type { ChatProposalCardItem, FixSuggestion, StructuredProposal } from '../../types/adr';
import { isConfirmOnlyProposal } from '../../domain/adrUpdate';

export function buildProposalCardItems(
  fixes: FixSuggestion[],
  proposals: StructuredProposal[],
): ChatProposalCardItem[] {
  const items: ChatProposalCardItem[] = [];
  fixes
    .filter((fix) => !fix.applied && !fix.dictAdded)
    .forEach((fix) => {
      items.push({
        targetId: fix.id,
        targetKind: 'fix',
        order: items.length + 1,
        title: `${fix.orig} → ${fix.sugg}`,
        detail: fix.desc || fix.typeLabel || '문장 수정 제안',
      });
    });
  proposals
    .filter((proposal) => !proposal.applied && !proposal.rejected && !isConfirmOnlyProposal(proposal.kind))
    .forEach((proposal) => {
      items.push({
        targetId: proposal.id,
        targetKind: 'structured',
        order: items.length + 1,
        title: proposal.label,
        detail: proposal.summary || '구조화 반영 제안',
      });
    });
  return items;
}
