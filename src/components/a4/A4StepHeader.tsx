import React from 'react';
import type { WorkflowStep } from '../../types/adr';

interface A4StepHeaderProps {
  curStep: WorkflowStep;
  setStep: (step: WorkflowStep) => void;
  writingBodyVisible: boolean;
  onAddWritingNote: () => void;
  reviewStale: boolean;
  showRuby: boolean;
  onToggleRuby: () => void;
  inlineFixCount: number;
  visibleFixCount: number;
  reviewBusy: boolean;
  onRunReview: () => void;
  onOpenKaers?: () => void;
}

const VISIBLE_STEPS: Array<{ step: WorkflowStep; label: string }> = [
  { step: 1, label: '① 쓰기' },
  { step: 3, label: '② 리뷰' },
];

export const A4StepHeader: React.FC<A4StepHeaderProps> = ({
  curStep,
  setStep,
  writingBodyVisible,
  onAddWritingNote,
  reviewStale,
  showRuby,
  onToggleRuby,
  inlineFixCount,
  visibleFixCount,
  reviewBusy,
  onRunReview,
  onOpenKaers,
}) => {
  const isReviewStep = curStep >= 2;
  return (
    <div className="step-bar-card">
      <div className="step-pills">
        {VISIBLE_STEPS.map(({ step, label }, index) => (
          <React.Fragment key={step}>
            {index > 0 && <span className="step-arrow">→</span>}
            <button
              type="button"
              className={`step-pill ${curStep === step || (step === 3 && isReviewStep) ? 'active' : isReviewStep && step === 1 ? 'done' : ''}`}
              onClick={() => setStep(step)}
            >
              {label}
            </button>
          </React.Fragment>
        ))}
      </div>

      <div className="step-cta-group">
        {writingBodyVisible && (
          <button type="button" className="btn-ghost-sm" onClick={() => onAddWritingNote()}>+메모</button>
        )}
        {reviewStale && (
          <span className="review-stale-badge">리뷰 이후 변경됨</span>
        )}
        {isReviewStep && visibleFixCount > 0 && (
          <button
            type="button"
            className={`ruby-switch ${showRuby ? 'on' : ''}`}
            onClick={onToggleRuby}
          >
            <span className="sw-track"><span className="sw-knob" /></span>
            <span>글 위 제안 {inlineFixCount}건</span>
          </button>
        )}
        {isReviewStep && onOpenKaers && (
          <button type="button" className="btn-kaers-crimson" onClick={onOpenKaers}>
            KAERS 8탭 도우미
          </button>
        )}
        <button
          type="button"
          className="btn-primary-sm"
          disabled={reviewBusy}
          onClick={() => {
            if (!isReviewStep) setStep(3);
            onRunReview();
          }}
        >
          {reviewBusy ? '리뷰 중…' : isReviewStep ? '다시 리뷰' : '리뷰 →'}
        </button>
      </div>
    </div>
  );
};
