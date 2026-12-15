import React from 'react';

export const DeferQuestionsNotice: React.FC<{
  openQuestionCount: number;
  deferredQuestionCount: number;
  onDeferOpenQuestions?: () => void;
}> = ({ openQuestionCount, deferredQuestionCount, onDeferOpenQuestions }) => (
  <>
    {openQuestionCount > 0 && onDeferOpenQuestions ? (
      <div className="card eq-defer-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
        <span>남은 확인 질문 {openQuestionCount}건</span>
        <button type="button" className="btn-xs" onClick={onDeferOpenQuestions}>모두 보류하고 계속</button>
      </div>
    ) : deferredQuestionCount > 0 ? (
      <div className="card eq-defer-card" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
        보류된 확인 질문 {deferredQuestionCount}건 (아래 확인 질문 카드에서 언제든 다시 응답할 수 있습니다)
      </div>
    ) : null}
  </>
);
