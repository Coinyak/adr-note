import type { AdrCase } from '../types/adr';

/**
 * 체크포인트 스냅샷은 emrSourceId가 있으면 거대한 rawEmr 문자열을 복제하지 않는다.
 * 원문은 emr_sources 불변 저장소에 남아 있고 복원 시 현재 원문을 유지한다.
 */
export function buildCheckpointSnapshot(target: AdrCase): AdrCase {
  const { checkpoints: _previousCheckpoints, evaluationHistory: _evaluationHistory, ...caseSnapshot } = target;
  const snapshot = caseSnapshot as AdrCase;
  if (snapshot.emrSourceId && snapshot.rawEmr) {
    return { ...snapshot, rawEmr: '' };
  }
  return snapshot;
}

export function restoreCheckpointWithRaw(current: AdrCase, snapshot: AdrCase): AdrCase {
  const rawEmr = snapshot.rawEmr.trim()
    ? snapshot.rawEmr
    : snapshot.emrSourceId && current.rawEmr
      ? current.rawEmr
      : snapshot.rawEmr;
  return { ...snapshot, rawEmr };
}

export function emrIndexStamp(doc: {
  source: { sourceId: string; rawText: string };
  stats: AdrCase['emrStats'];
}): { emrSourceId: string; emrStats: NonNullable<AdrCase['emrStats']> } | null {
  if (!doc.stats) return null;
  return { emrSourceId: doc.source.sourceId, emrStats: doc.stats };
}
