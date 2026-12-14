import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type MeddraStatus } from '../services/tauri/meddra';
import type { AdrCase, DeskTheme, EvaluationProfile, PolicyMode } from '../types/adr';
import { getEvaluationSelectionValue, POLICY_MODE_LABELS, PROFILE_SELECT_PREFIX } from '../utils/reportConfig';
import { Mascot } from './Mascot';

interface TopHeaderProps {
  theme?: DeskTheme;
  setTheme?: (t: DeskTheme) => void;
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
  evaluationProfiles?: EvaluationProfile[];
  activeEvaluationProfileId?: string | null;
  onSelectEvaluationProfile?: (profileId: string) => void;
  onOpenModal: (modal: string, subTab?: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onRestore: () => void;
  onSaveToast: () => void;
  meddraCount: number;
  meddraStatus?: MeddraStatus;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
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
  evaluationProfiles = [],
  activeEvaluationProfileId = null,
  onSelectEvaluationProfile,
  onOpenModal,
  onUndo,
  onRedo,
  onRestore,
  onSaveToast,
  meddraCount,
  meddraStatus,
}) => {
  const [popOpen, setPopOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [sortMode, setSortMode] = useState<'date' | 'patient' | 'drug' | 'severity'>('date');
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const pickerBtnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!popOpen) return;
    const syncPosition = () => {
      const btn = pickerBtnRef.current;
      const pop = popRef.current;
      if (!btn || !pop) return;
      const rect = btn.getBoundingClientRect();
      const width = pop.offsetWidth || 410;
      const left = Math.max(12, Math.min(Math.round(rect.left), window.innerWidth - width - 12));
      setPopPos({ top: Math.round(rect.bottom + 6), left });
    };
    syncPosition();
    window.addEventListener('resize', syncPosition);
    return () => window.removeEventListener('resize', syncPosition);
  }, [popOpen]);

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
    <header className="top-shell" ref={headerRef}>
      <div className="row-util">
        <div className="util-left">
          <div className="brand">
            <Mascot className="brand-mark" />
            <span>ADR Note</span>
          </div>
          <span className="sep-v" />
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
        </div>
      </div>

      <div className="row-actions">
        <div className="actions-left">
          {!chatOpen && (
            <button type="button" className="ribbon-btn" onClick={toggleChat}>
              <Mascot className="chat-heading-mascot" />
              AI 도우미
            </button>
          )}
          <button type="button" className="ribbon-btn" onClick={onNewBlank}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><line x1="12" y1="18" x2="12" y2="12" /><line x1="9" y1="15" x2="15" y2="15" /></svg>
            + 새 보고서
          </button>
          <button type="button" className="ribbon-btn" onClick={() => onOpenModal('ref', 'wiki')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></svg>
            참고자료 · 사전
          </button>
          <button type="button" className="ribbon-btn" onClick={() => onOpenModal('rules')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16v16H4z" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>
            평가 방식 · 규칙
          </button>
        </div>

        <div className="actions-right">
          <button
            ref={pickerBtnRef}
            type="button"
            className="case-picker-btn"
            onClick={() => setPopOpen(!popOpen)}
            title={curCase.title.trim() || curCase.shortLabel}
          >
            <span className="case-date-chip">{curCase.dateBadge}</span>
            <span className="case-chip-title">{curCase.title.trim() || curCase.shortLabel}</span>
            <span>▾</span>
          </button>

          <select
            aria-label="평가 방식"
            className="policy-select"
            value={getEvaluationSelectionValue(policy, evaluationProfiles, activeEvaluationProfileId)}
            onChange={(e) => {
              const value = e.target.value;
              if (value.startsWith(PROFILE_SELECT_PREFIX)) {
                onSelectEvaluationProfile?.(value.slice(PROFILE_SELECT_PREFIX.length));
                return;
              }
              onChangePolicy(value as PolicyMode);
            }}
          >
            <option value="clinical">평가 방식: {POLICY_MODE_LABELS.clinical}</option>
            <option value="strict">평가 방식: {POLICY_MODE_LABELS.strict}</option>
            {evaluationProfiles.map((profile) => (
              <option key={profile.id} value={`${PROFILE_SELECT_PREFIX}${profile.id}`}>
                평가 방식: {profile.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="meddra-badge"
            onClick={() => onOpenModal('ref', 'meddra')}
            title={
              meddraStatus && meddraStatus.totalCount > 0
                ? `MedDRA 임포트 · 관리 (한국어 ${meddraStatus.koCount.toLocaleString()}건 · 영문 ${meddraStatus.enCount.toLocaleString()}건)`
                : 'MedDRA 임포트 · 관리'
            }
          >
            {meddraCount > 0 ? `MedDRA ${meddraCount.toLocaleString()}건` : 'MedDRA'}
          </button>

          <button
            type="button"
            id="btnToggleRight"
            className={`ribbon-btn ${rightOpen ? 'active' : ''}`}
            onClick={toggleRight}
            title="오른쪽 분석·검토 패널 접기/펼치기"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" /></svg>
            분석 패널
          </button>
        </div>
      </div>

      {popOpen && (
        <div
          ref={popRef}
          className="case-popover open"
          id="popCases"
          style={popPos ? { top: popPos.top, left: popPos.left, right: 'auto' } : undefined}
        >
          <input
            className="case-pop-search"
            placeholder="환자명, 등록번호, 의심약물, 증상으로 검색…"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
          />
          <div className="case-sort-pills">
            {(
              [
                ['date', '날짜순'],
                ['patient', '환자별'],
                ['drug', '의심약별'],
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
          <div className="case-list">
            {filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`case-item ${c.id === curCase.id ? 'active' : ''}`}
                onClick={() => {
                  onSelectCase(c.id);
                  setPopOpen(false);
                }}
              >
                <div className="case-item-top">
                  <span className="case-item-title" title={c.title.trim() || c.shortLabel}>
                    {c.title.trim() || c.shortLabel}
                  </span>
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
          <div style={{ borderTop: '1px solid var(--line)', marginTop: 8, paddingTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{cases.length}건</span>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                onLoadSamples();
                setPopOpen(false);
              }}
            >
              예시 사례 불러오기
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
