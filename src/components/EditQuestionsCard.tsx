import React from 'react';
import type { AdrCase, EditQuestionItem, EditQuestionOption } from '../types/adr';
import { QuestionSourceLinks } from './QuestionSourceLinks';

export const EditQuestionsCard: React.FC<{
  items: EditQuestionItem[];
  editBusy: boolean;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string, selectedOptions?: string[]) => void;
  onRerunEditWithAnswers?: () => void;
  onApplyAnswer?: (id: string) => void;
  progress?: { current: number; total: number };
  bare?: boolean;
  onNext?: () => void;
  showChoicesOnAnswer?: boolean;
  collapsible?: boolean;
  evidence?: AdrCase['evidence'];
}> = ({ items, editBusy, onAnswerEditQuestion, onRerunEditWithAnswers, onApplyAnswer, progress, bare = false, onNext, showChoicesOnAnswer = false, collapsible = false, evidence }) => {
  const [customDrafts, setCustomDrafts] = React.useState<Record<string, string>>({});
  const [multiDrafts, setMultiDrafts] = React.useState<Record<string, string[]>>({});
  const [collapsed, setCollapsed] = React.useState(false);
  const contentId = React.useId();
  const [customOpen, setCustomOpen] = React.useState<Record<string, boolean>>({});
  const [editing, setEditing] = React.useState<Record<string, boolean>>({});
  if (items.length === 0) return null;
  const unresolvedCount = items.filter(q => q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable' && !(q.status === undefined && q.resolved)).length;
  const resolvedCount = items.length - unresolvedCount;

  return (
    <div className={`edit-questions${bare ? ' is-bare' : ' card'}`}>
      {collapsible && <button type="button" className="eq-collapse" aria-label={collapsed ? '질문 펼치기' : '질문 접기'} aria-expanded={!collapsed} aria-controls={contentId} onClick={() => setCollapsed(value => !value)}>{collapsed ? '▴' : '▾'}</button>}
      <div id={contentId} hidden={collapsed}>
      <div className="eq-list">
        {items.map(item => {
          const answered = item.status === 'answered' || (!item.status && item.resolved);
          const selected = item.options.find(o => o.value === item.selectedOption);
          const customAnswer = answered && !selected && !item.selectedOptions?.length ? item.selectedOption : undefined;
          const draft = customDrafts[item.id] ?? customAnswer ?? '';
          const preview = selected?.preview || (selected?.replaceOrig ? { before: selected.replaceOrig, after: selected.value } : undefined);
          const multi = item.slot === 'attribution' && item.allowMultiple === true;
          const chosen = multiDrafts[item.id] ?? item.selectedOptions ?? (selected ? [selected.value] : []);
          const rationale = item.whyItMatters?.trim() || item.reason?.trim() || item.evidenceQuote?.trim();
          const choosing = !answered || editing[item.id] || showChoicesOnAnswer;
          const save = (value: string, option?: EditQuestionOption, selectedOptions?: string[]) => {
            const sameAnswer = value === item.selectedOption;
            const source = sameAnswer ? item.answerSource ?? 'user' : 'user';
            const quote = sameAnswer ? item.supplementalQuote ?? '' : '';
            if (selectedOptions) onAnswerEditQuestion?.(item.id, value, option, source, quote, selectedOptions);
            else onAnswerEditQuestion?.(item.id, value, option, source, quote);
            setEditing(prev => ({ ...prev, [item.id]: false }));
            setMultiDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
            setCustomOpen(prev => ({ ...prev, [item.id]: false }));
          };
          return (
            <div key={item.id} className="eq-item">
              <div className="eq-q-head"><span className="eq-q">{item.question}</span>{progress && <span className="eq-progress">{progress.current}/{progress.total}</span>}</div>
              {rationale && <div className="eq-reason">{rationale}</div>}
              <QuestionSourceLinks item={item} evidence={evidence} />
              {answered && !choosing && <div className="eq-answer"><span>답변</span><button type="button" className="eq-opt-btn selected" aria-label={selected?.label || item.selectedOption} aria-pressed="true" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>{selected && <span className="eq-number">{item.options.indexOf(selected) + 1}</span>}<span>{multi && item.selectedOptions?.length ? item.selectedOptions.map(value => item.options.find(option => option.value === value)?.label || value).join(', ') : selected?.label || item.selectedOption}</span></button><button type="button" className="eq-text-btn" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>변경</button></div>}
              {showChoicesOnAnswer && customAnswer && <div className="eq-answer"><span>직접 입력한 답변</span><strong>{customAnswer}</strong></div>}
              {choosing && onAnswerEditQuestion && <>
                <div className="eq-opts">
                  {item.options.map((opt, idx) => { const isSelected = multi ? chosen.includes(opt.value) : Boolean(answered && item.selectedOption === opt.value); return <button key={`${item.id}_opt_${idx}`} type="button" className={`eq-opt-btn ${isSelected ? 'selected' : ''}`} aria-label={opt.label} aria-pressed={isSelected} onClick={() => multi ? setMultiDrafts(prev => ({ ...prev, [item.id]: isSelected ? chosen.filter(value => value !== opt.value) : [...chosen, opt.value] })) : save(opt.value, opt)}><span className="eq-number">{idx + 1}</span><span>{opt.label}</span></button>; })}
                  {item.options.length > 0 && !customOpen[item.id] && <button type="button" className={`eq-opt-btn ${customAnswer ? 'selected' : ''}`} aria-label="직접 입력" aria-pressed={Boolean(customAnswer)} onClick={() => setCustomOpen(prev => ({ ...prev, [item.id]: true }))}><span className="eq-number">{item.options.length + 1}</span><span>직접 입력</span></button>}
                </div>
                {multi && !customOpen[item.id] && <button type="button" className="btn-xs" disabled={chosen.length === 0} onClick={() => save(chosen.join(', '), undefined, chosen)}>선택 저장</button>}
                {(item.options.length === 0 || customOpen[item.id]) && <form className="eq-custom-row" onSubmit={e => { e.preventDefault(); if (!draft.trim()) return; save(draft); setCustomDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; }); }}>
                  <input autoFocus={Boolean(customOpen[item.id])} type="text" className="eq-custom-input" placeholder="답변을 입력하세요" aria-label={`${item.question} 직접 입력`} value={draft} onChange={e => setCustomDrafts(prev => ({ ...prev, [item.id]: e.target.value }))} />
                  <button type="submit" className="btn-xs" disabled={!draft.trim()}>저장</button>
                </form>}
              </>}
              {answered && preview && <div className="eq-preview"><div>변경 전: {preview.before}</div><div>변경 후: {preview.after}</div><button type="button" className="btn-xs" onClick={() => onApplyAnswer?.(item.id)}>변경 적용</button></div>}
            </div>
          );
        })}
      </div>
      {onNext && <div className="eq-footer"><button type="button" className="btn-xs" onClick={onNext}>다음 확인 항목</button></div>}
      {resolvedCount > 0 && onRerunEditWithAnswers && <div className="eq-footer"><button type="button" className="btn-xs" disabled={editBusy} onClick={onRerunEditWithAnswers}>{editBusy ? '다시 첨삭 중…' : '확인한 내용 반영해 다시 첨삭'}</button></div>}
      </div>
    </div>
  );
};
