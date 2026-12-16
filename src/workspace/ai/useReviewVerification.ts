import { useState } from 'react';

import type { AdrCase } from '../../types/adr';
import { reconcileOpinionCausality } from '../../domain/evalChecklistOpinion';
import type { ReviewVerificationSummary } from './reviewVerification';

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

  const applyReviewCausalityFix = (caseId: string) => {
    const summary = reviewVerification;
    const current = params.getCaseById(caseId);
    if (!summary || summary.caseId !== caseId || !current?.opinion.trim()) return;
    const reconciled = reconcileOpinionCausality(current.opinion, current.evalSummary, { apply: true });
    if (reconciled.opinion === current.opinion) {
      params.showToast('동기화할 등급 불일치가 없습니다.');
      return;
    }
    const nextOpinion = reconciled.opinion;
    params.updateCaseById(caseId, (prev) => (
      prev.opinion === current.opinion
        ? { ...prev, opinion: nextOpinion, showOpinion: true, customOpinionEdited: true }
        : prev
    ));
    setReviewVerification((prev) => (
      prev && prev.caseId === caseId
        ? {
            ...prev,
            causalityConflicts: prev.causalityConflicts.map((conflict) => ({ ...conflict, applied: true })),
          }
        : prev
    ));
    params.showToast('검토의견 등급 표기를 최종 평가표에 맞춰 동기화했습니다.');
  };

  return {
    reviewVerification,
    setReviewVerification,
    applyReviewCausalityFix,
  };
}
