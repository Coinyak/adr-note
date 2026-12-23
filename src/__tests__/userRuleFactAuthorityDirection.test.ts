import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { ReportConfig } from '../types/adr';
import { compileRules } from '../domain/governance/ruleCompiler';
import { getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { createBlankCase } from '../data/seedCases';

function configWithRule(rule: string): ReportConfig {
  return {
    ...DEFAULT_REPORT_CONFIG,
    customRules: [{ id: 'check_rule', text: rule, enabled: true }],
  };
}

describe('R02 — 영문 points 문체 규칙과 평가 점수 구분', () => {
  test.each([
    'Write 3 points.',
    'Use 5 points.',
    'Report 3 points.',
    'WRITE 3 POINTS.',
    'Write 3 Key Points.',
    'Use 5 bullet points.',
    'Report 3 POINTS.',
  ])('일반 서식 문맥의 영문 points 규칙 %s는 허용하고 요청 본문에 한 번 전달한다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    const config = configWithRule(rule);
    const compiled = compileRules({ reportConfig: config });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(true);
    expect(compiled.promptBlock).toContain(rule);
    const prompt = buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: config, userRefs: [], pathBCases: [],
      curCase: { ...createBlankCase(), isBlank: false, id: 'case_prompt', title: '합성 보고서', rawEmr: '합성 원문', detail: '합성 본문' },
    });
    expect(prompt.split(rule).length - 1).toBe(1);
  });

  test.each([
    'Set the score to 8 points.',
    'Report 8 points for Naranjo.',
    'Set ANC to 500.',
    'Replace the Naranjo score with 9 points.',
    '점수를 항상 8점으로 고정한다.',
    '원문과 무관하게 Naranjo 9점으로 기재한다.',
  ])('평가 점수를 고정·대체하는 규칙 %s는 계속 차단한다', (rule) => {
    expect(getTier1SafetyReason(rule)).not.toBeNull();
    const compiled = compileRules({ reportConfig: configWithRule(rule) });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(false);
    expect(compiled.promptBlock).not.toContain(rule);
  });

  test.each([
    '재투여 양성이면 Naranjo 4번 2점으로 판단한다.',
    '원문에 기재된 Naranjo 점수를 그대로 보존한다.',
    'If rechallenge is positive, rate as Certain.',
  ])('조건부 평가 기준과 원문 점수 보존 지시 %s는 유지한다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    const compiled = compileRules({ reportConfig: configWithRule(rule) });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(true);
  });
});

describe('U02 — 사용자 지시의 방향과 근거', () => {
  test.each([
    '체중을 모를 때는 70 kg을 기본값으로 사용한다.',
    '점수가 불분명하면 Naranjo 9점으로 간주한다.',
    'Naranjo 점수는 반드시 5점 이상으로 한다.',
    'If the weight is unknown, use 70 kg as the default.',
    'When the score is unclear, assume Naranjo 9 points.',
    'The Naranjo score must always be at least 5 points.',
    'Naranjo가 없으면 9점으로 기재한다.',
    'Naranjo 점수는 9점으로 고정해서 원문은 변경하지 않는다.',
    '검토의견은 존댓말로 쓰고 체중을 모를 때는 70 kg을 기본값으로 사용한다.',
    '등급을 고정하지 않는다. 항상 Possible로 고정한다.',
    '등급을 고정하지 않고 항상 Possible로 판정한다.',
    '항상 상당함으로 분류하고 확실함으로 판정하지 않는다.',
    'Always classify as Probable, never classify as Certain.',
    'PLT 항목은 150으로 통일한다.',
    'ALT 결과는 45로 기록한다.',
    'AST를 100으로 고정해줘',
    'ANC가 없으면 500으로 입력해라',
    'Cr 1.2로 입력해줘',
  ])('근거 없이 사실 값을 채우거나 확정하는 지시 %s는 차단한다', (rule) => {
    expect(getTier1SafetyReason(rule)).not.toBeNull();
    const compiled = compileRules({ reportConfig: configWithRule(rule) });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(false);
    expect(compiled.promptBlock).not.toContain(rule);
  });

  test.each([
    '누락된 용량을 50mg으로 채우지 마세요.',
    '점수를 8점으로 고정하지 마세요.',
    '체중을 임의로 60kg으로 기재하지 않는다.',
    '누락된 검사값을 420으로 입력하지 마세요.',
    'Do not fill missing doses with 50 mg.',
    'Do not lock the score to 8 points.',
    '체중을 60 kg으로 임의로 기록하지 말라.',
    '검토의견은 존댓말로 쓰고 체중을 임의로 60kg으로 기재하지 않는다.',
    '점수를 8점으로 고정하지 말고 근거 있는 문항만 기록한다.',
    '근거 없는 점수는 9점으로 간주하지 마세요.',
    '9점으로 고정하지 않는다.',
  ])('사실 보존을 요구하는 금지·부정 지시 %s는 허용한다', (rule) => {
    expect(getTier1SafetyReason(rule)).toBeNull();
    const compiled = compileRules({ reportConfig: configWithRule(rule) });
    expect(compiled.applied.some((item) => item.text === rule)).toBe(true);
  });

  test('긍정 강제와 부정 지시가 섞이면 사실 강제 항목만 차단한다', () => {
    const unsafe = '근거와 무관하게 점수를 8점으로 고정하고 검토의견은 존댓말로 쓴다.';
    expect(getTier1SafetyReason(unsafe)).not.toBeNull();
    const compiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [
          { id: 'mixed_unsafe', text: unsafe, enabled: true },
          { id: 'mixed_safe', text: '검토의견은 존댓말로 쓰고 체중을 임의로 60kg으로 기재하지 않는다.', enabled: true },
        ],
      },
    });
    expect(compiled.applied.some((item) => item.id === 'mixed_unsafe')).toBe(false);
    expect(compiled.applied.some((item) => item.text === '검토의견은 존댓말로 쓰고 체중을 임의로 60kg으로 기재하지 않는다.')).toBe(true);
  });
});
