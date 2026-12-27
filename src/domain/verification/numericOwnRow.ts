import { analyteEntriesMatch, entryValueCandidates, extractAnalyteEntries, type AnalyteEntry } from './numericAnalytes';
import { buildUnreadNumericIndex, type UnreadNumericIndex } from './numericUnread';
import type { RowRecord } from './previousRows';

export const rowText = (row: RowRecord | undefined) =>
  Object.values(row ?? {}).filter((value) => typeof value === 'string').join('\n');

const rowFields = (row: RowRecord | undefined): string[] =>
  Object.values(row ?? {}).filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));

export interface OwnRowEvidence {
  hasScalar(analyte: string, entry: AnalyteEntry): boolean;
  hasRange(analyte: string, bounds: readonly [string, string], unit?: string): boolean;
}

/**
 * rowSources가 짝지은 자기 확정 행 후보의 검사 근거를 지연 생성으로 조회한다.
 * 후보 행·칸을 개행으로 잇지 않고 칸별로 분리해 다른 칸의 숫자가 앞 칸 검사명으로 붙지 않게 한다.
 * 기존 파서로 못 읽은 기호('Hb ▶ 8.3')와 범위 양 끝은 buildUnreadNumericIndex로 보완한다.
 */
export function createOwnRowEvidence(
  candidates: readonly RowRecord[] | undefined,
  knownDrugs: readonly string[],
): OwnRowEvidence {
  const fields = (candidates ?? []).flatMap(rowFields);
  const parsed = fields.map((text) => extractAnalyteEntries(text));
  let unread: UnreadNumericIndex[] | null = null;

  const getUnread = (): UnreadNumericIndex[] => {
    if (unread === null) {
      unread = fields.map((text) => buildUnreadNumericIndex(text, knownDrugs));
    }
    return unread;
  };

  return {
    hasScalar(analyte, entry) {
      if (parsed.some((map) => (map.get(analyte) ?? []).some((allowed) => analyteEntriesMatch(entry, allowed)))) {
        return true;
      }
      if (entry.comparator) return false;
      return getUnread().some((index) => index.hasAnalyteNumber(analyte, entryValueCandidates(entry), entry.unit));
    },
    hasRange(analyte, bounds, unit = '') {
      const indices = getUnread();
      if (indices.length === 0) return false;
      return bounds.every((bound) => indices.some((index) => index.hasAnalyteRangeBound(analyte, bound, unit)));
    },
  };
}
