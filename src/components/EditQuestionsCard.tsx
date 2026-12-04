import React from 'react';
import type { EditQuestionItem, EditQuestionOption } from '../types/adr';

export const EditQuestionsCard: React.FC<{
  items: EditQuestionItem[];
  editBusy: boolean;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string) => void;
  onRerunEditWithAnswers?: () => void;
  onQuestionStatus?: (id: string, status: 'unknown' | 'deferred') => void;
  onApplyAnswer?: (id: string) => void;
  remainingCount?: number;
  showChoicesOnAnswer?: boolean;
}> = ({ items, editBusy, onAnswerEditQuestion, onRerunEditWithAnswers, onQuestionStatus, onApplyAnswer, remainingCount, showChoicesOnAnswer = false }) => {
  const [customDrafts, setCustomDrafts] = React.useState<Record<string, string>>({});
  const [sources, setSources] = React.useState<Record<string, NonNullable<EditQuestionItem['answerSource']>>>({});
  const [quotes, setQuotes] = React.useState<Record<string, string>>({});
  const [customOpen, setCustomOpen] = React.useState<Record<string, boolean>>({});
  const [editing, setEditing] = React.useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = React.useState(true);
  if (items.length === 0) return null;
  const unresolvedCount = items.filter(q => q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable' && !(q.status === undefined && q.resolved)).length;
  const resolvedCount = items.length - unresolvedCount;
  const countLabel = remainingCount !== undefined ? (remainingCount ? `미확인 ${remainingCount}건` : '확인 완료') : unresolvedCount ? `미확인 ${unresolvedCount}/${items.length}` : `확인 완료 ${items.length}건`;

  return (
    <details className="card edit-questions" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>확인할 내용 ({countLabel})</summary>
      <div className="eq-list">
        {items.map(item => {
          const answered = item.status === 'answered' || (!item.status && item.resolved);
          const selected = item.options.find(o => o.value === item.selectedOption);
          const customAnswer = answered && !selected ? item.selectedOption : undefined;
          const draft = customDrafts[item.id] ?? customAnswer ?? '';
          const preview = selected?.preview || (selected?.replaceOrig ? { before: selected.replaceOrig, after: selected.value } : undefined);
          const source = sources[item.id] ?? item.answerSource ?? 'user';
          const quote = quotes[item.id] ?? item.supplementalQuote ?? '';
          const choosing = !answered || editing[item.id] || showChoicesOnAnswer;
          const save = (value: string, option?: EditQuestionOption) => {
            onAnswerEditQuestion?.(item.id, value, option, source, quote);
            setEditing(prev => ({ ...prev, [item.id]: false }));
            setCustomOpen(prev => ({ ...prev, [item.id]: false }));
          };
          return (
            <div key={item.id} className={`eq-item ${answered ? 'is-resolved' : ''}`}>
              <div className="eq-q-head"><span className="eq-q">{item.question}</span>{answered && <span className="eq-done-tag">확인됨</span>}</div>
              {(item.whyItMatters || item.reason) && <div className="eq-reason eq-rationale">{item.whyItMatters || item.reason}</div>}
              {item.status === 'deferred' && <div className="eq-reason">보류됨</div>}
              {item.status === 'unknown' && <div className="eq-reason">모름</div>}
              {answered && !choosing && <div className="eq-answer"><span>답변</span><button type="button" className="eq-opt-btn selected" aria-label={selected?.label || item.selectedOption} aria-pressed="true" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>{selected && <span className="eq-number">{item.options.indexOf(selected) + 1}</span>}<span>{selected?.label || item.selectedOption}</span></button><button type="button" className="eq-text-btn" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>변경</button></div>}
              {showChoicesOnAnswer && customAnswer && <div className="eq-answer"><span>직접 입력한 답변</span><strong>{customAnswer}</strong></div>}
              {choosing && onAnswerEditQuestion && <>
                <div className="eq-opts">
                  {item.options.map((opt, idx) => <button key={`${item.id}_opt_${idx}`} type="button" className={`eq-opt-btn ${answered && item.selectedOption === opt.value ? 'selected' : ''}`} aria-label={opt.label} aria-pressed={Boolean(answered && item.selectedOption === opt.value)} onClick={() => save(opt.value, opt)}><span className="eq-number">{idx + 1}</span><span>{opt.label}</span></button>)}
                </div>
                {item.options.length > 0 && !customOpen[item.id] && <button type="button" className="eq-text-btn eq-custom-trigger" onClick={() => setCustomOpen(prev => ({ ...prev, [item.id]: true }))}>직접 입력</button>}
                {(item.options.length === 0 || customOpen[item.id]) && <form className="eq-custom-row" onSubmit={e => { e.preventDefault(); if (!draft.trim()) return; save(draft.trim()); setCustomDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; }); }}>
                  <input autoFocus={Boolean(customOpen[item.id])} type="text" className="eq-custom-input" placeholder="답변을 입력하세요" aria-label={`${item.question} 직접 입력`} value={draft} onChange={e => setCustomDrafts(prev => ({ ...prev, [item.id]: e.target.value }))} />
                  <button type="submit" className="btn-xs" disabled={!draft.trim()}>저장</button>
                </form>}
              </>}
              {answered && preview && <div className="eq-preview"><div>변경 전: {preview.before}</div><div>변경 후: {preview.after}</div><button type="button" className="btn-xs" onClick={() => onApplyAnswer?.(item.id)}>변경 적용</button></div>}
              <details className="eq-evidence"><summary>근거</summary>
                {item.reason && <div className="eq-reason">{item.reason}</div>}
                {item.whyItMatters && item.whyItMatters.trim() !== item.reason?.trim() && <div className="eq-reason">{item.whyItMatters}</div>}
                {item.evidenceQuote && <div className="eq-reason">기록 근거: {item.evidenceQuote}</div>}
                <label>답변 출처 <select aria-label={`${item.question} 답변 출처`} value={source} onChange={e => setSources(prev => ({ ...prev, [item.id]: e.target.value as NonNullable<EditQuestionItem['answerSource']> }))}><option value="user">직접 확인</option><option value="chart">차트</option><option value="patient">환자</option><option value="clinician">의료진</option><option value="evaluator">평가자</option></select></label>
                <label>추가 근거 <input aria-label={`${item.question} 추가 근거`} value={quote} onChange={e => setQuotes(prev => ({ ...prev, [item.id]: e.target.value }))} /></label>
              </details>
              {onQuestionStatus && <div className="eq-secondary"><button type="button" className="eq-text-btn" onClick={() => onQuestionStatus(item.id, 'unknown')}>모름</button><button type="button" className="eq-text-btn" onClick={() => onQuestionStatus(item.id, 'deferred')}>보류</button></div>}
            </div>
          );
        })}
      </div>
      {resolvedCount > 0 && onRerunEditWithAnswers && <div className="eq-footer"><button type="button" className="btn-xs" disabled={editBusy} onClick={onRerunEditWithAnswers}>{editBusy ? '다시 첨삭 중…' : '확인한 내용 반영해 다시 첨삭'}</button></div>}
    </details>
  );
};
