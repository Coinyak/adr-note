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
