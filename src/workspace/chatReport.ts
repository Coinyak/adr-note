import type { AdrCase } from '../types/adr';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { applyWritingDraftWithClarifications } from './writingDraft';

type ParsedChatReportSuccess = Extract<ParseAdrUpdateResult, { ok: true }>;

/** Applies a write-scope chat report update (title and detail) without mutating clinical review fields. */
export function prepareChatReport(
  source: AdrCase,
  parsed: ParsedChatReportSuccess,
) {
  const { data } = parsed;
  const appliedFields: string[] = [];
  let working = source;
  if (data.title) {
    working = { ...working, title: data.title, isBlank: false };
    appliedFields.push('제목');
  }
  if (data.detail) {
    working = applyWritingDraftWithClarifications(working, data.detail);
    appliedFields.push('상세내용');
  }
  return {
    working: { ...working, pendingProposals: [...(working.pendingProposals || [])] },
    appliedFields,
  };
}

/**
 * Compares targeted fields (`title`, `detail`) against the request-time snapshot
 * so late AI writes keep user edits and report any skipped conflicting fields.
 */
export function applyChatReportWithConflictGuard(
  current: AdrCase,
  baseline: Pick<AdrCase, 'title' | 'detail'>,
  parsed: ParsedChatReportSuccess,
) {
  const conflictedFields: string[] = [];
  const nextData = { ...parsed.data };
  if (nextData.title && current.title !== baseline.title) {
    conflictedFields.push('제목');
    delete nextData.title;
  }
  if (nextData.detail && current.detail !== baseline.detail) {
    conflictedFields.push('상세내용');
    delete nextData.detail;
  }
  if (!nextData.title && !nextData.detail) {
    return { working: current, appliedFields: [] as string[], conflictedFields };
  }
  const report = prepareChatReport(current, { ...parsed, data: nextData });
  return {
    working: { ...report.working, writingNotes: current.writingNotes },
    appliedFields: report.appliedFields,
    conflictedFields,
  };
}
