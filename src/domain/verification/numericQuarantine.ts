import type { VerificationViolation } from './types';

export type NumericRowKind = 'adr' | 'suspect' | 'concom';

export interface NumericQuarantineEntry {
  rowKind: NumericRowKind;
  rowIndex?: number;
  rowKey?: string;
  field: string;
  value: string;
  reason: string;
  message: string;
}

export interface NumericQuarantineRecord {
  rowKind: NumericRowKind;
  rowIndex: number;
  rowKey: string;
  field: string;
  removedValue: string;
  restoredFromPrevious: boolean;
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
    const key = `${kind}|${rowIndex ?? ''}|${rowKey ?? ''}|${field}|${value}|${violation.message}`;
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
    const list: RowRecord[] = targetRows.map((row) => ({ ...(row as RowRecord) }));
    const prevList = previous?.[collection];
    for (const entry of entries) {
      if (entry.rowKind !== kind) continue;
      let index = entry.rowIndex;
      if (index === undefined || index < 0 || index >= list.length
        || (entry.rowKey && rowKeyOf(list[index], kind) !== entry.rowKey)) {
        index = entry.rowKey
          ? list.findIndex((row) => rowKeyOf(row, kind) === entry.rowKey)
          : -1;
      }
      if (index < 0 || index >= list.length) continue;
      const row = list[index];
      const currentValue = row[entry.field];
      if (typeof currentValue !== 'string' || !currentValue.trim()) continue;
      // 위반된 값이 실제로 이 필드에 있을 때만 건드린다. µ/μ 와 대소문자 표기 차이는 같은 값으로 본다.
      const normalize = (value: string) => value.replace(/\s+/g, '').replace(/[µμ]/g, 'u').toLowerCase();
      const badValue = entry.value.trim();
      if (badValue && !normalize(currentValue).includes(normalize(badValue))) continue;
      const previousRow = Array.isArray(prevList)
        ? (prevList.find((item) => {
            const record = item as RowRecord;
            return rowKeyOf(record, kind) === rowKeyOf(row, kind);
          }) as RowRecord | undefined)
        : undefined;
      const previousValue = typeof previousRow?.[entry.field] === 'string'
        ? String(previousRow[entry.field]).trim()
        : '';
      const canRestore = Boolean(previousValue)
        && !normalize(previousValue).includes(normalize(badValue));
      row[entry.field] = canRestore ? previousValue : '';
      quarantined.push({
        rowKind: kind,
        rowIndex: index,
        rowKey: rowKeyOf(row, kind),
        field: entry.field,
        removedValue: currentValue,
        restoredFromPrevious: canRestore,
      });
    }
    next[collection] = list;
  }
  return { rows: next as T, quarantined };
}
