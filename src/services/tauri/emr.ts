import type { EmrIndexDocument, EmrSpanPool, EmrSpanSearchHit } from '../../types/emrIndex';
import {
  loadEmrIndexLocal,
  reindexEmrLocal,
  saveEmrIndexLocal,
  searchEmrSpansLocal,
  updateEmrSpanPoolLocal,
  type EmrPoolFilter,
  type IndexEmrOptions,
} from '../../domain/emrIndex/index';
import { isTauriEnv, tauriInvoke } from './core';

/** Tauri SQLite 원문 인덱서를 우선 사용하고, 웹 미리보기·실패 시 로컬 폴백을 쓴다. */
export async function indexEmrSafe(
  caseId: string,
  rawText: string,
  options: IndexEmrOptions = {},
): Promise<EmrIndexDocument> {
  if (isTauriEnv()) {
    try {
      const doc = await tauriInvoke<EmrIndexDocument>('index_emr_cmd', {
        caseId,
        rawText,
        sourceId: options.sourceId ?? null,
        primaryDept: options.primaryDept ?? null,
        referenceDate: options.referenceDate ?? null,
      });
      saveEmrIndexLocal(doc);
      return doc;
    } catch {
      // 폴백 인덱스는 동일한 무손실·ConText 규칙을 로컬에서 수행한다.
    }
  }
  return reindexEmrLocal(rawText, caseId, options);
}

/** 저장된 인덱스를 읽는다. 읽지 못했고 이번 실행에서 본 사본도 없으면 던진다. 제외한 문단을 모르는 채로 보내지 않으려는 곳에서 쓴다. */
export async function loadEmrIndexOrThrow(caseId: string): Promise<EmrIndexDocument | null> {
  if (isTauriEnv()) {
    try {
      const doc = await tauriInvoke<EmrIndexDocument | null>('get_emr_index_cmd', { caseId });
      if (doc) return saveEmrIndexLocal(doc);
    } catch (error) {
      if (!loadEmrIndexLocal(caseId)) throw error;
    }
  }
  return loadEmrIndexLocal(caseId);
}

export async function loadEmrIndexSafe(caseId: string): Promise<EmrIndexDocument | null> {
  return loadEmrIndexOrThrow(caseId).catch(() => null);
}

export async function searchEmrSpansSafe(
  caseId: string,
  query: string,
  pool?: EmrPoolFilter,
  limit = 30,
): Promise<EmrSpanSearchHit[]> {
  if (isTauriEnv()) {
    try {
      return await tauriInvoke<EmrSpanSearchHit[]>('search_emr_spans_cmd', {
        caseId,
        query,
        pool: pool ?? null,
        limit,
      });
    } catch {
      // FTS5 오류·웹 모드에서는 인메모리 폴백 검색을 사용한다.
    }
  }
  return searchEmrSpansLocal(caseId, query, pool, limit);
}

/** 케이스를 떠날 때 메모리 전용 PHI 토큰 세션을 버린다. 웹 모드에서는 no-op이다. */
export async function clearPhiSessionSafe(caseId: string): Promise<void> {
  const trimmed = caseId.trim();
  if (!trimmed || !isTauriEnv()) return;
  try {
    await tauriInvoke('clear_phi_session_cmd', { caseId: trimmed });
  } catch {
    // 세션 정리는 보조 동작이므로 실패해도 화면 흐름을 막지 않는다.
  }
}

/** 저장에 실패하면 오류를 그대로 던진다. 다음 리뷰는 저장된 상태를 읽으므로, 화면만 바뀌면 제외한 문단이 AI에게 전송된다. */
export async function updateEmrSpanPoolSafe(
  caseId: string,
  sourceId: string,
  spanId: string,
  pool: EmrSpanPool,
  reasonCode: string,
  reasonLabel: string,
  promotedBy: 'auto' | 'user' | 'repull' = 'user',
): Promise<void> {
  if (isTauriEnv()) {
    await tauriInvoke('update_emr_span_pool_cmd', {
      caseId,
      sourceId,
      spanId,
      pool,
      reasonCode,
      reasonLabel,
      promotedBy,
    });
  }
  updateEmrSpanPoolLocal(caseId, sourceId, spanId, pool, reasonCode, reasonLabel, promotedBy);
}
