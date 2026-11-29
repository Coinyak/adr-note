import React from 'react';
import { BUILTIN_MEDICAL_TERMS } from '../constants/kaers';
import type { AdrCase, ReportConfig, WorkflowStep } from '../types/adr';
import { detectForbiddenAbbrsLocal, formatMeddraKoCode } from '../utils/ruleEngine';

interface RightPanelProps {
  curCase: AdrCase;
  curStep: WorkflowStep;
  reportConfig: ReportConfig;
  customDict: string[];
  editBusy?: boolean;
  editStatusMsg?: string;
  reviewBusy?: boolean;
  reviewError?: string;
  pendingStepConfirm?: { targetStep: WorkflowStep; label: string } | null;
  onConfirmStepJump?: () => void;
  onDismissStepJump?: () => void;
  setStep: (s: WorkflowStep) => void;
  onClose: () => void;
  onRunEdit: () => void;
  onRunReview: () => void;
  onOpenReportConfig: () => void;
  onOpenEvalModal: (tab: 'who' | 'kor' | 'naranjo' | 'ctcae') => void;
  onOpenRefModal: (tab: string) => void;
  onApplyFix: (id: string) => void;
  onUndoFix: (id: string) => void;
  onApplyAllFixes: () => void;
  onUndoAllFixes: () => void;
  onApplyProposal: (id: string) => void;
  onRejectProposal: (id: string) => void;
  onAddDictWord: (id: string) => void;
  onApplySafeAbbr: (orig: string, safe: string) => void;
  onAskDoubt: (txt: string) => void;
  onToggleDoubt: (id: string) => void;
  onApplyMeddraTerm: (term: string, code: string) => void;
  onCopyText: (txt: string, msg: string) => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  curCase,
  curStep,
  reportConfig,
  customDict,
  editBusy = false,
  editStatusMsg = '',
  reviewBusy = false,
  reviewError = '',
  pendingStepConfirm = null,
  onConfirmStepJump,
  onDismissStepJump,
  setStep,
  onClose,
  onRunEdit,
  onRunReview,
  onOpenReportConfig,
  onOpenEvalModal,
  onOpenRefModal,
  onApplyFix,
  onUndoFix,
  onApplyAllFixes,
  onUndoAllFixes,
  onApplyProposal,
  onRejectProposal,
  onAddDictWord,
  onApplySafeAbbr,
  onAskDoubt,
  onToggleDoubt,
  onApplyMeddraTerm,
  onCopyText,
}) => {
  const fullText = `${curCase.detail} ${curCase.opinion}`;
  const kopsWarns = detectForbiddenAbbrsLocal(fullText);
  const stdTerms = BUILTIN_MEDICAL_TERMS.filter((t) => fullText.includes(t.term));
  const proposals = (curCase.pendingProposals || []).filter((p) => !p.rejected);
  const unresolvedFixCount = curCase.fixes.filter((f) => !f.applied && !f.dictAdded).length;
  const unresolvedPropCount = proposals.filter((p) => !p.applied).length;
  const totalUnresolved = unresolvedFixCount + unresolvedPropCount + kopsWarns.length;
  const hasAnyApplied =
    curCase.fixes.some((f) => f.applied) || proposals.some((p) => p.applied);

  const titleLabel =
    curStep === 1 ? '① 작성 가이드' : curStep === 2 ? '② 첨삭 · 표준 용어' : '③ 인과성 · 문헌 리뷰';

  return (
    <aside className="right-pane" id="rightPane">
      <div className="chat-head">
        <div className="chat-head-title">{titleLabel}</div>
        <div className="chat-head-btns">
          <button type="button" className="icon-xs" title="오른쪽 분석 패널 접기" onClick={onClose}>✕</button>
        </div>
      </div>

      <div className="right-pane-body" id="rightPaneBody">
        {pendingStepConfirm && (
          <div className="card" style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              {pendingStepConfirm.label} 단계로 이동할까요?
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn-xs primary" onClick={onConfirmStepJump}>
                {pendingStepConfirm.label}(으)로 이동
              </button>
              <button type="button" className="btn-xs" onClick={onDismissStepJump}>
                유지
              </button>
            </div>
          </div>
        )}

        {curStep === 1 && (
          <div className="card">
            <div className="card-head">
              <div className="card-title"><span className="dot-ind blue" />① 쓰기</div>
            </div>
            <p style={{ fontSize: 12, color: 'var(--ink-soft)', lineHeight: 1.55, marginBottom: 10 }}>
              본문을 작성하거나 AI 도우미에 EMR을 붙여넣으세요.
            </p>
            <button
              type="button"
              className="btn-primary-sm"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setStep(2);
                if (curCase.detail.trim() && curCase.fixes.length === 0) onRunEdit();
              }}
            >
              ② 첨삭으로 →
            </button>
          </div>
        )}

        {curStep === 2 && (
          <>
            <div className="card">
              <div className="card-head">
                <div className="card-title">
                  <span className="dot-ind blue" />
                  ② 첨삭 ({curCase.fixes.length + proposals.length}건)
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn-xs primary"
                    disabled={editBusy}
                    onClick={onRunEdit}
                  >
                    {editBusy ? '첨삭 중…' : '첨삭 실행'}
                  </button>
                  <button type="button" className="btn-xs" onClick={() => onOpenRefModal('dict')}>
                    예외 단어 ({customDict.length})
                  </button>
                </div>
              </div>

              {(curCase.fixes.length > 0 || proposals.length > 0) && (
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                  <button
                    type="button"
                    className="btn-xs primary"
                    disabled={unresolvedFixCount + unresolvedPropCount === 0}
                    onClick={onApplyAllFixes}
                  >
                    모두 적용 ({unresolvedFixCount + unresolvedPropCount})
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={!hasAnyApplied}
                    onClick={onUndoAllFixes}
                  >
                    모두 되돌리기
                  </button>
                </div>
              )}

              {editStatusMsg ? (
                <div style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.45 }}>
                  {editStatusMsg}
                </div>
              ) : (
                kopsWarns.length === 0 &&
                curCase.fixes.length === 0 &&
                proposals.length === 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    검토할 첨삭 제안이 없습니다. 상단 [첨삭 실행]으로 오타·임상 표현을 검사하세요.
                  </div>
                )
              )}
            </div>

            {kopsWarns.map((w) => (
              <div key={w.orig} className="fix-card" style={{ borderColor: 'var(--red)', background: 'var(--red-bg)' }}>
                <div className="fix-head">
                  <div className="fix-title"><span className="dot-ind red" /><span>오류 유발 금지약어 경고 (KOPS·ISMP)</span></div>
                </div>
                <div className="fix-orig" style={{ color: 'var(--ink)' }}>감지된 표기: <b>"{w.orig}"</b></div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{w.reason}</div>
                <button type="button" className="btn-xs primary" onClick={() => onApplySafeAbbr(w.orig, w.safe)}>
                  안전 표기 "{w.safe}"(으)로 치환
                </button>
              </div>
            ))}

            {curCase.fixes.map((fx) => {
              const done = fx.applied || fx.dictAdded;
              return (
                <div key={fx.id} className={`fix-card ${done ? 'done' : ''}`}>
                  <div className="fix-head">
                    <div className="fix-title"><span className={`dot-ind ${fx.type === 'spell' ? 'blue' : 'amber'}`} /><span>{fx.typeLabel}</span></div>
                    <span className="fix-state">{fx.applied ? '반영됨 ✓' : fx.dictAdded ? '사전 제외 ✓' : '검토 필요'}</span>
                  </div>
                  <div className="fix-orig">원문: "{fx.orig}"</div>
                  <div className="fix-btns">
                    {!done ? (
                      <>
                        <button type="button" className="fix-sugg" onClick={() => onApplyFix(fx.id)}>{fx.sugg} (적용)</button>
                        {fx.type === 'spell' && <button type="button" className="btn-xs" onClick={() => onAddDictWord(fx.id)}>의학사전 추가</button>}
                      </>
                    ) : (
                      <button type="button" className="btn-xs" onClick={() => onUndoFix(fx.id)}>↶ 되돌리기</button>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{fx.desc}</div>
                </div>
              );
            })}

            {proposals.map((sp) => (
              <div key={sp.id} className={`fix-card ${sp.applied ? 'done' : ''}`}>
                <div className="fix-head">
                  <div className="fix-title"><span className="dot-ind green" /><span>{sp.label}</span></div>
                  <span className="fix-state">{sp.applied ? '표 반영됨 ✓' : '구조화 제안'}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink)' }}>{sp.summary}</div>
                {sp.warning && (
                  <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>확인 필요: {sp.warning}</div>
                )}
                {!sp.applied && (
                  <div className="fix-btns">
                    <button type="button" className="fix-sugg" onClick={() => onApplyProposal(sp.id)}>적용</button>
                    <button type="button" className="btn-xs" onClick={() => onRejectProposal(sp.id)}>거부</button>
                  </div>
                )}
              </div>
            ))}

            <div className="card">
              <div className="card-head">
                <div>
                  <div className="card-title"><span className="dot-ind green" />표준 의학용어 ({stdTerms.length})</div>
                  <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>본문에서 감지된 표준 용어 (클릭 시 사전 열기)</div>
                </div>
                <button type="button" className="btn-xs" onClick={() => onOpenRefModal('builtin')}>사전</button>
              </div>
              {stdTerms.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {stdTerms.map((t) => (
                    <button
                      key={t.term}
                      type="button"
                      className="att-chip"
                      style={{ fontSize: 11, cursor: 'pointer' }}
                      onClick={() => onOpenRefModal('builtin')}
                      title={`${t.term}: 표준 의학용어 사전 보기`}
                    >
                      {t.term}
                    </button>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>감지된 용어 없음</div>
              )}
            </div>

            {totalUnresolved > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--amber)', fontWeight: 600, textAlign: 'center' }}>
                남은 제안 {totalUnresolved}건 (적용하지 않아도 리뷰로 이동할 수 있습니다)
              </div>
            )}
            <button
              type="button"
              className="btn-primary-sm"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setStep(3);
                onRunReview();
              }}
            >
              ③ 리뷰로 →
            </button>
          </>
        )}

        {curStep === 3 && (
          <>
            {reviewError && (
              <div className="card" style={{ borderColor: 'var(--red)', background: 'var(--red-bg)' }}>
                <div style={{ fontSize: 11.5, color: 'var(--red)', fontWeight: 600, marginBottom: 6 }}>
                  {reviewError}
                </div>
                <button type="button" className="btn-xs primary" disabled={reviewBusy} onClick={onRunReview}>
                  다시 시도
                </button>
              </div>
            )}

            {curCase.aiCausalityNote && (
              <div className="card" style={{ borderColor: 'var(--amber)', background: 'var(--amber-bg)' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)' }}>
                  {curCase.aiCausalityNote}
                </div>
              </div>
            )}

            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind amber" />인과성 · 중증도 판정</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className="btn-xs primary" disabled={reviewBusy} onClick={onRunReview}>
                    {reviewBusy ? '리뷰 중…' : '자동 판정'}
                  </button>
                  <button type="button" className="btn-xs" onClick={onOpenReportConfig}>도구 선택</button>
                </div>
              </div>
              <div className="eval-rows">
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('who')}>
                  <span className="eval-row-name">
                    WHO-UMC 등급 {reportConfig.evalTools.who && <span className="lit-role-tag" style={{ marginLeft: 4 }}>의견 반영</span>}
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.who}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('kor')}>
                  <span className="eval-row-name">
                    한국형 v2.0 체크 {reportConfig.evalTools.kor && <span className="lit-role-tag" style={{ marginLeft: 4 }}>의견 반영</span>}
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.kor}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('naranjo')}>
                  <span className="eval-row-name">
                    나란조 (Naranjo) {reportConfig.evalTools.naranjo && <span className="lit-role-tag" style={{ marginLeft: 4 }}>의견 반영</span>}
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.naranjo}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('ctcae')}>
                  <span className="eval-row-name">
                    CTCAE / 법정 SAE {reportConfig.evalTools.ctcae && <span className="lit-role-tag" style={{ marginLeft: 4 }}>의견 반영</span>}
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.ctcae}</span>
                </button>
              </div>

              {curCase.evalSummary.conditions.length > 0 && (
                <div className="cond-box">
                  <div className="cond-title">판단 기준별 변동 조건</div>
                  <div className="cond-list">
                    {curCase.evalSummary.conditions.map((cd) => (
                      <div key={cd.term} className="cond-item">
                        <span>•</span>
                        <div><span className="term-tip" title={cd.tip}>{cd.term}</span> 적용 시 → <b>{cd.result}</b></div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="split-2box">
                <div className="mini-box"><div className="mini-box-lbl">① KAERS 보고</div>{curCase.evalSummary.kaersBox}</div>
                <div className="mini-box"><div className="mini-box-lbl">② EMR 라벨링</div>{curCase.evalSummary.emrBox}</div>
              </div>
            </div>

            {curCase.evalSummary.doubts.length > 0 && (
              <div className="card">
                <div className="card-head">
                  <div className="card-title"><span className="dot-ind amber" />확인 필요</div>
                </div>
                <div className="doubt-items">
                  {curCase.evalSummary.doubts.map((d) => (
                    <div key={d.id} className={`doubt-item ${d.resolved ? 'resolved' : ''}`}>
                      <div>{d.text}</div>
                      <div className="doubt-item-btns">
                        <button type="button" className="btn-xs primary" onClick={() => onAskDoubt(d.text)}>챗봇에 질문</button>
                        <button type="button" className="btn-xs" onClick={() => onToggleDoubt(d.id)}>{d.resolved ? '다시 열기' : '확인 완료'}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind blue" />투약 · 증상 타임라인</div>
              </div>
              {curCase.timeline.length > 0 ? (
                <div className="tl-vert">
                  {curCase.timeline.map((t, i) => (
                    <div key={i} className="tl-node">
                      <div className="tl-time">{t.time}</div>
                      <div className={`tl-dot ${t.adr ? 'adr' : ''} ${t.single ? 'single' : ''}`} />
                      <div className="tl-body">
                        <b>{t.label}</b><span className={`tl-badge ${t.adr ? 'adr' : ''}`}>{t.tag}</span>
                        <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>{t.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>기록 없음</div>
              )}
            </div>

            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind green" />MedDRA LLT</div>
                <button type="button" className="btn-xs" onClick={() => onOpenRefModal('meddra')}>사전 임포트</button>
              </div>
              {curCase.meddra.length > 0 ? (
                curCase.meddra.map((m) => (
                  <div key={m.code} className="meddra-item">
                    <span><b>{formatMeddraKoCode(m.ko, m.code)}</b></span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => onApplyMeddraTerm(m.ko, m.code)}
                        title="2. 이상반응 표에 적용"
                      >
                        표에 적용
                      </button>
                      <button
                        type="button"
                        className="ico-btn"
                        onClick={() => onCopyText(formatMeddraKoCode(m.ko, m.code), 'MedDRA 용어를 복사했습니다.')}
                        title="복사"
                      >
                        <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>감지된 용어 없음</div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
