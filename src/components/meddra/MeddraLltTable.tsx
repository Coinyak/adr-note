import React from 'react';
import type { MeddraLltRow } from '../../types/meddra';
import {
  MEDDRA_MISSING_EN,
  MEDDRA_MISSING_KO,
  MEDDRA_MISSING_ORIGINAL,
  formatMeddraHospitalValue,
  isMeddraRowCopyReady,
  meddraRowStatusLabel,
} from '../../domain/meddraTable';
import { MeddraBulkCopyActions, MeddraCopyStatus } from './MeddraBulkCopy';
import { CopyCheckIcon, CopyDocumentsIcon } from './MeddraCopyIcons';
import { useCopyFeedback, type CopyFeedbackState } from './useCopyFeedback';
import { meddraChoiceKey, useMeddraRowSelection, type MeddraRowSelection } from './useMeddraRowSelection';
import '../../styles/meddra.css';

function rowActionValue(row: MeddraLltRow): string | null {
  return formatMeddraHospitalValue(row);
}

function rowAccessibleName(row: MeddraLltRow): string {
  const value = formatMeddraHospitalValue(row);
  if (value) return `${value} 복사`;
  if (row.code) return `${row.code} 복사 불가 — 공식 한글명 미등록`;
  return `${row.original} 복사 불가 — 공식 한글명 미등록`;
}

function rowDisabledReason(row: MeddraLltRow): string {
  if (row.code && !row.koName?.trim()) return '공식 한글명이 없어 병원 입력용 값을 복사할 수 없습니다.';
  return '공식 한글명과 LLT 코드가 없어 병원 입력용 값을 복사할 수 없습니다.';
}

/** `한글 LLT명 (코드)`, or the missing-name label when only the code is registered. */
export const MeddraKoValue: React.FC<{ row: Pick<MeddraLltRow, 'koName' | 'code'> }> = ({ row }) => (
  <>
    {row.koName?.trim()
      ? <b>{row.koName.trim()}</b>
      : <span className="meddra-missing-label">{MEDDRA_MISSING_KO}</span>}
    {row.code ? ` (${row.code})` : ''}
  </>
);

export interface MeddraLltRowsProps {
  /** Rows after the evaluator's candidate choice is applied. */
  rows: MeddraLltRow[];
  selection: MeddraRowSelection;
  feedback: CopyFeedbackState;
  ariaLabel: string;
  /** Shows PT, note and source without a second click when the row was already unfolded. */
  detailsOpen?: boolean;
}

/** Original / Korean LLT name (code) / English LLT name rows with a copy icon per row. */
export const MeddraLltRows: React.FC<MeddraLltRowsProps> = ({
  rows,
  selection,
  feedback,
  ariaLabel,
  detailsOpen = false,
}) => {
  const { copiedKey, copy } = feedback;
  return (
    <div className="meddra-table-wrap">
      <table className="meddra-llt-table" aria-label={ariaLabel}>
        <thead>
          <tr>
            <th scope="col" className="meddra-col-original">원문</th>
            <th scope="col" className="meddra-col-ko">한글 LLT명 (코드)</th>
            <th scope="col" className="meddra-col-en">영문 LLT명</th>
            <th scope="col" className="meddra-col-action"><span className="sr-only">행 복사</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const hospital = rowActionValue(row);
            const copyReady = isMeddraRowCopyReady(row) && Boolean(hospital);
            const statusLabel = meddraRowStatusLabel(row);
            const selectable = selection.needsChoice(row);
            const selected = selection.isSelected(row);
            const targetValue = row.koName?.trim()
              ? `${row.koName.trim()} (${row.code ?? ''})`.trim()
              : row.original;
            const hasDetails = Boolean((row.ptCode && row.ptCode !== row.code) || row.note || row.sourceLabel);
            return (
              <tr
                key={row.id}
                className={`meddra-row${selected ? ' is-selected' : ''}${row.status === 'confirmed' ? ' is-confirmed' : ''}`}
                data-status={row.status}
              >
                <td className="meddra-col-original">
                  <span className={`meddra-original-text${row.originalMissing ? ' is-missing' : ''}`}>
                    {row.originalMissing ? MEDDRA_MISSING_ORIGINAL : row.original}
                  </span>
                  {row.targetDrug && (
                    <span className="meddra-target-drug">대상 약물: {row.targetDrug}</span>
                  )}
                </td>
                <td className="meddra-col-ko">
                  {selectable && (
                    <input
                      type="radio"
                      className="meddra-select-radio"
                      name={`meddra-choice-${meddraChoiceKey(row)}`}
                      checked={selected}
                      aria-label={`후보 선택: ${targetValue}`}
                      onChange={() => selection.selectRow(row)}
                    />
                  )}
                  <span className="meddra-ko-value">
                    {row.koName?.trim() || row.code ? (
                      <MeddraKoValue row={row} />
                    ) : (
                      <span className="meddra-missing-label">{row.note?.trim() || (row.status === 'unmatched' ? '일치 없음' : '확인 필요')}</span>
                    )}
                  </span>
                  {statusLabel && <span className="meddra-status-badge">{statusLabel}</span>}
                  {hasDetails && (
                    <details className="meddra-row-details" open={detailsOpen}>
                      <summary>상세</summary>
                      <div className="meddra-row-details-body">
                        {row.ptCode && row.ptCode !== row.code && (
                          <span>상위 PT: {row.ptTerm ? `${row.ptTerm} ` : ''}({row.ptCode})</span>
                        )}
                        {row.note && <span>비고: {row.note}</span>}
                        {row.sourceLabel && <span>출처: {row.sourceLabel}</span>}
                      </div>
                    </details>
                  )}
                </td>
                <td className="meddra-col-en">
                  {row.enName?.trim() || (row.code ? MEDDRA_MISSING_EN : '—')}
                </td>
                <td className="meddra-col-action">
                  <button
                    type="button"
                    className="ico-btn meddra-row-copy"
                    aria-label={rowAccessibleName(row)}
                    title={copyReady ? `${hospital} 복사` : rowDisabledReason(row)}
                    disabled={!copyReady}
                    onClick={() => {
                      if (!hospital) return;
                      void copy(`row:${row.id}`, hospital);
                    }}
                  >
                    {copiedKey === `row:${row.id}` ? <CopyCheckIcon /> : <CopyDocumentsIcon />}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

/** Chat result table: bulk copy toolbar, comparison rows and copy feedback. */
export const MeddraLltTable: React.FC<{ rows: MeddraLltRow[]; ariaLabel: string }> = ({ rows, ariaLabel }) => {
  const selection = useMeddraRowSelection(rows);
  const feedback = useCopyFeedback();
  return (
    <div className="meddra-table-block">
      <div className="meddra-table-toolbar">
        <MeddraBulkCopyActions rows={selection.effectiveRows} feedback={feedback} />
        <span className="meddra-table-caption">{ariaLabel}</span>
      </div>
      <MeddraLltRows
        rows={selection.effectiveRows}
        selection={selection}
        feedback={feedback}
        ariaLabel={ariaLabel}
      />
      <MeddraCopyStatus feedback={feedback} />
    </div>
  );
};
