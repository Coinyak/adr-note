import React, { useEffect, useState } from 'react';

import type { StructuredProposal } from '../../types/adr';
import { isNumericTableHoldAck } from '../../domain/proposalConfirmation';
import type { NumericHoldRow } from '../../domain/verification/numericQuarantine';

const HOLD_FIELD_LABELS: Record<string, string> = {
  dose: '1회량', doseNote: '용량', freq: '1일 횟수', interval: '투여 간격', timeNote: '발현 시점',
  startDate: '시작일', endDate: '종료일', indication: '적응증', note: '비고', drug: '의약품명', term: '이상반응명',
};

/**
 * 사용자 수락 전에는 아무 것도 바꾸지 않는 확인 제안 영역 (보고서 분리 · 증상 묶기).
 * 인과성·중증도 카드 하단에 인라인으로 배치한다.
 */
export const ConfirmProposalCard: React.FC<{
  proposal: StructuredProposal;
  currentText?: string;
  onApplyProposal: (id: string, payloadOverride?: Record<string, unknown>) => void;
  onRejectProposal: (id: string) => void;
  onUndoDetailProposal?: (id: string) => void;
}> = ({ proposal, currentText, onApplyProposal, onRejectProposal, onUndoDetailProposal }) => {
  const applied = proposal.applied;
  const payloadText = proposal.kind === 'detail'
    ? String(proposal.payload.revisedDetail || '')
    : String(proposal.payload.opinion || '');
  const [draft, setDraft] = useState(payloadText);
  useEffect(() => {
    setDraft(payloadText);
  }, [proposal.id, payloadText]);
  const candidateBlocked = Boolean(proposal.blocked) && draft === payloadText;
  const blockedReason = proposal.blocked ? proposal.warning : undefined;

  if (isNumericTableHoldAck(proposal)) {
    const holdRows = Array.isArray(proposal.payload.holdRows) ? proposal.payload.holdRows as NumericHoldRow[] : [];
    return (
      <div className={`fix-card ${applied ? 'done' : ''}`}>
        <div className="fix-head">
          <div className="fix-title"><span className="dot-ind amber" /><span>{proposal.label}</span></div>
          <span className="fix-state">{applied ? '확인됨 ✓' : '확인 필요'}</span>
        </div>
        {holdRows.length > 0 ? (
          <ul aria-label="보류한 값" style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, color: 'var(--ink)' }}>
            {holdRows.map((row, index) => (
              <li key={`${row.rowKey}-${row.field}-${index}`}>
                {row.rowKey} · {HOLD_FIELD_LABELS[row.field] ?? row.field}
                <div style={{ fontSize: 11, color: 'var(--red)' }}>{row.message}</div>
              </li>
            ))}
          </ul>
        ) : <div style={{ fontSize: 11.5, color: 'var(--ink)' }}>{proposal.summary}</div>}
        {proposal.warning && (
          <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>확인 필요: {proposal.warning}</div>
        )}
        {!applied && (
          <div className="fix-btns">
            <button type="button" className="fix-sugg" title="현재 표는 유지하고 확인 처리합니다" onMouseDown={(event) => event.preventDefault()} onClick={() => onApplyProposal(proposal.id)}>확인</button>
            <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onRejectProposal(proposal.id)}>거부</button>
          </div>
        )}
      </div>
    );
  }
  if (proposal.kind === 'detail' || proposal.kind === 'opinion') {
    const isDetail = proposal.kind === 'detail';
    const applyLabel = isDetail ? '정리본 적용' : '의견 적용';
    const fieldLabel = isDetail ? '상세내용 후보' : '검토의견 후보';
    const stateText = applied
      ? (isDetail ? '본문 반영됨 ✓' : '의견 반영됨 ✓')
      : candidateBlocked ? '적용 보류' : '선택 적용';
    return (
      <div className={`fix-card proposal-candidate-card ${isDetail ? 'detail-proposal-card ' : 'opinion-proposal-card '}${applied ? 'done' : ''}`}>
        <div className="fix-head">
          <div className="fix-title"><span className={`dot-ind ${isDetail ? 'green' : 'amber'}`} /><span>{proposal.label}</span></div>
          <span className="fix-state">{stateText}</span>
        </div>
        {currentText !== undefined && (
          <div className="proposal-current-text" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
            <strong>현재 {isDetail ? '본문' : '검토의견'}:</strong> {currentText || '(비어 있음)'}
          </div>
        )}
        <div className={`${isDetail ? 'detail-proposal-preview' : 'opinion-proposal-preview'}`}>
          <div className="fix-label">{isDetail ? '정리된 상세내용 후보' : '검토의견 후보'}</div>
          <textarea
            aria-label={fieldLabel}
            className={isDetail ? 'detail-proposal-text' : 'opinion-proposal-text'}
            style={{ width: '100%', minHeight: isDetail ? 96 : 72, fontSize: 11.5, color: 'var(--ink)' }}
            value={draft}
            disabled={applied}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        {(proposal.warning || blockedReason) && (
          <div style={{ fontSize: 11, color: 'var(--red)', fontWeight: 600 }}>
            {candidateBlocked ? `적용 보류: ${blockedReason || proposal.warning}` : `확인 필요: ${proposal.warning}`}
          </div>
        )}
        {candidateBlocked && (
          <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
            근거와 다른 값을 수정하면 다시 검증합니다. 수정하거나 거부해 주세요.
          </div>
        )}
        <div className="fix-btns">
          {!applied ? (
            <>
              <button
                type="button"
                className="fix-sugg"
                disabled={candidateBlocked}
                title={candidateBlocked ? '근거와 다른 후보는 수정하거나 거부해 주세요' : '현재 원문·인용으로 다시 검증한 뒤 적용합니다'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onApplyProposal(proposal.id, isDetail ? { revisedDetail: draft } : { opinion: draft })}
              >
                {applyLabel}
              </button>
              <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onRejectProposal(proposal.id)}>거부</button>
            </>
          ) : (
            isDetail && onUndoDetailProposal && (
              <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onUndoDetailProposal(proposal.id)}>↶ 원문으로 되돌리기</button>
            )
          )}
        </div>
        {isDetail && (
          <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
            원문은 ① 쓰기 탭에 그대로 보존되며 적용 후에도 되돌릴 수 있습니다.
          </div>
        )}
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
            <button type="button" className="fix-sugg" title="클릭하여 표에 적용" onMouseDown={(event) => event.preventDefault()} onClick={() => onApplyProposal(proposal.id)}>{diagnosis}</button>
            <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onRejectProposal(proposal.id)}>거부</button>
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
          <button type="button" className="fix-sugg" title="클릭하여 사건별 문서로 분리" onMouseDown={(event) => event.preventDefault()} onClick={() => onApplyProposal(proposal.id)}>사건별 문서로 분리</button>
          <button type="button" className="btn-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onRejectProposal(proposal.id)}>거부</button>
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
