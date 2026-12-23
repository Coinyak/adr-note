import { expect, test } from 'vitest';
import { parseChatRuleCommand } from '../domain/chatActions';
import { isExplicitRuleConfirmCancel, isRuleConfirmCancelCommand } from '../domain/chatRuleIntentGuards';

const scopeOf = (text: string) => parseChatRuleCommand(text)?.scope ?? null;

/** 규칙으로 다루는 조건은 범위(`모든 보고서`)나 저장 조작을 직접 적은 말뿐이다. 낱말 하나로 판단하지 않는다. */
test('지침·가이드·존댓말 같은 낱말이 든 평범한 작업 요청을 규칙으로 가로채지 않는다', () => {
  for (const text of [
    '식약처 가이드라인 기준으로 인과성 평가해줘',
    'WHO-UMC 지침을 참고해서 검토의견 써줘',
    'CTCAE 가이드 기준으로 중증도 확인해줘',
    '존댓말로 고쳐줘',
    '이 문장 스타일 좀 다듬어줘',
    '전체 문서를 존댓말로 고쳐줘',
    '치료 지침상 중단이 맞는지 봐줘',
    '이번 보고서만 식약처 가이드라인 기준으로 평가해줘',
    '왜 존댓말 규칙이 안 지켜졌는지 설명해줘',
    '공통 규칙은 최대 몇 개까지 넣을 수 있어',
    // 지침에 이미 실린 내용을 가리키는 말이지 규칙을 저장하라는 말이 아니다.
    '식약처 지침에 추가된 항목을 반영해서 평가해줘',
    '치료 지침에 등록된 이상반응인지 확인해줘',
    '지침에 저장되어 있는 용량 기준으로 봐줘',
  ]) expect(scopeOf(text), text).toBeNull();
});

test('모든 보고서를 가리킨 지시와 규칙 저장을 직접 요청한 말은 놓치지 않는다', () => {
  for (const text of [
    '앞으로 모든 보고서는 개조식으로 써줘',
    '모든 보고서에서 약물명은 성분명으로 표기해줘',
    '모든 보고서에 환자 이니셜은 빼줘',
    '모든 보고서는 문체를 보고체로 맞춰 두자',
    '앞으로 모든 보고서에 주의할 점 항목은 생략하도록',
    '모든 문서에서 존댓말은 이제 그만',
    '공통 규칙에 등록: 날짜는 연-월-일로 표기',
    '규칙 추가: 영문 약어는 처음 한 번 풀어 쓴다',
    '앞으로 존댓말로 써줘',
    // '등록번호'의 '등록'은 저장 거부가 아니다.
    '앞으로 모든 보고서에서 등록번호는 추가하지 마',
  ]) expect(scopeOf(text), text).toBe('global');
});

test('물음표로 묻거나 저장을 직접 거부한 말은 카드도 띄우지 않는다', () => {
  for (const text of [
    '앞으로 모든 보고서는 개조식으로 쓸까?',
    '이번 보고서만 존댓말로 쓰면 이상할까?',
    '앞으로 모든 보고서에 존댓말 규칙 추가할까요? 조언해 주세요',
    '공통 규칙으로는 저장하지 말아줘',
    '규칙 등록은 하지 마',
    '공통 규칙으로 추가하지 마',
    '공통 규칙에는 추가하지 마',
    '규칙으로는 반영하지 말아줘',
    // 규칙 절 자체가 질문이면 뒤에 작업 요청이 있어도 규칙이 아니다.
    '앞으로 모든 보고서는 존댓말로 쓸까? 하고 본문 정리해줘',
    '앞으로 모든 보고서에 이 규칙은 적용하지 마',
  ]) expect(scopeOf(text), text).toBeNull();
});

test('규칙과 질문이 함께 오면 규칙은 확인하고 질문은 남은 요청으로 넘긴다', () => {
  expect(parseChatRuleCommand('앞으로 모든 보고서는 존댓말로 쓰고 이 질문에 답변해줘: 발진 원인은?')).toEqual({
    scope: 'global', text: '앞으로 모든 보고서는 존댓말로', remainingRequest: '이 질문에 답변해줘: 발진 원인은?',
  });
});

test('저장 취소를 묻는 말은 취소하지 않고, 직접 취소한 말은 모두 취소한다', () => {
  for (const text of ['공통 규칙 저장을 취소하면 기존 규칙도 삭제되나요?', '앞으로 모든 보고서에서 글머리 번호는 적용하지 마']) {
    expect(isRuleConfirmCancelCommand(text), text).toBe(false);
    expect(isExplicitRuleConfirmCancel(text), text).toBe(false);
  }
  for (const text of ['방금 공통 규칙 저장을 취소해줘', '공통 규칙 취소해줘', '저장하지는 마', '규칙으로 반영하지 마', '공통 규칙에는 추가하지 마', '규칙 저장 취소해줄래?', '취소']) {
    expect(isRuleConfirmCancelCommand(text), text).toBe(true);
  }
});
