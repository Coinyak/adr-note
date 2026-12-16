import type { AdrCase } from '../types/adr';
import type { EmrIndexStats } from '../types/emrIndex';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { indexEmrSafe } from '../services/tauri/emr';

export interface EmrIndexStamp {
  sourceId: string;
  stats: EmrIndexStats;
}

export interface EmrIndexMeta {
  sourceId?: string;
  primaryDept?: string;
  referenceDate?: string;
}

/** 원문 인덱스를 즉시 로컬에 반영하고 SQLite/데스크톱 저장소에 비동기로 연동한다. */
export function stampForRawEmr(caseId: string, rawText: string, meta?: EmrIndexMeta): EmrIndexStamp | null {
  if (!caseId || !rawText.trim()) return null;
  const local = indexEmrLocal(rawText, caseId, {
    sourceId: meta?.sourceId,
    primaryDept: meta?.primaryDept,
    referenceDate: meta?.referenceDate,
  });
  saveEmrIndexLocal(local);
  void indexEmrSafe(caseId, rawText, {
    sourceId: meta?.sourceId ?? local.source.sourceId,
    primaryDept: meta?.primaryDept,
    referenceDate: meta?.referenceDate,
  }).then((doc) => saveEmrIndexLocal(doc)).catch(() => {});
  return { sourceId: local.source.sourceId, stats: local.stats };
}

export function applyEmrIndexStamp(caseItem: AdrCase, stamp: EmrIndexStamp | null): AdrCase {
  if (!stamp) return caseItem;
  return { ...caseItem, emrSourceId: stamp.sourceId, emrStats: stamp.stats };
}

/** 비동기 인덱서 결과를 기다려 최신 스탬프를 반환한다(디바운스 인덱싱용). */
export async function syncRawEmrIndex(
  caseId: string,
  rawText: string,
  meta?: EmrIndexMeta,
): Promise<EmrIndexStamp | null> {
  if (!caseId || !rawText.trim()) return null;
  try {
    const doc = await indexEmrSafe(caseId, rawText, {
      sourceId: meta?.sourceId,
      primaryDept: meta?.primaryDept,
      referenceDate: meta?.referenceDate,
    });
    saveEmrIndexLocal(doc);
    return { sourceId: doc.source.sourceId, stats: doc.stats };
  } catch {
    return stampForRawEmr(caseId, rawText, meta);
  }
}
