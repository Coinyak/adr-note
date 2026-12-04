import React from 'react';
import type { EditQuestionItem, EditQuestionOption } from '../types/adr';

export const EditQuestionsCard: React.FC<{
  items: EditQuestionItem[];
  editBusy: boolean;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string) => void;
  onRerunEditWithAnswers?: () => void;
  onApplyAnswer?: (id: string) => void;
  progress?: { current: number; total: number };
  bare?: boolean;
  onNext?: () => void;
  showChoicesOnAnswer?: boolean;
}> = ({ items, editBusy, onAnswerEditQuestion, onRerunEditWithAnswers, onApplyAnswer, progress, bare = false, onNext, showChoicesOnAnswer = false }) => {
  const [customDrafts, setCustomDrafts] = React.useState<Record<string, string>>({});
  const [sources, setSources] = React.useState<Record<string, NonNullable<EditQuestionItem['answerSource']>>>({});
  const [quotes, setQuotes] = React.useState<Record<string, string>>({});
  const [customOpen, setCustomOpen] = React.useState<Record<string, boolean>>({});
  const [editing, setEditing] = React.useState<Record<string, boolean>>({});
  if (items.length === 0) return null;
  const unresolvedCount = items.filter(q => q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable' && !(q.status === undefined && q.resolved)).length;
  const resolvedCount = items.length - unresolvedCount;

  return (
    <div className={`edit-questions${bare ? ' is-bare' : ' card'}`}>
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
            <div key={item.id} className="eq-item">
              <div className="eq-q-head"><span className="eq-q">{item.question}</span>{progress && <span className="eq-progress">{progress.current}/{progress.total}</span>}</div>
              {answered && !choosing && <div className="eq-answer"><span>답변</span><button type="button" className="eq-opt-btn selected" aria-label={selected?.label || item.selectedOption} aria-pressed="true" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>{selected && <span className="eq-number">{item.options.indexOf(selected) + 1}</span>}<span>{selected?.label || item.selectedOption}</span></button><button type="button" className="eq-text-btn" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>변경</button></div>}
              {showChoicesOnAnswer && customAnswer && <div className="eq-answer"><span>직접 입력한 답변</span><strong>{customAnswer}</strong></div>}
              {choosing && onAnswerEditQuestion && <>
                <div className="eq-opts">
                  {item.options.map((opt, idx) => <button key={`${item.id}_opt_${idx}`} type="button" className={`eq-opt-btn ${answered && item.selectedOption === opt.value ? 'selected' : ''}`} aria-label={opt.label} aria-pressed={Boolean(answered && item.selectedOption === opt.value)} onClick={() => save(opt.value, opt)}><span className="eq-number">{idx + 1}</span><span>{opt.label}</span></button>)}
                  {item.options.length > 0 && !customOpen[item.id] && <button type="button" className={`eq-opt-btn ${customAnswer ? 'selected' : ''}`} aria-label="직접 입력" aria-pressed={Boolean(customAnswer)} onClick={() => setCustomOpen(prev => ({ ...prev, [item.id]: true }))}><span className="eq-number">{item.options.length + 1}</span><span>직접 입력</span></button>}
                </div>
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
            </div>
          );
        })}
      </div>
      {onNext && <div className="eq-footer"><button type="button" className="btn-xs" onClick={onNext}>다음 확인 항목</button></div>}
      {resolvedCount > 0 && onRerunEditWithAnswers && <div className="eq-footer"><button type="button" className="btn-xs" disabled={editBusy} onClick={onRerunEditWithAnswers}>{editBusy ? '다시 첨삭 중…' : '확인한 내용 반영해 다시 첨삭'}</button></div>}
    </div>
  );
};
