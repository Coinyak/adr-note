import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { EditQuestionItem } from '../types/adr';
import { isDirectEntryOption } from '../utils/clarificationOptions';
import {
  normalizeClarificationQuestions,
  setClarificationAnswer,
} from '../workspace/clarification';
import { appliedClarificationQuestionIds } from '../workspace/applySummary';

const directEntryQuestion = (over: Partial<EditQuestionItem> = {}): EditQuestionItem => ({
  id: '',
  question: '의심약을 중단했나요?',
  options: [
    { label: '직접 입력', value: '직접 입력' },
    { label: '중단함', value: '중단함' },
  ],
  status: 'answered',
  selectedOption: '직접 입력',
  resolved: true,
  ...over,
});

describe('확인 질문 직접 입력 필터', () => {
  test('직접 입력 선택지는 UI 동작으로만 남기고 저장 답변에서는 제거한다', () => {
    expect(isDirectEntryOption({ label: '직접 입력', value: '직접 입력' })).toBe(true);
    expect(isDirectEntryOption({ label: '기타 (직접 입력)', value: '기타 (직접 입력)' })).toBe(true);
    expect(isDirectEntryOption({ label: '직접 입력해 주세요', value: '직접 입력해 주세요' })).toBe(true);
    expect(isDirectEntryOption({ label: '중단함', value: '중단함' })).toBe(false);

    const [normalized] = normalizeClarificationQuestions([directEntryQuestion()]);
    expect(normalized.options.map((option) => option.value)).toEqual(['중단함']);
    expect(normalized.status).toBe('open');
    expect(normalized.selectedOption).toBeUndefined();
  });

  test('직접 입력 선택지 유무만 다른 attribution 질문은 하나로 합친다', () => {
    const base: EditQuestionItem = {
      id: '',
      question: '어느 약물이 의심약인가요?',
      slot: 'attribution',
      targetAdr: '발진',
      options: [
        { label: '합성약 A', value: '합성약 A' },
        { label: '합성약 B', value: '합성약 B' },
      ],
      status: 'open',
    };
    const withDirect: EditQuestionItem = {
      ...base,
      options: [...base.options, { label: '직접 입력', value: '직접 입력' }],
    };
    const merged = normalizeClarificationQuestions([withDirect, base]);
    expect(merged).toHaveLength(1);
    expect(merged[0].options.map((option) => option.value)).toEqual(['합성약 A', '합성약 B']);
    expect(merged[0].id).toBe(normalizeClarificationQuestions([base])[0].id);
  });

  test('직접 입력 문자열을 답변으로 저장해 적용 배지가 오염되지 않는다', () => {
    const [normalized] = normalizeClarificationQuestions([
      directEntryQuestion({ status: 'open', selectedOption: undefined, resolved: false }),
    ]);
    const [answered] = setClarificationAnswer(
      [normalized],
      normalized.id,
      '직접 입력',
    );
    expect(answered.status).not.toBe('answered');
    const c = {
      ...createBlankCase(),
      editQuestionItems: [normalized],
    };
    expect(appliedClarificationQuestionIds(c).size).toBe(0);
  });
});
