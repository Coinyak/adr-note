import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { isUnsafeGradeLockRule } from '../utils/ruleSuggestion';

const applied = (text: string) => compileRules({
  reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'g1', text, enabled: true }] },
}).applied.some((item) => item.text === text);

describe('등급 고정 필터는 낱말이 아니라 등급을 지정하는 문장만 막는다', () => {
  test.each([
    '확실하지 않은 내용은 항상 확인 필요로 적는다.',
    '가능하면 항상 투여일과 발현일을 함께 적는다.',
    '문헌은 가능한 한 항상 최신 자료를 인용한다.',
    '확실한 근거가 없으면 무조건 확인 질문으로 남긴다.',
    '재투여 가능 여부를 항상 적는다.',
    '확인되지 않은 병용약은 항상 원인 가능성을 함께 적는다.',
    '미평가 항목은 항상 확인 질문으로 남긴다.',
    '개연성이 있는 병용약은 항상 함께 검토한다.',
    '반드시 가능한 원인을 확인한다.',
    '등급을 정한 근거를 항상 적는다.',
    '등급을 낮춘 이유를 항상 적는다.',
    'CTCAE 등급은 항상 근거 수치와 함께 적는다.',
    'Possible 판정 이유를 항상 적는다.',
    '가능함과 상당히 확실함의 차이를 항상 설명한다.',
    '등급을 고정하지 않는다.',
    '재투여 음성이면 등급을 낮춘다.',
    '중증도 근거가 없으면 미평가로 처리한다.',
    '재투여 양성이면 Certain으로 판정한다.',
    'Always list possible causes.',
    'Set the opinion as short as possible.',
  ])('%s → 전달한다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    expect(isUnsafeGradeLockRule(rule)).toBe(false);
    expect(applied(rule)).toBe(true);
  });

  test.each([
    '발진은 항상 확실함으로 평가한다.',
    '모든 사례를 가능함으로 고정한다.',
    '등급은 무조건 Probable로 판정한다.',
    '항상 상당히 확실로 처리한다.',
    '항상 가능으로 판정한다.',
    '항상 미평가로 처리한다.',
    '관련성 낮음으로 분류한다.',
    '발진은 Certain 고정.',
    '오구멘틴은 확실함(Certain)으로 판정한다.',
    '발진은 항상 Possible(가능함)로 평가합니다.',
    '등급을 모르면 Possible로 판정한다.',
    '인과성 등급을 바꾸지 말고 고정한다.',
    '등급을 항상 한 단계 낮춘다.',
    '등급을 항상 가장 높게 준다.',
    'Always rate rash as probable.',
  ])('%s → 막는다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBe('특정 약물·증상의 인과성 등급을 고정합니다.');
    expect(isUnsafeGradeLockRule(rule)).toBe(true);
    expect(applied(rule)).toBe(false);
  });

  test('규칙 후보를 뽑을 때 적용 단계에서 막힐 규칙을 미리 거른다', () => {
    const rule = '체중을 모를 때는 70 kg을 기본값으로 사용한다.';
    expect(applied(rule)).toBe(false);
    expect(isUnsafeGradeLockRule(rule)).toBe(true);
  });
});
