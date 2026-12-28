import { isUnknownText } from '../../utils/casePlaceholder';
import { cellLabel, type ClearedCell } from '../../utils/clearedCells';
import { isKeptValue, KAERS_TABLE_FIELDS, saeKind, type KaersField } from '../../utils/kaersValues';
import { normalizeModelText } from '../../utils/modelText';
import { drugKeyForRow, hasConflictingDosageForm } from './numericEvidence';

export type RowRecord = Record<string, unknown>;

const textOf = (row: RowRecord, field: string) => (typeof row[field] === 'string' ? String(row[field]).trim() : '');
/** 함량·제형 표기를 뺀 약 이름이나 이상반응명. */
const keyOf = (row: RowRecord) => (typeof row.drug === 'string' ? drugKeyForRow(row.drug) : normalizeModelText(textOf(row, 'term')));
const sameRowKey = (left: RowRecord, right: RowRecord) => {
  const key = keyOf(left);
  if (!key || key !== keyOf(right)) return false;
  if (typeof left.drug === 'string' && typeof right.drug === 'string' && hasConflictingDosageForm(left.drug, right.drug)) return false;
  return true;
};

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
  const current = rows[index];
  const mine = rows.flatMap((row, at) => (sameRowKey(row, current) ? [at] : []));
  const theirs = previous.filter((row) => sameRowKey(row, current));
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

export type DrugTables = { adrRows?: readonly unknown[]; suspectRows?: readonly unknown[]; concomRows?: readonly unknown[]; clearedCells?: readonly ClearedCell[] };

/** 이 행과 비교할 평가자의 표. AI가 약을 의심약·병용약 표 사이에서 옮겼으면 원래 있던 표를 본다. */
export function previousTable(tables: DrugTables | undefined, kind: 'adr' | 'suspect' | 'concom', row: RowRecord): RowRecord[] {
  if (kind === 'adr') return (tables?.adrRows ?? []) as RowRecord[];
  const [own, other] = kind === 'suspect' ? [tables?.suspectRows, tables?.concomRows] : [tables?.concomRows, tables?.suspectRows];
  return ((own as RowRecord[] | undefined)?.some((item) => sameRowKey(item, row)) ? own : other ?? []) as RowRecord[];
}

const TABLES = [['adrRows', 'adr'], ['suspectRows', 'suspect'], ['concomRows', 'concom']] as const;

/** 다른 칸에 딸린 값. 용량 메모는 용량 칸에 함께 보이고, MedDRA 코드는 투여 목적의 코드다. */
const OWNER_FIELD: Record<string, string> = { doseNote: 'dose', meddraCode: 'indication' };

/** 사용자가 비우라고 한 칸인지 AI가 답변에 적은 목록으로 확인한다. */
function isCleared(tables: DrugTables, name: ClearedCell['table'], row: RowRecord, field: string): boolean {
  return (tables.clearedCells ?? []).some((cell) => cell.table === name && (cell.field === field || cell.field === OWNER_FIELD[field])
    && sameRowKey(name === 'adrRows' ? { term: cell.row } : { drug: cell.row }, row));
}

/** 사용자의 요청으로 실제로 비운 칸의 이름. 카드와 리뷰 안내에 보여 준다. */
export function clearedCellLabels(tables: DrugTables): string[] {
  return TABLES.flatMap(([name]) => ((tables[name] ?? []) as RowRecord[]).flatMap((row) => Object.keys(row)
    .filter((field) => !OWNER_FIELD[field] && isUnknownText(textOf(row, field)) && isCleared(tables, name, row, field))
    .map((field) => cellLabel({ table: name, row: textOf(row, 'drug') || textOf(row, 'term'), field }))));
}

/** AI의 선택지 밖 문구 대신 이전 값을 남길지 정한다. 새로 나온 중대 판단은 중대가 아닌 이전 값에 가려지지 않는다. */
function keepsOverUnread(field: KaersField, current: string, previous: string): boolean {
  const official = !isKeptValue(field, previous);
  if (field !== 'sae') return official && !isUnknownText(previous);
  const serious = saeKind(current) === 'serious';
  return saeKind(previous) === 'serious' ? official || !serious : official && !serious;
}

/**
 * AI가 비우거나 모른다고 한 칸에는 평가자가 적어 둔 값을 남긴다. 표는 AI의 행으로 통째로 바뀌므로 그대로 두면 값이 사라진다.
 * AI가 다른 값을 낸 칸(선택지 밖의 문구는 keepsOverUnread), 사용자가 비우라고 한 칸, 새로 더한 행, 뺀 행은 건드리지 않고, 어느 행의 값인지 갈리면 고르지 않는다.
 */
export function keepTableValues<T extends DrugTables>(tables: T, previous: DrugTables | undefined): T {
  const next: DrugTables = {};
  for (const [name, kind] of TABLES) {
    const rows = tables[name] as RowRecord[] | undefined;
    if (!Array.isArray(rows)) continue;
    next[name] = rows.map((row, index) => {
      const table = previousTable(previous, kind, row);
      const mates = previousRowsFor(rows, index, '', table);
      // 다른 표에서 옮겨 온 약은 이 표에 있는 칸만 채운다.
      const fields = Object.keys(table === previous?.[name] ? { ...mates[0], ...row } : row);
      // MedDRA 코드는 투여 목적에 딸린 값이라 AI가 목적을 바꾸면 남기지 않는다.
      const indication = textOf(row, 'indication');
      const newIndication = !isUnknownText(indication) && mates.some((mate) => textOf(mate, 'indication') !== indication);
      const kept: RowRecord = { ...row };
      for (const field of fields) {
        // 선택지로 읽히지 않는 AI의 문구는 평가자가 고른 선택지를 덮지 않는다.
        const option = KAERS_TABLE_FIELDS[name].find((item) => item === field);
        const unread = Boolean(option) && isKeptValue(option!, textOf(row, field));
        if (!unread && (!isUnknownText(textOf(row, field)) || isCleared(tables, name, row, field))) continue;
        if (field === 'meddraCode' && newIndication) continue;
        const [value, ...others] = new Set(mates.map((mate) => textOf(mate, field)));
        if (value && others.length === 0 && (!unread || keepsOverUnread(option!, textOf(row, field), value))) kept[field] = value;
      }
      return kept;
    });
  }
  return { ...tables, ...next };
}
