import type { VerificationViolation } from './types';
import { fieldContainsNumericViolation } from './numericGuard';

export type NumericRowKind = 'adr' | 'suspect' | 'concom';

export interface NumericQuarantineEntry {
  rowKind: NumericRowKind;
  rowIndex?: number;
  rowKey?: string;
  field: string;
  value: string;
  reason: string;
  message: string;
  details: Record<string, unknown>;
}

export interface NumericQuarantineRecord {
  rowKind: NumericRowKind;
  rowIndex: number;
  rowKey: string;
  field: string;
  removedValue: string;
  restoredFromPrevious: boolean;
  reason?: string;
  message?: string;
}

export interface NumericHoldRow {
  rowKind: NumericRowKind;
  rowKey: string;
  field: string;
  reason: string;
  message: string;
}

/** V3 보류로 필드·텍스트가 비워졌을 때 사용자가 개별 확인·거절할 수 있도록 남기는 구조화 정보. */
export interface NumericHoldInfo {
  rows: NumericHoldRow[];
  opinion?: string;
  detail?: string;
  sanitized: {
    adrRows?: unknown[];
    suspectRows?: unknown[];
    concomRows?: unknown[];
  };
}

type RowRecord = Record<string, unknown>;
interface RowBuckets {
  adrRows?: readonly unknown[];
  suspectRows?: readonly unknown[];
  concomRows?: readonly unknown[];
}

export const NUMERIC_ROW_COLLECTION_BY_KIND: Record<NumericRowKind, 'adrRows' | 'suspectRows' | 'concomRows'> = {
  adr: 'adrRows',
  suspect: 'suspectRows',
  concom: 'concomRows',
};

const KEY_FIELD_BY_KIND: Record<NumericRowKind, 'term' | 'drug'> = {
  adr: 'term',
  suspect: 'drug',
  concom: 'drug',
};

/** V3 위반 중 구조화 행의 필드 단위 격리 대상만 추출한다. */
export function extractNumericQuarantines(violations: readonly VerificationViolation[]): NumericQuarantineEntry[] {
  const out: NumericQuarantineEntry[] = [];
  const seen = new Set<string>();
  for (const violation of violations) {
    if (violation.code !== 'V3' || violation.severity !== 'error') continue;
    const details = violation.details;
    if (!details) continue;
    const kind = details.kind;
    if (kind !== 'adr' && kind !== 'suspect' && kind !== 'concom') continue;
    const field = typeof details.field === 'string' ? details.field : '';
    if (!field) continue;
    const rowIndex = typeof details.rowIndex === 'number' ? details.rowIndex : undefined;
    const rowKey = typeof details.rowKey === 'string' ? details.rowKey : undefined;
    const value = String(details.value ?? details.date ?? '');
    // 같은 대상·필드·정규화 값·사유의 위반은 메시지 문구와 무관하게 한 번만 보류한다.
    const key = `${kind}|${rowIndex ?? ''}|${rowKey ?? ''}|${field}|${value}|${String(details.reason ?? 'numeric')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      rowKind: kind,
      ...(rowIndex !== undefined ? { rowIndex } : {}),
      ...(rowKey ? { rowKey } : {}),
      field,
      value,
      reason: String(details.reason ?? 'numeric'),
      message: violation.message,
      details: { ...details },
    });
  }
  return out;
}

/** 검토의견·상세내용처럼 행 밖 필드에 V3 위반이 남았는지 판별한다. */
export function quarantinedTextKinds(violations: readonly VerificationViolation[]): Set<'opinion' | 'detail' | 'output'> {
  const out = new Set<'opinion' | 'detail' | 'output'>();
  for (const violation of violations) {
    if (violation.code !== 'V3' || violation.severity !== 'error') continue;
    const kind = violation.details?.kind;
    if (kind === 'opinion' || kind === 'detail' || kind === 'output') out.add(kind);
  }
  return out;
}

function rowKeyOf(row: RowRecord, kind: NumericRowKind): string {
  return String(row[KEY_FIELD_BY_KIND[kind]] ?? '').trim();
}

function rowCitedSpanIds(row: RowRecord): string[] {
  const ids: string[] = [];
  const refs = Array.isArray(row.evidenceSpans) ? row.evidenceSpans
    : Array.isArray(row.spanRefs) ? row.spanRefs
      : [];
  for (const ref of refs) {
    const id = String((ref as RowRecord)?.spanId ?? (ref as RowRecord)?.span_id ?? '');
    if (id) ids.push(id);
  }
  if (Array.isArray(row.spanIds)) ids.push(...row.spanIds.map(String));
  if (typeof row.spanId === 'string') ids.push(row.spanId);
  return Array.from(new Set(ids)).sort();
}

/**
 * V3 위반이 있는 필드만 비우거나 기존 문서의 확정값으로 되돌린다.
 * 같은 행의 정상 필드와 다른 행은 그대로 보존한다.
 */
export function quarantineStructuredRows<T extends RowBuckets>(
  rows: T,
  violations: readonly VerificationViolation[],
  previous?: Partial<RowBuckets>,
): { rows: T; quarantined: NumericQuarantineRecord[] } {
  const entries = extractNumericQuarantines(violations);
  if (entries.length === 0) return { rows, quarantined: [] };
  const next: Record<string, unknown> = { ...(rows as Record<string, unknown>) };
  const quarantined: NumericQuarantineRecord[] = [];
  const collections: Array<{ kind: NumericRowKind; collection: 'adrRows' | 'suspectRows' | 'concomRows' }> = [
    { kind: 'adr', collection: 'adrRows' },
    { kind: 'suspect', collection: 'suspectRows' },
    { kind: 'concom', collection: 'concomRows' },
  ];
  for (const { kind, collection } of collections) {
    const targetRows = rows[collection];
    if (!Array.isArray(targetRows)) continue;
    const list: RowRecord[] = targetRows.map((row) => ({ ...(row as RowRecord) }));
    const prevList = previous?.[collection];
    for (const entry of entries) {
      if (entry.rowKind !== kind) continue;
      const matchesKey = (candidate: RowRecord) => !entry.rowKey || rowKeyOf(candidate, kind) === entry.rowKey;
      const expectedSpans = Array.isArray(entry.details.citedSpanIds)
        ? entry.details.citedSpanIds.map(String).sort()
        : null;
      const hasViolatingValue = (candidate: RowRecord) => {
        const value = candidate[entry.field];
        if (typeof value !== 'string' || !value.trim()) return false;
        if (expectedSpans && expectedSpans.length > 0) {
          const actual = rowCitedSpanIds(candidate);
          if (actual.length !== expectedSpans.length || actual.some((id, index) => id !== expectedSpans[index])) {
            return false;
          }
        }
        return fieldContainsNumericViolation(value, entry.details);
      };
      // 같은 이름의 중복 행이나 행 순서가 바뀐 경우에도 위반 값이 실제로 있는 행을 고른다.
      let index = -1;
      if (entry.rowIndex !== undefined && entry.rowIndex >= 0 && entry.rowIndex < list.length
        && matchesKey(list[entry.rowIndex]) && hasViolatingValue(list[entry.rowIndex])) {
        index = entry.rowIndex;
      } else {
        const candidates = list
          .map((row, candidateIndex) => (matchesKey(row) && hasViolatingValue(row) ? candidateIndex : -1))
          .filter((candidateIndex) => candidateIndex >= 0);
        if (candidates.length === 1) {
          index = candidates[0];
        } else if (entry.rowIndex !== undefined && entry.rowIndex >= 0 && entry.rowIndex < list.length
          && matchesKey(list[entry.rowIndex])) {
          index = entry.rowIndex;
        } else if (candidates.length > 0) {
          index = candidates[0];
        }
      }
      if (index < 0 || index >= list.length) continue;
      const row = list[index];
      const currentValue = row[entry.field];
      if (typeof currentValue !== 'string' || !hasViolatingValue(row)) continue;
      const previousCandidates = Array.isArray(prevList)
        ? (prevList.filter((item) => {
            const record = item as RowRecord;
            return rowKeyOf(record, kind) === rowKeyOf(row, kind);
          }) as RowRecord[])
        : [];
      const previousRow = previousCandidates.find((record) => !hasViolatingValue(record)) ?? previousCandidates[0];
      const previousValue = typeof previousRow?.[entry.field] === 'string'
        ? String(previousRow[entry.field]).trim()
        : '';
      const canRestore = Boolean(previousValue)
        && !fieldContainsNumericViolation(previousValue, entry.details);
      row[entry.field] = canRestore ? previousValue : '';
      quarantined.push({
        rowKind: kind,
        rowIndex: index,
        rowKey: rowKeyOf(row, kind),
        field: entry.field,
        removedValue: currentValue,
        restoredFromPrevious: canRestore,
        reason: entry.reason,
        message: entry.message,
      });
    }
    next[collection] = list;
  }
  return { rows: next as T, quarantined };
}
