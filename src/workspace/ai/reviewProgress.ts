import type { AdrCase, CitationAuditItem } from '../../types/adr';
import { collectCitationExpectedTerms, hasCitationIdentifier } from '../../utils/drugQuery';
import { computeReviewHash } from '../../domain/adrUpdate';

/** Formats the first mapped MedDRA terms without exposing the raw map to the review UI. */
export function formatMeddraMappingProgress(entries: ReadonlyMap<string, { term: string; code: string }>): string | null {
  if (entries.size === 0) return null;
  const preview = Array.from(entries.entries())
    .slice(0, 3)
    .map(([term, hit]) => `${term} → ${hit.term} (${hit.code})`)
    .join(', ');
  return preview ? `MedDRA 매핑 · ${preview}` : null;
}

/** Hashes the completed review exactly once before metadata is appended. */
export function finalizeReviewHash(caseItem: AdrCase): AdrCase {
  return { ...caseItem, reviewedHash: computeReviewHash(caseItem) };
}

export interface CitationAuditOutcome {
  audited: boolean;
  audits: CitationAuditItem[] | null;
}

/** Runs the citation existence audit and reports its start/end through the review progress hook. */
export async function runCitationAudit(args: {
  caseItem: AdrCase;
  audit: (text: string, terms: string[]) => Promise<CitationAuditItem[] | null>;
  reportProgress: (message: string) => void;
}): Promise<CitationAuditOutcome> {
  const text = [args.caseItem.opinion, args.caseItem.detail].filter(Boolean).join('\n');
  if (!hasCitationIdentifier(text)) return { audited: false, audits: null };
  args.reportProgress('인용 문헌 실존 여부 확인 중');
  const audits = await args.audit(text, collectCitationExpectedTerms(args.caseItem)).catch(() => null);
  if (audits) args.reportProgress(`인용 감사 완료 · ${audits.length}건 확인`);
  return { audited: true, audits };
}


export function resolveReviewModel(
  providerUsed: string | undefined,
  modelUsed: string | undefined,
  fallback: { provider: string; model: string },
): { provider: string; model: string } {
  return {
    provider: providerUsed || fallback.provider,
    model: modelUsed || fallback.model,
  };
}

export function createTimingRecorder(timings: string[]) {
  return (stage: string, start: number) => {
    const elapsed = (performance.now() - start) / 1000;
    timings.push(`${stage} ${elapsed < 0.01 ? '<0.01' : elapsed.toFixed(2)}초`);
  };
}
