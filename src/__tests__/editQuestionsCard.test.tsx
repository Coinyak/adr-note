import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { EditQuestionsCard } from '../components/EditQuestionsCard';
import type { EditQuestionItem } from '../types/adr';

const question: EditQuestionItem = { id: 'q', question: '합성 질문?', options: [{ label: '선택', value: '선택', preview: { target: 'detail', field: 'detail', before: '전', after: '후' } }] };

test('one click saves the choice and keeps a raised selected answer with an explicit preview', () => {
  const answer = vi.fn(); const apply = vi.fn();
  const { rerender } = render(<EditQuestionsCard items={[question]} editBusy={false} onAnswerEditQuestion={answer} onApplyAnswer={apply} />);
  expect(within(screen.getByRole('button', { name: '선택' })).getByText('1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '선택' }));
  expect(answer).toHaveBeenCalledWith('q', '선택', question.options[0], 'user', '');
  rerender(<EditQuestionsCard items={[{ ...question, status: 'answered', resolved: true, selectedOption: '선택' }]} editBusy={false} onAnswerEditQuestion={answer} onApplyAnswer={apply} />);
  expect(screen.getByRole('button', { name: '선택', pressed: true })).toHaveClass('selected');
  expect(screen.getByText('변경 전: 전')).toBeInTheDocument();
  expect(screen.getByText('변경 후: 후')).toBeInTheDocument();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '변경 적용' }));
  expect(apply).toHaveBeenCalledWith('q');
});

test('direct input focuses and saves on Enter as plain text', () => {
  const answer = vi.fn();
  render(<EditQuestionsCard items={[question]} editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.queryByRole('textbox', { name: '합성 질문? 직접 입력' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  const input = screen.getByRole('textbox', { name: '합성 질문? 직접 입력' });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: '  직접 답변  ' } });
  fireEvent.submit(input.closest('form')!);
  expect(answer).toHaveBeenCalledWith('q', '  직접 답변  ', undefined, 'user', '');
});

test('questions without options show direct input immediately', () => {
  render(<EditQuestionsCard items={[{ ...question, options: [] }]} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByRole('textbox', { name: '합성 질문? 직접 입력' })).toBeInTheDocument();
});

test('flat card shows queue position and direct entry as the last numbered choice', () => {
  const item = { ...question, options: [question.options[0], { label: '둘', value: '둘' }, { label: '셋', value: '셋' }] };
  render(<EditQuestionsCard items={[item]} progress={{ current: 1, total: 3 }} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByText('1/3')).toBeInTheDocument();
  expect(within(screen.getByRole('button', { name: '직접 입력' })).getByText('4')).toBeInTheDocument();
  for (const label of ['확인할 내용', '확인됨', '모름', '보류']) expect(screen.queryByText(label)).not.toBeInTheDocument();
});

test('the next action advances progress while the selected question stays pinned', () => {
  const answer = vi.fn(); const next = vi.fn();
  const first = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  const { rerender } = render(<EditQuestionsCard items={[first]} showChoicesOnAnswer progress={{ current: 1, total: 3 }} onNext={next} editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByText('1/3')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '선택', pressed: true })).toHaveClass('selected');
  fireEvent.click(screen.getByRole('button', { name: '다음 확인 항목' }));
  expect(next).toHaveBeenCalledOnce();
  rerender(<EditQuestionsCard items={[{ ...question, id: 'q2', question: '다음 합성 질문?' }]} progress={{ current: 2, total: 3 }} editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByText('2/3')).toBeInTheDocument();
});

test('dock keeps all numbered choices and direct input available after answering', () => {
  const item = { ...question, options: [...question.options, { label: '다른 선택', value: '다른 선택' }], status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(<EditQuestionsCard items={[item]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByRole('button', { name: '선택', pressed: true })).toHaveClass('selected');
  expect(screen.getByRole('button', { name: '다른 선택', pressed: false })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '직접 입력' })).toBeInTheDocument();
});

test('dock retains a saved custom answer and prefills it for editing', () => {
  const answer = vi.fn();
  const { rerender } = render(<EditQuestionsCard items={[question]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={answer} />);
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  const input = screen.getByRole('textbox', { name: '합성 질문? 직접 입력' });
  fireEvent.change(input, { target: { value: '합성 직접 답변' } });
  fireEvent.submit(input.closest('form')!);
  rerender(<EditQuestionsCard items={[{ ...question, status: 'answered', resolved: true, selectedOption: '합성 직접 답변' }]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByText('합성 직접 답변')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '직접 입력', pressed: true })).toHaveClass('selected');
  expect(screen.getByRole('button', { name: '선택' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  expect(screen.getByRole('textbox', { name: '합성 질문? 직접 입력' })).toHaveValue('합성 직접 답변');
});

test('shows a confirmed not-applicable date answer without meta labels', () => {
  const item: EditQuestionItem = {
    ...question,
    question: '합성약A의 투여 종료일을 확인해 주세요.',
    options: [
      { label: '날짜 입력', value: '날짜 입력', focusTargetAriaLabel: '의심약 종료일 1' },
      { label: '현재까지 복용 중', value: '현재까지 복용 중', resolution: 'not_applicable' },
      { label: '미상', value: '미상', resolution: 'unknown' },
    ],
    status: 'not_applicable',
    resolved: true,
    selectedOption: '현재까지 복용 중',
  };
  render(<EditQuestionsCard items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByRole('button', { name: '현재까지 복용 중' })).toHaveClass('selected');
  expect(screen.getByRole('button', { name: '변경' })).toBeInTheDocument();
  expect(screen.queryByText('확인됨')).not.toBeInTheDocument();
});

test('rationale appears below the question without evidence controls', () => {
  const item = { ...question, reason: '기록이 서로 다릅니다.', whyItMatters: '평가에 영향을 줍니다.' };
  render(<EditQuestionsCard items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByText(item.whyItMatters)).toBeVisible();
  expect(screen.queryByText(/왜 묻는지/)).not.toBeInTheDocument();
  expect(screen.queryByText('근거')).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/답변 출처|추가 근거/)).not.toBeInTheDocument();
});

test('suspect drug options toggle independently and save together', () => {
  const answer = vi.fn();
  const item = { ...question, slot: 'attribution', allowMultiple: true, options: [{ label: '약 A', value: 'A' }, { label: '약 B', value: 'B' }] };
  render(<EditQuestionsCard items={[item]} editBusy={false} onAnswerEditQuestion={answer} />);
  fireEvent.click(screen.getByRole('button', { name: '약 A' }));
  fireEvent.click(screen.getByRole('button', { name: '약 B' }));
  expect(screen.getByRole('button', { name: '약 A', pressed: true })).toHaveClass('selected');
  expect(screen.getByRole('button', { name: '약 B', pressed: true })).toHaveClass('selected');
  expect(answer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '선택 저장' }));
  expect(answer).toHaveBeenCalledWith('q', 'A, B', undefined, 'user', '', ['A', 'B']);
  expect(within(screen.getByRole('button', { name: '직접 입력' })).getByText('3')).toBeInTheDocument();
});

test('forceCollapsed keeps the floating card minimized until the user expands it', async () => {
  const answer = vi.fn();
  const { rerender } = render(<EditQuestionsCard items={[question]} dock collapsible forceCollapsed editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByRole('button', { name: '질문 펼치기' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('합성 질문?')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '질문 펼치기' }));
  expect(screen.getByText('합성 질문?')).toBeVisible();
  rerender(<EditQuestionsCard items={[question]} dock collapsible forceCollapsed={false} editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByText('합성 질문?')).toBeVisible();
  rerender(<EditQuestionsCard items={[question]} dock collapsible forceCollapsed editBusy={false} onAnswerEditQuestion={answer} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '질문 펼치기' })).toHaveAttribute('aria-expanded', 'false'));
});

test('collapse and expand preserves the direct input draft', () => {
  render(<EditQuestionsCard items={[question]} collapsible editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  fireEvent.change(screen.getByRole('textbox', { name: '합성 질문? 직접 입력' }), { target: { value: '아직 저장하지 않은 답변' } });
  fireEvent.click(screen.getByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 접기' }));
  expect(screen.getByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 펼치기' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 펼치기' }));
  expect(screen.getByRole('textbox', { name: '합성 질문? 직접 입력' })).toHaveValue('아직 저장하지 않은 답변');
});

test('older attribution questions remain single choice', () => {
  const answer = vi.fn();
  const item = { ...question, slot: 'attribution' };
  render(<EditQuestionsCard items={[item]} editBusy={false} onAnswerEditQuestion={answer} />);
  fireEvent.click(screen.getByRole('button', { name: '선택' }));
  expect(answer).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: '선택 저장' })).not.toBeInTheDocument();
});

test('saved multiple selections remain selected', () => {
  const item = { ...question, slot: 'attribution', allowMultiple: true, options: [{ label: '약 A', value: 'A' }, { label: '약 B', value: 'B' }], selectedOption: 'A, B', selectedOptions: ['A', 'B'], status: 'answered' as const };
  render(<EditQuestionsCard items={[item]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(screen.getByRole('button', { name: '약 A', pressed: true })).toHaveClass('selected');
  expect(screen.getByRole('button', { name: '약 B', pressed: true })).toHaveClass('selected');
  expect(screen.queryByText('직접 입력한 답변')).not.toBeInTheDocument();
});

test('saved multi-select follows newer answers from another view', () => {
  const answer = vi.fn();
  const item = { ...question, slot: 'attribution', allowMultiple: true, options: [{ label: '약 A', value: 'A' }, { label: '약 B', value: 'B' }] };
  const { rerender } = render(<EditQuestionsCard items={[item]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={answer} />);
  fireEvent.click(screen.getByRole('button', { name: '약 A' }));
  fireEvent.click(screen.getByRole('button', { name: '선택 저장' }));
  rerender(<EditQuestionsCard items={[{ ...item, status: 'answered', selectedOptions: ['B'], selectedOption: 'B' }]} showChoicesOnAnswer editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.getByRole('button', { name: '약 A', pressed: false })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '약 B', pressed: true })).toBeInTheDocument();
});

test('changing a saved answer does not assign its old record source to the new answer', () => {
  const answer = vi.fn();
  const revised = { label: '새 답변', value: '새 답변' };
  const saved: EditQuestionItem = {
    ...question, status: 'answered', selectedOption: '선택', answerSource: 'chart',
    supplementalQuote: '합성 이전 기록', options: [...question.options, revised],
  };
  render(<EditQuestionsCard items={[saved]} editBusy={false} onAnswerEditQuestion={answer} />);
  fireEvent.click(screen.getByRole('button', { name: '변경' }));
  fireEvent.click(screen.getByRole('button', { name: '새 답변' }));
  expect(answer).toHaveBeenCalledWith('q', '새 답변', revised, 'user', '');
});

test('dock renders a fixed header, scrollable body, and footer structure', () => {
  const { container } = render(<EditQuestionsCard dock items={[question]} editBusy={false} onAnswerEditQuestion={vi.fn()} onNext={vi.fn()} />);
  const card = container.querySelector('.edit-questions') as HTMLElement;
  expect(card).toHaveClass('is-dock');
  expect(card.querySelector('.eq-dock-content > .eq-q-head')).not.toBeNull();
  expect(card.querySelector('.eq-dock-content > .eq-dock-scroll')).not.toBeNull();
});

test('dock advances to the next question after a single choice without a preview', () => {
  const answer = vi.fn(); const next = vi.fn();
  const item: EditQuestionItem = { id: 'q', question: '합성 질문?', options: [{ label: '선택', value: '선택' }] };
  render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={answer} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '선택' }));
  expect(answer).toHaveBeenCalledWith('q', '선택', item.options[0], 'user', '');
  expect(next).toHaveBeenCalledOnce();
});

test('dock keeps a choice that moves focus in the document instead of advancing', () => {
  const answer = vi.fn(); const next = vi.fn();
  const item: EditQuestionItem = { id: 'q', question: '합성 질문?', options: [{ label: '날짜 입력', value: '날짜 입력', focusTargetAriaLabel: '의심약 종료일 1' }] };
  render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={answer} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '날짜 입력' }));
  expect(answer).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();
});

test('dock applies a preview answer before advancing', () => {
  const answer = vi.fn(); const apply = vi.fn(() => true); const next = vi.fn();
  const item: EditQuestionItem = { id: 'q', question: '합성 질문?', options: [{ label: '선택', value: '선택', preview: { target: 'detail', field: 'detail', before: '전', after: '후' } }] };
  const { rerender } = render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={answer} onApplyAnswer={apply} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '선택' }));
  expect(answer).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();
  rerender(<EditQuestionsCard dock items={[{ ...item, status: 'answered', resolved: true, selectedOption: '선택' }]} editBusy={false} onAnswerEditQuestion={answer} onApplyAnswer={apply} onNext={next} />);
  expect(screen.getByText('변경 전: 전')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '적용 후 다음' }));
  expect(apply).toHaveBeenCalledWith('q');
  expect(next).toHaveBeenCalledOnce();
});

test('dock can save a preview answer without applying it', () => {
  const apply = vi.fn(() => true); const next = vi.fn();
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} onApplyAnswer={apply} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '저장만 하고 다음' }));
  expect(apply).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledOnce();
});

test('dock stays on the question when applying the preview fails', () => {
  const apply = vi.fn(() => false); const next = vi.fn();
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} onApplyAnswer={apply} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '적용 후 다음' }));
  expect(apply).toHaveBeenCalledWith('q');
  expect(next).not.toHaveBeenCalled();
});

test('dock applies the last preview answer without a next label', () => {
  const apply = vi.fn(() => true);
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} onApplyAnswer={apply} />);
  fireEvent.click(screen.getByRole('button', { name: '적용' }));
  expect(apply).toHaveBeenCalledWith('q');
});

test('dock waits for a multi selection to be saved and then offers the next action', () => {
  const answer = vi.fn(); const next = vi.fn();
  const item: EditQuestionItem = { id: 'q', question: '합성 질문?', slot: 'attribution', allowMultiple: true, options: [{ label: '약 A', value: 'A' }, { label: '약 B', value: 'B' }] };
  const { rerender } = render(<EditQuestionsCard dock items={[item]} editBusy={false} onAnswerEditQuestion={answer} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '약 A' }));
  expect(next).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '선택 저장' }));
  expect(answer).toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
  rerender(<EditQuestionsCard dock items={[{ ...item, status: 'answered', selectedOption: 'A', selectedOptions: ['A'] }]} editBusy={false} onAnswerEditQuestion={answer} onNext={next} />);
  fireEvent.click(screen.getByRole('button', { name: '다음 확인 항목' }));
  expect(next).toHaveBeenCalledOnce();
});

test('dock can return to the previous question', () => {
  const previous = vi.fn();
  render(
    <EditQuestionsCard
      dock
      items={[question]}
      progress={{ current: 2, total: 2 }}
      questionNav={{ canPrevious: true, canNext: false, onPrevious: previous, onNext: vi.fn() }}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '‹ 이전' }));
  expect(previous).toHaveBeenCalledOnce();
});

test('dock keeps the previous action beside the preview actions', () => {
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(
    <EditQuestionsCard
      dock
      items={[item]}
      progress={{ current: 2, total: 2 }}
      questionNav={{ canPrevious: true, canNext: false, onPrevious: vi.fn(), onNext: vi.fn() }}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
      onApplyAnswer={vi.fn(() => true)}
      onNext={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: '‹ 이전' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '적용 후 다음' })).toBeInTheDocument();
});

test('dock shows previous and next question buttons before answering and disables boundaries', () => {
  const nav = { canPrevious: false, canNext: true, onPrevious: vi.fn(), onNext: vi.fn() };
  const { rerender } = render(
    <EditQuestionsCard
      dock
      items={[question]}
      progress={{ current: 1, total: 2 }}
      questionNav={nav}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: '‹ 이전' })).toBeDisabled();
  const nextButton = screen.getByRole('button', { name: '다음 ›' });
  expect(nextButton).toBeEnabled();
  fireEvent.click(nextButton);
  expect(nav.onNext).toHaveBeenCalledOnce();
  expect(nav.onPrevious).not.toHaveBeenCalled();

  const answered = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  rerender(
    <EditQuestionsCard
      dock
      items={[answered]}
      progress={{ current: 2, total: 2 }}
      questionNav={{ ...nav, canPrevious: true, canNext: false }}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: '‹ 이전' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '다음 ›' })).toBeDisabled();
});

test('question and option text highlight drug names blue and adverse events red without legends', () => {
  const item: EditQuestionItem = {
    id: 'q-hl',
    question: '합성약 A 투여 후 발진이 발생했나요?',
    options: [{ label: '합성약 A와 발진 모두', value: 'both' }],
  };
  const { container } = render(
    <EditQuestionsCard
      items={[item]}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
      highlightTerms={{ drugs: ['합성약 A'], adrs: ['발진'] }}
    />,
  );
  const questionDrug = container.querySelector('.eq-q .eq-term-drug');
  const questionAdr = container.querySelector('.eq-q .eq-term-adr');
  expect(questionDrug).toHaveTextContent('합성약 A');
  expect(questionAdr).toHaveTextContent('발진');
  const optionDrug = container.querySelector('.eq-opt-btn .eq-term-drug');
  const optionAdr = container.querySelector('.eq-opt-btn .eq-term-adr');
  expect(optionDrug).toHaveTextContent('합성약 A');
  expect(optionAdr).toHaveTextContent('발진');
  expect(container.textContent).not.toMatch(/●\s*(약물|이상반응|경과·조치)/);
});

test('non-dock cards keep the full list and the inline apply button', () => {
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(<EditQuestionsCard items={[{ ...item, id: 'q1' }, { ...item, id: 'q2' }]} editBusy={false} onAnswerEditQuestion={vi.fn()} onApplyAnswer={vi.fn()} />);
  expect(screen.getAllByRole('button', { name: '변경 적용' })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: '저장만 하고 다음' })).not.toBeInTheDocument();
});

test('dock shows submit and complete buttons after answering the final question without preview', () => {
  const submit = vi.fn();
  const complete = vi.fn();
  const item: EditQuestionItem = {
    id: 'q-last',
    question: '마지막 확인 질문?',
    options: [{ label: '예', value: '예' }, { label: '아니오', value: '아니오' }],
    status: 'answered',
    resolved: true,
    selectedOption: '예',
  };
  render(
    <EditQuestionsCard
      dock
      items={[item]}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
      onSubmitAnswers={submit}
      submitLabel="답변 제출 · 다시 첨삭"
      onComplete={complete}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: '답변 제출 · 다시 첨삭' }));
  expect(submit).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(complete).toHaveBeenCalledOnce();
});

test('dock offers save-and-complete beside apply on a final preview question', () => {
  const apply = vi.fn(() => true);
  const complete = vi.fn();
  const item = { ...question, status: 'answered' as const, resolved: true, selectedOption: '선택' };
  render(
    <EditQuestionsCard
      dock
      items={[item]}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
      onApplyAnswer={apply}
      onSubmitAnswers={vi.fn()}
      onComplete={complete}
    />
  );
  expect(screen.getByRole('button', { name: '적용' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '답변 제출' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '저장만 하고 닫기' }));
  expect(apply).not.toHaveBeenCalled();
  expect(complete).toHaveBeenCalledOnce();
});

test('dock renders an icon-only collapse control with an accessible label', () => {
  render(
    <EditQuestionsCard
      dock
      collapsible
      progress={{ current: 1, total: 2 }}
      items={[question]}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />
  );
  const collapseBtn = screen.getByRole('button', { name: '질문 접기' });
  expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  expect(collapseBtn).toHaveTextContent('▾');
  expect(screen.getByText('합성 질문?')).toBeVisible();
  fireEvent.click(collapseBtn);
  const expandBtn = screen.getByRole('button', { name: '질문 펼치기' });
  expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
  expect(expandBtn).toHaveTextContent('확인 질문 1/2 펼치기');
});

test('defaultCollapsed keeps full panel list collapsed with summary count until expanded and resets on document switch', () => {
  const q1: EditQuestionItem = { ...question, id: 'q1', question: '첫 번째 확인 질문?', status: 'answered', resolved: true, selectedOption: '선택' };
  const q2: EditQuestionItem = { ...question, id: 'q2', question: '두 번째 확인 질문?' };
  const { rerender } = render(
    <EditQuestionsCard
      items={[q1, q2]}
      collapsible
      defaultCollapsed
      resetCollapseKey="case-a"
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />
  );
  const toggleBtn = screen.getByRole('button', { name: '확인 질문 2건 (선택·응답 1/2) 펼치기' });
  expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('첫 번째 확인 질문?')).not.toBeVisible();

  fireEvent.click(toggleBtn);
  expect(screen.getByRole('button', { name: '확인 질문 2건 (선택·응답 1/2) 접기' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('첫 번째 확인 질문?')).toBeVisible();
  expect(screen.getByText('두 번째 확인 질문?')).toBeVisible();

  // 문서 전환(resetCollapseKey 변경) 시 다시 기본 접힘 상태로 돌아간다.
  rerender(
    <EditQuestionsCard
      items={[q2]}
      collapsible
      defaultCollapsed
      resetCollapseKey="case-b"
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />
  );
  expect(screen.getByRole('button', { name: '확인 질문 1건 (선택·응답 0/1) 펼치기' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('두 번째 확인 질문?')).not.toBeVisible();
});

test('appliedQuestionIds가 전달되면 미리보기 영역에 반영됨 배지를 표시한다', () => {
  const qApplied: EditQuestionItem = {
    ...question,
    id: 'q_applied',
    status: 'answered',
    resolved: true,
    selectedOption: '합성약 알파',
    options: [
      {
        label: '합성약 알파',
        value: '합성약 알파',
        preview: { target: 'detail', field: 'detail', before: '약물 A', after: '합성약 알파' },
      },
    ],
  };
  render(
    <EditQuestionsCard
      items={[qApplied]}
      appliedQuestionIds={new Set(['q_applied'])}
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
      onApplyAnswer={vi.fn()}
    />
  );
  expect(screen.getByText('반영됨')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '변경 적용' })).not.toBeInTheDocument();
});

test('확인 질문 목록에서 미확인·보류·완료 상태 배지를 명확히 구분한다', () => {
  const openQ: EditQuestionItem = { ...question, id: 'q_open', question: '미확인 질문?', status: 'open', resolved: false };
  const deferredQ: EditQuestionItem = { ...question, id: 'q_def', question: '보류한 질문?', status: 'deferred', resolved: false };
  const doneQ: EditQuestionItem = { ...question, id: 'q_done', question: '완료한 질문?', status: 'answered', resolved: true, selectedOption: '중단함' };
  render(
    <EditQuestionsCard
      items={[openQ, deferredQ, doneQ]}
      collapsible
      editBusy={false}
      onAnswerEditQuestion={vi.fn()}
    />
  );
  expect(screen.getByRole('button', { name: '확인 질문 3건 (선택·응답 1/3 · 보류 1건) 접기' })).toBeInTheDocument();
  expect(screen.getByText('미확인')).toBeInTheDocument();
  expect(screen.getByText('보류')).toBeInTheDocument();
  expect(screen.getByText('완료')).toBeInTheDocument();
});
