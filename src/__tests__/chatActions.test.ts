import { describe, expect, test } from 'vitest';
import { SAMPLE_CASES } from '../data/seedCases';
import type { CustomRule } from '../types/adr';
import { parseProposalFollowup, resolveLocalChatAction } from '../utils/chatActions';

const rules: CustomRule[] = [
  { id: 'active-1', text: '검토의견은 존댓말로 쓴다.', enabled: true },
  { id: 'active-2', text: '중복 설명은 생략한다.', enabled: true },
  { id: 'disabled', text: '영문 약어를 먼저 쓴다.', enabled: false },
];

describe('local chat actions', () => {
  test('lists active rules without treating a question as a change request', () => {
    const action = resolveLocalChatAction('현재 작성 규칙이 뭐야?', rules, SAMPLE_CASES[0]);
    expect(action?.meta).toBe('작성 규칙');
    expect(action?.reply).toContain('현재 활성 작성 규칙은 2건이에요.');
    expect(action?.reply).toContain('검토의견은 존댓말로 쓴다.');
    expect(action?.reply).toContain('비활성 규칙 1건은 제외했어요.');
    expect(action?.reply).not.toContain('영문 약어를 먼저 쓴다.');
  });

  test('lists blanks from the current tables, including placeholder dates', () => {
    const sample = SAMPLE_CASES[2];
    const current = {
      ...sample,
      adrRows: [{ ...sample.adrRows[0], startDate: 'YYYY-MM-DD' }],
      suspectRows: [{ ...sample.suspectRows[0], endDate: '' }],
      concomRows: [],
    };
    const action = resolveLocalChatAction('이 보고서에서 빈칸만 알려줘.', [], current);
    expect(action?.meta).toBe('빈칸 확인');
    expect(action?.reply).toContain('이상반응 1 (어지럼): 발현일');
    expect(action?.reply).toContain('의심약 1 (명문염산페치딘주사 25mg (Pethidine · IV)): 투여 종료일');
    expect(action?.reply).toContain('종료일은 치료 중이라 비어 있을 수 있어요.');
  });

  test('does not intercept requests that ask the app to fill or change something', () => {
    expect(resolveLocalChatAction('빈칸을 채워줘.', [], SAMPLE_CASES[2])).toBeNull();
    expect(resolveLocalChatAction('현재 작성 규칙 확인해줘.', rules, SAMPLE_CASES[0])?.meta).toBe('작성 규칙');
    expect(resolveLocalChatAction('이번 문서만 존댓말로 써줘.', rules, SAMPLE_CASES[0])).toBeNull();
    expect(resolveLocalChatAction('WHO-UMC 규칙이 뭐야?', rules, SAMPLE_CASES[0])).toBeNull();
  });

  test('recognizes ordinal apply and last-action undo without intercepting rewrites', () => {
    expect(parseProposalFollowup('두 번째 것만 적용해줘.')).toEqual({ kind: 'apply', index: 1 });
    expect(parseProposalFollowup('2번째 제안 적용')).toEqual({ kind: 'apply', index: 1 });
    expect(parseProposalFollowup('아까 건 다시 되돌려.')).toEqual({ kind: 'undo' });
    expect(parseProposalFollowup('두 번째 문장을 고쳐줘.')).toBeNull();
    expect(parseProposalFollowup('모두 적용해줘.')).toBeNull();
  });
});
