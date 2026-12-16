import type { AdrCase } from '../types/adr';

/** 적용된 본문 정리 제안을 원문으로 되돌리는 순수 상태 변환. 적용 상태가 아니면 null. */
export function applyUndoDetailProposal(caseItem: AdrCase, proposalId: string): AdrCase | null {
  const target = (caseItem.pendingProposals || []).find((item) => item.id === proposalId && item.kind === 'detail');
  if (!target || !target.applied) return null;
  return {
    ...caseItem,
    detail: caseItem.originalDetail !== undefined ? caseItem.originalDetail : caseItem.detail,
    pendingProposals: (caseItem.pendingProposals || []).map((item) => (
      item.id === proposalId ? { ...item, applied: false } : item
    )),
  };
}
