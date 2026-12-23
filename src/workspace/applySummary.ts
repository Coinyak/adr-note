import type { AdrCase } from '../types/adr';
import { isConfirmOnlyProposal } from '../domain/proposalConfirmation';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { appliedClarificationQuestionIds, normalizeClarificationQuestions, previewForQuestion } from './clarification';

export interface ApplyCategoryCount {
  total: number;
  applied: number;
  pending: number;
  rejected?: number;
}

export interface CaseApplyStatusSummary {
  sentenceFixes: ApplyCategoryCount;
  tableProposals: ApplyCategoryCount;
  revisedDetail: ApplyCategoryCount;
  clarifications: {
    total: number;
    applied: number;
    pendingApply: number;
    answeredNoPreview: number;
    deferred: number;
    open: number;
  };
  suspectSelection: {
    selectedDrugs: string[];
    pendingProposalCount: number;
    openAttributionCount: number;
  };
  checkpointCount: number;
  restoredCheckpointCount: number;
}

export { appliedClarificationQuestionIds } from './clarification';

/**
 * Summarizes applied, pending, rejected, and restored states across all separate
 * editing pathways (sentence fixes, structured tables, revised detail, suspect choice,
 * clarification previews, and checkpoints).
 */
export function summarizeCaseApplyStatus(curCase: AdrCase): CaseApplyStatusSummary {
  const fixes = curCase.fixes || [];
  const proposals = curCase.pendingProposals || [];
  // 개별 확인이 필요한 표 후보도 일괄 적용만 막을 뿐, 처리할 항목으로는 센다.
  const tableProps = proposals.filter((p) => !isConfirmOnlyProposal(p.kind));
  const detailProps = proposals.filter((p) => p.kind === 'detail');
  const questions = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
  const appliedIds = appliedClarificationQuestionIds(curCase);

  let applied = 0;
  let pendingApply = 0;
  let answeredNoPreview = 0;
  let deferred = 0;
  let open = 0;

  for (const q of questions) {
    if (q.status === 'deferred') {
      deferred += 1;
    } else if (q.status === 'open' || q.status === 'reopened') {
      open += 1;
    } else if (q.status === 'answered') {
      const preview = previewForQuestion(q);
      if (!preview) answeredNoPreview += 1;
      else if (appliedIds.has(q.id)) applied += 1;
      else pendingApply += 1;
    }
  }

  const checkpoints = curCase.checkpoints || [];
  return {
    sentenceFixes: {
      total: fixes.length,
      applied: fixes.filter((f) => Boolean(f.applied)).length,
      pending: fixes.filter((f) => !f.applied && !f.dictAdded).length,
    },
    tableProposals: {
      total: tableProps.length,
      applied: tableProps.filter((p) => !p.rejected && Boolean(p.applied)).length,
      pending: tableProps.filter((p) => !p.rejected && !p.applied).length,
      rejected: tableProps.filter((p) => Boolean(p.rejected)).length,
    },
    revisedDetail: {
      total: detailProps.length,
      applied: detailProps.filter((p) => !p.rejected && Boolean(p.applied)).length,
      pending: detailProps.filter((p) => !p.rejected && !p.applied).length,
      rejected: detailProps.filter((p) => Boolean(p.rejected)).length,
    },
    clarifications: {
      total: questions.length,
      applied,
      pendingApply,
      answeredNoPreview,
      deferred,
      open,
    },
    suspectSelection: {
      selectedDrugs: curCase.suspectRows
        .map((r) => r.drug.trim())
        .filter((drug) => Boolean(drug) && !isPlaceholderText(drug)),
      pendingProposalCount: tableProps.filter((p) => p.kind === 'suspect' && !p.rejected && !p.applied).length,
      openAttributionCount: questions.filter(
        (q) => q.slot === 'attribution' && (q.status === 'open' || q.status === 'reopened' || q.status === 'deferred'),
      ).length,
    },
    checkpointCount: checkpoints.length,
    restoredCheckpointCount: checkpoints.filter((cp) => Boolean(cp.restoredAt)).length,
  };
}
