import type { AdrCase, StructuredProposal } from '../types/adr';
import { applyStructuredProposalGuarded } from './proposalNumericGuard';

export interface StructuredProposalPreview {
  target?: StructuredProposal;
  applied: boolean;
  warning?: string;
}

/** 적용 전 최신 문서에서 결과를 계산해 체크포인트·토스트를 실제 반영 여부와 맞춘다. */
export function previewStructuredProposal(latestCase: AdrCase, id: string): StructuredProposalPreview {
  const target = (latestCase.pendingProposals || []).find((item) => item.id === id);
  if (!target) return { applied: false };
  const next = applyStructuredProposalGuarded(latestCase, target);
  const updated = next.pendingProposals?.find((item) => item.id === id);
  return { target, applied: Boolean(updated?.applied), warning: updated?.warning };
}

export function proposalApplyToast(preview: StructuredProposalPreview): string | undefined {
  if (preview.target?.kind === 'detail') {
    return preview.applied
      ? '정리된 상세내용을 보고서에 반영했습니다. (원문은 보존됩니다)'
      : preview.warning || '제안을 적용하지 못했습니다. 보류 이유를 확인해 주세요.';
  }
  return preview.applied ? preview.warning : undefined;
}
