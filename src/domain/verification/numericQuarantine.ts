import type { VerificationViolation } from './types';
import { citedSpanIdsOf, previousRowsFor, previousTable, type RowRecord } from './previousRows';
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
  /** 원문 용량의 배수로 계산되는 값. 평가자가 적은 값을 바꿀 때만 되돌린다. */
  calculated?: boolean;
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
    const details = violation.details;
    const calculated = violation.severity === 'warning'
      && details?.reason === 'dosage'
      && (details.dosageKind === 'calculated'
        || (!details.dosageKind && violation.message.includes('계산값')));
    if (violation.code !== 'V3' || !details || (violation.severity !== 'error' && !calculated)) continue;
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
      ...(calculated ? { calculated } : {}),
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
    const originals: RowRecord[] = targetRows.map((row) => ({ ...(row as RowRecord) }));
    const list: RowRecord[] = originals.map((row) => ({ ...row }));
    const sameSpans = (left: string[], right: string[]) =>
      left.length === right.length && left.every((id, index) => id === right[index]);
    const hasViolatingValue = (candidate: RowRecord, entry: NumericQuarantineEntry): boolean => {
      const value = candidate[entry.field];
      if (typeof value !== 'string' || !value.trim()) return false;
      const expectedSpans = Array.isArray(entry.details.citedSpanIds)
        ? entry.details.citedSpanIds.map(String).sort()
        : null;
      if (expectedSpans && expectedSpans.length > 0) {
        const actual = citedSpanIdsOf(candidate).sort();
        if (!sameSpans(actual, expectedSpans)) return false;
      }
      return fieldContainsNumericViolation(value, entry.details);
    };
    const targetIndexFor = (entry: NumericQuarantineEntry): number => {
      const matchesKey = (candidate: RowRecord) => !entry.rowKey || rowKeyOf(candidate, kind) === entry.rowKey;
      // 같은 이름의 중복 행이나 행 순서가 바뀐 경우에도 원래 행에서 위반 값이 있는 행을 고른다.
      if (entry.rowIndex !== undefined && entry.rowIndex >= 0 && entry.rowIndex < originals.length
        && matchesKey(originals[entry.rowIndex]) && hasViolatingValue(originals[entry.rowIndex], entry)) {
        return entry.rowIndex;
      }
      const candidates = originals
        .map((row, candidateIndex) => (matchesKey(row) && hasViolatingValue(row, entry) ? candidateIndex : -1))
        .filter((candidateIndex) => candidateIndex >= 0);
      if (candidates.length === 1) return candidates[0];
      if (entry.rowIndex !== undefined && entry.rowIndex >= 0 && entry.rowIndex < originals.length
        && matchesKey(originals[entry.rowIndex])) {
        return entry.rowIndex;
      }
      return candidates[0] ?? -1;
    };
    // 필드를 하나씩 비우면 같은 행의 다른 필드·같은 필드의 다른 값 위반이 서로를 가리므로
    // 모든 위반의 대상 행을 원래 행 식별자로 먼저 확정하고, 같은 필드 위반은 함께 검증한다.
    const resolved = entries
      .filter((entry) => entry.rowKind === kind)
      .map((entry) => ({ entry, index: targetIndexFor(entry) }))
      .filter((item) => item.index >= 0 && item.index < list.length
        && hasViolatingValue(originals[item.index], item.entry));
    const groups = new Map<string, { index: number; field: string; entries: NumericQuarantineEntry[] }>();
    for (const { entry, index } of resolved) {
      const key = `${index}|${entry.field}`;
      const group = groups.get(key) ?? { index, field: entry.field, entries: [] };
      group.entries.push(entry);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const { index, field, entries: fieldEntries } = group;
      const row = list[index];
      const original = originals[index];
      const currentValue = original[field];
      if (typeof currentValue !== 'string') continue;
      // 평가자가 적은 값은 원문에 없어도 지우지 않고 되돌린다. 어느 행의 값인지 갈리면 고르지 않는다.
      const values = new Set(previousRowsFor(originals, index, field, previousTable(previous, kind, original)).map((item) => String(item[field] ?? '').trim()));
      const previousValue = values.size === 1 ? [...values][0] : '';
      // 계산값은 빈칸이나 새 행에만 받는다.
      if (!previousValue && values.size < 2 && fieldEntries.every((entry) => entry.calculated)) continue;
      const originalKey = rowKeyOf(original, kind);
      row[field] = previousValue;
      for (const entry of fieldEntries) {
        quarantined.push({
          rowKind: kind,
          rowIndex: index,
          rowKey: originalKey,
          field,
          removedValue: currentValue,
          restoredFromPrevious: Boolean(previousValue),
          reason: entry.reason,
          message: entry.message,
        });
      }
    }
    next[collection] = list;
  }
  return { rows: next as T, quarantined };
}
