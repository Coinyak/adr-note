import { drugKeyForRow } from './numericEvidence';

export type RowRecord = Record<string, unknown>;

const textOf = (row: RowRecord, field: string) => (typeof row[field] === 'string' ? String(row[field]).trim() : '');
/** 함량·제형 표기를 뺀 약 이름이나 이상반응명. */
const keyOf = (row: RowRecord) => (typeof row.drug === 'string' ? drugKeyForRow(row.drug) : textOf(row, 'term'));

export function citedSpanIdsOf(row: RowRecord): string[] {
  const refs = [row.evidenceSpans, row.spanRefs].flatMap((list) => (Array.isArray(list) ? list as RowRecord[] : []));
  const ids = [...refs.map((ref) => ref?.spanId ?? ref?.span_id), ...(Array.isArray(row.spanIds) ? row.spanIds : []), row.spanId];
  return [...new Set(ids.filter(Boolean).map(String))];
}

/**
 * AI가 낸 행이 평가자가 적어 둔 어느 행인지 찾는다. 양쪽 행을 한 번씩만 짝지으므로 AI가 새로 더한 행은 짝이 없다.
 * 같은 문장을 인용한 행, 같은 칸이 많은 행, 같은 순서의 행 차례로 고르며, 비교하려는 칸(field)은 세지 않는다.
 * AI가 행을 줄여 어느 행인지 가를 수 없으면 후보를 모두 돌려준다.
 */
export function previousRowsFor(rows: readonly RowRecord[], index: number, field: string, previous: readonly RowRecord[]): RowRecord[] {
  const key = keyOf(rows[index]);
  const mine = rows.flatMap((row, at) => (key && keyOf(row) === key ? [at] : []));
  const theirs = previous.filter((row) => key && keyOf(row) === key);
  const scoreOf = (row: RowRecord, other: RowRecord) => {
    const spans = citedSpanIdsOf(row).sort().join();
    return (spans && spans === citedSpanIdsOf(other).sort().join() ? 100 : 0)
      + Object.keys(row).filter((name) => name !== field && textOf(row, name) && textOf(row, name) === textOf(other, name)).length;
  };
  const pairs = mine.flatMap((at, order) => theirs.map((other, otherOrder) => ({ at, other, score: scoreOf(rows[at], other), gap: Math.abs(order - otherOrder) })))
    .sort((a, b) => b.score - a.score || a.gap - b.gap);
  const taken = new Map<number, RowRecord>();
  for (const { at, other } of pairs) if (!taken.has(at) && ![...taken.values()].includes(other)) taken.set(at, other);
  const found = taken.get(index);
  if (!found) return [];
  const best = scoreOf(rows[index], found);
  return mine.length < theirs.length ? theirs.filter((other) => scoreOf(rows[index], other) === best) : [found];
}

type DrugTables = { adrRows?: readonly unknown[]; suspectRows?: readonly unknown[]; concomRows?: readonly unknown[] };

/** 이 행과 비교할 평가자의 표. AI가 약을 의심약·병용약 표 사이에서 옮겼으면 원래 있던 표를 본다. */
export function previousTable(tables: DrugTables | undefined, kind: 'adr' | 'suspect' | 'concom', row: RowRecord): RowRecord[] {
  if (kind === 'adr') return (tables?.adrRows ?? []) as RowRecord[];
  const [own, other] = kind === 'suspect' ? [tables?.suspectRows, tables?.concomRows] : [tables?.concomRows, tables?.suspectRows];
  return ((own as RowRecord[] | undefined)?.some((item) => keyOf(item) === keyOf(row)) ? own : other ?? []) as RowRecord[];
}
