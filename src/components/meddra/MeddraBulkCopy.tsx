import React, { useMemo } from 'react';
import type { MeddraLltRow } from '../../types/meddra';
import {
  buildMeddraListCopy,
  buildMeddraTableCopy,
  summarizeMeddraBulkCopyExclusion,
} from '../../domain/meddraTable';
import { CopyCheckIcon, CopyListIcon, CopyTableIcon } from './MeddraCopyIcons';
import type { CopyFeedbackState } from './useCopyFeedback';

/** List and spreadsheet copy of the confirmed rows, with the number of excluded rows. */
export const MeddraBulkCopyActions: React.FC<{
  /** Rows after the evaluator's candidate choice is applied. */
  rows: MeddraLltRow[];
  feedback: CopyFeedbackState;
}> = ({ rows, feedback }) => {
  const { copiedKey, copy } = feedback;
  const listPayload = useMemo(() => buildMeddraListCopy(rows), [rows]);
  const tablePayload = useMemo(() => buildMeddraTableCopy(rows), [rows]);
  const listExclusion = summarizeMeddraBulkCopyExclusion(listPayload).message;
  const tableExclusion = summarizeMeddraBulkCopyExclusion(tablePayload).message;
  const bulkSummary = listExclusion || tableExclusion;
  const bulkDisabledReason = listPayload.included.length === 0
    ? (bulkSummary || '확정된 항목이 없어 복사할 수 없습니다.')
    : '';

  const handleListCopy = () => {
    if (listPayload.included.length === 0) return;
    void copy('bulk:list', listPayload.text, {
      successMessage: listExclusion ? `목록을 복사했습니다. ${listExclusion}` : '목록을 복사했습니다.',
    });
  };

  const handleTableCopy = () => {
    if (tablePayload.included.length === 0) return;
    void copy('bulk:table', tablePayload.text, {
      successMessage: tableExclusion ? `표를 복사했습니다. ${tableExclusion}` : '표를 복사했습니다.',
    });
  };

  return (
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
  );
};

export const MeddraCopyStatus: React.FC<{ feedback: CopyFeedbackState }> = ({ feedback }) => (
  <div className="meddra-copy-feedback" role="status" aria-live="polite">
    {feedback.errorMessage
      ? <span className="meddra-copy-error">{feedback.errorMessage}</span>
      : feedback.statusMessage}
  </div>
);
