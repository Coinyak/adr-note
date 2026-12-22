import type { AdrCase } from '../types/adr';
import type { ParsedAdrUpdate } from '../domain/adrUpdate';
import { isNumericTableHoldAck } from '../domain/proposalConfirmation';

type RowCollection = 'adrRows' | 'suspectRows' | 'concomRows';
type RowKind = 'adr' | 'suspect' | 'concom';

const COLLECTION_KIND: ReadonlyArray<readonly [RowCollection, RowKind]> = [
  ['adrRows', 'adr'],
  ['suspectRows', 'suspect'],
  ['concomRows', 'concom'],
];

type RowRecord = Record<string, unknown>;

function rowKeyOf(row: RowRecord, kind: RowKind): string {
  return String(row[kind === 'adr' ? 'term' : 'drug'] ?? '').trim();
}

function rowsByKey(rows: readonly RowRecord[], kind: RowKind): Map<string, RowRecord[]> {
  const map = new Map<string, RowRecord[]>();
  for (const row of rows) {
    const key = rowKeyOf(row, kind);
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? '') === JSON.stringify(right ?? '');
}

function differsFromSnapshot(row: RowRecord, snapshot: RowRecord): boolean {
  return Object.keys({ ...row, ...snapshot }).some((field) => !sameValue(row[field], snapshot[field]));
}

/**
 * 수치 보류 카드가 남아 있는 표에서 사용자가 직접 고친 필드·추가한 행을
 * 재리뷰 응답이 덮어쓰지 않도록, 보류 당시 스냅샷과 비교해 바뀐 필드와 현재 행 순서를 보존한다.
 */
export function preserveHeldRowEdits(working: AdrCase, data: ParsedAdrUpdate): ParsedAdrUpdate {
  const next: ParsedAdrUpdate = { ...data };
  for (const [collection, kind] of COLLECTION_KIND) {
    const aiRows = data[collection];
    if (!Array.isArray(aiRows)) continue;
    const snapshots = (working.pendingProposals || [])
      .filter((proposal) => isNumericTableHoldAck(proposal) && !proposal.applied && !proposal.rejected && proposal.kind === kind && Array.isArray(proposal.payload?.[collection]))
      .map((proposal) => proposal.payload[collection] as unknown as RowRecord[]);
    if (snapshots.length === 0) continue;
    const snapshotRows = snapshots[snapshots.length - 1];
    const currentRows = (working[collection] || []) as unknown as RowRecord[];
    if (currentRows.length === 0) continue;
    const aiRecords = aiRows as unknown as RowRecord[];

    // 같은 이름의 복수 행은 등장 순서로 대응시킨다.
    const snapshotByKey = rowsByKey(snapshotRows, kind);
    const snapshotOfCurrent = new Map<RowRecord, RowRecord | undefined>();
    const usedSnapshot = new Set<RowRecord>();
    const snapshotCursor = new Map<string, number>();
    for (const current of currentRows) {
      const key = rowKeyOf(current, kind);
      const index = snapshotCursor.get(key) ?? 0;
      snapshotCursor.set(key, index + 1);
      const candidate = snapshotByKey.get(key)?.[index];
      if (candidate && !usedSnapshot.has(candidate)) {
        usedSnapshot.add(candidate);
        snapshotOfCurrent.set(current, candidate);
      } else {
        snapshotOfCurrent.set(current, undefined);
      }
    }

    const aiForCurrent = new Map<RowRecord, RowRecord>();
    const currentByKey = rowsByKey(currentRows, kind);
    const usedCurrent = new Set<RowRecord>();
    const currentCursor = new Map<string, number>();
    const aiWithoutCurrent: RowRecord[] = [];
    for (const ai of aiRecords) {
      const key = rowKeyOf(ai, kind);
      const list = currentByKey.get(key) ?? [];
      let current: RowRecord | undefined;
      while (list.length > 0) {
        const index = currentCursor.get(key) ?? 0;
        currentCursor.set(key, index + 1);
        const candidate = list[index];
        if (!candidate) break;
        if (!usedCurrent.has(candidate)) {
          current = candidate;
          usedCurrent.add(candidate);
          break;
        }
      }
      if (current) aiForCurrent.set(current, ai);
      else aiWithoutCurrent.push(ai);
    }

    const merged: RowRecord[] = [];
    const usedAi = new Set<RowRecord>();
    for (const current of currentRows) {
      const snapshot = snapshotOfCurrent.get(current);
      const ai = aiForCurrent.get(current);
      if (ai) {
        usedAi.add(ai);
        if (!snapshot) {
          merged.push({ ...current });
          continue;
        }
        const row: RowRecord = { ...ai };
        for (const [field, value] of Object.entries(current)) {
          if (!sameValue(value, snapshot[field])) row[field] = value;
        }
        merged.push(row);
        continue;
      }
      if (!snapshot) {
        merged.push(current);
        continue;
      }
      if (differsFromSnapshot(current, snapshot)) merged.push(current);
    }
    for (const ai of aiRecords) {
      if (!usedAi.has(ai)) merged.push(ai);
    }
    const changed = merged.length !== aiRecords.length
      || merged.some((row, index) => row !== aiRecords[index]);
    if (changed) next[collection] = merged as never;
  }
  return next;
}
