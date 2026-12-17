import React from 'react';
import { useElapsedSeconds } from '../../workspace/useElapsedSeconds';

export interface A4WorkStatusValue {
  activity: 'answer' | 'draft' | 'edit' | 'review';
  startedAt?: number;
  message?: string;
  model?: string;
  effort?: string;
}

const WORK_STATUS_LABELS = {
  answer: 'AI 확인 질문 처리',
  draft: 'AI 초안 작성',
  edit: 'AI 교정',
  review: 'AI 리뷰',
} as const;

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}분 ${String(seconds).padStart(2, '0')}초` : `${seconds}초`;
}

export const A4WorkStatus: React.FC<{ status: A4WorkStatusValue; auraActive: boolean }> = ({
  status,
  auraActive,
}) => {
  const elapsed = useElapsedSeconds(status.startedAt);
  const effort = status.effort && status.effort !== 'auto' ? `추론 ${status.effort}` : '';
  return (
    <div className={`a4-work-status${auraActive ? ' is-aura-active' : ''}`} role="status" aria-live="polite">
      <span className="a4-work-dot" aria-hidden="true" />
      <strong>{WORK_STATUS_LABELS[status.activity]}</strong>
      <span className="a4-work-waiting">응답 대기 중...</span>
      <span className="a4-work-elapsed">{formatElapsed(elapsed)}</span>
      {(status.model || effort) && (
        <span className="a4-work-model">{[status.model?.trim(), effort].filter(Boolean).join(' · ')}</span>
      )}
      {status.message && <span className="a4-work-message">{status.message}</span>}
      <span className="a4-work-shimmer" aria-hidden="true" />
    </div>
  );
};
