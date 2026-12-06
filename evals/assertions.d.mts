export interface PromptfooAssertionResult {
  pass: boolean;
  score: number;
  reason: string;
  warnings?: string[];
}

export interface PromptfooAssertionContext {
  vars?: Record<string, unknown>;
}

export function assertStyleInvariance(
  output: unknown,
  context?: PromptfooAssertionContext,
): PromptfooAssertionResult;

export function assertEvidenceSensitivity(
  output: unknown,
  context?: PromptfooAssertionContext,
): PromptfooAssertionResult;

export function assertClinicalGuardrails(
  output: unknown,
  context?: PromptfooAssertionContext,
): PromptfooAssertionResult;

export function assertRecoveryStatePreserved(
  output: unknown,
  context?: PromptfooAssertionContext,
): PromptfooAssertionResult;
