import React from 'react';

import type { AdrCase, ChatFieldJump, KaersCompletenessAudit, ReportConfig } from '../../types/adr';
import type { ReviewVerificationSummary } from '../../workspace/ai/reviewVerification';
import { computeSingleBendConnector, findJumpTargetElement, type JumpConnectorGeometry } from '../../utils/jumpConnector';
import { KAERS_AUDIT_STATUS_LABELS } from '../../utils/kaersAudit';
import { buildKaersReportText, kaersCopyWarnings } from '../../workspace/kaersReportText';
import { delay } from '../../utils/timing';
import { Mascot } from '../Mascot';

interface KaersTabPanelProps {
  curCase: AdrCase;
  audit: KaersCompletenessAudit;
  reportConfig?: Pick<ReportConfig, 'evalTools'>;
  reviewVerification?: ReviewVerificationSummary | null;
  onCopyText: (txt: string, msg: string) => void;
  onJumpToField?: (jump: ChatFieldJump) => void;
}

const WARNINGS_DEBOUNCE_MS = 250;

interface WarningInputs {
  id: string;
  rawEmr: string;
  originalDetail: string | undefined;
  detail: string;
  opinion: string;
  suspectRows: AdrCase['suspectRows'];
  concomRows: AdrCase['concomRows'];
  adrRows: AdrCase['adrRows'];
  meta: AdrCase['meta'];
  evalSummary: AdrCase['evalSummary'];
  editQuestionItems: AdrCase['editQuestionItems'];
  editQuestions: AdrCase['editQuestions'];
}

const warningInputsEqual = (a: WarningInputs, b: WarningInputs): boolean =>
  a.id === b.id
  && a.rawEmr === b.rawEmr
  && a.originalDetail === b.originalDetail
  && a.detail === b.detail
  && a.opinion === b.opinion
  && a.suspectRows === b.suspectRows
  && a.concomRows === b.concomRows
  && a.adrRows === b.adrRows
  && a.meta === b.meta
  && a.evalSummary === b.evalSummary
  && a.editQuestionItems === b.editQuestionItems
  && a.editQuestions === b.editQuestions;

/** 오른쪽 패널의 KAERS 탭. 제출 전 완성도를 확인하고 8개 탭의 내용을 복사한다. */
export const KaersTabPanel: React.FC<KaersTabPanelProps> = ({ curCase, audit, reportConfig, onCopyText, onJumpToField }) => {
  const [filter, setFilter] = React.useState<'gaps' | 'all'>('gaps');
  const [activeJump, setActiveJump] = React.useState<{ jump: ChatFieldJump; sourceEl: HTMLElement } | null>(null);
  const [jumpLine, setJumpLine] = React.useState<JumpConnectorGeometry | null>(null);
  React.useEffect(() => {
    setActiveJump(null);
  }, [curCase.id]);
  React.useEffect(() => {
    if (!activeJump) {
      setJumpLine(null);
      return;
    }
    const updateLine = () => {
      const targetEl = findJumpTargetElement(activeJump.jump);
      if (!targetEl) { setJumpLine(null); return; }
      const targetRect = targetEl.getBoundingClientRect();
      if (targetRect.bottom <= 0 || targetRect.top >= window.innerHeight) { setJumpLine(null); return; }
      setJumpLine(computeSingleBendConnector(activeJump.sourceEl.getBoundingClientRect(), targetRect));
    };
    updateLine();
    window.addEventListener('scroll', updateLine, true);
    window.addEventListener('resize', updateLine);
    return () => {
      window.removeEventListener('scroll', updateLine, true);
      window.removeEventListener('resize', updateLine);
    };
  }, [activeJump]);

  const gapItems = audit.items.filter((item) => item.status !== 'present');
  const visibleItems = filter === 'all' ? audit.items : gapItems;
  const tone = audit.requiredMissingCount > 0 ? 'danger' : gapItems.length === 0 ? 'ok' : 'warn';
  const report = React.useMemo(() => buildKaersReportText(curCase, reportConfig), [curCase, reportConfig]);
  const {
    id, rawEmr, originalDetail, detail, opinion,
    suspectRows, concomRows, adrRows, meta,
    evalSummary, editQuestionItems, editQuestions,
  } = curCase;
  const warningInputs = React.useMemo<WarningInputs>(
    () => ({
      id, rawEmr, originalDetail, detail, opinion,
      suspectRows, concomRows, adrRows, meta,
      evalSummary, editQuestionItems, editQuestions,
    }),
    [
      id, rawEmr, originalDetail, detail, opinion,
      suspectRows, concomRows, adrRows, meta,
      evalSummary, editQuestionItems, editQuestions,
    ],
  );
  const [warningsState, setWarningsState] = React.useState<{ caseId: string; items: string[] }>(() => ({
    caseId: curCase.id,
    items: kaersCopyWarnings(curCase),
  }));
  const computedInputsRef = React.useRef<WarningInputs>(warningInputs);
  const abortRef = React.useRef<AbortController | null>(null);
  const clearWarningTimer = React.useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);
  React.useEffect(() => {
    if (warningInputsEqual(computedInputsRef.current, warningInputs)) return undefined;
    clearWarningTimer();
    if (computedInputsRef.current.id !== warningInputs.id) {
      computedInputsRef.current = warningInputs;
      setWarningsState({ caseId: curCase.id, items: kaersCopyWarnings(curCase) });
      return undefined;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    void delay(WARNINGS_DEBOUNCE_MS, controller.signal).then(() => {
      if (controller.signal.aborted) return;
      abortRef.current = null;
      computedInputsRef.current = warningInputs;
      setWarningsState({ caseId: curCase.id, items: kaersCopyWarnings(curCase) });
    });
    return clearWarningTimer;
  }, [warningInputs, curCase, clearWarningTimer]);
  React.useEffect(() => clearWarningTimer, [clearWarningTimer]);
  const handleCopy = (txt: string, msg: string) => {
    if (!warningInputsEqual(computedInputsRef.current, warningInputs)) {
      clearWarningTimer();
      computedInputsRef.current = warningInputs;
      setWarningsState({ caseId: curCase.id, items: kaersCopyWarnings(curCase) });
    }
    onCopyText(txt, msg);
  };
  const warnings = warningsState.caseId === curCase.id ? warningsState.items : [];

  const showJump = (jump: ChatFieldJump) => (e: React.SyntheticEvent<HTMLElement>) => setActiveJump({ jump, sourceEl: e.currentTarget });
  const hideJump = (e: React.SyntheticEvent<HTMLElement>) => {
    const sourceEl = e.currentTarget;
    setActiveJump((prev) => (prev?.sourceEl === sourceEl ? null : prev));
  };

  return (
    <>
      <section className="card review-check-card" aria-label="KAERS / ICH E2B(R3) 보고 완성도 감사">
        <div className="review-check-head">
          <div className="review-check-hero">
            <Mascot className="speech-mascot" />
            <div className="review-check-hero-title">선생님, 아래 항목을 한 번 확인해 보세요</div>
          </div>
          <span className={`citation-badge ${tone === 'danger' ? 'fabricated' : tone === 'ok' ? 'ok' : 'mismatch'}`}>
            완성도 {audit.scorePercent}%
          </span>
        </div>
        <div className="review-check-sub">KAERS / ICH E2B(R3) 보고 완성도 · 제출 전 확인</div>

        <div className="kaers-progress-track" aria-hidden="true">
          <div className={`kaers-progress-fill ${tone}`} style={{ width: `${audit.scorePercent}%` }} />
        </div>

        <div className="kaers-audit-summary">
          <span className="kaers-stat"><span className="dot-ind green" />충족 {audit.presentCount}</span>
          <span className="kaers-stat"><span className="dot-ind amber" />부분 {audit.partialCount}</span>
          <span className="kaers-stat"><span className="dot-ind red" />누락 {audit.missingCount}</span>
          {audit.requiredMissingCount > 0 && (
            <span className="kaers-req-tag">필수 누락 {audit.requiredMissingCount}건</span>
          )}
        </div>

        <div className="kaers-audit-filters">
          <button type="button" className={`btn-xs ${filter === 'gaps' ? 'primary' : ''}`} onClick={() => setFilter('gaps')}>
            보완 필요 ({gapItems.length})
          </button>
          <button type="button" className={`btn-xs ${filter === 'all' ? 'primary' : ''}`} onClick={() => setFilter('all')}>
            전체 ({audit.items.length})
          </button>
        </div>

        {visibleItems.length > 0 ? (
          <div className="kaers-audit-list">
            {visibleItems.map((item) => {
              const statusMeta = KAERS_AUDIT_STATUS_LABELS[item.status];
              const jump = item.status !== 'present' ? item.jumpTarget : undefined;
              return (
                <div key={item.id} className="kaers-audit-item">
                  <div className="kaers-audit-top">
                    <div className="kaers-audit-title-group">
                      <span className={`kaers-status-dot ${item.status}`} aria-hidden="true" />
                      <span className="kaers-audit-code">{item.code}</span>
                      <span className="kaers-audit-name">{item.title}</span>
                      {item.required && <span className="kaers-req-tag">필수</span>}
                    </div>
                    <span className={`citation-badge ${statusMeta.badgeClass}`} data-status={item.status}>
                      {statusMeta.text}
                    </span>
                  </div>
                  <div className="kaers-audit-summary-txt">{item.summary}</div>
                  <div className="kaers-audit-foot-row">
                    <div className="kaers-audit-evidence">
                      근거 위치: {item.evidenceLocation}
                      {item.evidenceExcerpt ? ` · ${item.evidenceExcerpt}` : ''}
                    </div>
                    {jump && onJumpToField && (
                      <button
                        type="button"
                        className="btn-xs kaers-jump-btn"
                        aria-label={`${item.title} 이동`}
                        title={`${item.title} 이동`}
                        onMouseEnter={showJump(jump)}
                        onMouseLeave={hideJump}
                        onFocus={showJump(jump)}
                        onBlur={hideJump}
                        onClick={(e) => {
                          showJump(jump)(e);
                          onJumpToField(jump);
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                          <circle cx="12" cy="10" r="3" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="review-check-empty-ok">KAERS / E2B(R3) 보고 항목이 모두 충족되었습니다.</div>
        )}
        {gapItems.length === 0 && curCase.evalSummary.doubts.length === 0 && (
          <div className="review-check-empty-ok">제출 전 확인할 누락·보완 사항이 없습니다.</div>
        )}
      </section>

      <section className="card" aria-label="KAERS 8탭 복사">
        <div className="card-head">
          <div className="card-title"><span className="dot-ind blue" />KAERS 8탭 복사</div>
          <button type="button" className="btn-xs primary" onClick={() => handleCopy(report.allText, 'KAERS 1~8탭 전체를 복사했습니다.')}>
            전체 복사
          </button>
        </div>
        {warnings.length > 0 && (
          <div className="kaers-safety-banner" role="status">
            <strong>복사 전 확인:</strong> {warnings.join(' · ')}
          </div>
        )}
        <div className="kaers-copy-list">
          {report.sections.map((section) => (
            <div key={section.title} className="kaers-copy-row">
              <details>
                <summary>{section.title}</summary>
                <div className="kaers-copy-text">{section.text.trim() || '-'}</div>
              </details>
              <button type="button" className="btn-xs" aria-label={`${section.title} 복사`} onClick={() => handleCopy(section.text, section.copiedMessage)}>
                복사
              </button>
            </div>
          ))}
        </div>
      </section>

      {jumpLine && (
        <svg className="kaers-jump-connector" aria-hidden="true">
          <polyline points={jumpLine.points} />
          <circle cx={jumpLine.startX} cy={jumpLine.startY} r="2.5" />
          <circle cx={jumpLine.endX} cy={jumpLine.endY} r="3.5" />
        </svg>
      )}
    </>
  );
};
