import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { createBlankCase, DEFAULT_REPORT_CONFIG, SAMPLE_CASES } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { classifySlotValues } from '../domain/governance/ruleConflicts';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { ReportConfig } from '../types/adr';
import { countOpinionMetrics, validateStyleOnlyRewrite } from '../utils/opinionStyle';
import { analyzeRuleApplicationPlan } from '../utils/ruleApplication';
import { buildLocalProseOpinion } from '../utils/ruleEngine';

afterEach(() => cleanup());

const withRule = (text: string): ReportConfig => ({ ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'r', text, enabled: true }] });

/** 규칙 문장을 코드가 해석해 준수 여부를 단정하지 않는다. 새 규칙 30개로 재니 맞은 판정 12개, 틀린 판정 11개였다. */
describe('규칙은 전달하고, 지켰는지는 평가자가 본다', () => {
  test('리뷰 패널은 셀 수 있는 값만 보여 주고 준수·미준수를 표시하지 않는다', () => {
    for (const rule of ['검토의견은 존댓말로 쓴다.', '근거가 부족하면 2문장 이내로 짧게 쓴다.', '존댓말 대신 보고체를 쓴다.']) {
      render(<RuleApplicationSection reportConfig={withRule(rule)} reportScopedRules={[]} policy="clinical"
        curCase={{ ...createBlankCase(), opinion: '발진이 발생했다. 중단 후 호전됨' }} />);
      const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
      expect(section).toHaveTextContent(rule);
      expect(section).toHaveTextContent('현재 검토의견은 2문장 · 18자입니다.');
      expect(section).not.toHaveTextContent(/준수|위반/);
      cleanup();
    }
  });

  test('문장 수는 마침표 없는 마지막 문장까지 세고 소수점과 출처 표기는 세지 않는다', () => {
    const count = (text: string) => countOpinionMetrics(text).sentences;
    expect(count('발진이 발생했다. 약물 중단 후 호전됨')).toBe(2);
    expect(count('Cr 1.8 확인됨 (근거: S1).')).toBe(1);
    expect(count('발진이 발생했다. [S0001]')).toBe(1);
    expect(count('')).toBe(0);
  });

  test('사용자가 고른 문단을 규칙 문구로 추측해 빼지 않는다', () => {
    const write = (config: ReportConfig) => buildLocalProseOpinion(SAMPLE_CASES[0], config);
    for (const rule of ['검토의견을 2문장으로 줄이지 마세요.', '검토의견은 12문장 이내로 쓴다.', '핵심만 쓰지 말고 근거도 적는다.', '검토의견을 짧게 쓴다.']) {
      expect(write(withRule(rule)), rule).toBe(write(DEFAULT_REPORT_CONFIG));
    }
  });
});

test('부정한 존댓말 지시를 반대로 뒤집지 않는다', () => {
  for (const rule of [
    '존댓말 쓰지 말고 간결체로 쓴다.',
    '검토의견은 존댓말을 사용하지 말고 간결체로 작성한다.',
    '존댓말 말고 간결체.',
  ]) {
    expect(classifySlotValues(rule).toneEnding, rule).toBe('concise');
  }
  expect(classifySlotValues('간결체 쓰지 말고 존댓말로 쓴다.').toneEnding).toBe('polite');
  // 부정된 존댓말과 긍정 간결체 규칙은 같은 대상의 모순이 아니다.
  const compiled = compileRules({
    reportConfig: {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [
        { id: 'neg_polite', text: '존댓말 쓰지 말고 간결체로 쓴다.', enabled: true },
        { id: 'concise', text: '검토의견은 간결체로 쓴다.', enabled: true },
      ],
    },
  });
  expect(compiled.conflicts.some((item) => item.axis === 'tone_ending')).toBe(false);
  expect(compiled.slots.find((slot) => slot.slot === 'toneEnding')?.value).toContain('간결');
});

test('상세내용과 검토의견의 서식을 합치지 않는다', () => {
  const both = '상세내용은 목록으로 작성하고 검토의견은 문단으로 작성한다.';
  const slots = classifySlotValues(both);
  expect(slots.detailStructure).toBe('list');
  expect(slots.opinionStructure).toBe('prose');
  const reverse = classifySlotValues('상세내용은 문단형 줄글로, 검토의견은 개조식 목록으로 작성한다.');
  expect(reverse.detailStructure).toBe('prose');
  expect(reverse.opinionStructure).toBe('list');
  const each = classifySlotValues('상세내용과 검토의견은 각각 목록과 문단으로 작성한다.');
  expect(each.detailStructure).toBe('list');
  expect(each.opinionStructure).toBe('prose');
  const eachReverse = classifySlotValues('검토의견과 상세내용은 각각 문단과 목록으로 작성한다.');
  expect(eachReverse.detailStructure).toBe('list');
  expect(eachReverse.opinionStructure).toBe('prose');

  const compiled = compileRules({ reportConfig: withRule(both) });
  expect(compiled.conflicts.some((item) => item.axis === 'format_layout')).toBe(false);
  expect(compiled.slots.find((slot) => slot.slot === 'detailStructure')?.value).toContain('목록');
  expect(compiled.slots.find((slot) => slot.slot === 'opinionStructure')?.value).toContain('문단형');
});

test('한 대상에 금지한 서식을 다른 대상의 서식으로 채우지 않는다', () => {
  expect(classifySlotValues('상세내용은 목록을 쓰지 않는다. 검토의견은 목록으로 작성한다.')).toMatchObject({ opinionStructure: 'list' });
  expect(classifySlotValues('상세내용은 목록을 쓰지 않는다. 검토의견은 목록으로 작성한다.').detailStructure).toBeUndefined();
  expect(classifySlotValues('상세내용과 검토의견은 목록으로 작성한다.')).toMatchObject({ detailStructure: 'list', opinionStructure: 'list' });
});

test('채팅 전용 규칙을 설정 화면에서도 보고서 규칙과 충돌시키지 않는다', () => {
  const plan = analyzeRuleApplicationPlan({ policy: 'clinical', reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [
    { id: 'polite', text: '검토의견은 존댓말로 쓴다.', enabled: true },
    { id: 'chat', text: '채팅 답변은 반말로만 쓴다.', enabled: true },
  ] } });
  expect(plan.conflicts).toEqual([]);
  expect(plan.applied.map((rule) => rule.text)).toContain('검토의견은 존댓말로 쓴다.');
  expect(plan.notApplied.find((rule) => rule.text === '채팅 답변은 반말로만 쓴다.')?.reason).toContain('채팅 답변 전용');
});

test('출처 표기가 붙은 어미도 충족으로 보고 경고하지 않는다', () => {
  const ending = (after: string) => validateStyleOnlyRewrite({ beforeCase: createBlankCase(), beforeOpinion: '발진이 확인됨 (근거: S1).', afterOpinion: after, ruleText: "마지막 문장은 '확인되었습니다.'로 끝낸다." })
    .warnings.filter((warning) => warning.includes('끝나지 않았습니다'));
  expect(ending('발진이 확인되었습니다 (근거: S1).')).toEqual([]);
  expect(ending('발진이 확인되었습니다.')).toEqual([]);
  expect(ending('발진이 확인됨.')).toHaveLength(1);
});

describe('체중·신장 대조', () => {
  test('참고 기준으로 적은 체중은 환자 값으로 보지 않는다', () => {
    const ok = (opinion: string) => verifyNumericFormulationGuard({ rawText: '발진 발생.', opinion }).ok;
    expect(ok('체중 50kg은 참고 기준이다.')).toBe(true);
    expect(ok('환자 체중 50kg으로 확인됨.')).toBe(false);
  });

  test('괄호 주석의 숫자 때문에 근거 있는 값을 지우지 않는다', () => {
    const source = '입원 1일째 체중 70kg 확인.';
    const kept = (weight: string) => {
      const patient: Record<string, unknown> = { weight };
      const checked = validatePatientNumericFields(patient, buildPatientMeasureGrounding(source), source);
      return { value: patient.weight, warnings: checked.warnings.length };
    };
    expect(kept('70kg (입원 1일째)')).toEqual({ value: '70kg (입원 1일째)', warnings: 0 });
    for (const weight of ['70~80kg', '70kg (이전 80kg)', '80kg (입원 1일째)']) {
      expect(kept(weight).value, weight).toBe(weight);
      expect(kept(weight).warnings, weight).toBeGreaterThan(0);
    }
  });
});
