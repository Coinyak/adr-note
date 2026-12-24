import { useEffect, useMemo, useState } from 'react';
import type { MeddraLltRow } from '../../types/meddra';

export function isSelectableCandidateRow(row: MeddraLltRow): boolean {
  return Boolean(row.code) && !row.originalMissing && (row.status === 'candidate' || row.status === 'confirmed');
}

/** Rows that share the same original evidence, role and target drug form one choice group. */
export function meddraChoiceKey(row: MeddraLltRow): string {
  return row.groupKey ?? `${row.original}\u241f${row.role}\u241f${row.targetDrug ?? ''}`;
}

export interface MeddraRowSelection {
  /** Rows with the evaluator's current choice reflected in their status. */
  effectiveRows: MeddraLltRow[];
  isSelected: (row: MeddraLltRow) => boolean;
  /** True when the row must offer a radio: an unconfirmed candidate or one of several codes. */
  needsChoice: (row: MeddraLltRow) => boolean;
  selectRow: (row: MeddraLltRow) => void;
}

/** Candidate choice shared by the comparison table and the bulk copy buttons above it. */
export function useMeddraRowSelection(rows: MeddraLltRow[]): MeddraRowSelection {
  const rowSignature = rows.map((row) => `${row.id}:${row.status}:${row.code ?? ''}`).join('|');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setSelectedIds(new Set(rows.filter((row) => row.status === 'confirmed' && !row.originalMissing).map((row) => row.id)));
    // Reset only when the displayed row set or statuses actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowSignature]);

  const groupSizes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (!isSelectableCandidateRow(row)) continue;
      const key = meddraChoiceKey(row);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [rows]);

  const effectiveRows = useMemo(() => {
    const selectedGroupKeys = new Set(
      rows.filter((row) => isSelectableCandidateRow(row) && selectedIds.has(row.id)).map(meddraChoiceKey),
    );
    return rows.map((row) => {
      if (!isSelectableCandidateRow(row)) return row;
      if (!selectedGroupKeys.has(meddraChoiceKey(row))) return row;
      if (selectedIds.has(row.id)) return { ...row, status: 'confirmed' as const };
      if (row.status === 'confirmed') return { ...row, status: 'candidate' as const };
      return row;
    });
  }, [rows, selectedIds]);

  const selectRow = (row: MeddraLltRow) => {
    if (!isSelectableCandidateRow(row)) return;
    const groupKey = meddraChoiceKey(row);
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        const existing = rows.find((item) => item.id === id);
        if (existing && meddraChoiceKey(existing) !== groupKey) next.add(id);
      }
      next.add(row.id);
      return next;
    });
  };

  return {
    effectiveRows,
    isSelected: (row) => selectedIds.has(row.id),
    needsChoice: (row) => isSelectableCandidateRow(row) && (
      row.status === 'candidate' || (groupSizes.get(meddraChoiceKey(row)) ?? 0) > 1
    ),
    selectRow,
  };
}
