import React from 'react';
import type { AdrCase } from '../../types/adr';
import type { MeddraLltRow } from '../../types/meddra';
import { groupMeddraRows } from '../../domain/meddraTable';
import { MeddraLltTable } from './MeddraLltTable';
import { useReviewMeddraTerms } from './useReviewMeddraTerms';

export interface MeddraStandardTermsPanelProps {
  curCase: AdrCase;
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  onOpenRefModal: (tab: string) => void;
}

/**
 * Unified right-panel MedDRA standard terms card: diagnosis, history, drug indications and
 * adverse reactions, each rendered as the same original / Korean LLT / English LLT table.
 */
export const MeddraStandardTermsPanel: React.FC<MeddraStandardTermsPanelProps> = ({
  curCase,
  onApplyMeddraTerm,
  onOpenRefModal,
}) => {
  const { rows, applyTargets, loading } = useReviewMeddraTerms(curCase);
  const groups = groupMeddraRows(rows);

  return (
    <div className="card meddra-review-card">
      <div className="card-head">
        <div>
          <div className="card-title">
            <span className="dot-ind green" />MedDRA 표준 용어 ({rows.length})
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
            원문 · 한글 LLT명 (코드) · 영문 LLT명 대조
          </div>
        </div>
        <button type="button" className="btn-xs" onClick={() => onOpenRefModal('meddra')}>사전</button>
      </div>
      {loading && rows.length === 0 && (
        <div className="meddra-review-loading">로컬 MedDRA 사전과 대조 중…</div>
      )}
      {!loading && rows.length === 0 && (
        <div className="meddra-review-empty">감지된 용어 없음</div>
      )}
      {groups.length > 0 && (
        <div className="meddra-review-groups">
          {groups.map((group) => {
            const applyable = group.rows
              .map((row) => ({ row, target: applyTargets.get(row.id) }))
              .filter((item): item is { row: MeddraLltRow; target: { term: string; code: string; rowIdx?: number } } => Boolean(item.target));
            return (
              <section key={group.role} aria-label={`${group.label} MedDRA 표준 용어`}>
                <div className="meddra-review-group-head">
                  <span className="meddra-review-group-title">{group.label}</span>
                  <span className="meddra-review-group-count">{group.rows.length}건</span>
                </div>
                <MeddraLltTable
                  rows={group.rows}
                  variant="review"
                  ariaLabel={`${group.label} MedDRA LLT 표`}
                />
                {group.role === 'adverse_reaction' && applyable.length > 0 && (
                  <div className="meddra-review-adr-actions">
                    {applyable.map(({ row, target }) => (
                      <button
                        key={`apply:${row.id}`}
                        type="button"
                        className="btn-xs"
                        title="2. 이상반응 표에 적용"
                        aria-label={`${row.koName ?? row.original} (${target.code}) 이상반응 표에 적용`}
                        onClick={() => onApplyMeddraTerm(target.term, target.code, target.rowIdx)}
                      >
                        표에 적용
                      </button>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
