import React from 'react';
import type {
  AdrCase,
  AdrRow,
  EditQuestionItem,
  EditQuestionOption,
} from '../../types/adr';
import { BUILTIN_MEDICAL_TERMS } from '../../constants/kaers';
import { isConfirmOnlyProposal } from '../../domain/adrUpdate';
import { diffFixText } from '../../utils/fixDiff';
import { detectForbiddenAbbrsLocal, formatMeddraKoCode } from '../../utils/ruleEngine';
import {
  appliedClarificationQuestionIds,
  normalizeClarificationQuestions,
  orderClarificationQuestions,
} from '../../workspace/clarification';
import { DeferQuestionsNotice } from './DeferQuestionsNotice';
import { EditQuestionsCard } from '../EditQuestionsCard';
import { ApplySummaryCard } from './ApplySummaryCard';
import { ForbiddenAbbrWarnings } from './ForbiddenAbbrWarnings';
import { ConfirmProposalCard } from './ConfirmProposalCard';

export interface EditMeddraTag {
  ko: string;
  code: string;
  rowIdx?: number;
}

/** 이상반응 표·제안에 매핑된 MedDRA 코드를 공식 표시명으로 모은다. */
export function collectEditMeddraTags(curCase: AdrCase): EditMeddraTag[] {
  const tags = new Map<string, EditMeddraTag>();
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
}

export const MeddraStandardTermsCard: React.FC<{
  tags: EditMeddraTag[];
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  onOpenRefModal: (tab: string) => void;
}> = ({ tags, onApplyMeddraTerm, onOpenRefModal }) => {
  if (tags.length === 0) return null;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title"><span className="dot-ind green" />MedDRA 표준 용어 ({tags.length})</div>
          <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>이상반응 표·제안에 자동 매핑된 공식 LLT</div>
        </div>
        <button type="button" className="btn-xs" onClick={() => onOpenRefModal('meddra')}>사전</button>
      </div>
      <div className="meddra-item-list">
        {tags.map((tag) => (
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
  );
};

export interface ProofreadTabPanelProps {
  curCase: AdrCase;
  customDict: string[];
  editStatusMsg: string;
  editBusy: boolean;
  onRunEdit: () => void;
  onOpenRefModal: (tab: string) => void;
  onApplyFix: (id: string) => void;
  onUndoFix: (id: string) => void;
  onApplyAllFixes: () => void;
  onUndoAllFixes: () => void;
  onApplyProposal: (id: string) => void;
  onRejectProposal: (id: string) => void;
  onUndoDetailProposal?: (id: string) => void;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string, selectedOptions?: string[]) => void;
  onRerunEditWithAnswers?: () => void;
  onApplyAnswer?: (id: string) => void;
  onDeferOpenQuestions?: () => void;
  onAddDictWord: (id: string) => void;
  onApplySafeAbbr: (orig: string, safe: string) => void;
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  onRestoreCheckpoint?: (checkpointId: string) => void;
}

/** 우측 분석 패널의 `교정` 탭. 탭 진입만으로 AI를 호출하지 않고 로컬 검사만 먼저 보여 준다. */
export const ProofreadTabPanel: React.FC<ProofreadTabPanelProps> = ({
  curCase,
  customDict,
  editStatusMsg,
  editBusy,
  onRunEdit,
  onOpenRefModal,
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
  onDeferOpenQuestions,
  onAddDictWord,
  onApplySafeAbbr,
  onApplyMeddraTerm,
  onRestoreCheckpoint,
}) => {
  const fullText = `${curCase.detail} ${curCase.opinion}`;
  const kopsWarns = detectForbiddenAbbrsLocal(fullText);
  const stdTerms = BUILTIN_MEDICAL_TERMS.filter((term) => fullText.includes(term.term));
  const editMeddraTags = React.useMemo(() => collectEditMeddraTags(curCase), [curCase]);
  const proposals = (curCase.pendingProposals || []).filter((proposal) => !proposal.rejected);
  const bulkProposals = proposals.filter((proposal) => !isConfirmOnlyProposal(proposal.kind));
  const confirmPendingProposals = proposals.filter((proposal) => isConfirmOnlyProposal(proposal.kind));
  const detailProposals = confirmPendingProposals.filter((proposal) => proposal.kind === 'detail');
  const normalizedEditQuestions = orderClarificationQuestions(
    normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions),
  );
  const openQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'open' || q.status === 'reopened').length;
  const deferredQuestionCount = normalizedEditQuestions.filter((q) => q.status === 'deferred').length;
  const appliedQuestionIds = React.useMemo(() => appliedClarificationQuestionIds(curCase), [curCase]);
  const unresolvedFixCount = curCase.fixes.filter((fx) => !fx.applied && !fx.dictAdded).length;
  const unresolvedPropCount = bulkProposals.filter((proposal) => !proposal.applied).length;
  const totalUnresolved =
    unresolvedFixCount + unresolvedPropCount + kopsWarns.length + confirmPendingProposals.filter((proposal) => !proposal.applied).length;
  const hasAnyApplied = curCase.fixes.some((fx) => fx.applied) || proposals.some((proposal) => proposal.applied);
  const hasRunEdit =
    curCase.fixes.length > 0 || Boolean(curCase.clarificationCoverage?.edit) || Boolean(editStatusMsg);
  const runEditLabel = editBusy ? '교정 중…' : hasRunEdit ? '다시 교정' : '교정 실행';

  return (
    <>
      <div className="card edit-card">
        <div className="edit-card-sticky">
          <div className="card-head" style={{ marginBottom: 0 }}>
            <div className="card-title">
              <span className="dot-ind blue" />
              교정 (교정 {curCase.fixes.length}건 · 구조화 {bulkProposals.length}건{confirmPendingProposals.length ? ` · 제안 검토 ${confirmPendingProposals.length}건` : ''})
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button type="button" className="btn-xs primary" disabled={editBusy} onClick={onRunEdit}>
                {runEditLabel}
              </button>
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
              검토할 교정 제안이 없습니다. [교정 실행]으로 본문을 검사하세요.
            </div>
          )
        )}
      </div>

      <ForbiddenAbbrWarnings warnings={kopsWarns} onApplySafeAbbr={onApplySafeAbbr} />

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
            {stdTerms.map((term) => (
              <button
                key={term.term}
                type="button"
                className="att-chip"
                style={{ fontSize: 11, cursor: 'pointer' }}
                onClick={() => onOpenRefModal('builtin')}
                title={`${term.full} — ${term.ko} (${term.source})`}
              >
                {term.term}
              </button>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>감지된 용어 없음</div>
        )}
      </div>

      <MeddraStandardTermsCard tags={editMeddraTags} onApplyMeddraTerm={onApplyMeddraTerm} onOpenRefModal={onOpenRefModal} />

      {detailProposals.map((proposal) => (
        <ConfirmProposalCard
          key={proposal.id}
          proposal={proposal}
          onApplyProposal={onApplyProposal}
          onRejectProposal={onRejectProposal}
          onUndoDetailProposal={onUndoDetailProposal}
        />
      ))}

      {curCase.fixes.map((fx) => {
        const done = fx.applied || fx.dictAdded;
        const { origParts, suggParts } = diffFixText(fx.orig, fx.sugg);
        const dictTerm = fx.orig.trim();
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
                      title={`원문 "${dictTerm}"을(를) 의학사전 예외 단어로 등록해 다음 교정에서 제외합니다`}
                      aria-label={`"${dictTerm}" 의학사전 추가`}
                      onClick={() => onAddDictWord(fx.id)}
                    >
                      &ldquo;{dictTerm}&rdquo; 의학사전 추가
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

      {proposals.filter((proposal) => proposal.kind !== 'detail').map((proposal) => {
        if (isConfirmOnlyProposal(proposal.kind)) {
          return (
            <ConfirmProposalCard
              key={proposal.id}
              proposal={proposal}
              onApplyProposal={onApplyProposal}
              onRejectProposal={onRejectProposal}
            />
          );
        }
        return (
          <div key={proposal.id} className={`fix-card ${proposal.applied ? 'done' : ''}`}>
            <div className="fix-head">
              <div className="fix-title"><span className="dot-ind green" /><span>{proposal.label}</span></div>
              <span className="fix-state">{proposal.applied ? '표 반영됨 ✓' : '구조화 제안'}</span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ink)' }}>{proposal.summary}</div>
            {proposal.warning && (
              <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>확인 필요: {proposal.warning}</div>
            )}
            {!proposal.applied && (
              <div className="fix-btns">
                <button type="button" className="fix-sugg" onMouseDown={(event) => event.preventDefault()} onClick={() => onApplyProposal(proposal.id)}>적용</button>
                <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onRejectProposal(proposal.id)}>거부</button>
              </div>
            )}
          </div>
        );
      })}

      <DeferQuestionsNotice
        openQuestionCount={openQuestionCount}
        deferredQuestionCount={deferredQuestionCount}
        onDeferOpenQuestions={onDeferOpenQuestions}
      />
      <EditQuestionsCard
        evidence={curCase.evidence}
        items={normalizedEditQuestions}
        appliedQuestionIds={appliedQuestionIds}
        collapsible
        defaultCollapsed
        resetCollapseKey={curCase.id}
        editBusy={editBusy}
        rerunBusyLabel="교정 중…"
        rerunLabel="답변 반영 · 다시 교정"
        onAnswerEditQuestion={onAnswerEditQuestion}
        onRerunEditWithAnswers={onRerunEditWithAnswers}
        onApplyAnswer={onApplyAnswer}
      />
      <ApplySummaryCard curCase={curCase} onRestoreCheckpoint={onRestoreCheckpoint} />

      {totalUnresolved > 0 && (
        <div style={{ fontSize: 11.5, color: 'var(--amber)', fontWeight: 600, textAlign: 'center' }}>
          남은 교정 항목 {totalUnresolved}건
        </div>
      )}
    </>
  );
};
