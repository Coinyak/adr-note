export interface BilingualMeddraHit {
  code: string;
  ptCode: string;
  koTerm?: string;
  enTerm?: string;
  primaryTerm: string;
}

export interface ChatMeddraLookupItem {
  input: string;
  exact?: BilingualMeddraHit;
  candidates: BilingualMeddraHit[];
  /** Multiple distinct codes share the minimum typo distance; do not auto-resolve with AI. */
  ambiguousCandidates?: boolean;
}
