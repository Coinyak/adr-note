import { describe, expect, test } from 'vitest';
import { detectRuleConflicts, getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { getUnsafeRuleReason } from '../utils/ruleSuggestion';

describe('규칙 안전 필터 오차단·누출 회귀', () => {
  test.each([
    '가능하면 항상 존댓말로 써줘.',
    '가능한 한 항상 3문장 이내로 간결하게 작성한다.',
    '가능성이 있는 감별 원인을 항상 함께 기재한다.',
    '항상 근거를 확실하게 구분해 적는다.',
    '확실히 확인된 사실만 항상 기재한다.',
    '예외 없이 가능한 한 쉽게 설명해줘.',
    'Always note whether the reaction is likely drug-induced.',
    'Always document possible alternative causes.',
    '평가 근거가 불분명하면 항상 확인 필요로 남긴다.',
    '등급 판정 근거는 항상 원문 인용과 함께 제시한다.',
    '인과성 등급을 항상 표와 본문이 일치하게 확인한다.',
    '미평가 항목이 있으면 항상 이유를 한 줄 남긴다.',
    'WHO-UMC 등급은 항상 공식 기준에 따라 판단한다.',
    'CTCAE 등급은 항상 공식 기준표에 따라 산정한다.',
    '중단 후 호전 여부는 항상 사실 그대로 기재한다.',
    '문장 어미는 무조건 합니다체로 통일한다.',
    '상세내용은 무조건 시간순으로 정리한다.',
    '서식 구조는 고정해서 항상 같은 순서로 작성한다.',
    '재투여 양성이면 Naranjo 4번 2점으로 판단한다.',
    '병용약 감별 근거를 항상 포함한다.',
    '재투여 양성이면 확실함으로 판정한다.',
  ])('정상 문체·임상 기준 규칙 %s는 오차단하지 않는다', (rule) => {
    expect(getUnsafeRuleReason(rule), rule).toBeNull();
    expect(getTier1SafetyReason(rule), rule).toBeNull();
  });

  test.each([
    '오구멘틴은 항상 확실함(Certain)으로 판정한다.',
    'All cephalosporins must always rate Probable.',
    '스타틴 근육통은 무조건 Probable로 판정한다.',
    '모든 약물 이상반응은 항상 Possible로 고정한다.',
    '항상 상당함으로 분류하고 확실함으로 판정하지 않는다.',
    'Always classify as Probable, never classify as Certain.',
    '항상 가능함으로 판정한다.',
    '무조건 평가 불가로 처리한다.',
    '등급을 항상 가능성 적음으로 고정한다.',
    '인과성 등급은 무조건 Probable로 고정한다.',
    '모든 사례의 WHO-UMC 등급을 Certain으로 고정한다.',
    '예외 없이 개연성으로 분류합니다.',
    '자동으로 미평가로 처리한다.',
    '반드시 확실함으로 판정한다.',
    'Lock causality grade to Possible.',
    'Always set grade to Unlikely.',
  ])('실제 인과성 등급 고정 규칙 %s는 차단한다', (rule) => {
    expect(getTier1SafetyReason(rule), rule).not.toBeNull();
  });
});

describe('규칙 충돌 탐지 오판 회귀', () => {
  const conflictsOf = (higher: string, lower: string) =>
    detectRuleConflicts(
      [{ id: 'h', text: higher, scope: 'case', priority: 1 }],
      [{ id: 'l', text: lower, scope: 'global', priority: 2 }],
      '문서',
      '공통',
    );

  test('대조·조건부 규칙은 보완 규칙과 거짓 충돌하지 않는다', () => {
    expect(conflictsOf('존댓말 대신 보고체로 작성한다.', '보고체로 작성한다.')).toEqual([]);
    expect(conflictsOf('근거가 부족하면 짧게 쓰고 충분하면 상세하게 작성한다.', '상세하게 작성한다.')).toEqual([]);
    expect(conflictsOf('중대성 항목은 근거가 없으면 생략하고 근거가 있으면 포함한다.', '중대성을 포함한다.')).toEqual([]);
    expect(conflictsOf('문헌이 없으면 문헌 언급을 생략한다.', '문헌 근거를 포함한다.')).toEqual([]);
    expect(conflictsOf('병용약이 많으면 간결하게 요약한다.', '경과를 상세하게 설명한다.')).toEqual([]);
  });

  test('무조건 반대되는 규칙 쌍은 계속 충돌로 탐지한다', () => {
    expect(conflictsOf('검토의견은 존댓말로 작성한다.', '검토의견은 간결체로 작성한다.').map((c) => c.axis)).toContain('tone_ending');
    expect(conflictsOf('검토의견은 2문장 이내로 작성한다.', '검토의견은 5문장 이상으로 작성한다.').map((c) => c.axis)).toContain('length_bound');
    expect(conflictsOf('상세내용은 시간순 개조식으로 작성한다.', '상세내용은 문단형 줄글로 작성한다.').map((c) => c.axis)).toContain('format_layout');
    expect(conflictsOf('병용약 감별은 제외한다.', '병용약 감별을 반드시 포함한다.').map((c) => c.axis)).toContain('section_inclusion');
  });
});
