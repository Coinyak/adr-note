import type { EmrIndexDocument, EmrSpanSearchHit } from '../../types/emrIndex';
import { POOL_LABELS, formatSpanId, loadEmrIndexLocal, saveEmrIndexLocal } from '../../domain/emrIndex/index';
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
  /** 평가자가 '보고서에서 제외'한 문단을 뺀다. 채팅에서 직접 물을 때는 찾아 준다. */
  skipExcluded?: boolean;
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
  return `${formatSpanId(hit.span.spanId)} (${POOL_LABELS[hit.pool]}(${hit.pool})) offset ${hit.span.charStart}-${hit.span.charEnd}\n${clipped}`;
}

export function buildEmrRepullContextBlock(hits: readonly EmrSpanSearchHit[], query: string): string {
  if (hits.length === 0) return '';
  return [
    `[온디맨드 원문 재조회 — "${query.trim()}" · ${hits.length}건]`,
    '- 아래 스팬은 불변 원문 저장소에서 재조회한 근거다. 부정된 증상, 과거력·가족력, 예정이거나 실제로 쓰지 않은 약은 활성 사실로 올리지 않는다.',
    ...hits.map((hit, idx) => `${idx + 1}. ${excerptForContext(hit)}`),
  ].join('\n\n');
}

/** 채팅·리뷰에서 원문 스팬을 FTS5/PageIndex로 동적 재조회한다. */
export async function repullEmrSpans(request: EmrRepullRequest): Promise<EmrRepullResult> {
  const query = request.query.trim();
  if (!query) return { caseId: request.caseId, query, hits: [], contextBlock: '', includedFoldedCount: 0, sourceId: null };
  let doc = request.doc ?? await loadEmrIndexSafe(request.caseId);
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
  // 리뷰가 들고 있던 예전 사본으로 그 뒤에 한 제외를 덮어쓰지 않는다.
  if (loadEmrIndexLocal(request.caseId)?.source.rawText !== doc.source.rawText) saveEmrIndexLocal(doc);
  const limit = Math.max(1, Math.min(30, request.limit ?? 8));
  const hits = await searchEmrSpansSafe(request.caseId, query, request.skipExcluded ? 'included' : 'all', limit);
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

/** 추출된 표(또는 지정 쿼리)의 핵심 용어 최대 6개로 원문 스팬을 재조회해 중복 없이 모은다. */
export async function repullEmrSpansForRows(args: {
  caseId: string;
  rawText: string;
  doc: EmrIndexDocument | null;
  rows: {
    adrRows: ReadonlyArray<{ term?: unknown }>;
    suspectRows: ReadonlyArray<{ drug?: unknown }>;
    concomRows: ReadonlyArray<{ drug?: unknown }>;
  };
  queries?: readonly string[];
  primaryDept?: string;
  referenceDate?: string;
}): Promise<{ hits: EmrSpanSearchHit[]; blocks: string[] }> {
  const repullQueries = args.queries?.length
    ? [...args.queries]
    : [
        ...args.rows.adrRows.map((row) => String(row.term ?? '').trim()),
        ...args.rows.suspectRows.map((row) => String(row.drug ?? '').trim()),
        ...args.rows.concomRows.map((row) => String(row.drug ?? '').trim()),
      ];
  const blocks: string[] = [];
  const hits: EmrSpanSearchHit[] = [];
  const seen = new Set<string>();
  for (const query of Array.from(new Set(repullQueries.filter((item) => item.length >= 2))).slice(0, 6)) {
    if (!query.trim()) continue;
    const repull = await repullEmrSpans({
      caseId: args.caseId,
      query,
      rawText: args.rawText,
      doc: args.doc,
      skipExcluded: true,
      limit: 6,
      primaryDept: args.primaryDept,
      referenceDate: args.referenceDate,
    });
    if (repull.contextBlock) blocks.push(repull.contextBlock);
    for (const hit of repull.hits) {
      const key = `${hit.span.sourceId}:${hit.span.spanId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
    }
  }
  return { hits, blocks };
}
