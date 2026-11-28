import React, { useEffect, useRef, useState } from 'react';
import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
  kpicUrl,
} from '../constants/kaers';
import type { AdrCase, ReportConfig, WorkflowStep } from '../types/adr';
import { formatDateDigits, formatMeddraKoCode } from '../utils/ruleEngine';

interface A4WorkspaceProps {
  curCase: AdrCase;
  curStep: WorkflowStep;
  setStep: (s: WorkflowStep) => void;
  showRuby: boolean;
  setShowRuby: (v: boolean) => void;
  reportConfig: ReportConfig;
  onUpdateCase: (updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  onOpenReportConfig: () => void;
  onOpenEvidence: () => void;
  onOpenKaers: () => void;
  onParsePatientInfo: () => void;
  onFetchLiveLiterature: () => void;
  onCopyText: (txt: string, msg: string) => void;
}

export const A4Workspace: React.FC<A4WorkspaceProps> = ({
  curCase,
  curStep,
  setStep,
  showRuby,
  setShowRuby,
  reportConfig,
  onUpdateCase,
  onOpenReportConfig,
  onOpenEvidence,
  onOpenKaers,
  onParsePatientInfo,
  onFetchLiveLiterature,
  onCopyText,
}) => {
  const [metaPopOpen, setMetaPopOpen] = useState(false);
  const [customKey, setCustomKey] = useState('');
  const [customVal, setCustomVal] = useState('');
  const composingRef = useRef(false);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const opinionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (titleRef.current && document.activeElement !== titleRef.current) {
      if (titleRef.current.textContent !== curCase.title) {
        titleRef.current.textContent = curCase.title;
      }
    }
  }, [curCase.id, curCase.title]);

  useEffect(() => {
    if (detailRef.current && document.activeElement !== detailRef.current) {
      if (detailRef.current.textContent !== curCase.detail) {
        detailRef.current.textContent = curCase.detail;
      }
    }
  }, [curCase.id, curCase.detail]);

  useEffect(() => {
    if (opinionRef.current && document.activeElement !== opinionRef.current) {
      if (opinionRef.current.textContent !== curCase.opinion) {
        opinionRef.current.textContent = curCase.opinion;
      }
    }
  }, [curCase.id, curCase.opinion]);

  useEffect(() => {
    if (titleRef.current) titleRef.current.textContent = curCase.title;
    if (detailRef.current) detailRef.current.textContent = curCase.detail;
    if (opinionRef.current) opinionRef.current.textContent = curCase.opinion;
    // Reset DOM text unconditionally when switching cases.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curCase.id]);

  const visibleMeta = curCase.meta
    .map((m, idx) => ({ ...m, idx }))
    .filter((m) => reportConfig.showRegNo || m.k !== '등록번호');

  const activeRuleCount = (reportConfig.customRules || []).filter((r) => r.enabled).length;
  const blankMode = curCase.isBlank && curStep < 3;

  const sheetClasses = [
    'a4-sheet',
    blankMode ? 'blank-mode' : '',
    blankMode && !curCase.showMeta ? 'hide-meta' : '',
    blankMode && !curCase.showOpinion ? 'hide-opinion' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const addMetaField = (k: string, v: string) => {
    onUpdateCase((prev) => {
      const has = prev.meta.some((m) => m.k === k);
      const nextMeta = has
        ? prev.meta.map((m) => (m.k === k ? { ...m, v } : m))
        : [...prev.meta, { k, v }];
      return { ...prev, showMeta: true, meta: nextMeta };
    });
    setMetaPopOpen(false);
  };

  return (
    <section className="doc-pane" id="docPane">
      <div className="step-bar-card">
        <div className="step-pills">
          {([1, 2, 3] as WorkflowStep[]).map((st, i) => (
            <React.Fragment key={st}>
              {i > 0 && <span className="step-arrow">→</span>}
              <button
                type="button"
                className={`step-pill ${curStep === st ? 'active' : curStep > st ? 'done' : ''}`}
                onClick={() => setStep(st)}
              >
                {st === 1 ? '① 쓰기' : st === 2 ? '② 첨삭' : '③ 리뷰'}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="step-cta-group">
          <button type="button" className="btn-ghost-sm" onClick={onOpenReportConfig}>
            양식 · 의견 설정
          </button>
          {curStep >= 2 && (
            <button
              type="button"
              className={`ruby-switch ${showRuby ? 'on' : ''}`}
              onClick={() => setShowRuby(!showRuby)}
            >
              <span className="sw-track"><span className="sw-knob" /></span>
              <span>글 위 제안</span>
            </button>
          )}
          <button
            type="button"
            className="btn-primary-sm"
            onClick={() => {
              if (curStep < 3) setStep((curStep + 1) as WorkflowStep);
              else setStep(3);
            }}
          >
            {curStep === 1 ? '② 첨삭 실행 →' : curStep === 2 ? '③ 리뷰 실행 →' : '재검토 실행 ↻'}
          </button>
        </div>
      </div>

      <article className={sheetClasses} id="a4Sheet">
        <div className="blank-helper-bar">
          <button type="button" className="btn-xs" onClick={() => onUpdateCase((p) => ({ ...p, showMeta: !p.showMeta }))}>+ 환자 정보</button>
          <button type="button" className="btn-xs" onClick={() => onUpdateCase((p) => ({ ...p, showOpinion: !p.showOpinion }))}>+ 검토의견</button>
        </div>

        <div className="a4-doc-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              ref={titleRef}
              className="a4-doc-title"
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="제목 없음 (바로 본문만 자유롭게 작성해도 됩니다)"
              onBlur={(e) => {
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== curCase.title) onUpdateCase((p) => ({ ...p, title: txt }));
              }}
            />
            <div className="a4-doc-sub">의약품안전나라(KAERS) 보고 연계 · 핵심 요약 표 &amp; 직접 편집 워크시트</div>
          </div>
          <div className="a4-doc-date">작성일 {curCase.dateSort}</div>
        </div>

        {/* 1. 환자 정보 */}
        {reportConfig.sections.patient && (
          <div className="a4-sec" data-asec="patient">
            <div className="a4-sec-head">
              <div className="a4-sec-title">1. 환자 정보</div>
              <div className="a4-sec-tools">
                <div className="meta-add-wrap">
                  <button type="button" className="btn-xs" onClick={() => setMetaPopOpen(!metaPopOpen)}>+ 항목 추가</button>
                  {metaPopOpen && (
                    <div className="meta-add-pop open">
                      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 5 }}>자주 쓰는 항목</div>
                      <div className="meta-preset-grid">
                        {[
                          ['최초보고일', '2026-05-22'],
                          ['증상발현일', '2026-05-21'],
                          ['과거력', '특이사항 입력'],
                          ['알레르기력', '없음'],
                          ['등록번호', '2405-8831'],
                        ].map(([k, v]) => (
                          <button key={k} type="button" className="btn-xs" onClick={() => addMetaField(k, v)}>{k}</button>
                        ))}
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input className="field-inp" placeholder="항목명" value={customKey} onChange={(e) => setCustomKey(e.target.value)} style={{ width: 80, padding: '4px 6px', fontSize: 11 }} />
                        <input className="field-inp" placeholder="내용" value={customVal} onChange={(e) => setCustomVal(e.target.value)} style={{ flex: 1, padding: '4px 6px', fontSize: 11 }} />
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() => {
                            if (customKey.trim()) {
                              addMetaField(customKey.trim(), customVal.trim() || '입력');
                              setCustomKey('');
                              setCustomVal('');
                            }
                          }}
                        >
                          추가
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <button type="button" className="btn-xs" onClick={onParsePatientInfo}>본문 정리</button>
                <button type="button" className="btn-xs" onClick={onOpenReportConfig}>항목 선택</button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl">
                <tbody>
                  {visibleMeta.length === 0 ? (
                    <tr><td style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>등록된 항목 없음 — 상단 [+ 항목 추가] 또는 [본문 정리]를 누르세요.</td></tr>
                  ) : (
                    Array.from({ length: Math.ceil(visibleMeta.length / 2) }, (_, ri) => {
                      const a = visibleMeta[ri * 2];
                      const b = visibleMeta[ri * 2 + 1];
                      return (
                        <tr key={ri}>
                          <th style={{ width: '15%' }}>{a.k}</th>
                          <td style={{ width: '35%' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                              <span
                                contentEditable
                                suppressContentEditableWarning
                                spellCheck={false}
                                style={{ flex: 1, outline: 'none', fontWeight: 700 }}
                                onBlur={(e) => {
                                  const v = e.currentTarget.innerText.trim();
                                  onUpdateCase((p) => ({
                                    ...p,
                                    meta: p.meta.map((m, idx) => (idx === a.idx ? { ...m, v } : m)),
                                  }));
                                }}
                              >
                                {a.v}
                              </span>
                              <button
                                type="button"
                                className="tbl-del-btn"
                                onClick={() => onUpdateCase((p) => ({ ...p, meta: p.meta.filter((_, idx) => idx !== a.idx) }))}
                              >
                                ×
                              </button>
                            </div>
                          </td>
                          {b ? (
                            <>
                              <th style={{ width: '15%' }}>{b.k}</th>
                              <td style={{ width: '35%' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                                  <span
                                    contentEditable
                                    suppressContentEditableWarning
                                    spellCheck={false}
                                    style={{ flex: 1, outline: 'none', fontWeight: 700 }}
                                    onBlur={(e) => {
                                      const v = e.currentTarget.innerText.trim();
                                      onUpdateCase((p) => ({
                                        ...p,
                                        meta: p.meta.map((m, idx) => (idx === b.idx ? { ...m, v } : m)),
                                      }));
                                    }}
                                  >
                                    {b.v}
                                  </span>
                                  <button
                                    type="button"
                                    className="tbl-del-btn"
                                    onClick={() => onUpdateCase((p) => ({ ...p, meta: p.meta.filter((_, idx) => idx !== b.idx) }))}
                                  >
                                    ×
                                  </button>
                                </div>
                              </td>
                            </>
                          ) : (
                            <>
                              <th style={{ width: '15%' }} />
                              <td style={{ width: '35%' }} />
                            </>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 2. 이상반응 */}
        {reportConfig.sections.adr && (
          <div className="a4-sec a4-sec-kaers" data-asec="adr">
            <div className="a4-sec-head">
              <div className="a4-sec-title">2. 이상반응</div>
              <div className="a4-sec-tools">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    onUpdateCase((p) => ({
                      ...p,
                      adrRows: [
                        ...p.adrRows,
                        { term: '이상반응 입력', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' },
                      ],
                    }))
                  }
                >
                  + 이상반응 행 추가
                </button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    <th style={{ width: '22%' }}>이상반응명</th>
                    <th style={{ width: 92 }}>발현일</th>
                    <th style={{ width: 92 }}>종료일</th>
                    <th style={{ width: '15%' }}>회복여부(결과)</th>
                    <th style={{ width: '16%' }}>중대성</th>
                    <th>조치 · 처치</th>
                    <th style={{ width: 22 }} />
                  </tr>
                </thead>
                <tbody>
                  {curCase.adrRows.map((r, i) => (
                    <tr key={i}>
                      <td>
                        <b>{formatMeddraKoCode(r.term, r.meddra)}</b>
                        {r.timeNote && (
                          <>
                            <br />
                            <span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{r.timeNote}</span>
                          </>
                        )}
                      </td>
                      <td>
                        <input
                          className="date-mask-inp"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="____-__-__"
                          value={r.startDate}
                          onChange={(e) => {
                            const v = formatDateDigits(e.target.value);
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, startDate: v } : x)) }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="date-mask-inp"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="____-__-__"
                          value={r.endDate}
                          onChange={(e) => {
                            const v = formatDateDigits(e.target.value);
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, endDate: v } : x)) }));
                          }}
                        />
                      </td>
                      <td>
                        <select
                          className="cell-sel"
                          value={r.outcome}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, outcome: v } : x)) }));
                          }}
                        >
                          {KAERS_OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </td>
                      <td>
                        <select
                          className="cell-sel"
                          value={r.sae}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, sae: v } : x)) }));
                          }}
                        >
                          {KAERS_SAE_OPTS.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </td>
                      <td
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck={false}
                        onBlur={(e) => {
                          const v = e.currentTarget.innerText.trim();
                          onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.map((x, idx) => (idx === i ? { ...x, action: v } : x)) }));
                        }}
                      >
                        {r.action}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          className="tbl-del-btn"
                          onClick={() => onUpdateCase((p) => ({ ...p, adrRows: p.adrRows.filter((_, idx) => idx !== i) }))}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. 상세내용 */}
        {reportConfig.sections.detail && (
          <div className="a4-sec" data-asec="detail">
            <div className="a4-sec-head">
              <div className="a4-sec-title">3. 상세내용</div>
              <div className="a4-sec-tools">
                <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  {reportConfig.detailStyle === 'timeline' ? '시간대별 정리형' : '일반 서술형'} · {reportConfig.showRegNo ? '등록번호 포함' : '등록번호 제외'}
                </span>
                <button type="button" className="ico-btn" onClick={() => onCopyText(curCase.detail, '상세내용을 복사했습니다.')} title="상세내용 복사">
                  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                </button>
              </div>
            </div>
            <div
              ref={detailRef}
              className={`a4-editor ${curStep >= 2 && showRuby && curCase.fixes.length > 0 ? 'ruby-active' : ''}`}
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="빈 A4 용지입니다. 환자 경과·투약 시각·증상 등을 자유롭게 바로 쓰거나 왼쪽 AI 도우미에게 작성을 맡기세요."
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                onUpdateCase((p) => ({ ...p, detail: txt, customDetailEdited: true }));
              }}
              onInput={(e) => {
                if (composingRef.current) return;
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                onUpdateCase((p) => ({ ...p, detail: txt, customDetailEdited: true }));
              }}
              onBlur={(e) => {
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== curCase.detail) {
                  onUpdateCase((p) => ({ ...p, detail: txt, customDetailEdited: true }), true);
                }
              }}
            />
          </div>
        )}

        {/* 4. 검토의견 */}
        {reportConfig.sections.opinion && (
          <div className="a4-sec a4-sec-opinion" data-asec="opinion">
            <div className="a4-sec-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <div className="a4-sec-title">4. 검토의견</div>
                {activeRuleCount > 0 && (
                  <button type="button" className="rule-badge-pill" onClick={onOpenReportConfig}>
                    자유 규칙 {activeRuleCount}개 적용중
                  </button>
                )}
              </div>
              <div className="a4-sec-tools">
                <button type="button" className="btn-xs" onClick={onOpenReportConfig}>평가도구 · 의견 · 자유 규칙</button>
                <button type="button" className="ico-btn" onClick={() => onCopyText(curCase.opinion, '검토의견을 복사했습니다.')} title="검토의견 복사">
                  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                </button>
              </div>
            </div>
            <div
              ref={opinionRef}
              data-testid="opinion-editor"
              className="a4-editor opinion-box"
              contentEditable
              suppressContentEditableWarning
              spellCheck={false}
              data-placeholder="리뷰 실행 후 선택한 평가 도구 및 항목에 맞춰 검토의견이 생성됩니다."
              onBlur={(e) => {
                const txt = e.currentTarget.innerText ?? e.currentTarget.textContent ?? '';
                if (txt !== curCase.opinion) {
                  onUpdateCase((p) => ({ ...p, opinion: txt, customOpinionEdited: true }), true);
                }
              }}
            />
          </div>
        )}

        {/* 5. 의심의약품 */}
        {reportConfig.sections.suspect && (
          <div className="a4-sec a4-sec-kaers" data-asec="suspect" data-testid="sec-suspect">
            <div className="a4-sec-head">
              <div className="a4-sec-title">
                5. 의심의약품 <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ink-muted)' }}>(KAERS 수치: 20mg정 40mg 1일 2회 → 용량 2 · 횟수 2 · 간격 0.5)</span>
              </div>
              <div className="a4-sec-tools">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    onUpdateCase((p) => ({
                      ...p,
                      suspectRows: [
                        ...p.suspectRows,
                        { drug: '의심약명', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1', startDate: '', endDate: '', indication: '투여 목적 입력', meddraCode: '', action: '투여중지', rechallenge: '재투여하지 않음', lot: '' },
                      ],
                    }))
                  }
                >
                  + 의심약 추가
                </button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl" style={{ minWidth: 650 }}>
                <thead>
                  <tr>
                    <th style={{ width: '17%' }}>의심의약품 (함량·경로)</th>
                    <th style={{ width: 42, textAlign: 'center' }}>용량</th>
                    <th style={{ width: 32, textAlign: 'center' }}>횟수</th>
                    <th style={{ width: 46, textAlign: 'center' }}>투여간격</th>
                    <th style={{ width: 82 }}>시작일</th>
                    <th style={{ width: 82 }}>종료일</th>
                    <th style={{ width: '13%' }}>투여 목적</th>
                    <th style={{ width: '12%' }}>투여 조치</th>
                    <th style={{ width: '15%' }}>재투여 여부</th>
                    <th style={{ width: 20 }} />
                  </tr>
                </thead>
                <tbody>
                  {curCase.suspectRows.map((r, i) => (
                    <tr key={i}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{r.drug}</div>
                        <a className="drug-kpic-link" href={kpicUrl(r.kpicQuery || r.drug)} target="_blank" rel="noopener noreferrer">
                          약학정보원 상세 ↗
                        </a>
                      </td>
                      <td>
                        <div className="dose-num">{r.dose}</div>
                        {r.doseNote && <div className="dose-sub">({r.doseNote})</div>}
                      </td>
                      <td className="dose-num">{r.freq}</td>
                      <td className="dose-num">{r.interval}</td>
                      <td>
                        <input
                          className="date-mask-inp"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="____-__-__"
                          value={r.startDate}
                          onChange={(e) => {
                            const v = formatDateDigits(e.target.value);
                            onUpdateCase((p) => ({ ...p, suspectRows: p.suspectRows.map((x, idx) => (idx === i ? { ...x, startDate: v } : x)) }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="date-mask-inp"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder="____-__-__"
                          value={r.endDate}
                          onChange={(e) => {
                            const v = formatDateDigits(e.target.value);
                            onUpdateCase((p) => ({ ...p, suspectRows: p.suspectRows.map((x, idx) => (idx === i ? { ...x, endDate: v } : x)) }));
                          }}
                        />
                      </td>
                      <td><b>{formatMeddraKoCode(r.indication, r.meddraCode)}</b></td>
                      <td>
                        <select
                          aria-label={`의심약 투여 조치 ${i}`}
                          className="cell-sel"
                          value={r.action}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, suspectRows: p.suspectRows.map((x, idx) => (idx === i ? { ...x, action: v } : x)) }));
                          }}
                        >
                          {KAERS_DRUG_ACTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </td>
                      <td>
                        <select
                          aria-label={`의심약 재투여 여부 ${i}`}
                          className="cell-sel"
                          value={r.rechallenge}
                          onChange={(e) => {
                            const v = e.target.value;
                            onUpdateCase((p) => ({ ...p, suspectRows: p.suspectRows.map((x, idx) => (idx === i ? { ...x, rechallenge: v } : x)) }));
                          }}
                        >
                          {KAERS_RECHALLENGE_OPTS.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <button type="button" className="tbl-del-btn" onClick={() => onUpdateCase((p) => ({ ...p, suspectRows: p.suspectRows.filter((_, idx) => idx !== i) }))}>×</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 6. 병용의약품 */}
        {reportConfig.sections.concom && (
          <div className="a4-sec a4-sec-kaers" data-asec="concom">
            <div className="a4-sec-head">
              <div className="a4-sec-title">6. 병용의약품</div>
              <div className="a4-sec-tools">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    onUpdateCase((p) => ({
                      ...p,
                      concomRows: [
                        ...p.concomRows,
                        { drug: '병용약명', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1', startDate: '', endDate: '', indication: '투여 목적 입력', meddraCode: '', action: '해당사항 없음', note: '' },
                      ],
                    }))
                  }
                >
                  + 병용약 추가
                </button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl" style={{ minWidth: 650 }}>
                <thead>
                  <tr>
                    <th style={{ width: '17%' }}>병용의약품 (함량·경로)</th>
                    <th style={{ width: 42, textAlign: 'center' }}>용량</th>
                    <th style={{ width: 32, textAlign: 'center' }}>횟수</th>
                    <th style={{ width: 46, textAlign: 'center' }}>투여간격</th>
                    <th style={{ width: 82 }}>시작일</th>
                    <th style={{ width: 82 }}>종료일</th>
                    <th style={{ width: '13%' }}>투여 목적</th>
                    <th style={{ width: '12%' }}>투여 조치</th>
                    <th>비고 (감별 사유)</th>
                    <th style={{ width: 20 }} />
                  </tr>
                </thead>
                <tbody>
                  {curCase.concomRows.length === 0 ? (
                    <tr><td colSpan={10} style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>병용의약품 없음 (+ 병용약 추가)</td></tr>
                  ) : (
                    curCase.concomRows.map((r, i) => (
                      <tr key={i}>
                        <td>
                          <div style={{ fontWeight: 700 }}>{r.drug}</div>
                          <a className="drug-kpic-link" href={kpicUrl(r.kpicQuery || r.drug)} target="_blank" rel="noopener noreferrer">
                            약학정보원 상세 ↗
                          </a>
                        </td>
                        <td>
                          <div className="dose-num">{r.dose}</div>
                          {r.doseNote && <div className="dose-sub">({r.doseNote})</div>}
                        </td>
                        <td className="dose-num">{r.freq}</td>
                        <td className="dose-num">{r.interval}</td>
                        <td>
                          <input
                            className="date-mask-inp"
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="____-__-__"
                            value={r.startDate}
                            onChange={(e) => {
                              const v = formatDateDigits(e.target.value);
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, startDate: v } : x)) }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="date-mask-inp"
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="____-__-__"
                            value={r.endDate}
                            onChange={(e) => {
                              const v = formatDateDigits(e.target.value);
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, endDate: v } : x)) }));
                            }}
                          />
                        </td>
                        <td><b>{formatMeddraKoCode(r.indication, r.meddraCode)}</b></td>
                        <td>
                          <select
                            className="cell-sel"
                            value={r.action}
                            onChange={(e) => {
                              const v = e.target.value;
                              onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.map((x, idx) => (idx === i ? { ...x, action: v } : x)) }));
                            }}
                          >
                            {KAERS_DRUG_ACTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        </td>
                        <td>{r.note}</td>
                        <td style={{ textAlign: 'center' }}>
                          <button type="button" className="tbl-del-btn" onClick={() => onUpdateCase((p) => ({ ...p, concomRows: p.concomRows.filter((_, idx) => idx !== i) }))}>×</button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 7. 참고 문헌 */}
        {reportConfig.sections.refs && (
          <div className="a4-sec a4-sec-kaers" data-asec="refs">
            <div className="a4-sec-head">
              <div className="a4-sec-title">
                7. 참고 문헌 <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ink-muted)' }}>(1순위: 약학정보원 → 2순위: FDA · LiverTox)</span>
              </div>
              <div className="a4-sec-tools">
                <button type="button" className="btn-xs" onClick={onFetchLiveLiterature}>실시간 문헌 조회 ↻</button>
                <button type="button" className="btn-xs" onClick={onOpenEvidence}>상세 근거표</button>
              </div>
            </div>
            <div className="tbl-scroll">
              <table className="a4-tight-tbl">
                <thead>
                  <tr>
                    <th style={{ width: '23%' }}>성분 · 출처 우선순위</th>
                    <th style={{ width: '19%' }}>공식 문헌 링크</th>
                    <th>근거 요약 및 인용문</th>
                  </tr>
                </thead>
                <tbody>
                  {curCase.evidence.map((r, i) => (
                    <tr key={i}>
                      <td><b>{r.drug}</b><br /><span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{r.role}</span></td>
                      <td>
                        <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700 }}>{r.sourceLabel}</a>
                        <br /><span style={{ fontSize: 10, color: 'var(--green)' }}>{r.status}</span>
                      </td>
                      <td style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{r.quote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </article>

      <div className="a4-footer" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn-primary-sm" onClick={onOpenKaers}>KAERS 8탭 도우미</button>
      </div>
    </section>
  );
};
