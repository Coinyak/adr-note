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

const MATCH_WEIGHTS: Record<RowKind, Record<string, number>> = {
  adr: { startDate: 20, endDate: 8, timeNote: 4, sae: 2, outcome: 2 },
  suspect: { startDate: 20, endDate: 8, dose: 4, doseNote: 2, freq: 1, interval: 1 },
  concom: { startDate: 20, endDate: 8, dose: 4, doseNote: 2, freq: 1, interval: 1 },
};

function matchScore(left: RowRecord, right: RowRecord, kind: RowKind): number {
  const weights = MATCH_WEIGHTS[kind];
  let score = 0;
  for (const [field, weight] of Object.entries(weights)) {
    const lv = String(left[field] ?? '').trim();
    const rv = String(right[field] ?? '').trim();
    if (lv && rv && lv === rv) score += weight;
  }
  return score;
}

function isSameDeletedRound(deleted: RowRecord, ai: RowRecord, kind: RowKind): boolean {
  const dStart = String(deleted.startDate ?? '').trim();
  const aStart = String(ai.startDate ?? '').trim();
  if (dStart && aStart && dStart !== aStart) return false;
  if (matchScore(deleted, ai, kind) > 0) return true;
  const fields = Object.keys(MATCH_WEIGHTS[kind]);
  return fields.every((field) => !String(deleted[field] ?? '').trim() && !String(ai[field] ?? '').trim());
}

function pairBestMatches(
  leftRows: readonly RowRecord[],
  rightRows: readonly RowRecord[],
  kind: RowKind,
  accept?: (left: RowRecord, right: RowRecord) => boolean,
): Array<[RowRecord, RowRecord]> {
  const rightByKey = rowsByKey(rightRows, kind);
  const scored: Array<{ left: RowRecord; right: RowRecord; score: number }> = [];
  for (const left of leftRows) {
    const key = rowKeyOf(left, kind);
    for (const right of rightByKey.get(key) ?? []) {
      if (accept && !accept(left, right)) continue;
      scored.push({ left, right, score: matchScore(left, right, kind) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const usedLeft = new Set<RowRecord>();
  const usedRight = new Set<RowRecord>();
  const matched: Array<[RowRecord, RowRecord]> = [];
  for (const pair of scored) {
    if (usedLeft.has(pair.left) || usedRight.has(pair.right)) continue;
    usedLeft.add(pair.left);
    usedRight.add(pair.right);
    matched.push([pair.left, pair.right]);
  }
  return matched;
}

/**
 * 수치 보류 카드가 남아 있는 표에서 사용자가 직접 고친 필드·추가한 행·삭제한 행을
 * 재리뷰 응답이 덮어쓰거나 부활시키지 않도록, 보류 당시 스냅샷과 비교해 보존한다.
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
    // 보류 스냅샷이 비어 있으면 삭제/편집 대조 기준이 없으므로 건너뛴다.
    // 반면 사용자가 마지막 행까지 삭제해 currentRows가 []인 경우는 스냅샷 행 부활을 막기 위해 계속 진행한다.
    if (snapshotRows.length === 0) continue;
    const currentRows = (working[collection] || []) as unknown as RowRecord[];
    const aiRecords = aiRows as unknown as RowRecord[];

    // 같은 이름의 복수 회차 행은 전체 쌍 중 날짜·용량 일치도가 가장 높은 쌍부터 1:1 매칭한다.
    const snapshotOfCurrent = new Map<RowRecord, RowRecord | undefined>();
    const usedSnapshot = new Set<RowRecord>();
    for (const [current, candidate] of pairBestMatches(currentRows, snapshotRows, kind)) {
      usedSnapshot.add(candidate);
      snapshotOfCurrent.set(current, candidate);
    }

    const aiForCurrent = new Map<RowRecord, RowRecord>();
    for (const [current, ai] of pairBestMatches(currentRows, aiRecords, kind)) {
      aiForCurrent.set(current, ai);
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
    const deletedSnapshots = snapshotRows.filter((snapshot) => !usedSnapshot.has(snapshot));
    const unmatchedAi = aiRecords.filter((ai) => !usedAi.has(ai));
    const suppressedAi = new Set<RowRecord>();
    for (const [, ai] of pairBestMatches(deletedSnapshots, unmatchedAi, kind, (d, a) => isSameDeletedRound(d, a, kind))) {
      suppressedAi.add(ai);
    }
    for (const ai of unmatchedAi) {
      if (suppressedAi.has(ai)) continue;
      merged.push(ai);
    }
    const changed = merged.length !== aiRecords.length
      || merged.some((row, index) => row !== aiRecords[index]);
    if (changed) next[collection] = merged as never;
  }
  return next;
}
