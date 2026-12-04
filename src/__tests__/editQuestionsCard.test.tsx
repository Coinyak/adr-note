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

test('direct input focuses and saves on Enter with optional evidence', () => {
  const answer = vi.fn();
  render(<EditQuestionsCard items={[question]} editBusy={false} onAnswerEditQuestion={answer} />);
  expect(screen.queryByRole('textbox', { name: '합성 질문? 직접 입력' })).not.toBeInTheDocument();
  const evidence = screen.getByText('근거').closest('details')!;
  fireEvent.click(within(evidence).getByText('근거'));
  fireEvent.change(within(evidence).getByLabelText('합성 질문? 답변 출처'), { target: { value: 'chart' } });
  fireEvent.change(within(evidence).getByLabelText('합성 질문? 추가 근거'), { target: { value: '합성 근거' } });
  fireEvent.click(screen.getByRole('button', { name: '직접 입력' }));
  const input = screen.getByRole('textbox', { name: '합성 질문? 직접 입력' });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: '직접 답변' } });
  fireEvent.submit(input.closest('form')!);
  expect(answer).toHaveBeenCalledWith('q', '직접 답변', undefined, 'chart', '합성 근거');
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

test('evidence disclosure shows both distinct rationale fields without duplicates', () => {
  const item = { ...question, reason: '기록이 서로 다릅니다.', whyItMatters: '평가에 영향을 줍니다.' };
  const { rerender } = render(<EditQuestionsCard items={[item]} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  const evidence = screen.getByText('근거').closest('details')!;
  fireEvent.click(within(evidence).getByText('근거'));
  expect(within(evidence).getByText(item.reason)).toBeVisible();
  expect(within(evidence).getByText(item.whyItMatters)).toBeVisible();
  rerender(<EditQuestionsCard items={[{ ...item, whyItMatters: item.reason }]} editBusy={false} onAnswerEditQuestion={vi.fn()} />);
  expect(within(evidence).getAllByText(item.reason)).toHaveLength(1);
});
