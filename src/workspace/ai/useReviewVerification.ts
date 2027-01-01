import { useState } from 'react';

import type { AdrCase } from '../../types/adr';
import {
  conflictTargetSignature,
  reconcileOpinionCausality,
  type OpinionCausalityConflict,
} from '../../domain/evalChecklistOpinion';
import { verifyOpinionSyncResult } from '../../domain/opinionSyncVerify';
import type { ReviewVerificationSummary } from './reviewVerification';

function sameConflictTargets(
  left: readonly OpinionCausalityConflict[],
  right: readonly OpinionCausalityConflict[],
): boolean {
  if (left.length !== right.length) return false;
  const a = left.map(conflictTargetSignature).sort();
  const b = right.map(conflictTargetSignature).sort();
  return a.every((sig, idx) => sig === b[idx]);
}

/** 리뷰 검증 요약 상태와 혼합 다중 쌍 검토의견 동기화 선택 적용을 관리한다. */
export function useReviewVerification(params: {
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
  ) => void;
  showToast: (message: string) => void;
}) {
  const [reviewVerification, setReviewVerification] = useState<ReviewVerificationSummary | null>(null);

  const applyReviewCausalityFix = (caseId: string, displayed?: readonly OpinionCausalityConflict[]) => {
    const summary = reviewVerification;
    const current = params.getCaseById(caseId);
    if (!summary || summary.caseId !== caseId || !current?.opinion.trim()) return;
    const refresh = (conflicts: OpinionCausalityConflict[]) => {
      setReviewVerification((prev) => (
        prev && prev.caseId === caseId ? { ...prev, causalityConflicts: conflicts } : prev
      ));
    };
    // 클릭 시점에 새로 생긴 충돌에는 방금 본 카드의 동기화 권한을 넘기지 않는다.
    const live = reconcileOpinionCausality(current.opinion, current.evalSummary, { apply: false });
    const liveFixable = live.conflicts.filter((c) => c.autoFixable !== false);

    const currentSignatures = new Set(liveFixable.map(conflictTargetSignature));
    const confirmedTargets = (displayed ?? summary.causalityConflicts).filter(c =>
      c.autoFixable !== false && (!c.applied || currentSignatures.has(conflictTargetSignature(c))),
    );

    if (live.conflicts.length === 0) {
      refresh([]);
      params.showToast('동기화할 등급 불일치가 없습니다.');
      return;
    }
    if (confirmedTargets.length === 0) {
      refresh(live.conflicts);
      params.showToast('자동 동기화할 수 있는 항목이 없습니다. 표시된 항목은 직접 확인해 주세요.');
      return;
    }
    if (!sameConflictTargets(confirmedTargets, liveFixable)) {
      refresh(live.conflicts);
      params.showToast(
        liveFixable.length > 0
          ? '검토의견이나 평가표가 변경되어 동기화 대상을 새로 불러왔습니다. 변경된 항목을 확인한 뒤 다시 눌러 주세요.'
          : '검토의견이나 평가표가 변경되어 확인할 항목을 새로 불러왔습니다. 표시된 항목은 직접 확인해 주세요.',
      );
      return;
    }

    const allowedTargetSignatures = new Set(confirmedTargets.map(conflictTargetSignature));
    const reconciled = reconcileOpinionCausality(current.opinion, current.evalSummary, {
      apply: true,
      allowedTargetSignatures,
    });
    const appliedConflicts = reconciled.conflicts.filter((conflict) => conflict.applied);
    if (reconciled.opinion === current.opinion || appliedConflicts.length === 0) {
      refresh(live.conflicts);
      params.showToast('자동 동기화할 수 있는 항목이 없습니다. 표시된 항목은 직접 확인해 주세요.');
      return;
    }
    const nextOpinion = reconciled.opinion;
    const verification = verifyOpinionSyncResult({
      beforeOpinion: current.opinion,
      afterOpinion: nextOpinion,
      evalSummary: current.evalSummary,
      approvedConflicts: confirmedTargets,
      appliedConflicts,
    });
    if (!verification.ok) {
      refresh(live.conflicts.map((conflict) => (
        allowedTargetSignatures.has(conflictTargetSignature(conflict))
          ? { ...conflict, applied: false, autoFixable: false }
          : conflict
      )));
      params.showToast('동기화 결과를 검증하지 못해 원문을 유지했습니다. 표시된 항목은 직접 확인해 주세요.');
      return;
    }
    const postRemaining = verification.postRemaining;
    params.updateCaseById(caseId, (prev) => (
      prev.opinion === current.opinion
        ? { ...prev, opinion: nextOpinion, showOpinion: true, customOpinionEdited: true }
        : prev
    ), true);
    refresh([...appliedConflicts, ...postRemaining]);
    params.showToast(
      postRemaining.length > 0
        ? `수정 가능한 표기 ${appliedConflicts.length}건을 동기화했습니다. 나머지 ${postRemaining.length}건은 직접 확인해 주세요.`
        : '검토의견 등급 표기를 최종 평가표에 맞춰 동기화했습니다.',
    );
  };

  return {
    reviewVerification,
    setReviewVerification,
    applyReviewCausalityFix,
  };
}
