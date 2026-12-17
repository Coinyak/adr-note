import React from 'react';
import type { AdrCase } from '../../types/adr';
import { summarizeCaseApplyStatus } from '../../workspace/applySummary';

export const ApplySummaryCard: React.FC<{
  curCase: AdrCase;
  onRestoreCheckpoint?: (checkpointId: string) => void;
}> = ({ curCase, onRestoreCheckpoint }) => {
  const applyStatusSummary = React.useMemo(() => summarizeCaseApplyStatus(curCase), [curCase]);
  const checkpoints = curCase.checkpoints ?? [];
  return (
    <>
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
                      <div>문장 교정: 반영 {applyStatusSummary.sentenceFixes.applied}/{applyStatusSummary.sentenceFixes.total} · 대기 {applyStatusSummary.sentenceFixes.pending}</div>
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
                            aria-label={`교정 복원 지점 ${checkpoint.label}로 되돌리기`}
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
    </>
  );
};
