import type { AdrCase } from '../../types/adr';
import type { EvidenceFetchResult } from '../useCaseEvidence';

type EvidenceFetcher = (
  target: AdrCase,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
  excludeKeys?: Set<string>,
) => Promise<EvidenceFetchResult>;

/** Fetches review evidence while honoring both the work controller and the literature-only abort. */
export function fetchReviewEvidence(args: {
  targetCase: AdrCase;
  excludeKeys?: Set<string>;
  signal: AbortSignal;
  literatureSignal: AbortSignal;
  reportProgress: (message: string) => void;
  fetchEvidenceForCase: EvidenceFetcher;
}): Promise<EvidenceFetchResult> {
  return new Promise<EvidenceFetchResult>((resolve) => {
    const empty = (): EvidenceFetchResult => ({
      items: [],
      caseId: args.targetCase.id,
      requestId: -1,
      queriedKeys: [],
      failedTargets: [],
    });
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
      done(empty());
    };
    const done = (result: EvidenceFetchResult) => {
      args.signal.removeEventListener('abort', abort);
      args.literatureSignal.removeEventListener('abort', abort);
      resolve(result);
    };
    args.signal.addEventListener('abort', abort, { once: true });
    args.literatureSignal.addEventListener('abort', abort, { once: true });
    if (args.signal.aborted || args.literatureSignal.aborted) {
      abort();
      return;
    }
    void args.fetchEvidenceForCase(args.targetCase, controller.signal, args.reportProgress, args.excludeKeys)
      .then(done, () => done(empty()));
  });
}
