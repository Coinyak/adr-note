import React from 'react';
import { BUILTIN_MEDICAL_TERMS } from '../constants/kaers';
import type { AdrCase, ChatFieldJump, EvaluationProfile, PolicyMode, StructuredProposal, WorkflowStep } from '../types/adr';
import { shortNaranjoScore, shortWhoLabel } from '../utils/evalChecklist';
import {
  getActiveEvaluationProfile,
  getEvaluationSelectionValue,
  POLICY_MODE_LABELS,
  PROFILE_SELECT_PREFIX,
} from '../utils/reportConfig';
import { detectForbiddenAbbrsLocal, formatMeddraKoCode } from '../utils/ruleEngine';
import { isConfirmOnlyProposal } from '../utils/adrUpdate';
import { Mascot } from './Mascot';
import { NaranjoItemList, PairEvalGrid } from './PairEvalDetail';
import type { CitationAuditStatus, KaersAuditStatus } from '../types/adr';
import { hasCitationIdentifier } from '../utils/drugQuery';
import { auditKaersCompleteness } from '../utils/kaersAudit';

/**
 * 사용자 수락 전에는 아무 것도 바꾸지 않는 확인 카드 (보고서 분리 · 증상 묶기).
 * 기존 from→to 첨삭 카드(fix-card) 모양을 그대로 쓴다.
 */
const ConfirmProposalCard: React.FC<{
  proposal: StructuredProposal;
  onApplyProposal: (id: string) => void;
  onRejectProposal: (id: string) => void;
}> = ({ proposal, onApplyProposal, onRejectProposal }) => {
  const applied = proposal.applied;
  if (proposal.kind === 'symptomGroup') {
    const symptoms = Array.isArray(proposal.payload.symptoms) ? proposal.payload.symptoms : [];
    const diagnosis = String(proposal.payload.diagnosis || '');
    const reason = String(proposal.payload.reason || '');
    return (
      <div className={`fix-card ${applied ? 'done' : ''}`}>
        <div className="fix-head">
          <div className="fix-title"><span className="dot-ind amber" /><span>증상 묶기 제안 (진단명으로 보고)</span></div>
          <span className="fix-state">{applied ? '표 반영됨 ✓' : '확인 필요'}</span>
        </div>
        <div className="fix-orig">증상 행: "{symptoms.join(' · ')}"</div>
        {!applied ? (
          <div className="fix-btns">
            <button type="button" className="fix-sugg" onClick={() => onApplyProposal(proposal.id)}>{diagnosis} (적용)</button>
            <button type="button" className="btn-xs" onClick={() => onRejectProposal(proposal.id)}>거부</button>
          </div>
        ) : null}
        {proposal.warning && (
          <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>확인 필요: {proposal.warning}</div>
        )}
        <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>
          {reason || '하나의 진단이 여러 증상·징후를 설명하면 진단명으로 보고하는 것이 맞습니다(MedDRA PtC). 적용을 누르면 이상반응 표에서 증상 행을 진단명 한 행으로 묶습니다.'}
        </div>
      </div>
    );
  }
  const events = Array.isArray(proposal.payload.events) ? proposal.payload.events.filter((event): event is { term: string; drug?: string } => Boolean(event && typeof event === 'object' && typeof event.term === 'string')) : [];
  const reason = String(proposal.payload.reason || '');
  return (
    <div className={`fix-card ${applied ? 'done' : ''}`}>
      <div className="fix-head">
        <div className="fix-title"><span className="dot-ind amber" /><span>보고서 분리 제안</span></div>
        <span className="fix-state">{applied ? '분리 완료 ✓' : '확인 필요'}</span>
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--ink)' }}>
        한 문서에 진단이 다른 이상반응 {events.length}건이 함께 있습니다: {events.map((e) => [e.drug, e.term].filter(Boolean).join(' — ')).join(' / ')}
      </div>
      {!applied ? (
        <div className="fix-btns">
          <button type="button" className="fix-sugg" onClick={() => onApplyProposal(proposal.id)}>사건별 문서로 분리 (적용)</button>
          <button type="button" className="btn-xs" onClick={() => onRejectProposal(proposal.id)}>거부</button>
        </div>
      ) : null}
      {proposal.warning && (
        <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>확인 필요: {proposal.warning}</div>
      )}
      <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>
        {reason} 사건마다 문서로 나눌 수 있습니다(선택). 나누지 않고 한 보고서에 여러 사건을 그대로 두어도 정상 흐름이며, 그때도 인과성·중대성은 의심약–이상반응 쌍별로 평가됩니다. 적용하면 사건마다 새 문서를 만들고 환자 정보·병용의약품·본문을 복사합니다. 원본 문서는 그대로 유지됩니다.
      </div>
    </div>
  );
};

interface RightPanelProps {
  curCase: AdrCase;
  curStep: WorkflowStep;
  patientInfoTools?: React.ReactNode;
  policy: PolicyMode;
  onChangePolicy: (policy: PolicyMode) => void;
  evaluationProfiles?: EvaluationProfile[];
  activeEvaluationProfileId?: string | null;
  onSelectEvaluationProfile?: (profileId: string) => void;
  customDict: string[];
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
  onOpenKaers: () => void;
  onOpenEvalModal: (tab: 'who' | 'kor' | 'naranjo' | 'ctcae') => void;
  onOpenRefModal: (tab: string) => void;
  onOpenTimelineModal?: () => void;
  onOpenEvidenceModal?: () => void;
  onFetchLiveLiterature?: () => void;
  onAuditCitations?: () => void;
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
  onJumpToField?: (jump: ChatFieldJump) => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  curCase,
  curStep,
  patientInfoTools,
  policy,
  onChangePolicy,
  evaluationProfiles = [],
  activeEvaluationProfileId = null,
  onSelectEvaluationProfile,
  customDict,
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
  onOpenKaers,
  onOpenEvalModal,
  onOpenRefModal,
  onOpenTimelineModal,
  onOpenEvidenceModal,
  onFetchLiveLiterature,
  onAuditCitations,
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
  onJumpToField,
}) => {
  const fullText = `${curCase.detail} ${curCase.opinion}`;
  const kopsWarns = detectForbiddenAbbrsLocal(fullText);
  const stdTerms = BUILTIN_MEDICAL_TERMS.filter((t) => fullText.includes(t.term));
  const proposals = (curCase.pendingProposals || []).filter((p) => !p.rejected);
  // 분리·증상 묶기 제안은 개별 카드에서만 수락할 수 있다 (모두 적용에 포함하지 않음).
  const bulkProposals = proposals.filter((p) => !isConfirmOnlyProposal(p.kind));
  const confirmPendingProposals = proposals.filter((p) => isConfirmOnlyProposal(p.kind));
  const unresolvedFixCount = curCase.fixes.filter((f) => !f.applied && !f.dictAdded).length;
  const unresolvedPropCount = bulkProposals.filter((p) => !p.applied).length;
  const totalUnresolved = unresolvedFixCount + unresolvedPropCount + kopsWarns.length + confirmPendingProposals.filter((p) => !p.applied).length;
  const hasAnyApplied =
    curCase.fixes.some((f) => f.applied) || proposals.some((p) => p.applied);
  const pairEvals = curCase.evalSummary.pairEvals || [];
  const [expandedPair, setExpandedPair] = React.useState<number | null>(null);
  const [kaersAuditFilter, setKaersAuditFilter] = React.useState<'gaps' | 'all'>('gaps');
  const kaersAudit = React.useMemo(() => auditKaersCompleteness(curCase), [curCase]);
  const kaersGapItems = React.useMemo(
    () => kaersAudit.items.filter((item) => item.status !== 'present'),
    [kaersAudit]
  );
  const visibleKaersAuditItems = kaersAuditFilter === 'all' ? kaersAudit.items : kaersGapItems;
  const auditStatusLabels: Record<KaersAuditStatus, { text: string; badgeClass: string }> = {
    present: { text: 'PRESENT · 충족', badgeClass: 'ok' },
    partial: { text: 'PARTIAL · 부분', badgeClass: 'mismatch' },
    missing: { text: 'MISSING · 누락', badgeClass: 'fabricated' },
  };

  const activeProfile = getActiveEvaluationProfile(evaluationProfiles, activeEvaluationProfileId);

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
        {patientInfoTools}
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
              <div className="card-title"><span className="dot-ind blue" />① 쓰기 단계 가이드</div>
              <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>자유 작성 중</span>
            </div>
            <p style={{ fontSize: 12, color: 'var(--ink-soft)', lineHeight: 1.55, marginBottom: 10 }}>
              왼쪽 <b>A4 용지</b>에 경과 내용을 직접 쓰거나, <b>AI 도우미</b>에 EMR 원문·이미지를 넣어 초안을 생성하세요.
            </p>
            <div className="cond-box" style={{ background: 'var(--surface-sub)', borderColor: 'var(--border)' }}>
              <div className="cond-title" style={{ color: 'var(--accent)' }}>작성 확인 체크리스트</div>
              <div className="cond-list">
                <div className="cond-item">• 환자 성명/등록번호/기저질환 기입 또는 [자동 추출]</div>
                <div className="cond-item">• 의심약물 및 병용약물의 정확한 투여 일자·용법</div>
                <div className="cond-item">• 증상 발현 시점, 대증 처치, 회복(중단) 경과</div>
              </div>
            </div>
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
            <div className="card edit-card">
              <div className="edit-card-sticky">
                <div className="card-head" style={{ marginBottom: 0 }}>
                  <div className="card-title">
                    <span className="dot-ind blue" />
                    ② 첨삭 (첨삭 {curCase.fixes.length}건 · 구조화 {bulkProposals.length}건{confirmPendingProposals.length ? ` · 확인 ${confirmPendingProposals.length}건` : ''})
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="btn-xs" onClick={() => onOpenRefModal('dict')}>
                      예외 단어 ({customDict.length})
                    </button>
                  </div>
                </div>

                {(curCase.fixes.length > 0 || proposals.length > 0) && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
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
              </div>

              {editStatusMsg ? (
                <div style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.45 }}>
                  {editStatusMsg}
                </div>
              ) : (
                kopsWarns.length === 0 &&
                curCase.fixes.length === 0 &&
                proposals.length === 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    검토할 첨삭 제안이 없습니다. 상단 [다시 첨삭]으로 본문을 검사하세요.
                  </div>
                )
              )}
            </div>

            {!!curCase.editQuestions?.length && (
              <details className="card edit-questions">
                <summary>확인할 내용 ({curCase.editQuestions.length})</summary>
                <ul>{curCase.editQuestions.map((question, index) => <li key={index}>{question}</li>)}</ul>
              </details>
            )}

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

            {proposals.map((sp) => {
              if (isConfirmOnlyProposal(sp.kind)) {
                return <ConfirmProposalCard key={sp.id} proposal={sp} onApplyProposal={onApplyProposal} onRejectProposal={onRejectProposal} />;
              }
              return (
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
              );
            })}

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
                      title={`${t.full} — ${t.ko} (${t.source})`}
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
            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind green" />KAERS 8탭 도우미</div>
                <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>리뷰 결과 복사</span>
              </div>
              <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, marginBottom: 8 }}>
                보고서의 환자·의약품·이상사례·평가 내용을 KAERS 8개 탭 형식으로 확인하고 복사합니다.
              </p>
              <button type="button" className="btn-primary-sm" style={{ width: '100%', justifyContent: 'center' }} onClick={onOpenKaers}>
                KAERS 8탭 도우미
              </button>
            </div>

            <section className="card kaers-audit-card" aria-label="KAERS / ICH E2B(R3) 보고 완성도 감사">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind blue" />KAERS / ICH E2B(R3) 보고 완성도</div>
                <span className={`citation-badge ${kaersAudit.requiredMissingCount > 0 ? 'fabricated' : kaersGapItems.length === 0 ? 'ok' : 'mismatch'}`}>
                  완성도 {kaersAudit.scorePercent}%
                </span>
              </div>

              <div className="kaers-audit-summary">
                <span className="citation-badge ok">충족 {kaersAudit.presentCount}</span>
                <span className="citation-badge mismatch">부분 {kaersAudit.partialCount}</span>
                <span className="citation-badge fabricated">누락 {kaersAudit.missingCount}</span>
                {kaersAudit.requiredMissingCount > 0 && (
                  <span className="kaers-req-tag">필수 누락 {kaersAudit.requiredMissingCount}건</span>
                )}
              </div>

              <div className="kaers-audit-filters">
                <button
                  type="button"
                  className={`btn-xs ${kaersAuditFilter === 'gaps' ? 'primary' : ''}`}
                  onClick={() => setKaersAuditFilter('gaps')}
                >
                  보완 필요 ({kaersGapItems.length})
                </button>
                <button
                  type="button"
                  className={`btn-xs ${kaersAuditFilter === 'all' ? 'primary' : ''}`}
                  onClick={() => setKaersAuditFilter('all')}
                >
                  전체 ({kaersAudit.items.length})
                </button>
              </div>

              {visibleKaersAuditItems.length > 0 ? (
                <div className="kaers-audit-list">
                  {visibleKaersAuditItems.map((item) => {
                    const statusMeta = auditStatusLabels[item.status];
                    return (
                      <div key={item.id} className="kaers-audit-item">
                        <div className="kaers-audit-top">
                          <div className="kaers-audit-title-group">
                            <span className="kaers-audit-code">{item.code}</span>
                            <span className="kaers-audit-name">{item.title}</span>
                            {item.required && <span className="kaers-req-tag">필수</span>}
                          </div>
                          <span className={`citation-badge ${statusMeta.badgeClass}`} data-status={item.status}>
                            {statusMeta.text}
                          </span>
                        </div>
                        <div className="kaers-audit-summary-txt">{item.summary}</div>
                        <div className="kaers-audit-evidence">
                          근거 위치: {item.evidenceLocation}
                          {item.evidenceExcerpt ? ` · ${item.evidenceExcerpt}` : ''}
                        </div>
                        {item.status !== 'present' && item.jumpTarget && onJumpToField && (
                          <div className="kaers-audit-foot">
                            <button
                              type="button"
                              className="btn-xs"
                              aria-label={`${item.title} 이동`}
                              onClick={() => onJumpToField(item.jumpTarget!)}
                            >
                              항목 이동
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--green)', fontWeight: 600 }}>
                  KAERS / E2B(R3) 보고 항목이 모두 충족되었습니다.
                </div>
              )}
            </section>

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

            {confirmPendingProposals.map((sp) => (
              <ConfirmProposalCard key={sp.id} proposal={sp} onApplyProposal={onApplyProposal} onRejectProposal={onRejectProposal} />
            ))}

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
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: activeProfile?.criteria?.trim() ? 6 : 10, flexWrap: 'wrap' }}>
                <span>평가 방식</span>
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
                  disabled={reviewBusy}
                >
                  <option value="clinical">{POLICY_MODE_LABELS.clinical}</option>
                  <option value="strict">{POLICY_MODE_LABELS.strict}</option>
                  {evaluationProfiles.map((profile) => (
                    <option key={profile.id} value={`${PROFILE_SELECT_PREFIX}${profile.id}`}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </label>
              {activeProfile?.criteria?.trim() && (
                <div
                  className="eval-custom-criteria"
                  style={{ fontSize: 11, color: 'var(--ink-soft)', marginBottom: 8, lineHeight: 1.45 }}
                >
                  기준: {activeProfile.criteria}
                </div>
              )}
              <div className="eval-rows">
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('who')}>
                  <span className="eval-row-name">
                    WHO-UMC 등급
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.who}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('kor')}>
                  <span className="eval-row-name">
                    한국형 v2.0 체크
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.kor}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('naranjo')}>
                  <span className="eval-row-name">
                    나란조 (Naranjo)
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.naranjo}</span>
                </button>
                <button type="button" className="eval-row" onClick={() => onOpenEvalModal('ctcae')}>
                  <span className="eval-row-name">
                    CTCAE / 법정 SAE
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.ctcae}</span>
                </button>
              </div>

              {pairEvals.length > 0 && (
                <div className="pair-eval-list">
                  <div className="pair-eval-list-title">
                    의심약–이상반응 쌍별 평가 ({pairEvals.length}건)
                  </div>
                  {pairEvals.map((pe, i) => (
                    <div key={pe.id || i} className={`pair-eval-item ${expandedPair === i ? 'open' : ''}`}>
                      <button
                        type="button"
                        className="pair-eval-toggle"
                        onClick={() => setExpandedPair(expandedPair === i ? null : i)}
                        aria-expanded={expandedPair === i}
                      >
                        <span className="pair-eval-title">
                          {[pe.drug, pe.term].filter(Boolean).join(' — ')}
                        </span>
                        <span className="pair-eval-grades">
                          {shortWhoLabel(pe.who)} · Naranjo {shortNaranjoScore(pe.naranjo)} · {pe.sae}{pe.source === 'ai' ? ' · AI 추정, 확인 필요' : ''}
                        </span>
                        <span className="pair-eval-chevron" aria-hidden="true">▾</span>
                      </button>
                      {expandedPair === i && (
                        <div className="pair-eval-body">
                          <PairEvalGrid pe={pe} />
                          <NaranjoItemList items={pe.naranjoItems} />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {curCase.evalSummary.conditions.length > 0 && (
                <div className="cond-box">
                  <div className="cond-title">판단 기준별 변동 조건</div>
                  <div className="cond-list">
                    {curCase.evalSummary.conditions.map((cd) => (
                      <div key={cd.term} className="cond-item">
                        <span>•</span>
                        <div>
                          <div><span className="term-tip" title={cd.tip}>{cd.term}</span> 적용 시 → <b>{cd.result}</b></div>
                          {cd.tip && <div style={{ fontSize: 10.5, color: 'var(--ink-soft)', marginTop: 1 }}>{cd.tip}</div>}
                        </div>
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

            <div className="doubt-card">
              <div className="speech-head">
                <Mascot className="speech-mascot" />
                <div className="speech-bubble">선생님, 아래 항목을 한 번 확인해 보세요</div>
              </div>
              <div className="doubt-items">
                {curCase.evalSummary.doubts.length > 0 ? (
                  curCase.evalSummary.doubts.map((d) => (
                    <div key={d.id} className={`doubt-item ${d.resolved ? 'resolved' : ''}`}>
                      <div>{d.text}</div>
                      <div className="doubt-item-btns">
                        <button type="button" className="btn-xs primary" onClick={() => onAskDoubt(d.text)}>챗봇에 질문</button>
                        <button type="button" className="btn-xs" onClick={() => onToggleDoubt(d.id)}>{d.resolved ? '다시 열기' : '✓ 확인 완료'}</button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="doubt-item">추가 확인이 필요한 누락 사항이 없습니다.</div>
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind blue" />투약 · 증상 타임라인</div>
                {onOpenTimelineModal && (
                  <button type="button" className="btn-xs" onClick={onOpenTimelineModal}>가로 차트</button>
                )}
              </div>
              {curCase.timeline.length > 0 ? (
                <div className="tl-vert">
                  {curCase.timeline.map((t, i) => (
                    <div key={i} className="tl-node">
                      <div className="tl-time">{t.time}</div>
                      <div className={`tl-dot ${t.tag === '회복됨' ? 'recovered' : t.adr ? 'adr' : ''} ${t.single ? 'single' : ''}`} />
                      <div className="tl-body">
                        <b>{t.label}</b><span className={`tl-badge ${t.tag === '회복됨' ? 'recovered' : t.adr ? 'adr' : ''}`}>{t.tag}</span>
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
                <div className="card-title"><span className="dot-ind green" />의심약 · 병용약 문헌 근거</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {onFetchLiveLiterature && (
                    <button type="button" className="btn-xs" onClick={onFetchLiveLiterature}>문헌 조회</button>
                  )}
                  {onOpenEvidenceModal && (
                    <button type="button" className="btn-xs" onClick={onOpenEvidenceModal}>전체 근거표</button>
                  )}
                </div>
              </div>
              {curCase.evidence.length > 0 ? (
                <div className="lit-stack">
                  {curCase.evidence.map((item, idx) => (
                    <div key={`${item.drug}_${idx}`} className="lit-card">
                      <div className="lit-card-top">
                        <span className="lit-drug">{item.drug}</span>
                        <span className={`lit-role-tag ${item.role.includes('1순위') ? '' : 'concom'}`}>{item.role}</span>
                      </div>
                      <div className="lit-status">{item.status}</div>
                      <div className="lit-quote">{item.quote}</div>
                      <div className="lit-foot">
                        <a href={item.url} target="_blank" rel="noopener noreferrer">{item.sourceLabel}</a>
                        <button
                          type="button"
                          className="ico-btn"
                          title="문헌 인용 복사"
                          onClick={() => onCopyText(item.quote, '문헌 인용문을 복사했습니다.')}
                        >
                          <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                  약물명이 식별되면 약학정보원·허가사항 근거를 표시합니다.
                </div>
              )}

              {(() => {
                const citationAudits = curCase.citationAudits || [];
                const hasCitationsInText = hasCitationIdentifier(`${curCase.opinion}\n${curCase.detail}`);
                if (citationAudits.length === 0 && !hasCitationsInText) return null;
                const auditStatusLabels: Record<CitationAuditStatus, string> = {
                  ok: '확인됨',
                  mismatch: '불일치',
                  unverified: '확인 불가',
                  fabricated: '미존재 (환각 의심)',
                };
                return (
                <section className="citation-audit-box" aria-label="검토의견 인용 확인">
                  <div className="citation-audit-head">
                    <span className="citation-audit-title">검토의견 인용 확인 (감사 전용)</span>
                    {onAuditCitations && (
                      <button type="button" className="btn-xs" onClick={onAuditCitations}>
                        인용 다시 확인
                      </button>
                    )}
                  </div>
                  {citationAudits.length > 0 ? (
                    <div className="citation-audit-list">
                      {citationAudits.map((item) => (
                        <div key={`${item.kind}:${item.normalizedId}`} className="citation-audit-item">
                          <div className="citation-audit-top">
                            <span className="citation-audit-raw">{item.raw}</span>
                            <span className={`citation-badge ${item.status}`}>
                              {auditStatusLabels[item.status]}
                            </span>
                          </div>
                          {item.resolvedTitle && (
                            <div className="citation-audit-meta">
                              {item.resolvedTitle}
                              {item.resolvedYear ? ` (${item.resolvedYear})` : ''}
                            </div>
                          )}
                          <div className="citation-audit-reason">{item.reason}</div>
                          {item.url && (
                            <div className="lit-foot">
                              <a href={item.url} target="_blank" rel="noopener noreferrer">
                                공식 서지 확인 ↗
                              </a>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="citation-audit-reason">
                      PMID·DOI 인용이 감지되었습니다. [인용 다시 확인]을 눌러 실존 여부를 점검할 수 있습니다.
                    </div>
                  )}
                </section>
                );
              })()}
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
