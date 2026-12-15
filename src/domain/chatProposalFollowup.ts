export type ProposalFollowupAction =
  | { kind: 'apply'; index: number }
  | { kind: 'undo' };

const ORDINAL_PATTERNS: ReadonlyArray<readonly [number, RegExp]> = [
  [0, /(?:첫째|첫\s*번째|1\s*(?:번째|번))/],
  [1, /(?:둘째|두\s*번째|2\s*(?:번째|번))/],
  [2, /(?:셋째|세\s*번째|3\s*(?:번째|번))/],
  [3, /(?:넷째|네\s*번째|4\s*(?:번째|번))/],
  [4, /(?:다섯째|다섯\s*번째|5\s*(?:번째|번))/],
];

/** Recognizes a chat command that targets an existing visible proposal. */
export function parseProposalFollowup(text: string): ProposalFollowupAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const undoFirst = /(?:아까|방금|직전|마지막|조금\s*전)[^.\n]{0,30}(?:되돌|취소|원래)/;
  const undoLast = /(?:되돌|취소|원래)[^.\n]{0,30}(?:아까|방금|직전|마지막|조금\s*전)/;
  if (undoFirst.test(normalized) || undoLast.test(normalized)) {
    return { kind: 'undo' };
  }

  if (!/(적용|반영)/.test(normalized) || /(모두|전부|한꺼번에)/.test(normalized)) {
    return null;
  }
  const ordinal = ORDINAL_PATTERNS.find(([, pattern]) => pattern.test(normalized));
  return ordinal ? { kind: 'apply', index: ordinal[0] } : null;
}
