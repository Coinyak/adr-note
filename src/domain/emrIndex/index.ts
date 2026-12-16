import type {
  EmrCurationState,
  EmrIndexDocument,
  EmrIndexStats,
  EmrSourceRecord,
  EmrSpan,
  EmrSpanEvidenceRef,
  EmrSpanPool,
  EmrSpanSearchHit,
} from '../../types/emrIndex';
import { EMR_PARSER_VERSION, segmentEmr } from './segmenter';
import { drugTokens, initialSpanPool, tagEmrSpan } from './contextTagger';

export { EMR_PARSER_VERSION, concatEmrSpans, segmentEmr, verifyLosslessSpans } from './segmenter';
export { POOL_LABELS, RISK_SIGNAL_LABELS, initialSpanPool, tagEmrSpan } from './contextTagger';
export type { EmrSpanPool, EmrSpanSearchHit } from '../../types/emrIndex';

function stableSourceId(caseId: string, rawText: string): string {
  let hash = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(`${caseId}\u0000${rawText}`);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `emr_${hash.toString(16).padStart(16, '0')}`;
}

export interface IndexEmrOptions {
  sourceId?: string;
  primaryDept?: string;
  referenceDate?: string;
}

/** 브라우저·웹 미리보기용 무손실 EMR 인덱서(Rust 인덱서와 동일한 스키마). */
export function indexEmrLocal(
  rawText: string,
  caseId: string,
  options: IndexEmrOptions = {},
): EmrIndexDocument {
  const sourceId = options.sourceId?.trim() || stableSourceId(caseId, rawText);
  const { spans, pageIndex, docCount } = segmentEmr(rawText, sourceId, caseId);
  const annotations = spans.map((span) => tagEmrSpan(span, options.primaryDept, options.referenceDate));
  // 처방(ordered_only)과 MAR X/Hold 를 대조해 mar_conflict 신호를 추가한다.
  const ordered = spans
    .map((span, idx) => ({ idx, tokens: annotations[idx].adminStatus === 'ordered_only' ? drugTokens(span, annotations[idx]) : [] }))
    .filter((item) => item.tokens.length > 0);
  const nonAdmin = spans
    .map((span, idx) => ({
      idx,
      tokens: ['held', 'not_administered'].includes(annotations[idx].adminStatus)
        ? drugTokens(span, annotations[idx]) : [],
    }))
    .filter((item) => ['held', 'not_administered'].includes(annotations[item.idx].adminStatus));
  const conflictIdx = new Set<number>();
  for (const mar of nonAdmin) {
    for (const order of ordered) {
      const overlap = mar.tokens.some((token) => order.tokens.some((other) => token === other || token.includes(other) || other.includes(token)));
      // 약물 토큰이 비어 있는 미투약 줄은 무관한 오더와 자동으로 짝지어 mar_conflict로 표시하지 않는다.
      if (overlap) {
        conflictIdx.add(mar.idx);
        conflictIdx.add(order.idx);
      }
    }
  }
  conflictIdx.forEach((idx) => {
    if (!annotations[idx].riskSignals.includes('mar_conflict')) annotations[idx].riskSignals.push('mar_conflict');
  });
  const indexedAt = new Date().toISOString();
  const curation: EmrCurationState[] = spans.map((span, idx) => {
    const initial = initialSpanPool(span, annotations[idx]);
    return {
      caseId,
      sourceId,
      spanId: span.spanId,
      pool: initial.pool,
      reasonCode: initial.reasonCode,
      reasonLabel: initial.reasonLabel,
      promotedBy: 'auto',
      updatedAt: indexedAt,
    };
  });
  const stats: EmrIndexStats = {
    sourceId,
    charLen: rawText.length,
    docCount,
    spanCount: spans.length,
    activeCount: curation.filter((item) => item.pool === 'active').length,
    flaggedCount: curation.filter((item) => item.pool === 'flagged').length,
    foldedCount: curation.filter((item) => item.pool === 'folded').length,
    parserVer: EMR_PARSER_VERSION,
  };
  const source: EmrSourceRecord = {
    sourceId,
    caseId,
    rawText,
    charLen: rawText.length,
    docCount,
    spanCount: spans.length,
    indexedAt,
    parserVer: EMR_PARSER_VERSION,
  };
  return { source, spans, annotations, curation, pageIndex, stats };
}

// 웹 폴백 인메모리 저장소(브라우저 전용; 디스크 미저장).
const localStore = new Map<string, EmrIndexDocument>();

export function saveEmrIndexLocal(doc: EmrIndexDocument): EmrIndexDocument {
  localStore.set(doc.source.caseId, doc);
  return doc;
}

export function loadEmrIndexLocal(caseId: string): EmrIndexDocument | null {
  return localStore.get(caseId) ?? null;
}

export function clearEmrIndexLocal(caseId: string): void {
  localStore.delete(caseId);
}

export function searchEmrSpansLocal(
  caseId: string,
  query: string,
  pool?: EmrSpanPool | 'all',
  limit = 30,
): EmrSpanSearchHit[] {
  const doc = localStore.get(caseId);
  const q = query.trim();
  if (!doc || !q) return [];
  const needle = q.toLowerCase();
  const curationBySpan = new Map(doc.curation.map((item) => [item.spanId, item]));
  const annotationBySpan = new Map(doc.annotations.map((item) => [item.spanId, item]));
  const hits: EmrSpanSearchHit[] = [];
  for (const span of doc.spans) {
    if (!span.rawExcerpt.toLowerCase().includes(needle)) continue;
    const currentPool = curationBySpan.get(span.spanId)?.pool ?? 'active';
    if (pool && pool !== 'all' && currentPool !== pool) continue;
    const lower = span.rawExcerpt.toLowerCase();
    const pos = lower.indexOf(needle);
    const start = Math.max(0, pos - 60);
    const snippet = span.rawExcerpt.slice(start, pos + q.length + 80).trim().slice(0, 180);
    hits.push({
      span,
      annotation: annotationBySpan.get(span.spanId)!,
      pool: currentPool,
      snippet,
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function updateEmrSpanPoolLocal(
  caseId: string,
  sourceId: string,
  spanId: string,
  pool: EmrSpanPool,
  reasonCode: string,
  reasonLabel: string,
  promotedBy: EmrCurationState['promotedBy'] = 'user',
): EmrIndexDocument | null {
  const doc = localStore.get(caseId);
  if (!doc || doc.source.sourceId !== sourceId) return doc ?? null;
  const exists = doc.spans.some((span) => span.spanId === spanId);
  if (!exists) return null;
  const now = new Date().toISOString();
  const curation = doc.curation.map((item) => item.spanId === spanId
    ? { ...item, pool, reasonCode, reasonLabel, promotedBy, updatedAt: now }
    : item);
  const updated: EmrIndexDocument = {
    ...doc,
    curation,
    stats: {
      ...doc.stats,
      activeCount: curation.filter((item) => item.pool === 'active').length,
      flaggedCount: curation.filter((item) => item.pool === 'flagged').length,
      foldedCount: curation.filter((item) => item.pool === 'folded').length,
    },
  };
  localStore.set(caseId, updated);
  return updated;
}

export function spanPoolCounts(doc: Pick<EmrIndexDocument, 'curation'>): { active: number; flagged: number; folded: number } {
  return {
    active: doc.curation.filter((item) => item.pool === 'active').length,
    flagged: doc.curation.filter((item) => item.pool === 'flagged').length,
    folded: doc.curation.filter((item) => item.pool === 'folded').length,
  };
}

export function spanRefOf(spanId: string, quote?: string): EmrSpanEvidenceRef {
  return quote ? { spanId, quote } : { spanId };
}

export function formatSpanId(spanId: string): string {
  return spanId.startsWith('S') ? `[${spanId}]` : `[${spanId}]`;
}

export function buildSpanLookup(doc: EmrIndexDocument | null | undefined): Map<string, EmrSpan> {
  return new Map((doc?.spans ?? []).map((span) => [span.spanId, span]));
}
