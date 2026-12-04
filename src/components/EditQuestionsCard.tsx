import React from 'react';
import type { EditQuestionItem, EditQuestionOption } from '../types/adr';

export const EditQuestionsCard: React.FC<{
  items: EditQuestionItem[];
  editBusy: boolean;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string) => void;
  onRerunEditWithAnswers?: () => void;
  onQuestionStatus?: (id: string, status: 'unknown' | 'deferred') => void;
  onApplyAnswer?: (id: string) => void;
}> = ({ items, editBusy, onAnswerEditQuestion, onRerunEditWithAnswers, onQuestionStatus, onApplyAnswer }) => {
  const [customDrafts, setCustomDrafts] = React.useState<Record<string, string>>({});
  const [sources, setSources] = React.useState<Record<string, NonNullable<EditQuestionItem['answerSource']>>>({});
  const [quotes, setQuotes] = React.useState<Record<string, string>>({});
  const [expanded, setExpanded] = React.useState(true);
  if (items.length === 0) return null;
  const unresolvedCount = items.filter((q) => q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable' && !(q.status === undefined && q.resolved)).length;
  const resolvedCount = items.length - unresolvedCount;
  const countLabel =
    unresolvedCount > 0 ? `미확인 ${unresolvedCount}/${items.length}` : `확인 완료 ${items.length}건`;

  return (
    <details className="card edit-questions" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>확인할 내용 ({countLabel})</summary>
      <div className="eq-list">
        {items.map((item) => {
          const draft = customDrafts[item.id] ?? '';
          return (
            <div key={item.id} className={`eq-item ${item.resolved ? 'is-resolved' : ''}`}>
              <div className="eq-q-head">
                <span className="eq-q">{item.question}</span>
                {(item.status === 'answered' || (!item.status && item.resolved)) && <span className="eq-done-tag">확인됨</span>}
              </div>
              {item.impact && <div className="eq-reason">{item.impact === 'safety' ? '안전 확인' : item.impact === 'grade' ? '평가 확인' : '근거 확인'}</div>}
              {item.status === 'deferred' && <div>보류됨</div>}
              {item.status === 'unknown' && <div>모름</div>}
              {item.reason && <div className="eq-reason">{item.reason}</div>}
              {item.whyItMatters && <div className="eq-reason">{item.whyItMatters}</div>}
              {item.evidenceQuote && <div className="eq-reason">기록 근거: {item.evidenceQuote}</div>}
              <label>답변 출처 <select aria-label={`${item.question} 답변 출처`} value={sources[item.id] || 'user'} onChange={e => setSources(prev => ({ ...prev, [item.id]: e.target.value as NonNullable<EditQuestionItem['answerSource']> }))}><option value="user">직접 확인</option><option value="chart">차트</option><option value="patient">환자</option><option value="clinician">의료진</option><option value="evaluator">평가자</option></select></label>
              <label>추가 근거 <input aria-label={`${item.question} 추가 근거`} value={quotes[item.id] || ''} onChange={e => setQuotes(prev => ({ ...prev, [item.id]: e.target.value }))} /></label>
              {item.options.length > 0 && (
                <div className="eq-opts">
                  {item.options.map((opt, idx) => {
                    const selected = item.resolved && item.selectedOption === opt.value;
                    return (
                      <button
                        key={`${item.id}_opt_${idx}`}
                        type="button"
                        className={`eq-opt-btn ${selected ? 'selected' : ''}`}
                        onClick={() => onAnswerEditQuestion?.(item.id, opt.value, opt, sources[item.id] || 'user', quotes[item.id])}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}
              {onAnswerEditQuestion && (
                <form
                  className="eq-custom-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = draft.trim();
                    if (!trimmed) return;
                    onAnswerEditQuestion(item.id, trimmed, undefined, sources[item.id] || 'user', quotes[item.id]);
                    setCustomDrafts((prev) => ({ ...prev, [item.id]: '' }));
                  }}
                >
                  <input
                    type="text"
                    className="eq-custom-input"
                    placeholder="직접 입력…"
                    aria-label={`${item.question} 직접 입력`}
                    value={draft}
                    onChange={(e) => setCustomDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  />
                  <button type="submit" className="btn-xs" disabled={!draft.trim()}>답변 저장</button>
                </form>
              )}
              <div className="eq-opts">
                <button type="button" className="btn-xs" onClick={() => onQuestionStatus?.(item.id, 'unknown')}>모름</button>
                <button type="button" className="btn-xs" onClick={() => onQuestionStatus?.(item.id, 'deferred')}>보류</button>
              </div>
              {item.resolved && item.selectedOption && (() => {
                const option = item.options.find(o => o.value === item.selectedOption);
                const preview = option?.preview || (option?.replaceOrig ? { before: option.replaceOrig, after: option.value } : undefined);
                return preview ? <div><div>변경 전: {preview.before}</div><div>변경 후: {preview.after}</div><button type="button" className="btn-xs" onClick={() => onApplyAnswer?.(item.id)}>변경 적용</button></div> : null;
              })()}
              {item.resolved && item.selectedOption && (
                <div className="eq-selected-note">
                  선택/입력값: <b>{item.selectedOption}</b>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {resolvedCount > 0 && onRerunEditWithAnswers && (
        <div className="eq-footer">
          <button
            type="button"
            className="btn-xs primary"
            disabled={editBusy}
            onClick={onRerunEditWithAnswers}
          >
            {editBusy ? '다시 첨삭 중…' : '확인한 내용 반영해 다시 첨삭'}
          </button>
        </div>
      )}
    </details>
  );
};
