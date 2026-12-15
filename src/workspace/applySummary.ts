import { isConfirmOnlyProposal } from '../domain/adrUpdate';
import type { AdrCase, ClarificationPreview, EditQuestionItem } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { isDirectEntryOption } from '../utils/clarificationOptions';
import { normalizeClarificationQuestions } from './clarification';
import { applyClarificationPreview } from './clarificationApply';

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

function previewForQuestion(question: EditQuestionItem): ClarificationPreview | undefined {
  if (question.status !== 'answered') return undefined;
  if (
    question.selectedOption &&
    isDirectEntryOption({ label: question.selectedOption, value: question.selectedOption })
  ) {
    return undefined;
  }
  const matches = question.options.filter((opt) => opt.value === question.selectedOption);
  if (matches.length !== 1) return undefined;
  const opt = matches[0];
  if (opt.preview) return opt.preview;
  if (!opt.replaceOrig) return undefined;
  if (!opt.target || opt.target === 'detail') {
    return { target: 'detail', field: 'detail', before: opt.replaceOrig, after: opt.value };
  }
  if (opt.target === 'suspect' || opt.target === 'concom' || opt.target === 'adr') {
    return {
      target: opt.target,
      field: opt.target === 'adr' ? 'term' : 'drug',
      rowKey: opt.replaceOrig,
      before: opt.replaceOrig,
      after: opt.value,
    };
  }
  return undefined;
}

function isPreviewAlreadyApplied(c: AdrCase, preview: ClarificationPreview): boolean {
  if (!preview.after || preview.before === preview.after) return false;
  if (preview.target === 'detail' || preview.target === 'opinion') {
    const text = c[preview.target];
    return text.includes(preview.after) && applyClarificationPreview(c, preview) === c;
  }
  const map = {
    suspect: ['suspectRows', 'drug'],
    concom: ['concomRows', 'drug'],
    adr: ['adrRows', 'term'],
  } as const;
  const entry = map[preview.target as keyof typeof map];
  if (!entry) return false;
  const [collection, keyField] = entry;
  const rows = c[collection] as unknown as Record<string, string>[];
  return rows.some((row) => {
    if (preview.field === keyField) return row[keyField] === preview.after;
    return row[keyField] === preview.rowKey && row[preview.field] === preview.after;
  });
}

/** Returns IDs of answered clarification questions whose preview change is already reflected in the case. */
export function appliedClarificationQuestionIds(curCase: AdrCase): Set<string> {
  const normalized = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
  const applied = new Set<string>();
  for (const question of normalized) {
    const preview = previewForQuestion(question);
    if (preview && isPreviewAlreadyApplied(curCase, preview)) {
      applied.add(question.id);
    }
  }
  return applied;
}

/**
 * Summarizes applied, pending, rejected, and restored states across all separate
 * editing pathways (sentence fixes, structured tables, revised detail, suspect choice,
 * clarification previews, and checkpoints).
 */
export function summarizeCaseApplyStatus(curCase: AdrCase): CaseApplyStatusSummary {
  const fixes = curCase.fixes || [];
  const proposals = curCase.pendingProposals || [];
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
