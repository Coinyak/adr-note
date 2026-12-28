import type { AdrCase, StructuredProposal } from '../types/adr';
import { isNumericTableHoldAck } from '../domain/proposalConfirmation';
import { applyStructuredProposalGuarded, withPayloadOverride } from './proposalNumericGuard';

export interface StructuredProposalPreview {
  target?: StructuredProposal;
  applied: boolean;
  blocked?: boolean;
  warning?: string;
}

/** 적용 전 최신 문서에서 결과를 계산해 체크포인트·토스트를 실제 반영 여부와 맞춘다. */
export function previewStructuredProposal(
  latestCase: AdrCase,
  id: string,
  payloadOverride?: Record<string, unknown>,
): StructuredProposalPreview {
  const original = (latestCase.pendingProposals || []).find((item) => item.id === id);
  if (!original) return { applied: false };
  const target = payloadOverride ? withPayloadOverride(original, payloadOverride) : original;
  const base: AdrCase = payloadOverride
    ? {
        ...latestCase,
        pendingProposals: (latestCase.pendingProposals || []).map((item) => (item.id === id ? target : item)),
      }
    : latestCase;
  const next = applyStructuredProposalGuarded(base, target);
  const updated = next.pendingProposals?.find((item) => item.id === id);
  return {
    target: updated ?? target,
    applied: Boolean(updated?.applied),
    blocked: Boolean(updated?.blocked),
    warning: updated?.warning,
  };
}

export function proposalApplyToast(preview: StructuredProposalPreview): string | undefined {
  const target = preview.target;
  if (!target) return undefined;
  if (preview.applied) {
    const check = preview.warning ? ` 확인 필요: ${preview.warning}` : '';
    if (target.kind === 'detail') return `정리된 상세내용을 보고서에 반영했습니다. (원문은 보존됩니다)${check}`;
    if (target.kind === 'opinion') return `검토의견 제안을 보고서에 반영했습니다.${check}`;
    if (isNumericTableHoldAck(target)) return '현재 표는 유지하고 확인 처리했습니다.';
    if (preview.warning) return `제안을 일부 반영했습니다. ${preview.warning}`;
    return undefined;
  }
  return preview.warning || '제안을 적용하지 못했습니다. 보류 이유를 확인해 주세요.';
}
