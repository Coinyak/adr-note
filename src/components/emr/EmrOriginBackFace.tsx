import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  EmrCurationState,
  EmrIndexDocument,
  EmrSpanPool,
  EmrSpanSearchHit,
} from '../../types/emrIndex';
import {
  saveEmrIndexLocal,
  spanPoolCounts,
} from '../../domain/emrIndex/index';
import { rewrittenExcludedLines } from '../../domain/emrIndex/excludedText';
import {
  indexEmrSafe,
  loadEmrIndexSafe,
  searchEmrSpansSafe,
  updateEmrSpanPoolSafe,
} from '../../services/tauri/emr';

export interface EmrOriginBackFaceProps {
  caseId: string;
  rawText?: string;
  /** 보고서 본문. 제외한 문단을 고쳐 쓴 문장이 남아 있으면 알린다. */
  bodyText?: string;
  doc?: EmrIndexDocument | null;
  primaryDept?: string;
  referenceDate?: string;
  focusSpanId?: string | null;
  focusSpanNonce?: number;
  refreshKey?: number;
  onBack?: () => void;
  /** A4 상단 공용 토글과 함께 쓸 때는 내부 좌상단 돌아가기 버튼을 숨긴다. */
  showInlineBack?: boolean;
}

type PoolFilter = 'all' | EmrSpanPool;

const FILTER_TABS: ReadonlyArray<{ key: PoolFilter; label: string }> = [
  { key: 'all', label: '전체' },
  { key: 'active', label: '반영됨' },
  { key: 'flagged', label: '확인 필요' },
  { key: 'folded', label: '제외됨' },
];

const SHORT_RISK_REASON: Record<string, string> = {
  abnormal_lab: '이상 수치',
  abnormal_vital: '이상 활력징후',
  other_dept_rx: '타과 신규약',
  allergy_hx: '알레르기력',
  sae_cue: '중대성 단서',
  mar_conflict: '투약 상충',
};

function hitsFromSpans(doc: EmrIndexDocument, filter: PoolFilter, limit = Number.MAX_SAFE_INTEGER): EmrSpanSearchHit[] {
  const annotations = new Map(doc.annotations.map((item) => [item.spanId, item]));
  const curation = new Map(doc.curation.map((item) => [item.spanId, item]));
  return doc.spans
    .filter((span) => filter === 'all' || (curation.get(span.spanId)?.pool ?? 'active') === filter)
    .slice(0, limit)
    .map((span) => ({
      span,
      annotation: annotations.get(span.spanId)!,
      pool: curation.get(span.spanId)?.pool ?? 'active',
      snippet: span.rawExcerpt.trim().slice(0, 180),
    }));
}

function reasonFor(hit: EmrSpanSearchHit, curationMap: Map<string, EmrCurationState>): string {
  const code = (curationMap.get(hit.span.spanId)?.reasonCode ?? '').toLowerCase();
  if (hit.pool === 'flagged') {
    const signal = hit.annotation.riskSignals[0];
    return SHORT_RISK_REASON[code]
      ?? (signal ? SHORT_RISK_REASON[signal.toLowerCase()] : undefined)
      ?? '확인 필요';
  }
  if (hit.pool === 'folded') return '제외됨';
  return '';
}

/**
 * A4 뒷면 '원문 · AI 반영 현황': 반영됨/확인 필요/제외됨을 원문 흐름 그대로 읽고,
 * 검색·필터와 선택한 항목의 단일 보조 토글만 제공한다.
 */
export const EmrOriginBackFace: React.FC<EmrOriginBackFaceProps> = ({
  caseId,
  rawText,
  bodyText = '',
  doc: docProp,
  primaryDept,
  referenceDate,
  focusSpanId = null,
  focusSpanNonce,
  refreshKey,
  onBack,
  showInlineBack = false,
}) => {
  const [doc, setDoc] = useState<EmrIndexDocument | null>(docProp ?? null);
  const [loading, setLoading] = useState(!docProp);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PoolFilter>('all');
  const [hits, setHits] = useState<EmrSpanSearchHit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(400);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const lastFocusTokenRef = useRef('');
  const docRef = useRef(doc);
  const poolSeqRef = useRef(0);
  docRef.current = doc;

  useEffect(() => {
    let cancelled = false;
    const raw = rawText ?? '';
    if (docProp && (rawText === undefined || docProp.source.rawText === raw)) {
      saveEmrIndexLocal(docProp);
      setDoc(docProp);
      setLoading(false);
      return;
    }
    setLoading(true);
    setDoc((current) => (
      current && current.source.caseId === caseId && (rawText === undefined || current.source.rawText === raw)
        ? current
        : null
    ));
    const load = async () => {
      let loaded = await loadEmrIndexSafe(caseId);
      if (loaded && rawText !== undefined && loaded.source.rawText !== raw) loaded = null;
      if (!loaded && raw.trim()) {
        loaded = await indexEmrSafe(caseId, raw, { primaryDept, referenceDate });
      }
      if (cancelled) return;
      if (loaded) {
        saveEmrIndexLocal(loaded);
        setDoc(loaded);
      } else {
        setDoc(null);
      }
      setLoading(false);
    };
    void load();
    return () => { cancelled = true; };
  }, [caseId, rawText, docProp, primaryDept, referenceDate, refreshKey]);

  useEffect(() => {
    setSelectedSpanId(null);
    lastFocusTokenRef.current = '';
  }, [caseId]);

  useEffect(() => {
    poolSeqRef.current += 1;
    setBusy(false);
  }, [caseId, rawText, doc?.source.sourceId, doc?.source.rawText]);

  useEffect(() => {
    setVisibleLimit(400);
  }, [doc, query, filter, caseId]);

  useEffect(() => {
    if (!focusSpanId) return;
    const token = `${focusSpanId}:${focusSpanNonce ?? 0}`;
    if (lastFocusTokenRef.current === token) return;
    const raw = rawText ?? '';
    if (!doc || doc.source.caseId !== caseId || (rawText !== undefined && doc.source.rawText !== raw)) return;
    lastFocusTokenRef.current = token;
    setQuery('');
    setFilter('all');
    const exists = doc.spans.some((span) => span.spanId === focusSpanId);
    setSelectedSpanId(exists ? focusSpanId : null);
    setMessage(exists ? '' : '해당 원문 위치를 찾지 못했습니다.');
  }, [focusSpanId, focusSpanNonce, doc, caseId, rawText]);

  useEffect(() => {
    if (!doc) {
      setHits([]);
      setHasMore(false);
      return;
    }
    let cancelled = false;
    const run = async () => {
      const q = query.trim();
      const all = hitsFromSpans(doc, filter);
      if (!q) {
        if (cancelled) return;
        setHits(all.slice(0, visibleLimit));
        setHasMore(all.length > visibleLimit);
        return;
      }
      const fetchLimit = Math.max(visibleLimit, 200);
      const found = await searchEmrSpansSafe(caseId, q, filter, fetchLimit);
      if (cancelled) return;
      if (found.length > 0) {
        setHits(found.slice(0, visibleLimit));
        setHasMore(found.length > visibleLimit || found.length >= fetchLimit);
        return;
      }
      const needle = q.toLowerCase();
      const filtered = all.filter(
        (hit) => hit.span.rawExcerpt.toLowerCase().includes(needle),
      );
      setHits(filtered.slice(0, visibleLimit));
      setHasMore(filtered.length > visibleLimit);
    };
    void run();
    return () => { cancelled = true; };
  }, [doc, query, filter, caseId, visibleLimit]);

  const counts = useMemo(
    () => (doc ? spanPoolCounts(doc) : { active: 0, flagged: 0, folded: 0 }),
    [doc],
  );
  const curationMap = useMemo(
    () => new Map((doc?.curation ?? []).map((item) => [item.spanId, item])),
    [doc],
  );

  const rewritten = useMemo(() => (doc ? rewrittenExcludedLines(bodyText, doc) : []), [doc, bodyText]);

  const displayedHits = useMemo(() => {
    if (!doc || !selectedSpanId) return hits;
    if (hits.some((hit) => hit.span.spanId === selectedSpanId)) return hits;
    const span = doc.spans.find((item) => item.spanId === selectedSpanId);
    const annotation = doc.annotations.find((item) => item.spanId === selectedSpanId);
    if (!span || !annotation) return hits;
    const pool = doc.curation.find((item) => item.spanId === selectedSpanId)?.pool ?? 'active';
    return [{ span, annotation, pool, snippet: span.rawExcerpt.trim().slice(0, 180) }, ...hits];
  }, [doc, hits, selectedSpanId]);

  useEffect(() => {
    if (!selectedSpanId) return;
    const target = listRef.current?.querySelector(`[data-span-id="${selectedSpanId}"]`) as HTMLElement | null;
    target?.scrollIntoView?.({ block: 'center' });
  }, [selectedSpanId, displayedHits]);

  const updatePool = async (hit: EmrSpanSearchHit, nextPool: EmrSpanPool) => {
    const currentDoc = docRef.current;
    if (!currentDoc) return;
    const requestSeq = ++poolSeqRef.current;
    const sourceId = currentDoc.source.sourceId;
    setBusy(true);
    setMessage('');
    try {
      const reasonCode = nextPool === 'active' ? 'USER_PROMOTE' : 'USER_FOLD';
      const reasonLabel = nextPool === 'active' ? '사용자 보고서 편입' : '사용자 접기';
      await updateEmrSpanPoolSafe(
        caseId,
        sourceId,
        hit.span.spanId,
        nextPool,
        reasonCode,
        reasonLabel,
        'user',
      );
      if (poolSeqRef.current !== requestSeq) return;
      const latest = docRef.current;
      if (!latest || latest.source.caseId !== caseId || latest.source.sourceId !== sourceId) return;
      const curation = latest.curation.map((item) => item.spanId === hit.span.spanId
        ? { ...item, pool: nextPool, reasonCode, reasonLabel, promotedBy: 'user' as const, updatedAt: new Date().toISOString() }
        : item);
      const nextCounts = spanPoolCounts({ curation });
      const nextDoc: EmrIndexDocument = {
        ...latest,
        curation,
        stats: {
          ...latest.stats,
          activeCount: nextCounts.active,
          flaggedCount: nextCounts.flagged,
          foldedCount: nextCounts.folded,
        },
      };
      saveEmrIndexLocal(nextDoc);
      setDoc(nextDoc);
      setMessage(nextPool === 'active'
        ? '원문을 보고서에 포함했습니다.'
        : '제외 목록으로 옮겼습니다. 리뷰할 때 AI에게 보내지 않으므로, 이 문단에만 있는 약과 증상은 AI 검토에 반영되지 않습니다.');
    } catch {
      if (poolSeqRef.current === requestSeq) setMessage('저장하지 못해 바꾸지 않았습니다. 다시 시도해 주세요.');
    } finally {
      if (poolSeqRef.current === requestSeq) setBusy(false);
    }
  };

  return (
    <section className="emr-origin-back" aria-label="원문 · AI 반영 현황" data-case-id={caseId}>
      <div className="emr-origin-top">
        {showInlineBack && onBack && (
          <button type="button" className="emr-origin-back-btn" onClick={onBack}>
            <span aria-hidden="true">⇄</span> 보고서로 돌아가기
          </button>
        )}
        <p className="emr-origin-summary">
          {doc
            ? `AI가 원문에서 핵심 내용을 정리했습니다 · 반영 ${counts.active} · 확인 필요 ${counts.flagged} · 제외 ${counts.folded}`
            : 'AI가 원문을 정리하는 중입니다.'}
        </p>
      </div>
      <div className="emr-origin-tools">
        <input
          type="search"
          className="field-inp emr-origin-search"
          aria-label="원문 검색"
          placeholder="원문에서 검색 (예: 알레르기, AST, 타과 약물)"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="emr-origin-tabs" role="tablist" aria-label="반영 상태 필터">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter === tab.key}
              className={`emr-origin-tab is-${tab.key}`}
              onClick={() => setFilter(tab.key)}
            >
              {tab.label} {tab.key === 'all' ? counts.active + counts.flagged + counts.folded : counts[tab.key]}
            </button>
          ))}
        </div>
      </div>
      {message && <p className="emr-origin-note" role="status">{message}</p>}
      {rewritten.length > 0 && (
        <p className="emr-origin-note" role="note">
          제외한 문단을 고친 것으로 보이는 문장이 본문에 남아 있습니다. 리뷰할 때 전송되므로, 보내지 않으려면 본문에서 지우세요: “{rewritten[0].slice(0, 60)}”{rewritten.length > 1 ? ` 외 ${rewritten.length - 1}건` : ''}
        </p>
      )}
      {!doc && (
        <p className="emr-origin-note">
          {loading
            ? '원문을 불러오는 중입니다.'
            : '원문 인덱스가 없습니다. 본문에 EMR을 붙여넣으면 자동 보존됩니다.'}
        </p>
      )}
      {doc && (
        <ul className="emr-origin-list" aria-label="원문 항목 목록" ref={listRef}>
          {displayedHits.map((hit) => {
            const selected = selectedSpanId === hit.span.spanId;
            const reason = reasonFor(hit, curationMap);
            const text = hit.span.rawExcerpt.trim() || hit.snippet;
            const meta = [hit.span.eventDate, hit.span.dept].filter(Boolean).join(' · ');
            return (
              <li
                key={hit.span.spanId}
                className={`emr-origin-item is-${hit.pool}${selected ? ' is-selected' : ''}`}
                data-span-id={hit.span.spanId}
                data-pool={hit.pool}
                aria-current={selected ? 'true' : undefined}
              >
                <button
                  type="button"
                  className="emr-origin-row"
                  aria-label={`원문 항목: ${text.slice(0, 40)}`}
                  onClick={() => setSelectedSpanId(selected ? null : hit.span.spanId)}
                >
                  {reason && <span className="emr-origin-reason">{reason}</span>}
                  <span className="emr-origin-text">{text}</span>
                  {meta && <span className="emr-origin-meta">{meta}</span>}
                </button>
                {selected && (
                  <button
                    type="button"
                    className="emr-origin-toggle"
                    disabled={busy}
                    onClick={() => { void updatePool(hit, hit.pool === 'folded' ? 'active' : 'folded'); }}
                  >
                    {hit.pool === 'folded' ? '보고서에 포함' : '보고서에서 제외'}
                  </button>
                )}
              </li>
            );
          })}
          {displayedHits.length === 0 && (
            <li className="emr-origin-empty">표시할 원문 항목이 없습니다. 검색어나 필터를 바꿔 보세요.</li>
          )}
        </ul>
      )}
      {doc && hasMore && (
        <button
          type="button"
          className="btn-xs emr-origin-more"
          disabled={busy}
          onClick={() => setVisibleLimit((limit) => limit + 400)}
        >
          원문 항목 더 보기
        </button>
      )}
    </section>
  );
};
