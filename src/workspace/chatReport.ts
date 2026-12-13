import type { AdrCase } from '../types/adr';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { applyWritingDraftWithClarifications } from './writingDraft';

/** Applies a write-scope chat report update (title and detail) without mutating clinical review fields. */
export function prepareChatReport(
  source: AdrCase,
  parsed: Extract<ParseAdrUpdateResult, { ok: true }>,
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
