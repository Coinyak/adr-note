import React, { useState } from 'react';
import type { AdrCase, DeskTheme } from '../types/adr';

interface HomeLibraryProps {
  cases: AdrCase[];
  theme: DeskTheme;
  setTheme: (t: DeskTheme) => void;
  onCreateNew: () => void;
  onOpenCase: (id: string) => void;
  onDeleteCase: (id: string) => void;
  onLoadSamples: () => void;
  onOpenModal: (modal: string, subTab?: string) => void;
}

export const HomeLibrary: React.FC<HomeLibraryProps> = ({
  cases,
  theme,
  setTheme,
  onCreateNew,
  onOpenCase,
  onDeleteCase,
  onLoadSamples,
  onOpenModal,
}) => {
  const [searchQ, setSearchQ] = useState('');
  const [sortMode, setSortMode] = useState<'date' | 'drug' | 'severity'>('date');

  const visibleCases = cases
    .filter((c) => {
      if (!searchQ.trim()) return true;
      const hay = [
        c.title,
        c.shortLabel,
        c.patientName,
        c.suspectedDrug,
        c.dept,
        c.detail,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(searchQ.trim().toLowerCase());
    })
    .slice()
    .sort((a, b) => {
      if (sortMode === 'date') return b.dateSort.localeCompare(a.dateSort);
      if (sortMode === 'drug') return a.suspectedDrug.localeCompare(b.suspectedDrug);
      return b.severityRank - a.severityRank;
    });

  return (
    <div className="home-shell" data-testid="home-library">
      <header className="home-header">
        <div className="home-head-left">
          <div className="brand">
            <span className="brand-mark">Rx</span>
            <span>ADR Note</span>
          </div>
          <input
            aria-label="문서 검색"
            className="home-search"
            placeholder="문서 제목, 약물, 증상 검색…"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
          />
        </div>
        <div className="util-right">
          <button type="button" className="util-link-btn" onClick={() => onOpenModal('ref', 'wiki')}>
            참고자료 · 사전
          </button>
          <button type="button" className="util-link-btn" onClick={() => onOpenModal('settings', 'detailed')}>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4, verticalAlign: -2 }}>
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            설정
          </button>
          <span className="sep-v" />
          <div className="theme-sw" title="배경 톤">
            {(['clean', 'warm', 'sage'] as DeskTheme[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-label={`테마 ${t}`}
                className={`theme-dot ${theme === t ? 'active' : ''}`}
                data-t={t}
                onClick={() => setTheme(t)}
              />
            ))}
          </div>
        </div>
      </header>

      <main className="home-main">
        <div className="home-toolbar">
          <div className="home-title-row">
            <h2>문서</h2>
            <span className="home-count">{cases.length}건</span>
          </div>
          <div className="home-toolbar-actions">
            <div className="case-sort-pills" style={{ marginBottom: 0 }}>
              {(
                [
                  ['date', '최신순'],
                  ['drug', '약물별'],
                  ['severity', '심각도순'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`sort-pill ${sortMode === k ? 'active' : ''}`}
                  onClick={() => setSortMode(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <button type="button" className="btn-xs" onClick={onLoadSamples}>
              예시 사례 불러오기
            </button>
          </div>
        </div>

        <div className="home-grid">
          <button
            type="button"
            className="doc-card doc-card-new"
            data-testid="home-new-doc"
            onClick={onCreateNew}
          >
            <div className="doc-new-box">
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </div>
            <span className="doc-new-label">새 문서</span>
          </button>

          {visibleCases.map((c) => {
            const docTitle = c.title || c.shortLabel || '제목 없는 보고서';
            const excerpt = c.detail.trim();
            return (
              <article key={c.id} className="doc-card" data-testid={`doc-card-${c.id}`}>
                <button
                  type="button"
                  className="doc-card-open"
                  onClick={() => onOpenCase(c.id)}
                >
                  <div className="doc-card-preview">
                    <div className="doc-card-title">{docTitle}</div>
                    <p className="doc-card-excerpt">
                      {excerpt || '작성된 본문이 없습니다.'}
                    </p>
                    {(c.suspectedDrug || c.adrRows[0]?.term) && (
                      <div className="doc-card-tags">
                        {c.suspectedDrug && <span className="doc-card-tag">{c.suspectedDrug}</span>}
                        {c.adrRows[0]?.term && <span className="doc-card-tag">{c.adrRows[0].term}</span>}
                      </div>
                    )}
                  </div>
                </button>
                <div className="doc-card-foot">
                  <span className="doc-card-meta">
                    {c.dateSort}
                    {c.dept ? ` · ${c.dept}` : ''}
                  </span>
                  <button
                    type="button"
                    className="doc-card-del"
                    aria-label={`${docTitle} 삭제`}
                    title="문서 삭제"
                    onClick={() => onDeleteCase(c.id)}
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6" />
                      <path d="M14 11v6" />
                    </svg>
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        {cases.length === 0 && (
          <div className="home-empty-hint">
            저장된 문서가 없습니다. 왼쪽 위 <b>새 문서</b>를 눌러 보고서를 시작하거나 예시 사례를 불러오세요.
          </div>
        )}
      </main>
    </div>
  );
};
