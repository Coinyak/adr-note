import type { AdrCase, StructuredProposal } from '../types/adr';

/** 수치 보류로 생긴 확인 제안인지 구분한다. */
export function isNumericHoldProposal(
  proposal: Pick<StructuredProposal, 'id' | 'kind'>,
): boolean {
  return proposal.id.startsWith('sp_numeric_');
}

export function isNumericTableHoldAck(
  proposal: Pick<StructuredProposal, 'id' | 'kind'>,
): boolean {
  return isNumericHoldProposal(proposal)
    && (proposal.kind === 'adr' || proposal.kind === 'suspect' || proposal.kind === 'concom');
}

/**
 * 수락(적용) 클릭 없이는 절대 반영되지 않는 제안 종류.
 * 본문 정리는 작성 본문을 바꾸고, 보고서 분리는 문서를 새로 만들며,
 * 증상 묶기는 이상반응 표를 바꾸므로 "모두 적용" 같은 일괄 반영 경로도 타지 않게 한다.
 * 수치 보류 확인 제안도 개별 확인 대상이다.
 */
export function isConfirmOnlyProposal(
  kindOrProposal: StructuredProposal['kind'] | Pick<StructuredProposal, 'id' | 'kind' | 'confirmOnly'>,
): boolean {
  if (typeof kindOrProposal !== 'string') {
    if (kindOrProposal.confirmOnly || isNumericHoldProposal(kindOrProposal)) return true;
    return isConfirmOnlyProposal(kindOrProposal.kind);
  }
  return kindOrProposal === 'detail' || kindOrProposal === 'split' || kindOrProposal === 'symptomGroup';
}

/** 이미 보류된 표 상태를 확인하는 제안은 현재 표를 과거 스냅샷으로 덮어쓰지 않고 확인만 기록한다. */
export function acknowledgeNumericHoldProposal(prev: AdrCase, proposal: StructuredProposal): AdrCase {
  return {
    ...prev,
    pendingProposals: (prev.pendingProposals || []).map((item) =>
      item.id === proposal.id ? { ...item, applied: true, rejected: false } : item),
  };
}
