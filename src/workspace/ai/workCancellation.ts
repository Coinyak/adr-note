export type ScopedAiWork = { controller: AbortController } &
  ({ threadId: string; caseId?: string } | { caseId: string });

export function isWorkForScope(work: ScopedAiWork, threadId: string, caseId: string): boolean {
  return ('threadId' in work && work.threadId === threadId) || work.caseId === caseId;
}

/** Aborts matching work and returns the work that belongs to other documents/threads. */
export function cancelWorkForScope<T extends ScopedAiWork>(
  works: T[],
  threadId: string,
  caseId: string,
): T[] {
  const remaining: T[] = [];
  for (const work of works) {
    if (isWorkForScope(work, threadId, caseId)) work.controller.abort();
    else remaining.push(work);
  }
  return remaining;
}

export interface LatestRequestCheck {
  signal?: AbortSignal;
  caseId: string;
  curCaseIdRef: { current: string };
  requestId?: number;
  latestRequestSeqRef?: { current: number };
  evaluationWorkId?: number;
  evaluationWorkSeqRef?: { current: number };
  threadId?: string;
  activeThreadIdRef?: { current: string };
}

/**
 * Checks whether an async workflow result still belongs to the active request,
 * active case, and (when thread-scoped) active conversation thread.
 */
export function isLatestScopedRequest({
  signal,
  caseId,
  curCaseIdRef,
  requestId,
  latestRequestSeqRef,
  evaluationWorkId,
  evaluationWorkSeqRef,
  threadId,
  activeThreadIdRef,
}: LatestRequestCheck): boolean {
  if (signal?.aborted) return false;
  if (curCaseIdRef.current !== caseId) return false;
  if (requestId !== undefined && latestRequestSeqRef && requestId !== latestRequestSeqRef.current) {
    return false;
  }
  if (evaluationWorkId !== undefined && evaluationWorkSeqRef && evaluationWorkId !== evaluationWorkSeqRef.current) {
    return false;
  }
  if (threadId !== undefined && activeThreadIdRef && activeThreadIdRef.current !== threadId) {
    return false;
  }
  return true;
}
