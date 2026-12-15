import { appliedClarificationQuestionIds, summarizeCaseApplyStatus } from '../workspace/applySummary';
import { clarificationBasis, reviewClarificationGaps } from '../workspace/reviewSnapshot';
import { normalizeClarificationQuestions, orderClarificationQuestions } from '../workspace/clarification';
import { EditQuestionsCard } from './EditQuestionsCard';
import { diffFixText } from '../utils/fixDiff';
import {
  computeSingleBendConnector,
  findJumpTargetElement,
  type JumpConnectorGeometry,
} from '../utils/jumpConnector';
import React from 'react';
import { BUILTIN_MEDICAL_TERMS } from '../constants/kaers';
import type {
  AdrCase,
  AdrRow,
  ChatFieldJump,
  EditQuestionOption,
  EvaluationProfile,
  PolicyMode,
  StructuredProposal,
  WorkflowStep,
} from '../types/adr';
import { shortNaranjoScore, shortWhoLabel } from '../domain/evalChecklist';
import {
  getActiveEvaluationProfile,
  getEvaluationSelectionValue,
  POLICY_MODE_LABELS,
  PROFILE_SELECT_PREFIX,
} from '../utils/reportConfig';
import { detectForbiddenAbbrsLocal, formatMeddraKoCode } from '../utils/ruleEngine';
import { isConfirmOnlyProposal } from '../domain/adrUpdate';
import { Mascot } from './Mascot';
import { NaranjoItemList, PairEvalGrid } from './PairEvalDetail';
import type { KaersAuditStatus } from '../types/adr';
import { TimelineSection } from './rightpanel/TimelineSection';
import { LiteratureSection } from './rightpanel/LiteratureSection';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { tokenizeKaersSummary } from '../utils/kaersHighlight';
import { analyzeRuleApplicationPlan, RULE_SCOPE_LABELS } from '../utils/ruleApplication';
import { EvaluationHistoryCompare } from './rightpanel/EvaluationHistoryCompare';

function formatShortSae(sae: string): string {
  const trimmed = (sae || '').trim();
  if (!trimmed) return '-';
  if (/비중대|non[- ]?serious/i.test(trimmed)) return '비중대';
  return trimmed;
}

/** 사용자 정의 평가 기준을 줄바꿈 기준으로 분리해 접힘/펼침 목록으로 만든다. */
function splitCriteriaLines(text: string): string[] {
  return text
    .trim()
    .split(/\n+/)
    .map((item) => item.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim())
    .filter(Boolean);
}

/**
 * 사용자 수락 전에는 아무 것도 바꾸지 않는 확인 제안 영역 (보고서 분리 · 증상 묶기).
 * 인과성·중증도 카드 하단에 인라인으로 배치한다.
 */
const ConfirmProposalCard: React.FC<{
  proposal: StructuredProposal;
  onApplyProposal: (id: string) => void;
  onRejectProposal: (id: string) => void;
  onUndoDetailProposal?: (id: string) => void;
}> = ({ proposal, onApplyProposal, onRejectProposal, onUndoDetailProposal }) => {
  const applied = proposal.applied;
  if (proposal.kind === 'detail') {
    const revisedDetail = String(proposal.payload.revisedDetail || '');
    return (
      <div className={`fix-card detail-proposal-card ${applied ? 'done' : ''}`}>
        <div className="fix-head">
          <div className="fix-title"><span className="dot-ind green" /><span>{proposal.label}</span></div>
          <span className="fix-state">{applied ? '본문 반영됨 ✓' : '선택 적용'}</span>
        </div>
        <details className="detail-proposal-preview" open>
          <summary>정리된 상세내용 미리보기</summary>
          <div className="detail-proposal-text">{revisedDetail}</div>
        </details>
        <div className="fix-btns">
          {!applied ? (
            <>
              <button type="button" className="fix-sugg" onClick={() => onApplyProposal(proposal.id)}>정리본 적용</button>
              <button type="button" className="btn-xs" onClick={() => onRejectProposal(proposal.id)}>거부</button>
            </>
          ) : (
            onUndoDetailProposal && (
              <button type="button" className="btn-xs" onClick={() => onUndoDetailProposal(proposal.id)}>↶ 원문으로 되돌리기</button>
            )
          )}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
          원문은 ① 쓰기 탭에 그대로 보존되며 적용 후에도 되돌릴 수 있습니다.
        </div>
      </div>
    );
  }
  if (proposal.kind === 'symptomGroup') {
    const symptoms = Array.isArray(proposal.payload.symptoms) ? proposal.payload.symptoms : [];
    const diagnosis = String(proposal.payload.diagnosis || '');
    const reason = String(proposal.payload.reason || '');
    return (
      <div className={`confirm-inline-strip ${applied ? 'done' : ''}`}>
        <div className="confirm-inline-head">
          <div className="fix-title"><span className="dot-ind amber" /><span>증상 묶기 제안 (진단명으로 보고)</span></div>
          <span className="fix-state">{applied ? '표 반영됨 ✓' : '확인 필요'}</span>
        </div>
        <div className="confirm-inline-summary">증상 행: &quot;{symptoms.join(' · ')}&quot;</div>
        {!applied && (
          <div className="fix-btns">
            <button type="button" className="fix-sugg" title="클릭하여 표에 적용" onClick={() => onApplyProposal(proposal.id)}>{diagnosis}</button>
            <button type="button" className="btn-xs" onClick={() => onRejectProposal(proposal.id)}>거부</button>
          </div>
        )}
        {proposal.warning && (
          <div className="confirm-inline-warn">확인 필요: {proposal.warning}</div>
        )}
        <details className="confirm-more-details">
          <summary>증상 묶기 기준 · 동작 안내</summary>
          <div>
            {reason || '하나의 진단이 여러 증상·징후를 설명하면 진단명으로 보고하는 것이 맞습니다(MedDRA PtC). 적용을 누르면 이상반응 표에서 증상 행을 진단명 한 행으로 묶습니다.'}
          </div>
        </details>
      </div>
    );
  }
  const events = Array.isArray(proposal.payload.events)
    ? proposal.payload.events.filter(
        (event): event is { term: string; drug?: string } =>
          Boolean(event && typeof event === 'object' && typeof event.term === 'string')
      )
    : [];
  const reason = String(proposal.payload.reason || '');
  return (
    <div className={`confirm-inline-strip ${applied ? 'done' : ''}`}>
      <div className="confirm-inline-head">
        <div className="fix-title"><span className="dot-ind amber" /><span>보고서 분리 제안</span></div>
        <span className="fix-state">{applied ? '분리 완료 ✓' : '확인 필요'}</span>
      </div>
      <div className="confirm-inline-summary">
        한 문서에 진단이 다른 이상반응 {events.length}건이 함께 있습니다: {events.map((e) => [e.drug, e.term].filter(Boolean).join(' — ')).join(' / ')}
      </div>
      {!applied && (
        <div className="fix-btns">
          <button type="button" className="fix-sugg" title="클릭하여 사건별 문서로 분리" onClick={() => onApplyProposal(proposal.id)}>사건별 문서로 분리</button>
          <button type="button" className="btn-xs" onClick={() => onRejectProposal(proposal.id)}>거부</button>
        </div>
      )}
      {proposal.warning && (
        <div className="confirm-inline-warn">확인 필요: {proposal.warning}</div>
      )}
      <details className="confirm-more-details">
        <summary>분리 기준 · 동작 안내</summary>
        <div>
          {reason ? `${reason} ` : ''}사건마다 문서로 나눌 수 있습니다(선택). 나누지 않고 한 보고서에 여러 사건을 그대로 두어도 정상 흐름이며, 그때도 인과성·중대성은 의심약–이상반응 쌍별로 평가됩니다. 적용하면 사건마다 새 문서를 만들고 환자 정보·병용의약품·본문을 복사합니다. 원본 문서는 그대로 유지됩니다.
        </div>
      </details>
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
  onOpenKaers?: () => void;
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
  onRestoreCheckpoint?: (checkpointId: string) => void;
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
  onOpenKaers: _onOpenKaers,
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
  onRestoreCheckpoint,
}) => {
  const fullText = `${curCase.detail} ${curCase.opinion}`;
  const kopsWarns = detectForbiddenAbbrsLocal(fullText);
  const stdTerms = BUILTIN_MEDICAL_TERMS.filter((t) => fullText.includes(t.term));
  // ② 첨삭에서도 이상반응 표·제안에 매핑된 MedDRA 코드를 보여 준다.
  // `표준 의학용어(약어 사전)`와 혼동하지 않도록 별도 `MedDRA 표준 용어` 카드로 표시한다.
  const editMeddraTags = React.useMemo(() => {
    const tags = new Map<string, { ko: string; code: string; rowIdx?: number }>();
    const add = (term: string | undefined, code: string | undefined, rowIdx?: number) => {
      const cleanCode = (code ?? '').trim();
      if (!cleanCode) return;
      const existing = tags.get(cleanCode);
      if (existing) {
        if (existing.rowIdx === undefined && rowIdx !== undefined) {
          tags.set(cleanCode, { ...existing, rowIdx });
        }
        return;
      }
      tags.set(cleanCode, { ko: (term ?? '').trim() || cleanCode, code: cleanCode, rowIdx });
    };
    for (const tag of curCase.meddra) add(tag.ko, tag.code);
    curCase.adrRows.forEach((row, idx) => add(row.meddraLabel || row.term, row.meddra, idx));
    for (const proposal of curCase.pendingProposals ?? []) {
      if (proposal.kind !== 'adr' || proposal.rejected) continue;
      const rows = Array.isArray(proposal.payload.adrRows) ? (proposal.payload.adrRows as AdrRow[]) : [];
      for (const row of rows) add(row.meddraLabel || row.term, row.meddra);
    }
    return [...tags.values()];
  }, [curCase]);
  const proposals = (curCase.pendingProposals || []).filter((p) => !p.rejected);
  // 본문 정리·분리·증상 묶기 제안은 개별 카드에서만 수락할 수 있다 (모두 적용에 포함하지 않음).
  const bulkProposals = proposals.filter((p) => !isConfirmOnlyProposal(p.kind));
  const confirmPendingProposals = proposals.filter((p) => isConfirmOnlyProposal(p.kind));
  const detailProposals = confirmPendingProposals.filter((p) => p.kind === 'detail');
  const reviewConfirmProposals = confirmPendingProposals.filter((p) => p.kind === 'split' || p.kind === 'symptomGroup');
  const normalizedEditQuestions = orderClarificationQuestions(normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions));
  const openQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'open' || q.status === 'reopened').length;
  const deferredQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'deferred').length;
  const appliedQuestionIds = React.useMemo(() => appliedClarificationQuestionIds(curCase), [curCase]);
  const applyStatusSummary = React.useMemo(() => summarizeCaseApplyStatus(curCase), [curCase]);
  const unresolvedFixCount = curCase.fixes.filter((f) => !f.applied && !f.dictAdded).length;
  const unresolvedPropCount = bulkProposals.filter((p) => !p.applied).length;
  const totalUnresolved = unresolvedFixCount + unresolvedPropCount + kopsWarns.length + confirmPendingProposals.filter((p) => !p.applied).length;
  const hasAnyApplied =
    curCase.fixes.some((f) => f.applied) || proposals.some((p) => p.applied);
  const pairEvals = curCase.evalSummary.pairEvals || [];
  const [expandedPair, setExpandedPair] = React.useState<number | null>(null);
  const [kaersAuditFilter, setKaersAuditFilter] = React.useState<'gaps' | 'all'>('gaps');
  const [activeJump, setActiveJump] = React.useState<{ jump: ChatFieldJump; sourceEl: HTMLElement } | null>(null);
  const [jumpLine, setJumpLine] = React.useState<JumpConnectorGeometry | null>(null);
  React.useEffect(() => {
    setActiveJump(null);
  }, [curCase.id, curStep]);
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
  const rulePlan = reportConfig
    ? analyzeRuleApplicationPlan({
        reportConfig,
        caseRules: reportScopedRules,
        policy,
      })
    : null;
  const checkpoints = curCase.checkpoints ?? [];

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
                <div className="cond-item">• EMR 원문·경과 내용을 본문에 붙여넣거나 자유 작성</div>
                <div className="cond-item">• ② 첨삭에서 환자 정보·약물·이상반응 표 구조화 및 확인</div>
                <div className="cond-item">• 증상 발현 시점, 대증 처치, 회복(중단) 경과 정리</div>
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
                    ② 첨삭 (첨삭 {curCase.fixes.length}건 · 구조화 {bulkProposals.length}건{confirmPendingProposals.length ? ` · 제안 검토 ${confirmPendingProposals.length}건` : ''})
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
                      title="표·문장 제안만 적용합니다. 본문 정리본은 아래 [정리본 적용]으로 따로 반영합니다."
                    >
                      표·문장 모두 적용 ({unresolvedFixCount + unresolvedPropCount})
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
                {detailProposals.some((proposal) => !proposal.applied) && (
                  <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', marginTop: 4 }}>
                    본문 정리본 {detailProposals.filter((proposal) => !proposal.applied).length}건은 위 버튼에 포함되지 않습니다. 아래 [정리본 적용]으로 따로 반영하세요.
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

            {openQuestionCount > 0 && onDeferOpenQuestions ? (
              <div className="card eq-defer-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                <span>남은 확인 질문 {openQuestionCount}건</span>
                <button type="button" className="btn-xs" onClick={onDeferOpenQuestions}>모두 보류하고 계속</button>
              </div>
            ) : deferredQuestionCount > 0 ? (
              <div className="card eq-defer-card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                보류된 확인 질문 {deferredQuestionCount}건 (아래 확인 질문 카드에서 언제든 다시 응답할 수 있습니다)
              </div>
            ) : null}
            <EditQuestionsCard
              evidence={curCase.evidence}
              items={normalizedEditQuestions}
              appliedQuestionIds={appliedQuestionIds}
              collapsible
              defaultCollapsed
              resetCollapseKey={curCase.id}
              editBusy={editBusy}
              onAnswerEditQuestion={onAnswerEditQuestion}
              onRerunEditWithAnswers={onRerunEditWithAnswers}
              onApplyAnswer={onApplyAnswer}
            />
            {(applyStatusSummary.sentenceFixes.total > 0 ||
              applyStatusSummary.tableProposals.total > 0 ||
              applyStatusSummary.revisedDetail.total > 0 ||
              applyStatusSummary.clarifications.total > 0 ||
              checkpoints.length > 0) && (
              <details className="card apply-summary-card review-aux-details" aria-label="반영 현황 · 적용 이력" style={{ fontSize: 11.5 }}>
                <summary className="review-aux-summary">
                  <span className="card-title"><span className="dot-ind blue" />반영 현황 · 적용 이력</span>
                  <span className="review-aux-summary-badges">
                    {(applyStatusSummary.sentenceFixes.pending + applyStatusSummary.tableProposals.pending + applyStatusSummary.revisedDetail.pending + applyStatusSummary.clarifications.pendingApply) > 0 && (
                      <span className="rule-badge-pill">
                        대기 {applyStatusSummary.sentenceFixes.pending + applyStatusSummary.tableProposals.pending + applyStatusSummary.revisedDetail.pending + applyStatusSummary.clarifications.pendingApply}
                      </span>
                    )}
                    {checkpoints.length > 0 && (
                      <span className="rule-badge-pill">복원 {checkpoints.length}</span>
                    )}
                    {applyStatusSummary.restoredCheckpointCount > 0 && (
                      <span className="rule-badge-pill">되돌림 {applyStatusSummary.restoredCheckpointCount}회</span>
                    )}
                  </span>
                </summary>
                <div className="review-aux-body">
                  <div style={{ display: 'grid', gap: 4, color: 'var(--ink-soft)' }}>
                    {applyStatusSummary.sentenceFixes.total > 0 && (
                      <div>문장 첨삭: 반영 {applyStatusSummary.sentenceFixes.applied}/{applyStatusSummary.sentenceFixes.total} · 대기 {applyStatusSummary.sentenceFixes.pending}</div>
                    )}
                    {applyStatusSummary.tableProposals.total > 0 && (
                      <div>표 구조화: 반영 {applyStatusSummary.tableProposals.applied}/{applyStatusSummary.tableProposals.total} · 대기 {applyStatusSummary.tableProposals.pending}</div>
                    )}
                    {applyStatusSummary.revisedDetail.total > 0 && (
                      <div>본문 정리본: 반영 {applyStatusSummary.revisedDetail.applied}/{applyStatusSummary.revisedDetail.total} · 대기 {applyStatusSummary.revisedDetail.pending}</div>
                    )}
                    {(applyStatusSummary.suspectSelection.selectedDrugs.length > 0 || applyStatusSummary.suspectSelection.openAttributionCount > 0) && (
                      <div>의심약 선택: 확정 {applyStatusSummary.suspectSelection.selectedDrugs.length}건{applyStatusSummary.suspectSelection.openAttributionCount > 0 ? ` · 미확인 질문 ${applyStatusSummary.suspectSelection.openAttributionCount}건` : ''}</div>
                    )}
                    {applyStatusSummary.clarifications.total > 0 && (
                      <div>확인 질문 변경: 반영됨 {applyStatusSummary.clarifications.applied} · 적용 대기 {applyStatusSummary.clarifications.pendingApply} · 보류 {applyStatusSummary.clarifications.deferred}</div>
                    )}
                  </div>
                  {checkpoints.length > 0 && (
                    <div className="checkpoint-list" style={{ marginTop: 8 }}>
                      {checkpoints.slice(0, 3).map((checkpoint) => (
                        <div className="checkpoint-row" key={checkpoint.id}>
                          <div>
                            <strong>{checkpoint.label}</strong>
                            <span>{new Date(checkpoint.createdAt).toLocaleString('ko-KR')}{checkpoint.restoredAt ? ' · 복원됨' : ''}</span>
                          </div>
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={!onRestoreCheckpoint}
                            onClick={() => onRestoreCheckpoint?.(checkpoint.id)}
                            aria-label={`첨삭 복원 지점 ${checkpoint.label}로 되돌리기`}
                          >
                            되돌리기
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            )}

            {detailProposals.map((sp) => (
              <ConfirmProposalCard
                key={sp.id}
                proposal={sp}
                onApplyProposal={onApplyProposal}
                onRejectProposal={onRejectProposal}
                onUndoDetailProposal={onUndoDetailProposal}
              />
            ))}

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
              const { origParts, suggParts } = diffFixText(fx.orig, fx.sugg);
              const dictTerm = fx.orig.trim();
              const dictShort = dictTerm;
              return (
                <div key={fx.id} className={`fix-card ${done ? 'done' : ''}`}>
                  <div className="fix-head">
                    <div className="fix-title"><span className={`dot-ind ${fx.type === 'spell' ? 'blue' : 'amber'}`} /><span>{fx.typeLabel}</span></div>
                    <span className="fix-state">{fx.applied ? '반영됨 ✓' : fx.dictAdded ? '사전 제외 ✓' : '검토 필요'}</span>
                  </div>
                  {fx.dictAdded ? (
                    <div className="fix-orig">
                      <span className="fix-label">예외 단어</span>
                      <span className="fix-diff-text">&ldquo;{fx.orig}&rdquo;</span>
                    </div>
                  ) : (
                    <div className={`fix-orig ${fx.applied ? 'is-applied' : ''}`}>
                      <span className="fix-label">원문</span>
                      <span className="fix-diff-text">
                        {origParts.map((part, idx) =>
                          part.changed ? <mark key={idx} className="fix-diff-del">{part.text}</mark> : <React.Fragment key={idx}>{part.text}</React.Fragment>
                        )}
                      </span>
                    </div>
                  )}
                  {fx.applied && (
                    <div className="fix-applied-result">
                      <span className="fix-label is-applied">적용됨</span>
                      <span className="fix-diff-text">
                        {suggParts.map((part, idx) =>
                          part.changed ? <mark key={idx} className="fix-diff-applied">{part.text}</mark> : <React.Fragment key={idx}>{part.text}</React.Fragment>
                        )}
                      </span>
                    </div>
                  )}
                  <div className="fix-btns">
                    {!done ? (
                      <>
                        <button type="button" className="fix-sugg" title="클릭하여 본문에 적용" onClick={() => onApplyFix(fx.id)}>
                          {suggParts.map((part, idx) =>
                            part.changed ? <mark key={idx} className="fix-diff-ins">{part.text}</mark> : <React.Fragment key={idx}>{part.text}</React.Fragment>
                          )}
                        </button>
                        {fx.type === 'spell' && dictTerm && (
                          <button
                            type="button"
                            className="btn-xs fix-dict-btn"
                            title={`원문 "${dictTerm}"을(를) 의학사전 예외 단어로 등록해 다음 첨삭에서 제외합니다`}
                            aria-label={`"${dictTerm}" 의학사전 추가`}
                            onClick={() => onAddDictWord(fx.id)}
                          >
                            &ldquo;{dictShort}&rdquo; 의학사전 추가
                          </button>
                        )}
                      </>
                    ) : (
                      <button type="button" className="btn-xs" onClick={() => onUndoFix(fx.id)}>↶ 되돌리기</button>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{fx.desc}</div>
                </div>
              );
            })}

            {proposals.filter((sp) => sp.kind !== 'detail').map((sp) => {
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

            {editMeddraTags.length > 0 && (
              <div className="card">
                <div className="card-head">
                  <div>
                    <div className="card-title"><span className="dot-ind green" />MedDRA 표준 용어 ({editMeddraTags.length})</div>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>이상반응 표·제안에 자동 매핑된 공식 LLT</div>
                  </div>
                  <button type="button" className="btn-xs" onClick={() => onOpenRefModal('meddra')}>사전</button>
                </div>
                <div className="meddra-item-list">
                  {editMeddraTags.map((tag) => (
                    <div key={tag.code} className="meddra-item">
                      <span><b>{formatMeddraKoCode(tag.ko, tag.code)}</b></span>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => onApplyMeddraTerm(tag.ko, tag.code, tag.rowIdx)}
                        title="2. 이상반응 표에 적용"
                      >
                        표에 적용
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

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
                onRunReview();
              }}
            >
              ③ 리뷰로 →
            </button>
          </>
        )}

        {curStep === 3 && (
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
                          {grp.items.map(({ pe, origIdx }) => {
                            const isOpen = expandedPair === origIdx;
                            const isSerious = /중대|serious|입원|사망|생명/i.test(pe.sae) && !/비중대/i.test(pe.sae);
                            return (
                              <div key={pe.id || origIdx} className={`pair-eval-item ${isOpen ? 'open' : ''}`}>
                                <button
                                  type="button"
                                  className="pair-eval-toggle"
                                  onClick={() => setExpandedPair(isOpen ? null : origIdx)}
                                  aria-expanded={isOpen}
                                >
                                  <span className="pair-eval-main">
                                    <span className="pair-eval-title">
                                      {pe.term?.trim() || '이상반응'}
                                    </span>
                                    <span className="pair-eval-grades">
                                      <span className="pair-grade-chip">{shortWhoLabel(pe.who)}</span>
                                      <span className="pair-grade-chip">Naranjo {shortNaranjoScore(pe.naranjo)}</span>
                                      <span className={`pair-grade-chip ${isSerious ? 'serious' : ''}`}>{formatShortSae(pe.sae)}</span>
                                      {pe.source === 'ai' && <span className="pair-grade-chip ai">AI 추정</span>}
                                      {pe.gradeConflict && (
                                        <span className="pair-grade-chip warn" title={pe.gradeConflict}>AI 상향 불일치</span>
                                      )}
                                    </span>
                                  </span>
                                  <span className="pair-eval-chevron" aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
                                </button>
                                {isOpen && (
                                  <div className="pair-eval-body">
                                    <PairEvalGrid pe={pe} />
                                    <NaranjoItemList
                                      items={pe.naranjoItems}
                                      unassessable={pe.naranjo.includes('평가불가') || pe.naranjo === '미평가'}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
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

            <section className="card review-check-card" aria-label="KAERS / ICH E2B(R3) 보고 완성도 감사">
              <div className="review-check-head">
                <div className="review-check-hero">
                  <Mascot className="speech-mascot" />
                  <div className="review-check-hero-title">선생님, 아래 항목을 한 번 확인해 보세요</div>
                </div>
                <span className={`citation-badge ${kaersAudit.requiredMissingCount > 0 ? 'fabricated' : kaersGapItems.length === 0 ? 'ok' : 'mismatch'}`}>
                  완성도 {kaersAudit.scorePercent}%
                </span>
              </div>
              <div className="review-check-sub">KAERS / ICH E2B(R3) 보고 완성도 · 제출 전 확인</div>

              <div className="kaers-progress-track" aria-hidden="true">
                <div
                  className={`kaers-progress-fill ${kaersAudit.requiredMissingCount > 0 ? 'danger' : kaersGapItems.length === 0 ? 'ok' : 'warn'}`}
                  style={{ width: `${kaersAudit.scorePercent}%` }}
                />
              </div>

              <div className="kaers-audit-summary">
                <span className="kaers-stat"><span className="dot-ind green" />충족 {kaersAudit.presentCount}</span>
                <span className="kaers-stat"><span className="dot-ind amber" />부분 {kaersAudit.partialCount}</span>
                <span className="kaers-stat"><span className="dot-ind red" />누락 {kaersAudit.missingCount}</span>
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
                          {item.status !== 'present' && item.jumpTarget && onJumpToField && (
                            <button
                              type="button"
                              className="btn-xs kaers-jump-btn"
                              aria-label={`${item.title} 이동`}
                              title={`${item.title} 이동`}
                              onMouseEnter={(e) => {
                                const sourceEl = e.currentTarget;
                                setActiveJump({ jump: item.jumpTarget!, sourceEl });
                              }}
                              onMouseLeave={(e) => {
                                const sourceEl = e.currentTarget;
                                setActiveJump((prev) => (prev?.sourceEl === sourceEl ? null : prev));
                              }}
                              onFocus={(e) => {
                                const sourceEl = e.currentTarget;
                                setActiveJump({ jump: item.jumpTarget!, sourceEl });
                              }}
                              onBlur={(e) => {
                                const sourceEl = e.currentTarget;
                                setActiveJump((prev) => (prev?.sourceEl === sourceEl ? null : prev));
                              }}
                              onClick={(e) => {
                                const sourceEl = e.currentTarget;
                                setActiveJump({ jump: item.jumpTarget!, sourceEl });
                                onJumpToField(item.jumpTarget!);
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
                <div className="review-check-empty-ok">
                  KAERS / E2B(R3) 보고 항목이 모두 충족되었습니다.
                </div>
              )}

              {curCase.evalSummary.doubts.length > 0 ? (
                <div className="review-doubt-sub">
                  <div className="review-doubt-sub-title">날짜 · 임상 확인 ({curCase.evalSummary.doubts.length}건)</div>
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
                </div>
              ) : kaersGapItems.length === 0 ? (
                <div className="review-check-empty-ok" style={{ marginTop: 6 }}>
                  제출 전 확인할 누락·보완 사항이 없습니다.
                </div>
              ) : null}
            </section>

            {openQuestionCount > 0 && onDeferOpenQuestions ? (
              <div className="card eq-defer-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                <span>남은 확인 질문 {openQuestionCount}건</span>
                <button type="button" className="btn-xs" onClick={onDeferOpenQuestions}>모두 보류하고 계속</button>
              </div>
            ) : deferredQuestionCount > 0 ? (
              <div className="card eq-defer-card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                보류된 확인 질문 {deferredQuestionCount}건 (아래 확인 질문 카드에서 언제든 다시 응답할 수 있습니다)
              </div>
            ) : null}
            <EditQuestionsCard
              evidence={curCase.evidence}
              items={normalizedEditQuestions}
              appliedQuestionIds={appliedQuestionIds}
              collapsible
              defaultCollapsed
              resetCollapseKey={curCase.id}
              editBusy={editBusy}
              onAnswerEditQuestion={onAnswerEditQuestion}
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

            <details className="card review-aux-details">
              <summary className="review-aux-summary">
                <span className="card-title"><span className="dot-ind blue" />이력 · 복원 · 규칙</span>
                <span className="review-aux-summary-badges">
                  {checkpoints.length > 0 && <span className="rule-badge-pill">복원 {checkpoints.length}</span>}
                  {(curCase.evaluationHistory?.length ?? 0) >= 2 && <span className="rule-badge-pill">비교</span>}
                  {rulePlan && rulePlan.conflicts.length > 0 && <span className="rule-badge-pill">규칙 충돌 {rulePlan.conflicts.length}</span>}
                </span>
              </summary>
              <div className="review-aux-body">
                {checkpoints.length > 0 && (
                  <section className="card checkpoint-card phase4-review-card" role="region" aria-label="수정 전 복원 지점">
                    <div className="card-head">
                      <div className="card-title"><span className="dot-ind blue" />수정 전 복원 지점</div>
                      <span className="rule-badge-pill">{checkpoints.length}개</span>
                    </div>
                    <div className="checkpoint-list">
                      {checkpoints.map((checkpoint) => (
                        <div className="checkpoint-row" key={checkpoint.id}>
                          <div>
                            <strong>{checkpoint.label}</strong>
                            <span>{new Date(checkpoint.createdAt).toLocaleString('ko-KR')}{checkpoint.restoredAt ? ' · 복원됨' : ''}</span>
                          </div>
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={!onRestoreCheckpoint}
                            onClick={() => onRestoreCheckpoint?.(checkpoint.id)}
                            aria-label={`복원 지점 ${checkpoint.label}로 되돌리기`}
                          >
                            되돌리기
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <EvaluationHistoryCompare curCase={curCase} />
                {rulePlan && (
                  <section className="card rule-application-card phase4-review-card" role="region" aria-label="사용자 규칙 적용 결과">
                    <div className="card-head">
                      <div className="card-title"><span className="dot-ind green" />규칙 적용 결과</div>
                      <span className="rule-badge-pill">적용 {rulePlan.applied.length} · 미적용 {rulePlan.notApplied.length}</span>
                    </div>
                    <p className="rule-priority-line">
                      임상 사실 보존 &gt; 안전성/규칙 엔진 &gt; 문서별 규칙 &gt; 공통 스타일 규칙
                    </p>
                    <details className="rule-status-details" open={rulePlan.conflicts.length > 0}>
                      <summary>적용한 규칙</summary>
                      <ul>
                        {rulePlan.applied
                          .filter((item) => !(item.scope === 'profile' && activeProfile?.criteria?.includes(item.text)))
                          .map((item) => <li key={item.id}><span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}</li>)}
                      </ul>
                    </details>
                    {rulePlan.applied.length === 2 && (
                      <p className="rule-priority-line">현재 별도 사용자 규칙은 없고 임상 사실·안전성 기준만 적용 중입니다.</p>
                    )}
                    {rulePlan.notApplied.length > 0 && (
                      <details className="rule-status-details">
                        <summary>적용하지 못한 규칙</summary>
                        <ul>
                          {rulePlan.notApplied.map((item) => (
                            <li key={item.id}><span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}<em>{item.reason}</em></li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {rulePlan.conflicts.length > 0 && (
                      <div role="status" className="rule-conflict-note">
                        충돌 {rulePlan.conflicts.length}건 · {rulePlan.conflicts[0].reason}
                      </div>
                    )}
                  </section>
                )}
              </div>
            </details>
          </>
        )}
      </div>
      {jumpLine && (
        <svg className="kaers-jump-connector" aria-hidden="true">
          <polyline points={jumpLine.points} />
          <circle cx={jumpLine.startX} cy={jumpLine.startY} r="2.5" />
          <circle cx={jumpLine.endX} cy={jumpLine.endY} r="3.5" />
        </svg>
      )}
    </aside>
  );
};
