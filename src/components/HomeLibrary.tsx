import React, { useMemo, useState } from 'react';
import type { AdrCase, DeskTheme } from '../types/adr';
import { Mascot } from './Mascot';
import {
  getCaseStepLabel,
  getDerivedDrug,
  getDerivedSeverityRank,
  isPlaceholderText,
} from '../domain/adrUpdate';
import { filterCasesBySearch } from '../utils/caseSearch';

interface HomeLibraryProps {
  cases: AdrCase[];
  theme?: DeskTheme;
  setTheme?: (t: DeskTheme) => void;
  onCreateNew: () => void;
  onOpenCase: (id: string) => void;
  onDeleteCase: (id: string) => void;
  onLoadSamples: () => void;
  onOpenModal: (modal: string, subTab?: string) => void;
}

export const HomeLibrary: React.FC<HomeLibraryProps> = ({
  cases,
  onCreateNew,
  onOpenCase,
  onDeleteCase,
  onLoadSamples,
  onOpenModal,
}) => {
  const [searchQ, setSearchQ] = useState('');
  const [sortMode, setSortMode] = useState<'date' | 'drug' | 'severity'>('date');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [folioPopPhase, setFolioPopPhase] = useState<'idle' | 'a' | 'b'>('idle');
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; title: string } | null>(null);

  const visibleCases = useMemo(
    () =>
      filterCasesBySearch(cases, searchQ).sort((a, b) => {
        if (sortMode === 'date') return b.dateSort.localeCompare(a.dateSort);
        if (sortMode === 'drug') {
          const da = getDerivedDrug(a) || 'ㅎ';
          const db = getDerivedDrug(b) || 'ㅎ';
          return da.localeCompare(db, 'ko');
        }
        return getDerivedSeverityRank(b) - getDerivedSeverityRank(a);
      }),
    [cases, searchQ, sortMode],
  );

  const isSearching = searchQ.trim().length > 0;
  let lastGroupKey = '';

  const previewCase =
    (previewId ? visibleCases.find((c) => c.id === previewId) : undefined) ?? visibleCases[0] ?? null;

  const previewTitle = previewCase ? previewCase.title || previewCase.shortLabel || '제목 없는 보고서' : '';
  const previewDrug = previewCase ? getDerivedDrug(previewCase) : '';
  const previewAdr = previewCase
    ? previewCase.adrRows.find((a) => !isPlaceholderText(a.term))?.term || ''
    : '';
  const previewStep = previewCase ? getCaseStepLabel(previewCase) : '';
  const previewDate = previewCase?.dateSort ? `${previewCase.dateSort.replaceAll('-', '. ')}.` : '';

  const triggerFolioPreview = (id: string, alwaysBounce: boolean) => {
    const changing = previewCase?.id !== id;
    setPreviewId(id);
    if (alwaysBounce || changing) {
      setFolioPopPhase((prev) => (prev === 'a' ? 'b' : 'a'));
    }
  };

  return (
    <div className="home-shell" data-testid="home-library">
      <header className="home-header">
        <div className="home-head-left">
          <div className="brand">
            <Mascot className="brand-mark" />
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
          <button type="button" className="util-link-btn" onClick={() => onOpenModal('settings', 'card')}>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4, verticalAlign: -2 }}>
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            설정
          </button>
        </div>
      </header>

      <main className="home-main">
        {previewCase && (
          <aside className="folio" aria-label="선택한 보고서 미리보기">
            <div
              className="folder"
              data-pop={folioPopPhase}
              role="button"
              tabIndex={0}
              aria-label={`${previewTitle} 열기`}
              onClick={() => onOpenCase(previewCase.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenCase(previewCase.id);
                }
              }}
            >
              <div className="sheet">
                <div className="sheet-meta">
                  <span>{previewCase.dept || ''}</span>
                  <div className="sheet-meta-right">
                    <span>{previewDate}</span>
                    <span className="sheet-status" data-step={previewStep}>{previewStep}</span>
                  </div>
                </div>
                <h2 id="paper-title">{previewTitle}</h2>
                <div className="sheet-info">
                  <span>의심 약물</span>
                  <b>{previewDrug || '미입력'}</b>
                  <span>이상반응</span>
                  <b>{previewAdr || '미입력'}</b>
                </div>
                <p className="sheet-detail">
                  {previewCase.detail.trim() || '작성된 본문이 없습니다.'}
                </p>
              </div>
              <div className="front">ADR Note</div>
            </div>
          </aside>
        )}

        <div className="home-toolbar">
          <div className="home-title-row">
            <h2>문서</h2>
            <span className="home-count" data-testid="home-doc-count">
              {isSearching ? `검색결과 ${visibleCases.length} / 전체 ${cases.length}건` : `${cases.length}건`}
            </span>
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
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </div>
            <span className="doc-new-label">새 문서</span>
          </button>

          {visibleCases.map((c) => {
            const docTitle = c.title || c.shortLabel || '제목 없는 보고서';
            const excerpt = c.detail.trim();
            const drugTag = getDerivedDrug(c);
            const adrTag = c.adrRows.find((a) => !isPlaceholderText(a.term))?.term || '';
            const stepLabel = getCaseStepLabel(c);
            const rank = getDerivedSeverityRank(c);
            const groupKey =
              sortMode === 'drug'
                ? drugTag || '약물 미지정'
                : sortMode === 'severity'
                  ? `중증도 G${rank}`
                  : '';
            const showGroup = Boolean(groupKey && groupKey !== lastGroupKey);
            if (groupKey) lastGroupKey = groupKey;
            const isPreviewing = previewCase?.id === c.id;

            return (
              <React.Fragment key={c.id}>
                {showGroup && (
                  <div className="home-group-chip" title={`정렬 기준: ${groupKey}`}>
                    {groupKey}
                  </div>
                )}
                <article
                  className={`doc-card ${isPreviewing ? 'is-previewing' : ''}`}
                  data-testid={`doc-card-${c.id}`}
                  onMouseEnter={() => triggerFolioPreview(c.id, true)}
                  onFocus={() => triggerFolioPreview(c.id, false)}
                >
                  <button
                    type="button"
                    className="doc-card-open"
                    onClick={() => onOpenCase(c.id)}
                  >
                    <div className="doc-card-preview">
                      <div className="doc-card-title">{docTitle}</div>
                      <span className="doc-card-step" data-step={stepLabel}>{stepLabel}</span>
                      <div className="doc-card-tags">
                        {drugTag && (
                          <span className="doc-card-tag" data-label="의심 약물">{drugTag}</span>
                        )}
                        {adrTag && (
                          <span className="doc-card-tag" data-label="이상반응">{adrTag}</span>
                        )}
                      </div>
                      <p className="doc-card-excerpt">
                        {excerpt || '작성된 본문이 없습니다.'}
                      </p>
                    </div>
                  </button>
                  <div className="doc-card-foot">
                    <span className="doc-card-meta">
                      <span style={{ whiteSpace: 'nowrap' }}>{c.dateSort}</span>
                      {c.dept ? <span style={{ display: 'block' }}>{c.dept}</span> : null}
                    </span>
                    <button
                      type="button"
                      className="doc-card-del"
                      aria-label={`${docTitle} 삭제`}
                      title="문서 삭제"
                      onClick={() => setConfirmDelete({ id: c.id, title: docTitle })}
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
              </React.Fragment>
            );
          })}
        </div>

        {isSearching && visibleCases.length === 0 && (
          <div className="home-empty-hint" data-testid="home-search-empty">
            <div>'{searchQ.trim()}'와 일치하는 문서가 없습니다. (0건)</div>
            <button
              type="button"
              className="btn-xs primary"
              style={{ marginTop: 8 }}
              onClick={() => setSearchQ('')}
            >
              검색어 지우기
            </button>
          </div>
        )}

        {cases.length === 0 && !isSearching && (
          <div className="home-empty-hint">
            저장된 문서가 없습니다. <b>새 문서</b>를 눌러 보고서를 시작하거나 예시 사례를 불러오세요.
          </div>
        )}
      </main>

      {confirmDelete && (
        <div
          className="modal-backdrop open"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmDelete(null);
          }}
        >
          <div className="modal confirm-dialog" role="dialog" aria-modal="true" aria-label="문서 삭제 확인">
            <div className="modal-head">
              <h3>문서 삭제 확인</h3>
              <button type="button" className="icon-xs" onClick={() => setConfirmDelete(null)}>✕</button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, lineHeight: 1.55, marginBottom: 14 }}>
                <b>{confirmDelete.title}</b> 문서를 삭제할까요? 삭제 후 8초 이내에 하단에서 실행 취소할 수 있습니다.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn-xs" onClick={() => setConfirmDelete(null)}>
                  취소
                </button>
                <button
                  type="button"
                  className="btn-xs primary"
                  style={{ background: 'var(--red)', borderColor: 'var(--red)' }}
                  onClick={() => {
                    const targetId = confirmDelete.id;
                    setConfirmDelete(null);
                    onDeleteCase(targetId);
                  }}
                >
                  삭제
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
