import type { VerificationViolation } from '../../domain/verification/types';
import type { EmrSpan, EmrSpanAnnotation } from '../../types/emrIndex';
import { formatSpanBlock } from '../../utils/promptStages';

export const MAX_REPAIR_CALLS = 1;

export interface TargetedRepairInput {
  stage: 'A' | 'C';
  violations: readonly VerificationViolation[];
  rows: { adrRows?: unknown[]; suspectRows?: unknown[]; concomRows?: unknown[] };
  spans?: readonly EmrSpan[];
  annotations?: readonly EmrSpanAnnotation[];
  opinion?: string;
  reasoning?: unknown;
}

/** 치명적 V1~V3 위반 항목만 지적해 1회 국소 수리 프롬프트를 만든다. */
export function buildTargetedRepairPrompt(input: TargetedRepairInput): string {
  const violations = input.violations
    .filter((item) => item.severity === 'error')
    .slice(0, 12)
    .map((item, idx) =>
      `${idx + 1}. [${item.code}] ${item.message}${item.rowKey ? ` (대상: ${item.rowKey})` : ''}${item.spanId ? ` [${item.spanId}]` : ''}`,
    );
  return [
    '당신은 ADR 추출 결과의 국소 수리기다. 지적된 위반 항목만 고치고 나머지 필드는 그대로 유지한다.',
    `[위반 항목 — ${input.stage} 단계]`,
    ...violations,
    ...(input.spans?.length
      ? ['[원문 스팬 — 인용은 반드시 이 스팬에서만]', formatSpanBlock(input.spans, input.annotations ?? [])]
      : []),
    `[수리 대상 JSON]\n${JSON.stringify({
      adrRows: input.rows.adrRows,
      suspectRows: input.rows.suspectRows,
      concomRows: input.rows.concomRows,
      clinicalReasoning: input.reasoning,
      opinion: input.opinion,
    })}`,
    '[수리 원칙]',
    '- negated/historical/not_administered/held/scheduled_future 스팬을 활성 사실로 승격하지 않는다.',
    '- 원문 스팬에 존재하는 spanId와 quote만 사용하고, 수치·날짜·함량·제형을 원문과 일치시킨다.',
    '- 위반이 없는 행은 그대로 둔다. 동일한 JSON 구조와 필드를 유지해 반환한다.',
  ].join('\n\n');
}

export interface TargetedRepairResult<T> {
  result: T;
  calls: number;
  attempted: boolean;
  violations: readonly VerificationViolation[];
}

/**
 * 치명 위반이 있을 때만 최대 1회 수리 호출을 수행한다.
 * 재검증 함수가 수리 결과를 다시 검증해 호출부가 최종 결과를 확정한다.
 */
export async function runTargetedRepair<T>(params: {
  input: TargetedRepairInput;
  repair: (prompt: string, input: TargetedRepairInput) => Promise<T | null>;
  verify: (result: T) => Promise<readonly VerificationViolation[]> | readonly VerificationViolation[];
  parseResult?: (value: T, fallback: T) => T;
}): Promise<TargetedRepairResult<T>> {
  const current = params.input as TargetedRepairInput & { result?: T };
  const fatal = params.input.violations.filter((item) => item.severity === 'error');
  if (fatal.length === 0 || !params.input.rows) {
    return {
      result: (current.result ?? (params.input.rows as unknown as T)),
      calls: 0,
      attempted: false,
      violations: params.input.violations,
    };
  }
  const prompt = buildTargetedRepairPrompt(params.input);
  let repaired: T | null = null;
  try {
    repaired = await params.repair(prompt, params.input);
  } catch {
    repaired = null;
  }
  if (repaired === null) {
    return {
      result: (current.result ?? (params.input.rows as unknown as T)),
      calls: 1,
      attempted: true,
      violations: params.input.violations,
    };
  }
  const value = params.parseResult
    ? params.parseResult(repaired, (current.result ?? (params.input.rows as unknown as T)))
    : repaired;
  const remaining = await params.verify(value);
  const originalErrors = fatal.length;
  const remainingErrors = remaining.filter((item) => item.severity === 'error').length;
  // 수리 결과가 더 악화되면 원본을 유지한다.
  if (remainingErrors > originalErrors) {
    return {
      result: (current.result ?? (params.input.rows as unknown as T)),
      calls: 1,
      attempted: true,
      violations: params.input.violations,
    };
  }
  return { result: value, calls: 1, attempted: true, violations: remaining };
}
