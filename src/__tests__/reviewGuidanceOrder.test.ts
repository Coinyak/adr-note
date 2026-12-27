import { describe, expect, test } from 'vitest';
import { DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES } from '../constants/drugTableRules';
import { KAERS_VALUE_RULE, SUSPECT_ACTION_MEANING } from '../constants/kaers';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { WHO_UMC_CRITERIA_RULE } from '../domain/causalityScoring';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt, buildStepCPrompt } from '../utils/promptStages';

describe('AI에게 쓰기 전에 알려 주는 내용', () => {
  test('긴 기록에서는 점검 문항, 등급, 검토의견 순서로 답하게 한다', () => {
    for (const detailDistill of [false, true]) {
      const prompt = buildStepCPrompt({ rows: {}, officialContext: '', reportConfig: DEFAULT_REPORT_CONFIG, detailDistill });
      const format = prompt.slice(prompt.indexOf('반환 형식'));
      const order = ['"korItems"', '"naranjoItems"', '"who":"아래', '"who":"Certain', ...(detailDistill ? ['"detail"'] : []), '"opinion"'].map((key) => format.indexOf(key));
      expect(order.every((at) => at > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      const example = format.slice(format.indexOf('{'), format.lastIndexOf('}') + 1);
      expect(() => JSON.parse(example)).not.toThrow();
    }
  });

  test('중단 뒤 반응을 볼 수 없으면 Probable이 아니라고 알려 준다', () => {
    const probable = WHO_UMC_CRITERIA_RULE.split('\n').find((line) => line.includes('Probable (상당히 확실함)'));
    expect(probable).toContain('의심약을 같은 용량으로 계속 썼거나, 중단·감량 기록이 없거나, 중단·감량 뒤의 경과를 모르면');
  });

  test('이름은 기록의 표기를 쓰고, 계속 쓴 약의 조치는 용량변경없음이라고 알려 준다', () => {
    for (const rules of [DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES]) expect(rules).toContain('기록에 적힌 표기와 언어를 그대로');
    expect(KAERS_VALUE_RULE).toContain('같은 용량으로 계속 썼으면 용량변경없음');
  });

  test('분명한 오타와 본문의 정확한 품목명은 바른 이름으로 쓰게 한다', () => {
    for (const rules of [DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES]) expect(rules).toContain('분명한 오타이거나 본문 처방에 정확한 품목명이 있으면 바른 이름을 쓴다');
  });

  test('계속 쓰거나 용량만 바꾼 약의 종료일은 비우라고 알려 준다', () => {
    for (const rules of [DRUG_TABLE_RULES, REVIEW_DRUG_TABLE_RULES]) {
      expect(rules).toContain('계속 쓰거나 용량만 바꾼 약은 끝난 것이 아니므로 비워 두고');
      expect(rules).not.toContain('endDate는 실제로 마지막에 쓴 날이다');
    }
  });

  test('짧은 기록과 긴 기록의 리뷰가 조치 칸의 뜻을 똑같이 받는다', () => {
    const shortReview = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase(),
    });
    for (const prompt of [shortReview, buildStepAPrompt({ spans: [] })]) expect(prompt.split(SUSPECT_ACTION_MEANING)).toHaveLength(2);
  });
});
