import { fireEvent, render, screen, within } from '@testing-library/react';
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

test('collapse and expand preserves the direct input draft', () => {
  render(<EditQuestionsCard items={[question]} collapsible editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  fireEvent.change(screen.getByRole('textbox', { name: '합성 질문? 직접 입력' }), { target: { value: '아직 저장하지 않은 답변' } });
  fireEvent.click(screen.getByRole('button', { name: '질문 접기' }));
  expect(screen.getByRole('button', { name: '질문 펼치기' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '질문 펼치기' }));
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
