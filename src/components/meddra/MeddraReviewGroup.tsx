import React from 'react';
import type { MeddraLltRow } from '../../types/meddra';
import {
  MEDDRA_MISSING_ORIGINAL,
  meddraRowStatusLabel,
  type MeddraRowGroup,
} from '../../domain/meddraTable';
import { MeddraBulkCopyActions, MeddraCopyStatus } from './MeddraBulkCopy';
import { MeddraKoValue, MeddraLltRows } from './MeddraLltTable';
import { summarizeMeddraTerms, type MeddraTermSummary } from './meddraTermSummary';
import { useCopyFeedback } from './useCopyFeedback';
import { useMeddraRowSelection } from './useMeddraRowSelection';

const TermSummaryLine: React.FC<{ term: MeddraTermSummary }> = ({ term }) => {
  const [first] = term.rows;
  const statusLabel = meddraRowStatusLabel(term);
  const reason = first.note?.trim();
  return (
    <summary className="meddra-term-summary">
      <span className={`meddra-term-original${first.originalMissing ? ' is-missing' : ''}`}>
        {first.originalMissing ? MEDDRA_MISSING_ORIGINAL : first.original}
      </span>
      {first.targetDrug && (
        <span className="meddra-term-drug" title={`대상 약물: ${first.targetDrug}`}>{first.targetDrug}</span>
      )}
      <span className="meddra-term-result">
        {term.shownRows.map((row) => (row.koName?.trim() || row.code ? (
          <span key={row.id} className="meddra-term-value"><MeddraKoValue row={row} /></span>
        ) : reason && reason !== statusLabel && (
          <span key={row.id} className="meddra-missing-label">{reason}</span>
        )))}
        {term.rows.length > 1 && <span className="meddra-term-count">후보 {term.rows.length}건</span>}
        {statusLabel
          ? <span className="meddra-status-badge">{statusLabel}</span>
          : <span className="meddra-term-confirmed">확정</span>}
      </span>
    </summary>
  );
};

export interface MeddraReviewGroupProps {
  group: MeddraRowGroup;
  applyTargets: Map<string, { term: string; code: string; rowIdx?: number }>;
  onApplyMeddraTerm: (term: string, code: string, targetRowIdx?: number) => void;
  isOpen: (termKey: string) => boolean;
  onToggle: (termKey: string, open: boolean) => void;
}

/** One role of the review card: a line per term that unfolds into the comparison rows and actions. */
export const MeddraReviewGroup: React.FC<MeddraReviewGroupProps> = ({
  group,
  applyTargets,
  onApplyMeddraTerm,
  isOpen,
  onToggle,
}) => {
  const selection = useMeddraRowSelection(group.rows);
  const feedback = useCopyFeedback();
  const applyableRows = (rows: MeddraLltRow[]) => (
    group.role === 'adverse_reaction' ? rows.filter((row) => applyTargets.has(row.id)) : []
  );

  return (
    <section aria-label={`${group.label} MedDRA 표준 용어`}>
      <div className="meddra-review-group-head">
        <span className="meddra-review-group-title">{group.label}</span>
        <span className="meddra-review-group-count">{group.rows.length}건</span>
        <MeddraBulkCopyActions rows={selection.effectiveRows} feedback={feedback} />
      </div>
      <div className="meddra-term-list">
        {summarizeMeddraTerms(selection.effectiveRows).map((term) => {
          const applyable = applyableRows(term.rows);
          return (
            <details
              key={term.key}
              className={`meddra-term${term.needsAttention ? ' needs-attention' : ''}`}
              data-status={term.status}
              open={isOpen(term.key)}
              onToggle={(event) => onToggle(term.key, event.currentTarget.open)}
            >
              <TermSummaryLine term={term} />
              <div className="meddra-term-body">
                <MeddraLltRows
                  rows={term.rows}
                  selection={selection}
                  feedback={feedback}
                  ariaLabel={`${term.rows[0].original} MedDRA LLT 표`}
                  detailsOpen
                />
                {applyable.length > 0 && (
                  <div className="meddra-review-adr-actions">
                    {applyable.map((row) => {
                      const target = applyTargets.get(row.id)!;
                      return (
                        <button
                          key={`apply:${row.id}`}
                          type="button"
                          className="btn-xs"
                          title="2. 이상반응 표에 적용"
                          aria-label={`${row.koName ?? row.original} (${target.code}) 이상반응 표에 적용`}
                          onClick={() => onApplyMeddraTerm(target.term, target.code, target.rowIdx)}
                        >
                          {applyable.length > 1 ? `${target.code} 표에 적용` : '표에 적용'}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </details>
          );
        })}
      </div>
      <MeddraCopyStatus feedback={feedback} />
    </section>
  );
};
