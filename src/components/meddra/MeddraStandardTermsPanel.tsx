import React, { useState } from 'react';
import type { AdrCase } from '../../types/adr';
import { groupMeddraRows } from '../../domain/meddraTable';
import { MeddraReviewGroup } from './MeddraReviewGroup';
import { summarizeMeddraTerms } from './meddraTermSummary';
import { useReviewMeddraTerms } from './useReviewMeddraTerms';
import '../../styles/meddraReview.css';

export interface MeddraStandardTermsPanelProps {
  curCase: AdrCase;
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  onOpenRefModal: (tab: string) => void;
}

/**
 * Unified right-panel MedDRA standard terms card: diagnosis, history, drug indications and
 * adverse reactions, each term on one line that unfolds into the original / Korean LLT /
 * English LLT comparison.
 */
export const MeddraStandardTermsPanel: React.FC<MeddraStandardTermsPanelProps> = ({
  curCase,
  onApplyMeddraTerm,
  onOpenRefModal,
}) => {
  const { rows, applyTargets, loading } = useReviewMeddraTerms(curCase);
  // Kept here because editing the report clears and rebuilds the rows below.
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => new Set());
  const groups = groupMeddraRows(rows);
  const openKeyOf = (termKey: string) => `${curCase.id}\u241f${termKey}`;
  const termKeys = groups.flatMap((group) => summarizeMeddraTerms(group.rows).map((term) => openKeyOf(term.key)));
  const allOpen = termKeys.length > 0 && termKeys.every((key) => openKeys.has(key));

  const setOpen = (keys: string[], open: boolean) => {
    setOpenKeys((prev) => {
      if (keys.every((key) => prev.has(key) === open)) return prev;
      const next = new Set(prev);
      for (const key of keys) {
        if (open) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  };

  return (
    <div className="card meddra-review-card">
      <div className="card-head">
        <div>
          <div className="card-title">
            <span className="dot-ind green" />MedDRA 표준 용어 ({rows.length})
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
            원문 · 한글 LLT명 (코드) · 확정 여부
          </div>
        </div>
        <div className="meddra-review-head-actions">
          {termKeys.length > 0 && (
            <button type="button" className="btn-xs" onClick={() => setOpen(termKeys, !allOpen)}>
              {allOpen ? '모두 접기' : '모두 펼치기'}
            </button>
          )}
          <button type="button" className="btn-xs" onClick={() => onOpenRefModal('meddra')}>사전</button>
        </div>
      </div>
      {loading && rows.length === 0 && (
        <div className="meddra-review-loading">로컬 MedDRA 사전과 대조 중…</div>
      )}
      {!loading && rows.length === 0 && (
        <div className="meddra-review-empty">감지된 용어 없음</div>
      )}
      {groups.length > 0 && (
        <div className="meddra-review-groups">
          {groups.map((group) => (
            <MeddraReviewGroup
              key={group.role}
              group={group}
              applyTargets={applyTargets}
              onApplyMeddraTerm={onApplyMeddraTerm}
              isOpen={(termKey) => openKeys.has(openKeyOf(termKey))}
              onToggle={(termKey, open) => setOpen([openKeyOf(termKey)], open)}
            />
          ))}
        </div>
      )}
    </div>
  );
};
