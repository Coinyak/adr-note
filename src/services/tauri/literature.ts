import type { CitationAuditItem, LiteratureItem } from '../../types/adr';
import { isTauriEnv, tauriInvoke, createProgressChannel } from './core';

export async function fetchLiteratureSafe(
  drugName: string,
  genericEn?: string,
  partner?: string,
  reactionHint?: string,
  onProgress?: (message: string) => void
): Promise<LiteratureItem[] | null> {
  if (!isTauriEnv()) return null;
  const progress = onProgress ? await createProgressChannel(onProgress) : undefined;
  return tauriInvoke('fetch_literature_cmd', {
    drugName,
    genericEn: genericEn ?? null,
    partner: partner ?? null,
    reactionHint: reactionHint ?? null,
    progress,
  });
}

export async function auditCitationsSafe(
  text: string,
  expectedTerms: string[]
): Promise<CitationAuditItem[] | null> {
  if (!isTauriEnv()) return null;
  return tauriInvoke<CitationAuditItem[]>('audit_citations_cmd', {
    text,
    expectedTerms,
  });
}
