import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  EmrIndexDocument,
  EmrSpan,
  EmrSpanPool,
  EmrSpanSearchHit,
} from '../../types/emrIndex';
import {
  POOL_LABELS,
  RISK_SIGNAL_LABELS,
  spanPoolCounts,
} from '../../domain/emrIndex/index';
import { saveEmrIndexLocal } from '../../domain/emrIndex/index';
import {
  indexEmrSafe,
  loadEmrIndexSafe,
  searchEmrSpansSafe,
  updateEmrSpanPoolSafe,
} from '../../services/tauri/emr';

export interface EmrSourceDrawerProps {
  caseId: string;
  rawText?: string;
  doc?: EmrIndexDocument | null;
  primaryDept?: string;
  referenceDate?: string;
  initialOpen?: boolean;
  /** 외부(표 스팬 칩·채팅·리뷰 카드)에서 지정한 스팬으로 열고 스크롤·하이라이트한다. */
  focusSpanId?: string | null;
  focusSpanNonce?: number;
  /** 원문 풀 편입 등 외부 갱신을 문서에 다시 반영한다. */
  refreshKey?: number;
  onPromoteSpan?: (span: EmrSpan, hit?: EmrSpanSearchHit) => void;
  onFoldSpan?: (span: EmrSpan, hit?: EmrSpanSearchHit) => void;
  onJumpToSpan?: (span: EmrSpan, offset?: number) => void;
}

const POOL_TABS: Array<{ key: EmrSpanPool; label: string }> = [
  { key: 'active', label: '활성' },
  { key: 'flagged', label: '검토 후보' },
  { key: 'folded', label: '접힘' },
];

function hitsFromSpans(doc: EmrIndexDocument, pool: EmrSpanPool | 'all', limit = 60): EmrSpanSearchHit[] {
  const annotations = new Map(doc.annotations.map((item) => [item.spanId, item]));
  const curation = new Map(doc.curation.map((item) => [item.spanId, item]));
  return doc.spans
    .filter((span) => pool === 'all' || (curation.get(span.spanId)?.pool ?? 'active') === pool)
    .slice(0, limit)
    .map((span) => ({
      span,
      annotation: annotations.get(span.spanId)!,
      pool: curation.get(span.spanId)?.pool ?? 'active',
      snippet: span.rawExcerpt.trim().slice(0, 180),
    }));
}

/**
 * 비파괴 원문 풀 드로어: 활성/검토후보/접힘 스팬을 FTS5로 검색·필터하고
 * 1클릭 보고서 편입/접기와 `[S0041]` 원문 오프셋 점프를 제공한다.
 */
export const EmrSourceDrawer: React.FC<EmrSourceDrawerProps> = ({
  caseId,
  rawText,
  doc: docProp,
  primaryDept,
  referenceDate,
  initialOpen = true,
  focusSpanId = null,
  focusSpanNonce,
  refreshKey,
  onPromoteSpan,
  onFoldSpan,
  onJumpToSpan,
}) => {
  const [open, setOpen] = useState(initialOpen);
  const [doc, setDoc] = useState<EmrIndexDocument | null>(docProp ?? null);
  const [query, setQuery] = useState('');
  const [pool, setPool] = useState<EmrSpanPool | 'all'>('all');
  const [hits, setHits] = useState<EmrSpanSearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selectedSpan, setSelectedSpan] = useState<EmrSpan | null>(null);
  const spanListRef = useRef<HTMLUListElement | null>(null);
  const lastFocusTokenRef = useRef('');

  const refreshDoc = useCallback(async (next?: EmrIndexDocument | null) => {
    const raw = rawText ?? '';
    let loaded = next ?? await loadEmrIndexSafe(caseId);
    if (loaded && rawText !== undefined && loaded.source.rawText !== raw) loaded = null;
    if (!loaded && raw.trim()) {
      loaded = await indexEmrSafe(caseId, raw, { primaryDept, referenceDate });
    }
    if (loaded) {
      saveEmrIndexLocal(loaded);
      setDoc(loaded);
      return loaded;
    }
    setDoc(null);
    return null;
  }, [caseId, rawText, primaryDept, referenceDate]);

  useEffect(() => {
    if (!open) return;
    const raw = rawText ?? '';
    if (docProp && (rawText === undefined || docProp.source.rawText === raw)) {
      saveEmrIndexLocal(docProp);
      setDoc(docProp);
      return;
    }
    if (doc && doc.source.caseId === caseId && (rawText === undefined || doc.source.rawText === raw)) return;
    void refreshDoc(null);
  }, [open, caseId, rawText, docProp, doc, refreshDoc]);

  useEffect(() => {
    if (!refreshKey) return;
    void refreshDoc(null);
  }, [refreshKey, refreshDoc]);

  useEffect(() => {
    setSelectedSpan(null);
    lastFocusTokenRef.current = '';
  }, [caseId]);

  const selectSpan = (sourceDoc: EmrIndexDocument | null, spanId: string) => {
    if (!sourceDoc) return;
    const span = sourceDoc.spans.find((item) => item.spanId === spanId) ?? null;
    setSelectedSpan(span);
    setMessage(span ? '' : `원문 스팬 ${spanId}을(를) 찾지 못했습니다.`);
  };

  useEffect(() => {
    if (!focusSpanId) return;
    const token = `${focusSpanId}:${focusSpanNonce ?? 0}`;
    if (lastFocusTokenRef.current === token) return;
    lastFocusTokenRef.current = token;
    setOpen(true);
    setQuery('');
    setPool('all');
    const raw = rawText ?? '';
    if (!doc || doc.source.caseId !== caseId || (rawText !== undefined && doc.source.rawText !== raw)) {
      void refreshDoc(null).then((loaded) => selectSpan(loaded, focusSpanId));
      return;
    }
    selectSpan(doc, focusSpanId);
  }, [focusSpanId, focusSpanNonce, caseId, rawText, doc, refreshDoc]);

  useEffect(() => {
    if (!open || !doc) return;
    let cancelled = false;
    const loadHits = async () => {
      if (query.trim()) {
        const found = await searchEmrSpansSafe(caseId, query.trim(), pool, 50);
        if (!cancelled) setHits(found.length > 0 || doc.source.rawText ? found : []);
        if (!cancelled && found.length === 0) setHits(hitsFromSpans(doc, pool).filter((hit) =>
          hit.span.rawExcerpt.toLowerCase().includes(query.trim().toLowerCase())));
      } else {
        if (!cancelled) setHits(hitsFromSpans(doc, pool));
      }
    };
    void loadHits();
    return () => { cancelled = true; };
  }, [open, doc, query, pool, caseId]);

  const counts = useMemo(() => (doc ? spanPoolCounts(doc) : { active: 0, flagged: 0, folded: 0 }), [doc]);

  const displayedHits = useMemo(() => {
    if (!doc || !selectedSpan) return hits;
    if (hits.some((hit) => hit.span.spanId === selectedSpan.spanId)) return hits;
    const annotation = doc.annotations.find((item) => item.spanId === selectedSpan.spanId);
    if (!annotation) return hits;
    const spanPool = doc.curation.find((item) => item.spanId === selectedSpan.spanId)?.pool ?? 'active';
    return [{ span: selectedSpan, annotation, pool: spanPool, snippet: selectedSpan.rawExcerpt.trim().slice(0, 180) }, ...hits];
  }, [doc, hits, selectedSpan]);

  useEffect(() => {
    if (!open || !selectedSpan) return;
    const target = spanListRef.current?.querySelector(`[data-span-id="${selectedSpan.spanId}"]`) as HTMLElement | null;
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selectedSpan, displayedHits]);

  const updatePool = async (hit: EmrSpanSearchHit, nextPool: EmrSpanPool, reasonCode: string, reasonLabel: string) => {
    if (!doc) return;
    setBusy(true);
    setMessage('');
    try {
      await updateEmrSpanPoolSafe(
        caseId,
        doc.source.sourceId,
        hit.span.spanId,
        nextPool,
        reasonCode,
        reasonLabel,
        'user',
      );
      const updated: EmrIndexDocument = {
        ...doc,
        curation: doc.curation.map((item) => item.spanId === hit.span.spanId
          ? { ...item, pool: nextPool, reasonCode, reasonLabel, promotedBy: 'user', updatedAt: new Date().toISOString() }
          : item),
      };
      const nextCounts = spanPoolCounts(updated);
      const nextDoc = {
        ...updated,
        stats: {
          ...updated.stats,
          activeCount: nextCounts.active,
          flaggedCount: nextCounts.flagged,
          foldedCount: nextCounts.folded,
        },
      };
      saveEmrIndexLocal(nextDoc);
      setDoc(nextDoc);
      setMessage(
        nextPool === 'active'
          ? `${hit.span.spanId} 원문을 보고서에 편입했습니다.`
          : `${hit.span.spanId} 원문을 접기 풀에 보관했습니다.`,
      );
      if (nextPool === 'active') onPromoteSpan?.(hit.span, hit);
      else onFoldSpan?.(hit.span, hit);
    } finally {
      setBusy(false);
    }
  };

  const jumpTo = (span: EmrSpan) => {
    setSelectedSpan(span);
    onJumpToSpan?.(span, span.charStart);
  };

  return (
    <section className="emr-source-drawer" aria-label="원문 풀 드로어" data-case-id={caseId}>
      <div className="emr-source-drawer-head">
        <button
          type="button"
          className="btn-xs"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          원문 풀 {open ? '접기' : '펼치기'}
        </button>
        <span className="emr-source-counts" aria-label="원문 풀 개수">
          활성 {counts.active} · 검토 후보 {counts.flagged} · 접힘 {counts.folded}
        </span>
      </div>
      {open && (
        <div className="emr-source-drawer-body">
          <div className="emr-pool-tabs" role="tablist" aria-label="원문 풀 필터">
            <button
              type="button"
              role="tab"
              aria-selected={pool === 'all'}
              className={`btn-xs${pool === 'all' ? ' active' : ''}`}
              onClick={() => setPool('all')}
            >
              전체 {counts.active + counts.flagged + counts.folded}
            </button>
            {POOL_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={pool === tab.key}
                className={`btn-xs${pool === tab.key ? ' active' : ''}`}
                onClick={() => setPool(tab.key)}
              >
                {tab.label} {counts[tab.key]}
              </button>
            ))}
          </div>
          <div className="emr-pool-search">
            <input
              type="search"
              className="field-inp"
              aria-label="원문 풀 FTS5 검색"
              placeholder="원문에서 검색 (예: 알레르기, AST, 타과 약물)"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className="btn-xs"
              onClick={() => { void refreshDoc(null); }}
              disabled={busy}
            >
              새로고침
            </button>
          </div>
          {message && <p className="a4-writing-note" role="status">{message}</p>}
          {!doc && (
            <p className="a4-writing-note">
              {rawText?.trim() ? '원문을 인덱싱하는 중입니다.' : '원문 인덱스가 없습니다. 본문에 EMR을 붙여넣으면 자동 보존됩니다.'}
            </p>
          )}
          {doc && (
            <>
              <ul className="emr-span-list" aria-label="원문 스팬 목록" ref={spanListRef}>
                {displayedHits.map((hit) => {
                  const signals = hit.annotation.riskSignals;
                  const focused = selectedSpan?.spanId === hit.span.spanId;
                  return (
                    <li
                      key={hit.span.spanId}
                      className={`emr-span-item pool-${hit.pool}${focused ? ' is-selected' : ''}`}
                      data-span-id={hit.span.spanId}
                      aria-current={focused ? 'true' : undefined}
                      style={focused ? { outline: '2px solid var(--accent, #2563eb)', background: 'var(--accent-soft, #eff6ff)' } : undefined}
                    >
                      <div className="emr-span-top">
                        <button
                          type="button"
                          className="span-jump-btn"
                          aria-label={`원문 오프셋 점프 [${hit.span.spanId}]`}
                          onClick={() => jumpTo(hit.span)}
                        >
                          [{hit.span.spanId}]
                        </button>
                        <span className="emr-pool-badge">{POOL_LABELS[hit.pool]}</span>
                        <span className="emr-span-meta">
                          {hit.span.docType} · {hit.span.sectionKind}
                          {hit.span.eventDate ? ` · ${hit.span.eventDate}` : ''}
                          {hit.span.dept ? ` · ${hit.span.dept}` : ''}
                        </span>
                      </div>
                      <p className="emr-span-snippet">{hit.snippet}</p>
                      <div className="emr-span-tags">
                        {hit.annotation.polarity !== 'affirmed' && (
                          <span className="emr-tag">{hit.annotation.polarity}</span>
                        )}
                        {hit.annotation.temporality !== 'current' && (
                          <span className="emr-tag">{hit.annotation.temporality}</span>
                        )}
                        {hit.annotation.adminStatus !== 'unknown' && (
                          <span className="emr-tag">{hit.annotation.adminStatus}</span>
                        )}
                        {signals.map((signal) => (
                          <span key={signal} className="emr-tag is-risk">{RISK_SIGNAL_LABELS[signal]}</span>
                        ))}
                      </div>
                      <div className="emr-span-actions">
                        {hit.pool !== 'active' && (
                          <button
                            type="button"
                            className="btn-xs primary"
                            disabled={busy}
                            onClick={() => { void updatePool(hit, 'active', 'USER_PROMOTE', '사용자 보고서 편입'); }}
                          >
                            보고서에 편입
                          </button>
                        )}
                        {hit.pool !== 'folded' && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={busy}
                            onClick={() => { void updatePool(hit, 'folded', 'USER_FOLD', '사용자 접기'); }}
                          >
                            접기
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
                {displayedHits.length === 0 && (
                  <li className="emr-span-empty">검색 결과가 없습니다. 다른 용어로 검색하거나 전체 풀을 확인하세요.</li>
                )}
              </ul>
              {selectedSpan && (
                <div className="emr-span-preview" role="region" aria-label={`원문 스팬 [${selectedSpan.spanId}]`}>
                  <div className="emr-span-preview-head">
                    <strong>[{selectedSpan.spanId}]</strong>
                    <span>offset {selectedSpan.charStart}–{selectedSpan.charEnd}</span>
                    <span>line {selectedSpan.lineStart}–{selectedSpan.lineEnd}</span>
                  </div>
                  <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{selectedSpan.rawExcerpt}</pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};

export default EmrSourceDrawer;
