import React from 'react';
import type { AdrCase, EditQuestionItem, EditQuestionOption } from '../types/adr';
import { highlightQuestionText, type QuestionHighlightTerms } from '../utils/questionHighlight';
import { QuestionSourceLinks } from './QuestionSourceLinks';

const previewFor = (option?: EditQuestionOption) =>
  option?.preview || (option?.replaceOrig ? { before: option.replaceOrig, after: option.value } : undefined);

export const EditQuestionsCard: React.FC<{
  items: EditQuestionItem[];
  editBusy: boolean;
  onAnswerEditQuestion?: (questionId: string, answerValue: string, option?: EditQuestionOption, source?: EditQuestionItem['answerSource'], quote?: string, selectedOptions?: string[]) => void;
  onRerunEditWithAnswers?: () => void;
  rerunLabel?: string;
  rerunBusyLabel?: string;
  onApplyAnswer?: (id: string) => boolean | void;
  appliedQuestionIds?: Set<string>;
  progress?: { current: number; total: number };
  bare?: boolean;
  dock?: boolean;
  highlightTerms?: QuestionHighlightTerms;
  questionNav?: {
    canPrevious: boolean;
    canNext: boolean;
    onPrevious: () => void;
    onNext: () => void;
  };
  onNext?: () => void;
  onComplete?: () => void;
  onSubmitAnswers?: () => void;
  submitLabel?: string;
  submitBusy?: boolean;
  showChoicesOnAnswer?: boolean;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  resetCollapseKey?: string;
  /** 같은 질문이 오른쪽 패널에 보이거나 본문을 편집할 때 카드를 접어 문서를 가리지 않는다. */
  forceCollapsed?: boolean;
  evidence?: AdrCase['evidence'];
}> = ({ items, editBusy, onAnswerEditQuestion, onRerunEditWithAnswers, rerunLabel = '답변 반영 · 다시 교정', rerunBusyLabel = '교정 중…', onApplyAnswer, appliedQuestionIds, progress, bare = false, dock = false, highlightTerms, questionNav, onNext, onComplete, onSubmitAnswers, submitLabel, submitBusy = false, showChoicesOnAnswer = false, collapsible = false, defaultCollapsed = false, resetCollapseKey, forceCollapsed = false, evidence }) => {
  const [customDrafts, setCustomDrafts] = React.useState<Record<string, string>>({});
  const [multiDrafts, setMultiDrafts] = React.useState<Record<string, string[]>>({});
  // forceCollapsed는 기본 접힘 상태를 정하되, 사용자가 펼치면 그 선택을 존중한다.
  // 다시 forceCollapsed가 켜지는 순간(편집 시작·중복 패널 열기) 또는 문서 전환(resetCollapseKey) 시 초기화한다.
  const [manualCollapsed, setManualCollapsed] = React.useState<boolean | null>(null);
  const previousForceCollapsed = React.useRef(forceCollapsed);
  const previousResetKey = React.useRef(resetCollapseKey);
  React.useEffect(() => {
    if (previousResetKey.current !== resetCollapseKey) {
      previousResetKey.current = resetCollapseKey;
      setManualCollapsed(null);
    }
  }, [resetCollapseKey]);
  React.useEffect(() => {
    if (forceCollapsed && !previousForceCollapsed.current) setManualCollapsed(null);
    previousForceCollapsed.current = forceCollapsed;
  }, [forceCollapsed]);
  const collapsed = manualCollapsed ?? (Boolean(forceCollapsed) || Boolean(defaultCollapsed));
  const contentId = React.useId();
  const [customOpen, setCustomOpen] = React.useState<Record<string, boolean>>({});
  const [editing, setEditing] = React.useState<Record<string, boolean>>({});
  const renderHighlighted = (text: string) =>
    highlightQuestionText(text, highlightTerms).map((segment, index) =>
      segment.kind
        ? (
          <span
            key={index}
            className={segment.kind === 'drug' ? 'eq-term-drug' : 'eq-term-adr'}
          >
            {segment.text}
          </span>
        )
        : <React.Fragment key={index}>{segment.text}</React.Fragment>,
    );
  if (items.length === 0) return null;
  const deferredCount = items.filter(q => q.status === 'deferred').length;
  const unresolvedCount = items.filter(q => q.status !== 'answered' && q.status !== 'unknown' && q.status !== 'not_applicable' && !(q.status === undefined && q.resolved)).length;
  const resolvedCount = items.length - unresolvedCount;
  const summaryLabel = deferredCount > 0
    ? `확인 질문 ${items.length}건 (선택·응답 ${resolvedCount}/${items.length} · 보류 ${deferredCount}건)`
    : `확인 질문 ${items.length}건 (선택·응답 ${resolvedCount}/${items.length})`;

  const renderItem = (item: EditQuestionItem) => {
    const resolvedStatus = item.status === 'unknown' || item.status === 'not_applicable';
    const answered = item.status === 'answered' || resolvedStatus || (!item.status && item.resolved);
    const selected = item.options.find(o => o.value === item.selectedOption);
    const customAnswer = answered && !selected && !item.selectedOptions?.length ? item.selectedOption : undefined;
    const draft = customDrafts[item.id] ?? customAnswer ?? '';
    const preview = previewFor(selected);
    const multi = item.slot === 'attribution' && item.allowMultiple === true;
    const chosen = multiDrafts[item.id] ?? item.selectedOptions ?? (selected ? [selected.value] : []);
    const resolvedLabel = item.status === 'unknown' ? (item.selectedOption || '미상') : item.status === 'not_applicable' ? (item.selectedOption || '해당 없음') : undefined;
    const answerLabel = resolvedLabel ?? (multi && item.selectedOptions?.length ? item.selectedOptions.map(value => item.options.find(option => option.value === value)?.label || value).join(', ') : selected?.label || item.selectedOption);
    const rationale = item.whyItMatters?.trim() || item.reason?.trim() || item.evidenceQuote?.trim();
    const choosing = !answered || editing[item.id] || showChoicesOnAnswer;
    const save = (value: string, option?: EditQuestionOption, selectedOptions?: string[]) => {
      const sameAnswer = value === item.selectedOption || (!!option?.resolution && option.resolution === item.status);
      const source = sameAnswer ? item.answerSource ?? 'user' : 'user';
      const quote = sameAnswer ? item.supplementalQuote ?? '' : '';
      if (selectedOptions) onAnswerEditQuestion?.(item.id, value, option, source, quote, selectedOptions);
      else onAnswerEditQuestion?.(item.id, value, option, source, quote);
      setEditing(prev => ({ ...prev, [item.id]: false }));
      setMultiDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; });
      setCustomOpen(prev => ({ ...prev, [item.id]: false }));
    };
    const saveSingle = (option: EditQuestionOption) => {
      save(option.value, option);
      if (dock && !previewFor(option) && !option.focusTargetAriaLabel) onNext?.();
    };
    const statusBadge = answered
      ? '완료'
      : item.status === 'deferred'
        ? '보류'
        : item.status === 'reopened'
          ? '재확인'
          : '미확인';
    const head = (
      <div className="eq-q-head">
        <span className="eq-q">{renderHighlighted(item.question)}</span>
        {!dock && (
          <span className={`eq-status-pill is-${answered ? 'done' : item.status || 'open'}`}>
            {statusBadge}
          </span>
        )}
        {progress && <span className="eq-progress">{progress.current}/{progress.total}</span>}
      </div>
    );
    const body = (
      <>
        {rationale && <div className="eq-reason">{rationale}</div>}
        <QuestionSourceLinks item={item} evidence={evidence} />
        {answered && !choosing && <div className="eq-answer"><span>답변</span><button type="button" className="eq-opt-btn selected" aria-label={answerLabel} aria-pressed="true" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>{selected && <span className="eq-number">{item.options.indexOf(selected) + 1}</span>}<span>{renderHighlighted(answerLabel ?? '')}</span></button><button type="button" className="eq-text-btn" onClick={() => setEditing(prev => ({ ...prev, [item.id]: true }))}>변경</button></div>}
        {showChoicesOnAnswer && customAnswer && <div className="eq-answer"><span>직접 입력한 답변</span><strong>{customAnswer}</strong></div>}
        {choosing && onAnswerEditQuestion && <>
          <div className="eq-opts">
            {item.options.map((opt, idx) => { const isSelected = multi ? chosen.includes(opt.value) : Boolean(answered && (item.selectedOption === opt.value || (resolvedStatus && opt.resolution === item.status))); return <button key={`${item.id}_opt_${idx}`} type="button" className={`eq-opt-btn ${isSelected ? 'selected' : ''}`} aria-label={opt.label} aria-pressed={isSelected} onClick={() => multi ? setMultiDrafts(prev => ({ ...prev, [item.id]: isSelected ? chosen.filter(value => value !== opt.value) : [...chosen, opt.value] })) : saveSingle(opt)}><span className="eq-number">{idx + 1}</span><span>{renderHighlighted(opt.label)}</span></button>; })}
            {item.options.length > 0 && !customOpen[item.id] && <button type="button" className={`eq-opt-btn ${customAnswer ? 'selected' : ''}`} aria-label="직접 입력" aria-pressed={Boolean(customAnswer)} onClick={() => setCustomOpen(prev => ({ ...prev, [item.id]: true }))}><span className="eq-number">{item.options.length + 1}</span><span>직접 입력</span></button>}
          </div>
          {multi && !customOpen[item.id] && <button type="button" className="btn-xs" disabled={chosen.length === 0} onClick={() => save(chosen.join(', '), undefined, chosen)}>선택 저장</button>}
          {(item.options.length === 0 || customOpen[item.id]) && <form className="eq-custom-row" onSubmit={e => { e.preventDefault(); if (!draft.trim()) return; save(draft); setCustomDrafts(prev => { const next = { ...prev }; delete next[item.id]; return next; }); }}>
            <input autoFocus={Boolean(customOpen[item.id])} type="text" className="eq-custom-input" placeholder="답변을 입력하세요" aria-label={`${item.question} 직접 입력`} value={draft} onChange={e => setCustomDrafts(prev => ({ ...prev, [item.id]: e.target.value }))} />
            <button type="submit" className="btn-xs" disabled={!draft.trim()}>저장</button>
          </form>}
        </>}
        {answered && preview && (
          <div className="eq-preview">
            <div>변경 전: {preview.before}</div>
            <div>변경 후: {preview.after}</div>
            {appliedQuestionIds?.has(item.id) ? (
              <span className="eq-applied-badge">반영됨</span>
            ) : (
              !dock && <button type="button" className="btn-xs" onClick={() => onApplyAnswer?.(item.id)}>변경 적용</button>
            )}
          </div>
        )}
      </>
    );
    return { item, answered, preview, head, body };
  };

  const rendered = items.map(renderItem);
  const dockEntry = rendered[0];

  const renderDockFooter = (entry: typeof dockEntry) => {
    if (!entry) return null;
    const { item, answered, preview } = entry;
    const buttons: React.ReactNode[] = [];
    if (questionNav && progress && progress.total >= 2) {
      buttons.push(
        <div key="question-nav" className="eq-question-nav" role="group" aria-label="질문 이동">
          <button
            type="button"
            className="btn-xs eq-nav-previous"
            disabled={!questionNav.canPrevious}
            onClick={questionNav.onPrevious}
          >
            ‹ 이전
          </button>
          <button
            type="button"
            className="btn-xs eq-nav-next"
            disabled={!questionNav.canNext}
            onClick={questionNav.onNext}
          >
            다음 ›
          </button>
        </div>,
      );
    }
    if (answered && preview && onApplyAnswer) {
      buttons.push(
        <button key="apply" type="button" className="btn-xs primary" onClick={() => { const applied = onApplyAnswer(item.id); if (applied !== false) onNext?.(); }}>{onNext ? '적용 후 다음' : '적용'}</button>
      );
    }
    if (answered && preview && onNext) {
      buttons.push(<button key="save" type="button" className="btn-xs" onClick={onNext}>저장만 하고 다음</button>);
    }
    if (answered && !preview && onNext) {
      buttons.push(<button key="next" type="button" className="btn-xs" onClick={onNext}>다음 확인 항목</button>);
    }
    if (answered && !onNext) {
      if (!preview && onSubmitAnswers) {
        buttons.push(
          <button key="submit" type="button" className="btn-xs primary" disabled={submitBusy} onClick={onSubmitAnswers}>
            {submitLabel || '답변 제출'}
          </button>
        );
      }
      if (onComplete) {
        buttons.push(
          <button key="complete" type="button" className="btn-xs" onClick={onComplete}>
            {preview ? '저장만 하고 닫기' : '닫기'}
          </button>
        );
      }
    }
    if (!buttons.length) return null;
    return <div className="eq-footer eq-dock-footer">{buttons}</div>;
  };

  return (
    <div className={`edit-questions${bare ? ' is-bare' : ' card'}${dock ? ' is-dock' : ''}`}>
      {collapsible && (
        <button
          type="button"
          className={`eq-collapse${!dock ? ' is-summary' : ''}`}
          aria-label={dock ? (collapsed ? '질문 펼치기' : '질문 접기') : `${summaryLabel} ${collapsed ? '펼치기' : '접기'}`}
          aria-expanded={!collapsed}
          aria-controls={contentId}
          onClick={() => setManualCollapsed(!collapsed)}
        >
          {dock ? (
            collapsed ? (
              <>
                <span>확인 질문{progress ? ` ${progress.current}/${progress.total}` : ''} 펼치기</span>
                <span aria-hidden="true">▴</span>
              </>
            ) : (
              <>
                <span aria-hidden="true">▾</span>
              </>
            )
          ) : (
            <>
              <span>{summaryLabel}</span>
              <span aria-hidden="true">{collapsed ? '▾' : '▴'}</span>
            </>
          )}
        </button>
      )}
      <div id={contentId} hidden={collapsed} className={dock ? 'eq-dock-content' : undefined}>
        {dock ? <>
          {dockEntry?.head}
          <div className="eq-dock-scroll">{dockEntry?.body}</div>
          {renderDockFooter(dockEntry)}
        </> : <>
          <div className="eq-list">
            {rendered.map(entry => <div key={entry.item.id} className="eq-item">{entry.head}{entry.body}</div>)}
          </div>
          {onNext && <div className="eq-footer"><button type="button" className="btn-xs" onClick={onNext}>다음 확인 항목</button></div>}
          {resolvedCount > 0 && onRerunEditWithAnswers && <div className="eq-footer"><button type="button" className="btn-xs" disabled={editBusy} onClick={onRerunEditWithAnswers}>{editBusy ? rerunBusyLabel : rerunLabel}</button></div>}
        </>}
      </div>
    </div>
  );
};
