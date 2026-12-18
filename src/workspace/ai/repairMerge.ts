import type { VerificationViolation } from '../../domain/verification/types';
import type { StepAExtraction } from './longEmrPipelineSupport';

type RowKind = 'adr' | 'suspect' | 'concom';
type EvidenceRef = { spanId?: string; span_id?: string; quote?: string };
type EvidenceRow = { evidenceSpans?: EvidenceRef[]; spanRefs?: EvidenceRef[]; spanIds?: string[]; spanId?: string; drug?: string; term?: string };

function normalizeQuote(value: unknown): string {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function kindOfViolation(violation: VerificationViolation): { kind: RowKind | ''; key: string } {
  let kind = String(violation.details?.rowKind ?? '');
  let key = String(violation.rowKey ?? '').trim();
  if (key.startsWith('이상반응 ')) {
    kind = kind || 'adr';
    key = key.slice('이상반응 '.length).trim();
  } else if (key.startsWith('의심약 ')) {
    kind = kind || 'suspect';
    key = key.slice('의심약 '.length).trim();
  } else if (key.startsWith('병용약 ')) {
    kind = kind || 'concom';
    key = key.slice('병용약 '.length).trim();
  }
  return { kind: kind === 'adr' || kind === 'suspect' || kind === 'concom' ? kind : '', key };
}

function refsOf(row: EvidenceRow): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  if (Array.isArray(row.evidenceSpans)) refs.push(...row.evidenceSpans);
  if (Array.isArray(row.spanRefs)) refs.push(...row.spanRefs);
  if (Array.isArray(row.spanIds)) refs.push(...row.spanIds.map((spanId) => ({ spanId })));
  if (typeof row.spanId === 'string') refs.push({ spanId: row.spanId });
  return refs;
}

function rowMatchesViolation(row: EvidenceRow, violation: VerificationViolation): boolean {
  const spanId = String(violation.spanId ?? '');
  const quote = normalizeQuote(violation.details?.quote);
  if (!spanId && !quote) return false;
  return refsOf(row).some((ref) => {
    if (spanId && String(ref.spanId ?? ref.span_id ?? '') === spanId) return true;
    if (quote && normalizeQuote(ref.quote) === quote) return true;
    return false;
  });
}

function countRowsWithKey(rows: readonly EvidenceRow[], key: string, keyOf: (row: EvidenceRow) => string): number {
  return rows.filter((row) => keyOf(row).trim() === key).length;
}

function rowIsTargeted<T extends object>(
  kind: RowKind,
  row: EvidenceRow,
  keyOf: (row: T) => string,
  initialRows: readonly EvidenceRow[],
  violations: readonly VerificationViolation[],
): boolean {
  const key = keyOf(row as unknown as T).trim();
  if (!key) return false;
  const matching = violations.filter((violation) => {
    if (violation.severity !== 'error') return false;
    const parsed = kindOfViolation(violation);
    return parsed.key === key && (!parsed.kind || parsed.kind === kind);
  });
  if (matching.length === 0) return false;
  const identified = matching.filter((violation) => violation.spanId || normalizeQuote(violation.details?.quote));
  if (identified.length > 0) return identified.some((violation) => rowMatchesViolation(row, violation));
  // 행 식별 정보가 없는 키 단위 위반은 같은 키의 행이 하나일 때만 대상을 특정한다.
  const keyOfEvidence = (row: EvidenceRow) => keyOf(row as unknown as T);
  return countRowsWithKey(initialRows, key, keyOfEvidence) === 1;
}

function mergeRows<T extends object>(
  kind: RowKind,
  initial: readonly T[],
  repaired: readonly T[],
  keyOf: (row: T) => string,
  violations: readonly VerificationViolation[],
): T[] {
  const used = new Set<number>();
  const out: T[] = [];
  const initialAsEvidence = initial as unknown as readonly EvidenceRow[];
  for (const row of initial) {
    const evidenceRow = row as unknown as EvidenceRow;
    const targeted = rowIsTargeted<T>(kind, evidenceRow, keyOf, initialAsEvidence, violations);
    if (!targeted) {
      out.push(row);
      continue;
    }
    const key = keyOf(row).trim();
    const identified = violations.some((violation) => rowMatchesViolation(evidenceRow, violation));
    let index = -1;
    if (identified) {
      index = repaired.findIndex((candidate, idx) => !used.has(idx) && keyOf(candidate).trim() === key
        && violations.some((violation) => rowMatchesViolation(candidate as unknown as EvidenceRow, violation)));
    }
    if (index < 0) index = repaired.findIndex((candidate, idx) => !used.has(idx) && keyOf(candidate).trim() === key);
    if (index >= 0) {
      used.add(index);
      // 수리 응답에 없는 필드는 원본 값을 유지한다(수리 범위 밖 정보 보존).
      out.push({ ...row, ...repaired[index] });
    }
  }
  const newRowTargeted = (row: EvidenceRow): boolean => {
    const key = keyOf(row as unknown as T).trim();
    if (!key) return false;
    return violations.some((violation) => {
      if (violation.severity !== 'error') return false;
      if (!violation.spanId && !normalizeQuote(violation.details?.quote)) return false;
      const parsed = kindOfViolation(violation);
      if (parsed.key !== key || (parsed.kind && parsed.kind !== kind)) return false;
      return rowMatchesViolation(row, violation);
    });
  };
  for (let index = 0; index < repaired.length; index += 1) {
    if (used.has(index)) continue;
    const row = repaired[index] as unknown as EvidenceRow;
    if (newRowTargeted(row)) out.push(repaired[index]);
  }
  return out;
}

function hasAnyValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value as object).length > 0;
  return value !== undefined && value !== null && value !== '';
}

/**
 * Step A 국소 수리 응답을 원본과 병합한다.
 * 위반 대상 행만 수리 결과를 반영하고, 비대상 행·필드와 수리 응답에서 빠진 비대상 행은 원본을 보존한다.
 */
export function mergeStepARepair(
  initial: StepAExtraction,
  repaired: StepAExtraction,
  rawParsed: Record<string, unknown>,
  violations: readonly VerificationViolation[],
): StepAExtraction {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(rawParsed, key);
  const next: StepAExtraction = { ...initial };
  if (has('adrRows')) {
    next.adrRows = mergeRows('adr', initial.adrRows, repaired.adrRows, (row) => String(row.term ?? ''), violations);
  }
  if (has('suspectRows')) {
    next.suspectRows = mergeRows('suspect', initial.suspectRows, repaired.suspectRows, (row) => String(row.drug ?? ''), violations);
  }
  if (has('concomRows')) {
    next.concomRows = mergeRows('concom', initial.concomRows, repaired.concomRows, (row) => String(row.drug ?? ''), violations);
  }
  // 위반 대상이 아닌 보조 필드는 원본이 있으면 수리 응답으로 덮어쓰지 않는다.
  if (!hasAnyValue(initial.patient) && repaired.patient) next.patient = repaired.patient;
  if (!hasAnyValue(initial.pairEvals) && Array.isArray(rawParsed.pairEvals)) next.pairEvals = repaired.pairEvals;
  if (!hasAnyValue(initial.clinicalReasoning) && repaired.clinicalReasoning) next.clinicalReasoning = repaired.clinicalReasoning;
  if (!hasAnyValue(initial.questions) && Array.isArray(rawParsed.questions)) next.questions = repaired.questions;
  return next;
}
