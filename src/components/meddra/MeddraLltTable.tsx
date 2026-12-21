import React, { useEffect, useMemo, useState } from 'react';
import type { MeddraLltRow } from '../../types/meddra';
import {
  MEDDRA_MISSING_EN,
  MEDDRA_MISSING_KO,
  MEDDRA_MISSING_ORIGINAL,
  buildMeddraListCopy,
  buildMeddraTableCopy,
  formatMeddraHospitalValue,
  isMeddraRowCopyReady,
  meddraRowStatusLabel,
  summarizeMeddraBulkCopyExclusion,
} from '../../domain/meddraTable';
import { useCopyFeedback } from './useCopyFeedback';
import '../../styles/meddra.css';

export const CopyDocumentsIcon: React.FC = () => (
  <svg className="ico meddra-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="9" y="9" width="13" height="13" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

export const CopyListIcon: React.FC = () => (
  <svg className="ico meddra-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M8 6h13M8 12h13M8 18h13" />
    <circle cx="3.5" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="3.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="3.5" cy="18" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const CopyTableIcon: React.FC = () => (
  <svg className="ico meddra-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 9h18M3 14.5h18M9 4v16M15 4v16" />
  </svg>
);

export const CopyCheckIcon: React.FC = () => (
  <svg className="ico meddra-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
    <path d="M5 12.5 10 17.5 19 7.5" />
  </svg>
);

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

function isSelectableCandidateRow(row: MeddraLltRow): boolean {
  return Boolean(row.code) && !row.originalMissing && (row.status === 'candidate' || row.status === 'confirmed');
}

export interface MeddraLltTableProps {
  rows: MeddraLltRow[];
  /** Chat tables have no group heading; review tables show target drug details per row. */
  variant?: 'chat' | 'review';
  ariaLabel: string;
}

/**
 * Shared original / Korean LLT name (code) / English LLT name table with accessible
 * row, list and spreadsheet copy icon buttons.
 */
export const MeddraLltTable: React.FC<MeddraLltTableProps> = ({ rows, variant = 'chat', ariaLabel }) => {
  const rowSignature = rows.map((row) => `${row.id}:${row.status}:${row.code ?? ''}`).join('|');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const { copiedKey, errorMessage, statusMessage, copy } = useCopyFeedback();

  useEffect(() => {
    setSelectedIds(new Set(rows.filter((row) => row.status === 'confirmed' && !row.originalMissing).map((row) => row.id)));
    // Reset only when the displayed row set or statuses actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowSignature]);

  const groupSizes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (!isSelectableCandidateRow(row)) continue;
      const key = row.groupKey ?? `${row.original}\u241f${row.role}\u241f${row.targetDrug ?? ''}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [rows]);

  const effectiveRows = useMemo(() => {
    const groupKeyFor = (row: MeddraLltRow) =>
      row.groupKey ?? `${row.original}\u241f${row.role}\u241f${row.targetDrug ?? ''}`;
    const selectedGroupKeys = new Set(
      rows.filter((row) => isSelectableCandidateRow(row) && selectedIds.has(row.id)).map(groupKeyFor),
    );
    return rows.map((row) => {
      if (!isSelectableCandidateRow(row)) return row;
      const groupKey = groupKeyFor(row);
      if (!selectedGroupKeys.has(groupKey)) return row;
      if (selectedIds.has(row.id)) return { ...row, status: 'confirmed' as const };
      if (row.status === 'confirmed') return { ...row, status: 'candidate' as const };
      return row;
    });
  }, [rows, selectedIds]);

  const bulkSummary = useMemo(() => {
    const list = summarizeMeddraBulkCopyExclusion(buildMeddraListCopy(effectiveRows));
    const table = summarizeMeddraBulkCopyExclusion(buildMeddraTableCopy(effectiveRows));
    return list.message || table.message;
  }, [effectiveRows]);

  const listPayload = useMemo(() => buildMeddraListCopy(effectiveRows), [effectiveRows]);
  const tablePayload = useMemo(() => buildMeddraTableCopy(effectiveRows), [effectiveRows]);

  const groupKeyOf = (row: MeddraLltRow) =>
    row.groupKey ?? `${row.original}\u241f${row.role}\u241f${row.targetDrug ?? ''}`;

  const selectRow = (row: MeddraLltRow) => {
    if (!isSelectableCandidateRow(row)) return;
    const groupKey = groupKeyOf(row);
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        const existing = rows.find((item) => item.id === id);
        if (existing && groupKeyOf(existing) !== groupKey) next.add(id);
      }
      next.add(row.id);
      return next;
    });
  };

  const handleListCopy = () => {
    if (listPayload.included.length === 0) return;
    const summary = summarizeMeddraBulkCopyExclusion(listPayload).message;
    void copy('bulk:list', listPayload.text, {
      successMessage: summary ? `목록을 복사했습니다. ${summary}` : '목록을 복사했습니다.',
    });
  };

  const handleTableCopy = () => {
    if (tablePayload.included.length === 0) return;
    const summary = summarizeMeddraBulkCopyExclusion(tablePayload).message;
    void copy('bulk:table', tablePayload.text, {
      successMessage: summary ? `표를 복사했습니다. ${summary}` : '표를 복사했습니다.',
    });
  };

  const bulkDisabledReason = listPayload.included.length === 0
    ? (bulkSummary || '확정된 항목이 없어 복사할 수 없습니다.')
    : '';

  return (
    <div className={`meddra-table-block meddra-table-${variant}`}>
      <div className="meddra-table-toolbar">
        <div className="meddra-bulk-actions">
          <button
            type="button"
            className="ico-btn meddra-bulk-btn"
            aria-label="확정한 한글 LLT명 (코드) 목록 복사"
            title={bulkDisabledReason || '확정한 한글 LLT명 (코드)을 한 줄에 하나씩 복사'}
            disabled={listPayload.included.length === 0}
            onClick={handleListCopy}
          >
            {copiedKey === 'bulk:list' ? <CopyCheckIcon /> : <CopyListIcon />}
          </button>
          <button
            type="button"
            className="ico-btn meddra-bulk-btn"
            aria-label="확정한 MedDRA 표 복사"
            title={bulkDisabledReason || '확정한 표를 탭·줄바꿈으로 복사 (구분·대상 약물·한글명 (코드)·영문 LLT명)'}
            disabled={tablePayload.included.length === 0}
            onClick={handleTableCopy}
          >
            {copiedKey === 'bulk:table' ? <CopyCheckIcon /> : <CopyTableIcon />}
          </button>
          {bulkSummary && (
            <span className="meddra-bulk-note">{bulkSummary}</span>
          )}
        </div>
        <span className="meddra-table-caption">{ariaLabel}</span>
      </div>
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
            {effectiveRows.map((row) => {
              const hospital = rowActionValue(row);
              const copyReady = isMeddraRowCopyReady(row) && Boolean(hospital);
              const statusLabel = meddraRowStatusLabel(row);
              const selectable = isSelectableCandidateRow(row) && (
                row.status === 'candidate' || (groupSizes.get(groupKeyOf(row)) ?? 0) > 1
              );
              const selected = selectedIds.has(row.id);
              const targetValue = row.koName?.trim()
                ? `${row.koName.trim()} (${row.code ?? ''})`.trim()
                : row.original;
              const hasDetails = Boolean(
                (row.ptCode && row.ptCode !== row.code) || row.note || row.sourceLabel || row.targetDrug,
              );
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
                        name={`meddra-choice-${groupKeyOf(row)}`}
                        checked={selected}
                        aria-label={`후보 선택: ${targetValue}`}
                        onChange={() => selectRow(row)}
                      />
                    )}
                    <span className="meddra-ko-value">
                      {row.koName?.trim() ? (
                        <>
                          <b>{row.koName.trim()}</b>
                          {row.code ? ` (${row.code})` : ''}
                        </>
                      ) : row.code ? (
                        <>
                          <span className="meddra-missing-label">{MEDDRA_MISSING_KO}</span>
                          {` (${row.code})`}
                        </>
                      ) : (
                        <span className="meddra-missing-label">{row.note?.trim() || (row.status === 'unmatched' ? '일치 없음' : '확인 필요')}</span>
                      )}
                    </span>
                    {statusLabel && <span className="meddra-status-badge">{statusLabel}</span>}
                    {hasDetails && (
                      <details className="meddra-row-details">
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
      <div className="meddra-copy-feedback" role="status" aria-live="polite">
        {errorMessage ? <span className="meddra-copy-error">{errorMessage}</span> : statusMessage}
      </div>
    </div>
  );
};
