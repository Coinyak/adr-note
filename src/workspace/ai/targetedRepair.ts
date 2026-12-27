import type { RowWithSpans, VerificationViolation } from '../../domain/verification/types';
import { rowHasSpanQuote, rowSpanSignature } from '../../domain/verification/spanGuard';
import { KAERS_VALUE_RULE } from '../../constants/kaers';
import type { EmrSpan } from '../../types/emrIndex';
import { formatSpanBlock } from '../../utils/promptStages';

export const MAX_REPAIR_CALLS = 1;
export const MAX_REPAIR_VIOLATIONS = 12;

export interface TargetedRepairInput {
  stage: 'A' | 'C';
  /** 수리 프롬프트에 지시할 대상 위반 목록. */
  violations: readonly VerificationViolation[];
  /** 재검증 신규 오류 비교 기준이 될 전체 기존 위반 목록(생략 시 violations 사용). */
  baselineViolations?: readonly VerificationViolation[];
  rows: { adrRows?: unknown[]; suspectRows?: unknown[]; concomRows?: unknown[] };
  spans?: readonly EmrSpan[];
  opinion?: string;
  detail?: string;
  reasoning?: unknown;
  /** V5 자기모순 수리일 때만 전달하는 원래 causality 응답(응답 스키마 유지). */
  causality?: { who?: string; pairs?: readonly unknown[] };
  /** 수리 중에도 유지해야 할 활성 사용자 작성 규칙. */
  ruleBlock?: string;
  /** 수리 중에도 유지해야 할 선조회 공식 문헌 근거. */
  evidenceContext?: string;
  /** 수리 중에도 유지해야 할 실질적 사용자 참고자료. */
  userRefsBlock?: string;
}

/** 치명적 V1~V3 위반 항목만 지적해 1회 국소 수리 프롬프트를 만든다. */
export function buildTargetedRepairPrompt(input: TargetedRepairInput): string {
  const violations = input.violations
    .filter((item) => item.severity === 'error')
    .slice(0, MAX_REPAIR_VIOLATIONS)
    .map((item, idx) =>
      `${idx + 1}. [${item.code}] ${item.message}${item.rowKey ? ` (대상: ${item.rowKey})` : ''}${item.spanId ? ` [${item.spanId}]` : ''}`,
    );
  return [
    '당신은 ADR 추출 결과의 국소 수리기다. 지적된 위반 항목만 고치고 나머지 필드는 그대로 유지한다.',
    `[위반 항목 — ${input.stage} 단계]`,
    ...violations,
    ...(input.spans?.length
      ? ['[원문 스팬 — 인용은 반드시 이 스팬에서만]', formatSpanBlock(input.spans)]
      : []),
    ...(input.ruleBlock?.trim()
      ? ['[유지할 사용자 작성 규칙 — 수정 대상 외 문체·규칙을 보존]', input.ruleBlock.trim()]
      : []),
    ...(input.evidenceContext?.trim() ? [input.evidenceContext.trim()] : []),
    ...(input.userRefsBlock?.trim() ? [input.userRefsBlock.trim()] : []),
    `[수리 대상 JSON]\n${JSON.stringify({
      adrRows: input.rows.adrRows,
      suspectRows: input.rows.suspectRows,
      concomRows: input.rows.concomRows,
      clinicalReasoning: input.reasoning,
      opinion: input.opinion,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.causality ? { causality: input.causality } : {}),
    })}`,
    '[수리 원칙]',
    '- 부정된 증상, 과거력·가족력, 예정이거나 실제로 쓰지 않은 약을 활성 사실로 올리지 않는다.',
    '- 원문 스팬에 존재하는 spanId와 quote만 사용하고, 수치·날짜·함량·제형을 원문과 일치시킨다.',
    KAERS_VALUE_RULE,
    '- 위반이 없는 행은 그대로 두고, 활성 사용자 규칙·유효한 문헌 근거·문체를 훼손하지 않는다.',
    ...(violations.some((line) => line.includes('[V5]'))
      ? ['- V5 자기모순 수리에서는 등급을 일방적으로 낮추지 말고, 원문 기록을 다시 확인해 문항 점수와 WHO 등급이 서로 일치하도록 바로잡는다.']
      : []),
    ...(input.stage === 'A'
      ? ['- 수정할 행은 입력의 _rowId를 그대로 유지해 바꿀 필드만 반환한다. 생략한 표·행·필드는 삭제되지 않고 유지되며, V1 오류 행을 삭제할 때만 해당 행에 "delete": true를 명시한다.']
      : ['- 동일한 JSON 구조와 필드를 유지해 반환한다.']),
  ].join('\n\n');
}

export interface TargetedRepairResult<T> {
  result: T;
  calls: number;
  attempted: boolean;
  violations: readonly VerificationViolation[];
  /** 수리 거절 사유(새 오류 도입 등). 없으면 undefined. */
  rejectedReason?: 'new_error_introduced' | 'error_count_increased' | 'repair_unavailable' | 'unstable_row_identity';
}

/** 같은 위반인지 단계·대상·필드·값 기준으로 비교하기 위한 정규 키. */
export function violationIdentity(violation: VerificationViolation): string {
  const details = violation.details ?? {};
  if (violation.code === 'V5' && details.kind === 'ai_self_contradiction') {
    return `V5|ai_self_contradiction|${String(details.subtype ?? '')}`;
  }
  if (violation.code === 'V5' && details.kind === 'official_v5') {
    return `V5|official_v5|${String(details.source ?? '')}|${String(details.ruleKey ?? '')}`;
  }
  if (details.reason !== undefined || details.field !== undefined || details.analyte !== undefined) {
    // 행 순서가 바뀌어도 같은 오류인지 비교할 수 있게 rowIndex 대신 대상 이름과 인용 스팬을 쓴다.
    const citedSpanIds = Array.isArray(details.citedSpanIds)
      ? details.citedSpanIds.map(String).sort().join(',')
      : '';
    return [
      violation.code,
      String(details.kind ?? ''),
      String(details.rowKey ?? violation.rowKey ?? ''),
      citedSpanIds,
      String(details.field ?? ''),
      String(details.analyte ?? ''),
      String(details.value ?? details.date ?? ''),
      String(details.reason ?? ''),
    ].join('|');
  }
  return [violation.code, violation.severity, violation.rowKey ?? '', violation.spanId ?? '', violation.message].join('|');
}

const ROW_KINDS = new Set(['adr', 'suspect', 'concom']);

function isRowViolation(violation: VerificationViolation): boolean {
  return ROW_KINDS.has(String(violation.details?.kind ?? ''));
}

function citedSpanIdsOfViolation(violation: VerificationViolation): string[] {
  const ids = violation.details?.citedSpanIds;
  return Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
}

function rowCitedSpanIds(row: unknown): string[] {
  const record = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
  const ids = new Set<string>();
  for (const field of ['evidenceSpans', 'spanRefs'] as const) {
    const refs = record[field];
    if (!Array.isArray(refs)) continue;
    for (const ref of refs) {
      const id = String((ref as Record<string, unknown>)?.spanId ?? (ref as Record<string, unknown>)?.span_id ?? '');
      if (id) ids.add(id);
    }
  }
  if (Array.isArray(record.spanIds)) record.spanIds.forEach((id) => ids.add(String(id)));
  if (typeof record.spanId === 'string' && record.spanId) ids.add(record.spanId);
  return Array.from(ids).sort();
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  const a = Array.from(new Set(left)).sort();
  const b = Array.from(new Set(right)).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function rowsByIdentity(rows: TargetedRepairInput['rows']): Map<string, unknown[]> {
  const map = new Map<string, unknown[]>();
  const add = (kind: string, row: unknown, key: unknown) => {
    const id = `${kind}|${String(key ?? '').trim()}`;
    const list = map.get(id) ?? [];
    list.push(row);
    map.set(id, list);
  };
  for (const row of rows.adrRows ?? []) add('adr', row, (row as Record<string, unknown>)?.term);
  for (const row of rows.suspectRows ?? []) add('suspect', row, (row as Record<string, unknown>)?.drug);
  for (const row of rows.concomRows ?? []) add('concom', row, (row as Record<string, unknown>)?.drug);
  return map;
}

function resultRowsOf(value: unknown, fallback: TargetedRepairInput['rows']): TargetedRepairInput['rows'] {
  if (!value || typeof value !== 'object') return fallback;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.adrRows) || Array.isArray(record.suspectRows) || Array.isArray(record.concomRows)) {
    return {
      adrRows: Array.isArray(record.adrRows) ? record.adrRows : [],
      suspectRows: Array.isArray(record.suspectRows) ? record.suspectRows : [],
      concomRows: Array.isArray(record.concomRows) ? record.concomRows : [],
    };
  }
  return fallback;
}

/** 같은 이름의 행이 여럿인데 인용 스팬으로 구분되지 않으면 자동 수리 결과를 확정하지 않는다. */
function hasUnstableRowIdentity(
  violations: readonly VerificationViolation[],
  rows: TargetedRepairInput['rows'],
): boolean {
  const byIdentity = rowsByIdentity(rows);
  return violations.some((violation) => {
    if (!isRowViolation(violation)) return false;
    const kind = String(violation.details?.kind ?? '');
    const key = String(violation.details?.rowKey ?? violation.rowKey ?? '').trim();
    const sameKeyRows = byIdentity.get(`${kind}|${key}`) ?? [];
    if (sameKeyRows.length <= 1) return false;
    const tableKey = kind === 'adr' ? 'adrRows' : kind === 'suspect' ? 'suspectRows' : kind === 'concom' ? 'concomRows' : null;
    const rowIndex = typeof violation.details?.rowIndex === 'number' ? violation.details.rowIndex : -1;
    if (violation.code === 'V1' && tableKey && rowIndex >= 0) {
      const table = rows[tableKey];
      const candidate = Array.isArray(table) ? (table[rowIndex] as Record<string, unknown> | undefined) : undefined;
      const candidateKey = String(candidate?.[kind === 'adr' ? 'term' : 'drug'] ?? '').trim();
      if (candidate && (!key || candidateKey === key)) return false;
    }
    const cited = citedSpanIdsOfViolation(violation);
    if (cited.length === 0) return true;
    let matches = sameKeyRows.filter((row) => sameStringSet(rowCitedSpanIds(row), cited));
    if (matches.length !== 1 && violation.code === 'V1') {
      const signature = typeof violation.details?.rowSignature === 'string' ? violation.details.rowSignature : '';
      const quote = typeof violation.details?.quote === 'string' ? violation.details.quote.trim() : '';
      if (signature) matches = sameKeyRows.filter((row) => rowSpanSignature(row as RowWithSpans) === signature);
      else if (violation.spanId && quote) {
        matches = sameKeyRows.filter((row) => rowHasSpanQuote(row as RowWithSpans, violation.spanId!, quote));
      }
    }
    return matches.length !== 1;
  });
}

/**
 * 치명 위반이 있을 때만 최대 1회 수리 호출을 수행한다.
 * 재검증 함수가 수리 결과를 다시 검증해 호출부가 최종 결과를 확정한다.
 */
export async function runTargetedRepair<T>(params: {
  input: TargetedRepairInput;
  /** 수리 호출이 없거나 실패했을 때 유지할 원본 결과. */
  initial?: T;
  repair: (prompt: string, input: TargetedRepairInput) => Promise<T | null>;
  verify: (result: T) => Promise<readonly VerificationViolation[]> | readonly VerificationViolation[];
  parseResult?: (value: T, fallback: T) => T;
}): Promise<TargetedRepairResult<T>> {
  const current = params.input as TargetedRepairInput & { result?: T };
  const fallback = current.result ?? params.initial ?? (params.input.rows as unknown as T);
  const fatal = params.input.violations.filter((item) => item.severity === 'error');
  if (fatal.length === 0 || !params.input.rows) {
    return {
      result: fallback,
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
      result: fallback,
      calls: 1,
      attempted: true,
      violations: params.input.violations,
      rejectedReason: 'repair_unavailable',
    };
  }
  const value = params.parseResult
    ? params.parseResult(repaired, fallback)
    : repaired;
  const remaining = await params.verify(value);
  const baselineFatal = (params.input.baselineViolations ?? params.input.violations)
    .filter((item) => item.severity === 'error');
  const originalErrors = baselineFatal.length;
  const remainingErrorItems = remaining.filter((item) => item.severity === 'error');
  // 위반 총수만 보지 않고 단계·대상·필드·값이 같은 위반인지 대조한다.
  // 수리로 기존 오류가 줄어도 새로운 사실 오류가 생기면 채택하지 않는다.
  const originalErrorKeys = new Set(baselineFatal.map(violationIdentity));
  const introducedNewErrors = remainingErrorItems.filter((item) => !originalErrorKeys.has(violationIdentity(item)));
  if (introducedNewErrors.length > 0) {
    return {
      result: fallback,
      calls: 1,
      attempted: true,
      violations: params.input.violations,
      rejectedReason: 'new_error_introduced',
    };
  }
  if (remainingErrorItems.length > originalErrors) {
    return {
      result: fallback,
      calls: 1,
      attempted: true,
      violations: params.input.violations,
      rejectedReason: 'error_count_increased',
    };
  }
  if (hasUnstableRowIdentity(fatal, params.input.rows)
    || hasUnstableRowIdentity(remainingErrorItems, resultRowsOf(value, params.input.rows))) {
    return {
      result: fallback,
      calls: 1,
      attempted: true,
      violations: params.input.violations,
      rejectedReason: 'unstable_row_identity',
    };
  }
  return { result: value, calls: 1, attempted: true, violations: remaining };
}
