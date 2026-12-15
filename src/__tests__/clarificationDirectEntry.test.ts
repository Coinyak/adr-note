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

  test('targetAdr 없는 다른 이상반응 attribution 질문은 별도 ID를 유지하고 삭제/미반영 변경을 구분한다', () => {
    const q1: EditQuestionItem = {
      id: '',
      question: '발진의 의심약은?',
      slot: 'attribution',
      options: [{ label: 'A', value: 'A' }, { label: 'B', value: 'B' }],
      status: 'open',
    };
    const q2: EditQuestionItem = { ...q1, question: '구역의 의심약은?' };
    expect(normalizeClarificationQuestions([q1, q2])).toHaveLength(2);

    const deletePreviewQ: EditQuestionItem = {
      id: 'q_del',
      question: '비고 삭제?',
      status: 'answered',
      resolved: true,
      selectedOption: '삭제',
      options: [{
        label: '삭제',
        value: '삭제',
        preview: { target: 'concom', field: 'note', rowKey: '비타민C', before: '임시 메모', after: '' },
      }],
    };
    const refusedRenameQ: EditQuestionItem = {
      id: 'q_refused',
      question: '약물명 변경?',
      status: 'answered',
      resolved: true,
      selectedOption: '약물 B',
      options: [{
        label: '약물 B',
        value: '약물 B',
        preview: { target: 'detail', field: 'detail', before: '약물 A', after: '약물 B' },
      }],
    };
    const c = {
      ...createBlankCase(),
      detail: '약물 A 투여 후 약물 A 중단; 약물 B 병용',
      concomRows: [{ drug: '비타민C', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', note: '', action: '' }],
      editQuestionItems: [deletePreviewQ, refusedRenameQ],
    };
    const applied = appliedClarificationQuestionIds(c);
    const delId = normalizeClarificationQuestions([deletePreviewQ])[0].id;
    const refusedId = normalizeClarificationQuestions([refusedRenameQ])[0].id;
    expect(applied.has(delId)).toBe(true);
    expect(applied.has(refusedId)).toBe(false);
  });
});
