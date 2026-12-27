import type { AdrCase } from '../types/adr';
import { applyFixAtOffset, isConfirmOnlyProposal } from '../domain/adrUpdate';
import { applyAllStructuredProposalsGuarded } from './proposalNumericGuard';

export interface BulkApplySummary {
  attempted: number;
  applied: number;
  held: number;
  notApplied: number;
  confirmOnlyExcluded: number;
  message: string;
}

/** 일괄 적용을 실행한다. 반영된 것이 없으면 보류 상태만 저장하고 체크포인트와 Undo는 만들지 않는다. */
export function applyBulkProposals(deps: {
  current: AdrCase;
  createCheckpoint: () => void;
  update: (updater: (prev: AdrCase) => AdrCase, pushUndo: boolean) => void;
  showToast: (message: string) => void;
}): void {
  const { summary } = runBulkApply(deps.current);
  if (summary.applied > 0) deps.createCheckpoint();
  deps.update((prev) => runBulkApply(prev).case, summary.applied > 0);
  deps.showToast(summary.message);
}

/** 표·문장 교정 제안을 일괄 반영하고 최종 상태의 반영·보류·미반영 건수와 알림 문구를 계산한다. */
export function runBulkApply(prev: AdrCase): { case: AdrCase; summary: BulkApplySummary } {
  const fixes = prev.fixes || [];
  const unresolvedFixes = fixes.filter((fix) => !fix.applied && !fix.dictAdded);
  const proposals = prev.pendingProposals || [];
  const unresolvedBulk = proposals.filter((proposal) =>
    !proposal.applied && !proposal.rejected && !isConfirmOnlyProposal(proposal));
  const confirmOnlyExcluded = proposals.filter((proposal) =>
    !proposal.applied && !proposal.rejected && isConfirmOnlyProposal(proposal)).length;

  let nextDetail = prev.detail;
  const appliedFixIds = new Set<string>();
  const sorted = [...unresolvedFixes].sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0));
  for (const fix of sorted) {
    if (fix.applied || fix.dictAdded) continue;
    const result = applyFixAtOffset(nextDetail, fix);
    if (result.applied) {
      nextDetail = result.nextDetail;
      appliedFixIds.add(fix.id);
    }
  }
  const nextFixes = fixes.map((fix) =>
    appliedFixIds.has(fix.id) ? { ...fix, applied: true, appliedTo: fix.sugg } : fix);
  const withFixes: AdrCase = {
    ...prev,
    ...(appliedFixIds.size > 0 ? { originalDetail: prev.originalDetail ?? prev.detail, detail: nextDetail, customDetailEdited: true } : {}),
    fixes: nextFixes,
  };
  const next = applyAllStructuredProposalsGuarded(withFixes);
  const bulkIds = new Set(unresolvedBulk.map((proposal) => proposal.id));
  const afterProposals = next.pendingProposals || [];
  const appliedProposals = afterProposals.filter((proposal) =>
    bulkIds.has(proposal.id) && proposal.applied && !proposal.rejected).length;
  const flagged = afterProposals.filter((proposal) => bulkIds.has(proposal.id) && proposal.applied && proposal.warning).length;
  const heldProposals = afterProposals.filter((proposal) =>
    bulkIds.has(proposal.id) && !proposal.applied && !proposal.rejected).length;

  const attempted = unresolvedFixes.length + unresolvedBulk.length;
  const applied = appliedFixIds.size + appliedProposals;
  const held = heldProposals;
  const notApplied = Math.max(0, attempted - applied - held);
  let message: string;
  if (attempted === 0) {
    message = '적용할 표·문장 교정 제안이 없습니다.';
  } else if (applied === attempted) {
    message = `표·문장 교정 제안 ${applied}건을 모두 적용했습니다. 본문 정리본은 [정리본 적용]으로 따로 반영됩니다.`;
  } else if (applied > 0) {
    message = `표·문장 교정 제안 부분 반영: 반영 ${applied}건 · 보류 ${held}건 · 미반영 ${notApplied}건. 보류된 항목은 카드에서 확인하고 적용하거나 거부해 주세요.`;
  } else {
    message = `표·문장 교정 제안을 반영하지 못했습니다: 보류 ${held}건 · 미반영 ${notApplied}건. 보류된 항목은 카드에서 확인하고 적용하거나 거부해 주세요.`;
  }
  if (flagged > 0) message += ` 반영한 제안 중 ${flagged}건은 카드의 확인 안내를 봐 주세요.`;
  return {
    case: next,
    summary: { attempted, applied, held, notApplied, confirmOnlyExcluded, message },
  };
}
