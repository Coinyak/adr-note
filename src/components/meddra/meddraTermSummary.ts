import type { MeddraLltRow, MeddraRowStatus } from '../../types/meddra';
import { meddraRowMergeKey } from '../../domain/meddraTable';
import { isSelectableCandidateRow, meddraChoiceKey } from './useMeddraRowSelection';

/** One collapsed line of the review card. Several rows appear only when they are codes to choose from. */
export interface MeddraTermSummary {
  key: string;
  rows: MeddraLltRow[];
  /** Codes shown on the collapsed line; empty while the evaluator still has to choose. */
  shownRows: MeddraLltRow[];
  status: MeddraRowStatus;
  /** Unconfirmed, or several codes without a single choice: must stand out while collapsed. */
  needsAttention: boolean;
}

function summarizeTerm(key: string, rows: MeddraLltRow[]): MeddraTermSummary {
  if (rows.length === 1) {
    const [row] = rows;
    return { key, rows, shownRows: rows, status: row.status, needsAttention: row.status !== 'confirmed' };
  }
  const confirmed = rows.filter((row) => row.status === 'confirmed');
  const settled = confirmed.length === 1;
  return {
    key,
    rows,
    shownRows: confirmed,
    status: settled ? 'confirmed' : 'candidate',
    needsAttention: !settled,
  };
}

/**
 * Groups rows into collapsed lines. Only selectable codes of the same evidence share a line;
 * rows that need a check or have no match keep their own line so none is hidden behind another.
 */
export function summarizeMeddraTerms(rows: readonly MeddraLltRow[]): MeddraTermSummary[] {
  const byKey = new Map<string, MeddraLltRow[]>();
  for (const row of rows) {
    const key = isSelectableCandidateRow(row)
      ? `choice:${meddraChoiceKey(row)}`
      : `row:${meddraRowMergeKey(row)}`;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  return Array.from(byKey, ([key, termRows]) => summarizeTerm(key, termRows));
}
