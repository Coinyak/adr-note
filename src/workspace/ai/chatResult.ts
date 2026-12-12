import type { AdrCase, ChatScope, PolicyMode } from '../../types/adr';
import { buildTimelineFromCase } from '../../domain/adrUpdate';

type ApplyCausality = (
  target: AdrCase,
  targetPolicy: PolicyMode,
  extraPatch?: Partial<AdrCase>,
  opts?: { recomputePairs?: boolean; onProgress?: (message: string) => void },
) => Promise<AdrCase>;

export function shouldRetryEmptyDetail(params: {
  scope: ChatScope;
  forceLongPasteWrite: boolean;
  prompt: string;
  text: string;
  detail: string;
}): boolean {
  if (params.scope !== 'write' || params.detail.trim()) return false;
  return params.forceLongPasteWrite
    || params.prompt.length >= 300
    || /(?:보고서|상세내용|초안|작성|정리|EMR|경과기록|원문)/.test(params.text);
}

/**
 * Applies the non-write causality/timeline side of a chat report after the
 * response has already been prepared. Kept separate from prompt/transport so a
 * late or superseded response can be rejected before touching the case.
 */
export async function finalizeChatReport(params: {
  working: AdrCase;
  scope: ChatScope;
  policy: PolicyMode;
  signal: AbortSignal;
  applyCausality: ApplyCausality;
  hasCausalityPairs: boolean;
}): Promise<{ working: AdrCase; aborted: boolean }> {
  let working = params.working;
  if (params.scope !== 'write') {
    working = await params.applyCausality(working, params.policy, undefined, {
      recomputePairs: !params.hasCausalityPairs,
    });
    if (params.signal.aborted) return { working, aborted: true };
    working = { ...working, timeline: buildTimelineFromCase(working) };
  }
  return { working, aborted: params.signal.aborted };
}
