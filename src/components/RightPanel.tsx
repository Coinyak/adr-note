import { clarificationBasis, reviewClarificationGaps } from '../workspace/reviewSnapshot';
import { appliedClarificationQuestionIds, normalizeClarificationQuestions, orderClarificationQuestions } from '../workspace/clarification';
import { EditQuestionsCard } from './EditQuestionsCard';
import React from 'react';
import type {
  AdrCase,
  ChatFieldJump,
  EditQuestionOption,
  EvaluationProfile,
  PolicyMode,
  WorkflowStep,
} from '../types/adr';
import {
  getActiveEvaluationProfile,
  getEvaluationSelectionValue,
  POLICY_MODE_LABELS,
  PROFILE_SELECT_PREFIX,
} from '../utils/reportConfig';
import { detectForbiddenAbbrsLocal } from '../utils/ruleEngine';
import { unresolvedCorrectionCount } from '../workspace/workspaceBootstrap';
import { PairEvalListItem } from './PairEvalListItem';
import { TimelineSection } from './rightpanel/TimelineSection';
import { LiteratureSection } from './rightpanel/LiteratureSection';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { tokenizeKaersSummary } from '../utils/kaersHighlight';
import { ForbiddenAbbrWarnings } from './rightpanel/ForbiddenAbbrWarnings';
import { ReviewAuxDetails } from './rightpanel/ReviewAuxDetails';
import { ConfirmProposalCard } from './rightpanel/ConfirmProposalCard';
import { VerificationSummaryCard } from './rightpanel/VerificationSummaryCard';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import { DeferQuestionsNotice } from './rightpanel/DeferQuestionsNotice';
import { ProofreadTabPanel } from './rightpanel/ProofreadTabPanel';
import { KaersTabPanel } from './rightpanel/KaersTabPanel';
import { MeddraStandardTermsPanel } from './meddra/MeddraStandardTermsPanel';

/** 사용자 정의 평가 기준을 줄바꿈 기준으로 분리해 접힘/펼침 목록으로 만든다. */
function splitCriteriaLines(text: string): string[] {
  return text
    .trim()
    .split(/\n+/)
    .map((item) => item.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim())
    .filter(Boolean);
}

export type RightPanelTab = 'review' | 'proofread' | 'kaers';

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
  editBusy?: boolean;
  reviewBusy?: boolean;
  litBusy?: boolean;
  citationAuditBusy?: boolean;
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
  onOpenTimelineModal?: () => void;
  onOpenEvidenceModal?: () => void;
  onFetchLiveLiterature?: () => void;
  onAuditCitations?: () => void;
  onApplyFix: (id: string) => void;
  onUndoFix: (id: string) => void;
  onApplyAllFixes: () => void;
  onUndoAllFixes: () => void;
  onApplyProposal: (id: string, payloadOverride?: Record<string, unknown>) => void;
  onRejectProposal: (id: string) => void;
  onUndoDetailProposal?: (id: string) => void;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: import('../types/adr').EditQuestionItem['answerSource'], quote?: string, selectedOptions?: string[]) => void;
  onRerunEditWithAnswers?: () => void;
  onApplyAnswer?: (id: string) => void;
  onFinishClarifications?: () => void;
  onDeferOpenQuestions?: () => void;
  onAddDictWord: (id: string) => void;
  onApplySafeAbbr: (orig: string, safe: string) => void;
  onAskDoubt: (txt: string) => void;
  onToggleDoubt: (id: string) => void;
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  onCopyText: (txt: string, msg: string) => void;
  onJumpToField?: (jump: ChatFieldJump) => void;
  reportConfig?: import('../types/adr').ReportConfig;
  reportScopedRules?: readonly string[];
  writingSettings?: import('../types/adr').WritingSettings;
  reviewVerification?: ReviewVerificationSummary | null;
  onApplyReviewCausalityFix?: (caseId: string) => void;
  onOpenSpan?: (spanId: string) => void;
  onRestoreCheckpoint?: (checkpointId: string) => void;
  rightTab?: RightPanelTab;
  onSelectRightTab?: (tab: RightPanelTab) => void;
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
  editBusy = false,
  reviewBusy = false,
  litBusy = false,
  citationAuditBusy = false,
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
  onUndoDetailProposal,
  onAnswerEditQuestion,
  onRerunEditWithAnswers,
  onApplyAnswer,
  onFinishClarifications,
  onDeferOpenQuestions,
  onAddDictWord,
  onApplySafeAbbr,
  onAskDoubt,
  onToggleDoubt,
  onApplyMeddraTerm,
  onCopyText,
  onJumpToField,
  reportConfig,
  reportScopedRules = [],
  writingSettings,
  reviewVerification = null,
  onApplyReviewCausalityFix,
  onOpenSpan,
  onRestoreCheckpoint,
  rightTab,
  onSelectRightTab,
}) => {
  const [internalRightTab, setInternalRightTab] = React.useState<RightPanelTab>('review');
  const activeRightTab = rightTab ?? internalRightTab;
  const selectRightTab = (tab: RightPanelTab) => {
    if (onSelectRightTab) onSelectRightTab(tab);
    else setInternalRightTab(tab);
  };
  const correctionCount = unresolvedCorrectionCount(curCase);
  const reviewConfirmProposals = (curCase.pendingProposals || []).filter(
    (proposal) => !proposal.rejected && (proposal.kind === 'split' || proposal.kind === 'symptomGroup'),
  );
  const normalizedEditQuestions = orderClarificationQuestions(normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions));
  const openQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'open' || q.status === 'reopened').length;
  const deferredQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'deferred').length;
  const appliedQuestionIds = React.useMemo(() => appliedClarificationQuestionIds(curCase), [curCase]);
  const reviewFullText = `${curCase.detail} ${curCase.opinion}`;
  const reviewKopsWarns = detectForbiddenAbbrsLocal(reviewFullText);
  const pairEvals = curCase.evalSummary.pairEvals || [];
  const evalToolSelection = reportConfig?.evalTools ?? { who: true, kor: true, naranjo: true, ctcae: true };
  const [expandedPair, setExpandedPair] = React.useState<number | null>(null);
  const kaersAudit = React.useMemo(() => auditKaersCompleteness(curCase), [curCase]);
  const activeProfile = getActiveEvaluationProfile(evaluationProfiles, activeEvaluationProfileId);

  return (
    <aside className="right-pane" id="rightPane">
      <div className="chat-head">
        {curStep === 1 ? (
          <div className="chat-head-title">쓰기</div>
        ) : (
          <div className="right-head-tabs" role="tablist" aria-label="우측 패널 탭">
            <button
              type="button"
              role="tab"
              id="rightTabReview"
              aria-selected={activeRightTab === 'review'}
              className={`right-head-tab ${activeRightTab === 'review' ? 'active' : ''}`}
              onClick={() => selectRightTab('review')}
            >
              리뷰
            </button>
            <button
              type="button"
              role="tab"
              id="rightTabProofread"
              aria-selected={activeRightTab === 'proofread'}
              className={`right-head-tab ${activeRightTab === 'proofread' ? 'active' : ''}`}
              onClick={() => selectRightTab('proofread')}
            >
              교정
              {correctionCount > 0 && <span className="right-head-tab-count"> {correctionCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              id="rightTabKaers"
              aria-selected={activeRightTab === 'kaers'}
              className={`right-head-tab ${activeRightTab === 'kaers' ? 'active' : ''}`}
              title={kaersAudit.requiredMissingCount > 0 ? `KAERS 필수 누락 ${kaersAudit.requiredMissingCount}건` : 'KAERS 보고 완성도와 8탭 복사'}
              onClick={() => selectRightTab('kaers')}
            >
              KAERS
              {kaersAudit.requiredMissingCount > 0 && <span className="right-head-tab-count is-missing"> {kaersAudit.requiredMissingCount}</span>}
            </button>
          </div>
        )}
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
              <div className="card-title"><span className="dot-ind blue" />쓰기 가이드</div>
              <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>자유 작성 중</span>
            </div>
            <p style={{ fontSize: 12, color: 'var(--ink-soft)', lineHeight: 1.55, marginBottom: 10 }}>
              왼쪽 <b>A4 용지</b>에 경과 내용을 직접 쓰거나, <b>AI 도우미</b>에 EMR 원문·이미지를 넣어 초안을 생성하세요.
            </p>
            <div className="cond-box" style={{ background: 'var(--surface-sub)', borderColor: 'var(--border)' }}>
              <div className="cond-title" style={{ color: 'var(--accent)' }}>작성 확인 체크리스트</div>
              <div className="cond-list">
                <div className="cond-item">• EMR 원문·경과 내용을 본문에 붙여넣거나 자유 작성</div>
                <div className="cond-item">• ② 리뷰에서 환자 정보·약물·이상반응 표 구조화 및 교정</div>
                <div className="cond-item">• 증상 발현 시점, 대증 처치, 회복(중단) 경과 정리</div>
              </div>
            </div>
            <button
              type="button"
              className="btn-primary-sm"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => {
                setStep(3);
                onRunReview();
              }}
            >
              리뷰 →
            </button>
          </div>
        )}

        {curStep >= 2 && activeRightTab === 'proofread' && (
          <ProofreadTabPanel
            curCase={curCase}
            customDict={customDict}
            editStatusMsg={editStatusMsg}
            editBusy={editBusy}
            onRunEdit={onRunEdit}
            onOpenRefModal={onOpenRefModal}
            onApplyFix={onApplyFix}
            onUndoFix={onUndoFix}
            onApplyAllFixes={onApplyAllFixes}
            onUndoAllFixes={onUndoAllFixes}
            onApplyProposal={onApplyProposal}
            onRejectProposal={onRejectProposal}
            onUndoDetailProposal={onUndoDetailProposal}
            onAnswerEditQuestion={onAnswerEditQuestion}
            onRerunEditWithAnswers={onRerunEditWithAnswers}
            onApplyAnswer={onApplyAnswer}
            onDeferOpenQuestions={onDeferOpenQuestions}
            onAddDictWord={onAddDictWord}
            onApplySafeAbbr={onApplySafeAbbr}
            onApplyMeddraTerm={onApplyMeddraTerm}
            onRestoreCheckpoint={onRestoreCheckpoint}
          />
        )}

        {curStep >= 2 && activeRightTab === 'kaers' && (
          <KaersTabPanel
            curCase={curCase}
            audit={kaersAudit}
            reportConfig={reportConfig}
            reviewVerification={reviewVerification}
            onCopyText={onCopyText}
            onJumpToField={onJumpToField}
          />
        )}

        {curStep >= 2 && activeRightTab === 'review' && (
          <>
            <div className="card review-causality-card">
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
              {activeProfile?.criteria?.trim() && (() => {
                const items = splitCriteriaLines(activeProfile.criteria);
                if (items.length === 0) return null;
                return (
                  <details key={activeProfile.id} className="eval-custom-criteria criteria-preview">
                    <summary>
                      {items.length > 1 ? `평가 기준 ${items.length}개 보기` : '평가 기준 보기'}
                    </summary>
                    {items.length > 1 ? (
                      <ol>
                        {items.map((item, index) => (
                          <li key={`${index}-${item.slice(0, 12)}`}>{item}</li>
                        ))}
                      </ol>
                    ) : (
                      <p className="eval-custom-criteria-body">{items[0]}</p>
                    )}
                  </details>
                );
              })()}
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
                    CTCAE / 법정 SAE <span className="eval-ver-badge">v6.0</span>
                  </span>
                  <span className="eval-row-val">{curCase.evalSummary.ctcae}</span>
                </button>
              </div>

              <div className="split-2box" style={{ marginTop: 8 }}>
                <div className="mini-box" data-testid="kaers-summary-box">
                  <div className="mini-box-lbl">① KAERS 보고</div>
                  <div className="kaers-summary-body">
                      {curCase.evalSummary.kaersBox
                      ? tokenizeKaersSummary(curCase.evalSummary.kaersBox, curCase).map((tok, ti) =>
                          tok.kind === 'plain' ? (
                            <React.Fragment key={ti}>{tok.text}</React.Fragment>
                          ) : (
                            <span key={ti} className={`kaers-hl kaers-hl-${tok.kind}`}>
                              {tok.text}
                            </span>
                          )
                        )
                      : '-'}
                  </div>
                </div>
                <div className="mini-box"><div className="mini-box-lbl">② EMR 라벨링</div>{curCase.evalSummary.emrBox}</div>
              </div>

              {pairEvals.length > 0 && (() => {
                const groups: Array<{ drug: string; items: Array<{ pe: (typeof pairEvals)[number]; origIdx: number }> }> = [];
                const groupMap = new Map<string, number>();
                pairEvals.forEach((pe, origIdx) => {
                  const key = pe.drug?.trim() || '의심약 미지정';
                  const existingIdx = groupMap.get(key);
                  if (existingIdx === undefined) {
                    groupMap.set(key, groups.length);
                    groups.push({ drug: key, items: [{ pe, origIdx }] });
                  } else {
                    groups[existingIdx].items.push({ pe, origIdx });
                  }
                });
                return (
                  <div className="pair-eval-list">
                    <div className="pair-eval-list-title">
                      의심약–이상반응 쌍별 평가 ({pairEvals.length}건)
                    </div>
                    {groups.map((grp) => (
                      <div key={grp.drug} className="pair-drug-group">
                        <div className="pair-drug-group-head">
                          <span className="pair-drug-group-name">{grp.drug}</span>
                          <span className="pair-drug-group-count">{grp.items.length}건</span>
                        </div>
                        <div className="pair-drug-group-rows">
                          {grp.items.map(({ pe, origIdx }) => (
                            <PairEvalListItem
                              key={pe.id || origIdx}
                              pe={pe}
                              origIdx={origIdx}
                              isOpen={expandedPair === origIdx}
                              tools={evalToolSelection}
                              onToggle={(index) => setExpandedPair(expandedPair === index ? null : index)}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {reviewConfirmProposals.length > 0 && (
                <div className="confirm-inline-stack">
                  {reviewConfirmProposals.map((sp) => (
                    <ConfirmProposalCard
                      key={sp.id}
                      proposal={sp}
                      onApplyProposal={onApplyProposal}
                      onRejectProposal={onRejectProposal}
                    />
                  ))}
                </div>
              )}

              {curCase.evalSummary.conditions.length > 0 && (
                <div className="cond-box">
                  <div className="cond-title">판단 기준별 변동 조건 ({curCase.evalSummary.conditions.length}건)</div>
                  <div className="cond-list">
                    {curCase.evalSummary.conditions.map((cd) => (
                      <div key={cd.term} className="cond-item">
                        <div className="cond-trigger">
                          <span className="term-tip" title={cd.tip}>{cd.term}</span>
                          <span className="cond-trigger-suffix"> 적용 시</span>
                        </div>
                        <div className="cond-result">→ <b>{cd.result}</b></div>
                        {cd.tip && <div className="cond-tip-text">{cd.tip}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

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

            {curCase.evalSummary.doubts.length > 0 && (
              <section className="card" aria-label="날짜 · 임상 확인">
                <div className="card-head">
                  <div className="card-title"><span className="dot-ind amber" />날짜 · 임상 확인 ({curCase.evalSummary.doubts.length}건)</div>
                </div>
                <div className="doubt-items">
                  {curCase.evalSummary.doubts.map((d) => (
                    <div key={d.id} className={`doubt-item ${d.resolved ? 'resolved' : ''}`}>
                      <div>{d.text}</div>
                      <div className="doubt-item-btns">
                        <button type="button" className="btn-xs primary" onClick={() => onAskDoubt(d.text)}>챗봇에 질문</button>
                        <button type="button" className="btn-xs" onClick={() => onToggleDoubt(d.id)}>{d.resolved ? '다시 열기' : '✓ 확인 완료'}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <ForbiddenAbbrWarnings warnings={reviewKopsWarns} onApplySafeAbbr={onApplySafeAbbr} />

            <DeferQuestionsNotice openQuestionCount={openQuestionCount} deferredQuestionCount={deferredQuestionCount} onDeferOpenQuestions={onDeferOpenQuestions} />
            <EditQuestionsCard
              evidence={curCase.evidence}
              items={normalizedEditQuestions}
              appliedQuestionIds={appliedQuestionIds}
              collapsible
              defaultCollapsed
              resetCollapseKey={curCase.id}
              editBusy={reviewBusy}
              rerunBusyLabel="리뷰 중…"
              rerunLabel="답변 반영 · 다시 리뷰"
              onAnswerEditQuestion={onAnswerEditQuestion}
              onRerunEditWithAnswers={onRunReview}
              onApplyAnswer={onApplyAnswer}
            />
            {(() => {
              const gaps = reviewClarificationGaps(curCase);
              const synced = curCase.clarificationEnding?.basis === clarificationBasis(curCase);
              const verified = synced && curCase.clarificationEnding?.status === 'verified';
              const heading = synced
                ? (verified ? '확인 완료' : '미확인 항목을 남기고 종료')
                : '확인 상태 검토 필요';
              const pill = synced ? (verified ? '완료' : '미확인 남김') : '미완료';
              const tone = verified ? 'ok' : 'warn';
              return (
                <div className="card clarification-status-card">
                  <div className="card-head">
                    <div className="card-title">
                      <span className={`dot-ind ${tone === 'ok' ? 'green' : 'amber'}`} />
                      <span>{heading}</span>
                    </div>
                    <span className={`clarification-status-pill is-${tone}`}>{pill}</span>
                  </div>
                  {gaps.length > 0 ? (
                    <ul className="clarification-gap-list">
                      {gaps.map((gap, i) => <li key={i}>{gap}</li>)}
                    </ul>
                  ) : (
                    <p className="clarification-empty-note">남은 미확인 질문이 없습니다.</p>
                  )}
                  <div className="clarification-status-foot">
                    <button type="button" className="btn-ghost-sm" onClick={onFinishClarifications}>
                      {gaps.length ? '미확인 항목을 남기고 종료' : '확인 완료'}
                    </button>
                  </div>
                </div>
              );
            })()}

            <TimelineSection curCase={curCase} onOpenTimelineModal={onOpenTimelineModal} />

            <LiteratureSection
              curCase={curCase}
              litBusy={litBusy}
              citationAuditBusy={citationAuditBusy}
              onFetchLiveLiterature={onFetchLiveLiterature}
              onOpenEvidenceModal={onOpenEvidenceModal}
              onAuditCitations={onAuditCitations}
              onCopyText={onCopyText}
            />

            <MeddraStandardTermsPanel
              curCase={curCase}
              onApplyMeddraTerm={onApplyMeddraTerm}
              onOpenRefModal={onOpenRefModal}
            />

            <VerificationSummaryCard
              summary={reviewVerification && reviewVerification.caseId === curCase.id ? reviewVerification : null}
              curCase={curCase}
              onApplyCausalityFix={onApplyReviewCausalityFix}
              onOpenSpan={onOpenSpan}
              onRerunReview={onRunReview}
              reviewBusy={reviewBusy}
            />
            <ReviewAuxDetails curCase={curCase} reportConfig={reportConfig} reportScopedRules={reportScopedRules} policy={policy} writingSettings={writingSettings} onRestoreCheckpoint={onRestoreCheckpoint} />
          </>
        )}
      </div>
    </aside>
  );
};
