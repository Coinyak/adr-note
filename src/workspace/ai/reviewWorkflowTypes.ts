import type { FailedLiteratureTarget } from '../../types/adr';
import type { ReviewVerificationSummary } from './reviewVerification';

export interface ReviewScopeControl {
  caseId: string;
  threadId: string;
  skipLiterature: boolean;
  abortLiterature: () => void;
}

export interface ReviewRunResult {
  ok: boolean;
  summary: string;
  meta: string;
  failedTargets?: FailedLiteratureTarget[];
  formatError?: boolean;
  opinionError?: string;
  error?: string;
  offlinePreview?: boolean;
  superseded?: boolean;
  verification?: ReviewVerificationSummary;
}
