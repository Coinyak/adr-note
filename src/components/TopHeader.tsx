import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { AdrCase, DeskTheme, PolicyMode } from '../types/adr';

const caseSortOptions = [
  { value: 'date', label: '날짜순' },
  { value: 'patient', label: '환자별' },
  { value: 'drug', label: '의심약별' },
  { value: 'severity', label: '심각도순' },
] as const;

interface TopHeaderProps {
  theme: DeskTheme;
  setTheme: (t: DeskTheme) => void;
  autosaveOn: boolean;
  setAutosaveOn: (v: boolean) => void;
  chatOpen: boolean;
  toggleChat: () => void;
  rightOpen: boolean;
  toggleRight: () => void;
  cases: AdrCase[];
  curCase: AdrCase;
  onSelectCase: (id: string) => void;
  onLoadSamples: () => void;
  onNewBlank: () => void;
  onGoHome: () => void;
  policy: PolicyMode;
  onChangePolicy: (p: PolicyMode) => void;
  onOpenModal: (modal: string, subTab?: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onRestore: () => void;
  onSaveToast: () => void;
  meddraCount: number;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  theme,
  setTheme,
  autosaveOn,
  setAutosaveOn,
  chatOpen,
  toggleChat,
  rightOpen,
  toggleRight,
  cases,
  curCase,
  onSelectCase,
  onLoadSamples,
  onNewBlank,
  onGoHome,
  policy,
  onChangePolicy,
  onOpenModal,
  onUndo,
  onRedo,
  onRestore,
  onSaveToast,
  meddraCount,
}) => {
  const [popOpen, setPopOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [sortMode, setSortMode] = useState<string>('date');
  const headerRef = useRef<HTMLElement | null>(null);
  const casePickerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!popOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setPopOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPopOpen(false);
        casePickerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popOpen]);

  const filtered = cases
    .filter((c) => {
      if (!searchQ.trim()) return true;
      const hay = [c.patientName, c.regNo, c.suspectedDrug, c.shortLabel, c.dept].join(' ').toLowerCase();
      return hay.includes(searchQ.trim().toLowerCase());
    })
    .slice()
    .sort((a, b) => {
      if (sortMode === 'date') return b.dateSort.localeCompare(a.dateSort);
      if (sortMode === 'patient') return a.patientName.localeCompare(b.patientName, 'ko');
      if (sortMode === 'drug') return a.suspectedDrug.localeCompare(b.suspectedDrug);
      return b.severityRank - a.severityRank;
    });

  return (
    <header className="top-shell" ref={headerRef} data-astryx-theme="neutral">
      <div className="row-util">
        <div className="util-left">
          <button
            type="button"
            className="util-link-btn"
            onClick={onGoHome}
            title="문서 목록으로 돌아가기"
          >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4, verticalAlign: -2 }}>
              <polyline points="15 18 9 12 15 6" />
            </svg>
            문서 목록
          </button>
          <span className="sep-v" />
          <div className="brand">
            <span className="brand-mark">Rx</span>
            <span>ADR Note</span>
          </div>
          <button type="button" className="util-icon-btn" title="저장 (Ctrl+S)" onClick={onSaveToast}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><polyline points="17 21 17 13 7 13 7 21" /><polyline points="7 3 7 8 15 8" /></svg>
          </button>
          <button type="button" className="util-icon-btn" title="실행 취소" onClick={onUndo}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 14 4 9 9 4" /><path d="M20 20v-7a4 4 0 0 0-4-4H4" /></svg>
          </button>
          <button type="button" className="util-icon-btn" title="다시 실행" onClick={onRedo}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 14 20 9 15 4" /><path d="M4 20v-7a4 4 0 0 1 4-4h12" /></svg>
          </button>
          <button type="button" className="util-icon-btn" title="원본 복원" onClick={onRestore}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><polyline points="3 3 3 8 8 8" /></svg>
          </button>
          <span className="sep-v" />
          <button
            type="button"
            className={`autosave-pill ${autosaveOn ? '' : 'off'}`}
            aria-pressed={autosaveOn}
            onClick={() => setAutosaveOn(!autosaveOn)}
          >
            <span className="autosave-dot" />
            <span>자동 저장</span>
          </button>
        </div>

        <div className="util-right">
          <button
            type="button"
            className="util-link-btn"
            onClick={() => onOpenModal('settings', 'card')}
            title="설정"
          >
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
                aria-pressed={theme === t}
                className={`theme-dot ${theme === t ? 'active' : ''}`}
                data-t={t}
                onClick={() => setTheme(t)}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="row-actions">
        <div className="actions-left">
          {!chatOpen && (
            <button type="button" className="ribbon-btn" onClick={toggleChat}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
              AI 도우미
            </button>
          )}
          <Button
            label="+ 새 보고서"
            variant="primary"
            onClick={onNewBlank}
            icon={<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>}
          >
            새 보고서
          </Button>
          <Button
            label="KAERS 8탭"
            variant="ghost"
            onClick={() => onOpenModal('kaers')}
            icon={<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 9v12" /></svg>}
          />
          <Button
            label="참고자료 · 사전"
            variant="ghost"
            onClick={() => onOpenModal('ref', 'wiki')}
            icon={<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></svg>}
          />
        </div>

        <div className="actions-right">
          <button
            ref={casePickerRef}
            type="button"
            className="case-picker-btn"
            aria-expanded={popOpen}
            aria-controls={popOpen ? 'popCases' : undefined}
            onClick={() => setPopOpen(!popOpen)}
          >
            <span className="case-date-chip">{curCase.dateBadge}</span>
            <span className="case-picker-label">{curCase.shortLabel}</span>
            <span aria-hidden="true">▾</span>
          </button>

          <select
            className="policy-select"
            aria-label="인과성 평가 정책"
            value={policy}
            onChange={(e) => onChangePolicy(e.target.value as PolicyMode)}
          >
            <option value="clinical">정책: 임상 실무형</option>
            <option value="strict">정책: 규제 감사형</option>
            <option value="academic">정책: 교육·연구형</option>
          </select>

          <button
            type="button"
            className="meddra-badge"
            onClick={() => onOpenModal('ref', 'meddra')}
            title="MedDRA 임포트 · 관리"
          >
            {meddraCount > 0 ? `MedDRA ${meddraCount.toLocaleString()}건` : 'MedDRA'}
          </button>

          <button
            type="button"
            id="btnToggleRight"
            className={`ribbon-btn ${rightOpen ? 'active' : ''}`}
            aria-pressed={rightOpen}
            onClick={toggleRight}
            title="오른쪽 분석·검토 패널 접기/펼치기"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" /></svg>
            분석 패널
          </button>
        </div>
      </div>

      {popOpen && (
        <div className="case-popover open" id="popCases">
          <TextInput
            type="search"
            label="사례 검색"
            isLabelHidden
            hasAutoFocus
            containerClassName="case-search-field"
            placeholder="환자명, 등록번호, 의심약물, 증상으로 검색…"
            value={searchQ}
            onChange={setSearchQ}
          />
          <SegmentedControl
            className="case-sort-control"
            value={sortMode}
            onChange={setSortMode}
            label="사례 정렬"
            size="sm"
          >
            {caseSortOptions.map(({ value, label }) => (
              <SegmentedControlItem key={value} value={value} label={label} />
            ))}
          </SegmentedControl>
          <div className="case-list">
            {filtered.length === 0 && <p className="case-list-empty">일치하는 사례가 없습니다.</p>}
            {filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`case-item ${c.id === curCase.id ? 'active' : ''}`}
                onClick={() => {
                  onSelectCase(c.id);
                  setPopOpen(false);
                  casePickerRef.current?.focus();
                }}
              >
                <div className="case-item-top">
                  <span className="case-item-title">{c.shortLabel}</span>
                  <span className="case-date-chip">{c.dateSort}</span>
                </div>
                <div className="case-item-meta">
                  <span>환자: {c.patientName || '미입력'} ({c.regNo || '-'})</span>
                  <span>과: {c.dept || '-'}</span>
                  <span>중증도: G{c.severityRank}</span>
                </div>
              </button>
            ))}
          </div>
          <div className="case-pop-footer">
            <span>{filtered.length}건</span>
            <Button
              label="예시 사례 불러오기"
              size="sm"
              onClick={() => {
                onLoadSamples();
                setPopOpen(false);
                casePickerRef.current?.focus();
              }}
            />
          </div>
        </div>
      )}
    </header>
  );
};
