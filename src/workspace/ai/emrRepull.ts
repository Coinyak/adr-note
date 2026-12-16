import type { EmrIndexDocument, EmrSpanPool, EmrSpanSearchHit } from '../../types/emrIndex';
import { POOL_LABELS, formatSpanId, saveEmrIndexLocal } from '../../domain/emrIndex/index';
import {
  indexEmrSafe,
  loadEmrIndexSafe,
  searchEmrSpansSafe,
  updateEmrSpanPoolSafe,
} from '../../services/tauri/emr';

export interface EmrRepullRequest {
  caseId: string;
  query: string;
  rawText?: string;
  doc?: EmrIndexDocument | null;
  pool?: EmrSpanPool | 'all';
  limit?: number;
  primaryDept?: string;
  referenceDate?: string;
}

export interface EmrRepullResult {
  caseId: string;
  query: string;
  hits: EmrSpanSearchHit[];
  contextBlock: string;
  includedFoldedCount: number;
  sourceId: string | null;
}

function excerptForContext(hit: EmrSpanSearchHit, maxChars = 700): string {
  const excerpt = hit.span.rawExcerpt.trim();
  const clipped = excerpt.length > maxChars ? `${excerpt.slice(0, maxChars)}…` : excerpt;
  const tags = [
    `${POOL_LABELS[hit.pool]}(${hit.pool})`,
    hit.annotation.polarity !== 'affirmed' ? hit.annotation.polarity : '',
    hit.annotation.temporality !== 'current' ? hit.annotation.temporality : '',
    hit.annotation.adminStatus !== 'unknown' ? hit.annotation.adminStatus : '',
  ].filter(Boolean).join(' · ');
  return `${formatSpanId(hit.span.spanId)} (${tags}) offset ${hit.span.charStart}-${hit.span.charEnd}\n${clipped}`;
}

export function buildEmrRepullContextBlock(hits: readonly EmrSpanSearchHit[], query: string): string {
  if (hits.length === 0) return '';
  return [
    `[온디맨드 원문 재조회 — "${query.trim()}" · 접힌 스팬 포함 ${hits.length}건]`,
    '- 아래 스팬은 불변 원문 저장소에서 재조회한 근거다. 부정·과거력·예정·미투약 태그를 활성 사실로 승격하지 않는다.',
    ...hits.map((hit, idx) => `${idx + 1}. ${excerptForContext(hit)}`),
  ].join('\n\n');
}

/** 채팅·리뷰에서 접힌 원문 스팬까지 FTS5/PageIndex로 동적 재조회한다. */
export async function repullEmrSpans(request: EmrRepullRequest): Promise<EmrRepullResult> {
  const query = request.query.trim();
  if (!query) return { caseId: request.caseId, query, hits: [], contextBlock: '', includedFoldedCount: 0, sourceId: null };
  let doc = request.doc ?? await loadEmrIndexSafe(request.caseId);
  if (request.doc) saveEmrIndexLocal(request.doc);
  if ((!doc || doc.source.rawText !== (request.rawText ?? doc.source.rawText)) && (request.rawText ?? '').trim()) {
    doc = await indexEmrSafe(request.caseId, request.rawText!, {
      sourceId: doc?.source.sourceId,
      primaryDept: request.primaryDept,
      referenceDate: request.referenceDate,
    });
  }
  if (!doc) {
    return { caseId: request.caseId, query, hits: [], contextBlock: '', includedFoldedCount: 0, sourceId: null };
  }
  saveEmrIndexLocal(doc);
  const limit = Math.max(1, Math.min(30, request.limit ?? 8));
  const hits = await searchEmrSpansSafe(request.caseId, query, request.pool ?? 'all', limit);
  const includedFoldedCount = hits.filter((hit) => hit.pool === 'folded').length;
  return {
    caseId: request.caseId,
    query,
    hits,
    contextBlock: buildEmrRepullContextBlock(hits, query),
    includedFoldedCount,
    sourceId: doc.source.sourceId,
  };
}

/** Re-pull 결과에서 1클릭으로 접힌/검토후보 스팬을 활성 보고서 근거로 편입한다. */
export async function promoteRepulledSpan(
  caseId: string,
  hit: EmrSpanSearchHit,
  promotedBy: 'user' | 'repull' = 'repull',
): Promise<EmrIndexDocument | null> {
  await updateEmrSpanPoolSafe(
    caseId,
    hit.span.sourceId,
    hit.span.spanId,
    'active',
    promotedBy === 'repull' ? 'ON_DEMAND_REPULL' : 'USER_PROMOTE',
    promotedBy === 'repull' ? '온디맨드 재조회 편입' : '사용자 보고서 편입',
    promotedBy,
  );
  return loadEmrIndexSafe(caseId);
}

const CHAT_REPULL_STOPWORDS = new Set([
  '그거', '그건', '그것', '이거', '저거', '뭐야', '뭐지', '알려줘', '보여줘', '확인', '설명', '해줘',
  '대해', '관련', '문서', '보고서', '환자', '기록', '원문', '다시', '이전', '그때', '있었', '했어',
]);

/** 채팅 요청 문장에서 검색 후보어를 뽑아 접힌 스팬까지 FTS5로 동적 재조회한다. */
export async function repullEmrContextForChat(input: {
  caseId: string;
  text: string;
  rawText: string;
  doc?: EmrIndexDocument | null;
  limit?: number;
  primaryDept?: string;
  referenceDate?: string;
}): Promise<EmrRepullResult | null> {
  const candidates = Array.from(new Set(
    (input.text.match(/[가-힣A-Za-z][가-힣A-Za-z0-9_]{1,}/g) ?? [])
      .map((token) => token.trim())
      .filter((token) => token.length >= 2 && !CHAT_REPULL_STOPWORDS.has(token)),
  )).slice(0, 8);
  const seen = new Set<string>();
  const hits: EmrSpanSearchHit[] = [];
  let sourceId: string | null = null;
  for (const query of candidates) {
    const result = await repullEmrSpans({
      caseId: input.caseId,
      query,
      rawText: input.rawText,
      doc: input.doc,
      limit: 2,
      primaryDept: input.primaryDept,
      referenceDate: input.referenceDate,
    });
    if (result.sourceId) sourceId = result.sourceId;
    for (const hit of result.hits) {
      if (seen.has(hit.span.spanId)) continue;
      seen.add(hit.span.spanId);
      hits.push(hit);
      if (hits.length >= (input.limit ?? 4)) break;
    }
    if (hits.length >= (input.limit ?? 4)) break;
  }
  if (hits.length === 0) return null;
  return {
    caseId: input.caseId,
    query: candidates.join(' '),
    hits,
    contextBlock: buildEmrRepullContextBlock(hits, candidates.join(' ')),
    includedFoldedCount: hits.filter((hit) => hit.pool === 'folded').length,
    sourceId,
  };
}

export async function promoteRepulledSpanIds(
  caseId: string,
  hits: readonly EmrSpanSearchHit[],
  spanIds: readonly string[],
): Promise<{ promoted: string[]; doc: EmrIndexDocument | null }> {
  const wanted = new Set(spanIds);
  const promoted: string[] = [];
  for (const hit of hits) {
    if (!wanted.has(hit.span.spanId)) continue;
    await promoteRepulledSpan(caseId, hit, 'repull');
    promoted.push(hit.span.spanId);
  }
  return { promoted, doc: await loadEmrIndexSafe(caseId) };
}
