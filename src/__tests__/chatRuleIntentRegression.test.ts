import { describe, expect, test } from 'vitest';
import { parseChatRuleCommand } from '../domain/chatActions';

describe('채팅 규칙 명령 — 보고서 항목 이름을 질문으로 오인하지 않는다', () => {
  test.each([
    '앞으로 모든 보고서의 검토의견은 존댓말로 작성해.',
    '앞으로 모든 보고서의 검토의견은 존댓말로 작성한다.',
    '앞으로 모든 보고서의 검토의견은 존댓말로 써.',
    '앞으로 모든 보고서의 검토의견은 존댓말로 작성해줘.',
    '앞으로 모든 보고서의 검토의견은 3문장 이내로 작성할 것.',
    '앞으로 모든 보고서의 종합 의견은 간결하게.',
    '앞으로 모든 보고서에서 약물 효과는 간결하게 작성.',
    '앞으로 모든 보고서에서 병용약 비교는 문단형으로 작성해.',
    '공통 규칙으로 추가: 검토의견은 간결하게 작성.',
  ])('공통 규칙 명령으로 인식한다: %s', (text) => {
    expect(parseChatRuleCommand(text)?.scope).toBe('global');
  });

  test.each([
    '이번 보고서만 검토의견을 짧게 작성해.',
    '이번 보고서만 검토의견을 짧게.',
  ])('이번 보고서 한정 규칙으로 인식한다: %s', (text) => {
    expect(parseChatRuleCommand(text)?.scope).toBe('report');
  });

  test.each([
    '앞으로 모든 보고서의 검토의견은 존댓말로 쓰는 게 좋을까?',
    '앞으로 모든 보고서의 검토의견은 존댓말로 쓰는 규칙은 저장하지 마.',
  ])('물음표로 물은 말과 저장 거부는 규칙 명령이 아니다: %s', (text) => {
    expect(parseChatRuleCommand(text)).toBeNull();
  });
});
