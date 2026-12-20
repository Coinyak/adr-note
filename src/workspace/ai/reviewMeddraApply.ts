import type { AdrCase } from '../../types/adr';
import type { MeddraSourceSegment } from '../../types/meddra';
import { getMeddraStatusSafe, searchMeddraSafe } from '../../services/tauri/meddra';
import { buildMeddraReviewSources, resolveReviewMeddraExtraction } from '../meddraReviewExtraction';

export interface ReviewMeddraExtractionPayload {
  rawTerms: unknown[];
  segments?: MeddraSourceSegment[];
}

/**
 * Replaces the review's stored MedDRA evidence terms on commit. Missing or failed
 * extraction clears stale terms; structured field rows are still derived on render.
 */
export async function applyReviewMeddraExtraction(args: {
  working: AdrCase;
  extraction?: ReviewMeddraExtractionPayload;
  signal?: AbortSignal;
}): Promise<AdrCase> {
  const { working, extraction, signal } = args;
  if (!extraction || extraction.rawTerms.length === 0) {
    return { ...working, meddraReviewTerms: undefined };
  }
  try {
    const segments = extraction.segments ?? buildMeddraReviewSources(working).segments;
    const status = await getMeddraStatusSafe().catch(() => null);
    if (signal?.aborted) return working;
    const result = await resolveReviewMeddraExtraction({
      curCase: working,
      rawTerms: extraction.rawTerms,
      search: searchMeddraSafe,
      signal,
      segments,
      status,
    });
    if (signal?.aborted) return working;
    return {
      ...working,
      meddraReviewTerms: result.terms.length > 0 ? result.terms : undefined,
    };
  } catch {
    if (signal?.aborted) return working;
    try {
      const segments = extraction.segments ?? buildMeddraReviewSources(working).segments;
      const fallback = await resolveReviewMeddraExtraction({
        curCase: working,
        rawTerms: extraction.rawTerms,
        search: async () => {
          throw new Error('MedDRA lookup unavailable');
        },
        signal,
        segments,
        status: null,
      });
      return {
        ...working,
        meddraReviewTerms: fallback.terms.length > 0 ? fallback.terms : undefined,
      };
    } catch {
      return { ...working, meddraReviewTerms: undefined };
    }
  }
}
