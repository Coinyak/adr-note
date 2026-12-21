export interface CompoundStrengthMatch {
  raw: string;
  core: string;
  unit: string | null;
  index: number;
  end: number;
}

export interface RecoveryCue {
  kind: 'improved' | 'unknown';
  index: number;
  subject: string | null;
}

export interface SingleDosageMatch {
  token: string;
  raw: string;
  index: number;
  end: number;
}

export interface CompoundPairingMismatch {
  drugKey: string;
  drugLabel: string;
  expected: string;
  actual: string;
  items: CompoundStrengthMatch[];
}

export interface DuplicateDosageMatch {
  kind: 'single' | 'compound';
  token: string;
}

export const SYMPTOM_TERMS: readonly string[];
export const SYMPTOM_SYNONYM_GROUPS: ReadonlyArray<readonly string[]>;

export function normalizeDosageToken(raw: string): string;
export function normalizeDosageUnit(raw: string): string | null;
export function stripTrailingDosageUnit(token: string): string;
export function findCompoundStrengths(text: string): CompoundStrengthMatch[];
export function compoundStrengthMatches(
  a: CompoundStrengthMatch,
  b: CompoundStrengthMatch,
): boolean;
export function findCompoundPairingMismatches(
  sourceText: string,
  outputText: string,
): CompoundPairingMismatch[];
export function findCompoundPairingViolations(sourceText: string, outputText: string): string[];
export function maskCompoundStrengths(text: string): string;
export function findSingleDosages(text: string): SingleDosageMatch[];
export function findDuplicateDosages(text: string, window?: number): DuplicateDosageMatch[];
export function hasImprovementPhrase(text: string): boolean;
export function hasUnknownRecoveryPhrase(text: string): boolean;
export function findRecoveryCues(text: string): RecoveryCue[];
export function findRecoveryContradictions(
  text: string,
  dechallengeImproved?: boolean | null,
): string[];
export function hasProbableClaim(text: string): boolean;
export function hasProbableQualifier(text: string): boolean;
export function findUnanchoredSymptoms(
  sourceText: string,
  outputText: string,
  allowedSymptoms?: readonly string[],
): string[];
