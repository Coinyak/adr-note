import type { AdrCase } from '../types/adr';
import { computeReviewHash } from '../utils/adrUpdate';

/** Capture all user-editable inputs that a review may otherwise overwrite. */
export function captureReviewSnapshot(source: AdrCase): (current: AdrCase) => boolean {
  const hash = computeReviewHash(source);
  const evaluation = JSON.stringify(source.evalSummary);
  const proposals = JSON.stringify(source.pendingProposals || []);
  const evidence = JSON.stringify(source.evidence);
  return (current) => computeReviewHash(current) !== hash ||
    JSON.stringify(current.evalSummary) !== evaluation ||
    JSON.stringify(current.pendingProposals || []) !== proposals ||
    JSON.stringify(current.evidence) !== evidence;
}
