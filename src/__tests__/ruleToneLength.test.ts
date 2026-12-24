import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { lengthDirection } from '../domain/governance/ruleConflicts';
import type { ReportConfig } from '../types/adr';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { ruleTargetLabels } from '../utils/ruleApplication';

const withGlobal = (...newestFirst: string[]): ReportConfig => ({
  ...DEFAULT_REPORT_CONFIG,
  customRules: newestFirst.map((text, index) => ({ id: `g${index}`, text, enabled: true })),
});

const reviewPrompt = (reportConfig: ReportConfig) => buildReportSystemPrompt({
  history: '', scope: 'review', reportConfig, userRefs: [], pathBCases: [], reportRules: [],
  curCase: { ...createBlankCase(), detail: '합성약 A 투여 후 발진이 발생함.' },
});

const lengthLine = (prompt: string) => prompt.split('\n').find((line) => line.startsWith('- length [')) ?? '';

describe('문체를 가리키는 말은 분량으로 세지 않는다', () => {
  test.each([
    ['간결 보고체로 쓴다.', '자세히 쓴다.'],
    ['자세히 쓴다.', '간결 보고체로 쓴다.'],
    ['간결한 문체로 쓴다.', '10문장 이상 쓴다.'],
    ['정중한 문단형 줄글로 쓴다.', '자세히 쓴다.'],
  ])('%s + %s → 둘 다 리뷰 요청에 들어간다', (newer, older) => {
    const compiled = compileRules({ reportConfig: withGlobal(newer, older) });
    expect(compiled.conflicts).toEqual([]);
    expect(compiled.notApplied).toEqual([]);
    const prompt = reviewPrompt(withGlobal(newer, older));
    expect(prompt).toContain(`- [global] ${newer}`);
    expect(prompt).toContain(`- [global] ${older}`);
    expect(lengthLine(prompt)).toMatch(/^- length \[global · 사용자 지정\]: 하한/);
  });

  test('문체만 정한 규칙은 리뷰 요청의 분량 값과 화면의 대상을 바꾸지 않는다', () => {
    const rule = '간결 보고체로 쓴다.';
    const prompt = reviewPrompt(withGlobal(rule));
    expect(lengthLine(prompt)).toBe(lengthLine(reviewPrompt(DEFAULT_REPORT_CONFIG)));
    expect(lengthLine(prompt)).toContain('앱 폴백');
    expect(prompt).toContain('- toneEnding [global · 사용자 지정]: 간결 보고체로 작성한다.');
    expect(ruleTargetLabels(rule)).toEqual(['문체·어미']);
  });

  test('쓰기 설정에서 고른 분량 자세히는 추가 지시에 적은 간결 보고체 때문에 빠지지 않는다', () => {
    const compiled = compileRules({
      reportConfig: DEFAULT_REPORT_CONFIG,
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, length: 'detailed', instructions: '간결 보고체로 쓴다.' },
    });
    expect(compiled.applied.map((item) => item.text)).toEqual(expect.arrayContaining(['분량 자세히', '간결 보고체로 쓴다.']));
    expect(compiled.notApplied).toEqual([]);
  });

  test.each([
    '간결체로 쓴다.', '간결한 평서체로 통일한다.', '간결한 어미로 끝낸다.', '간결하고 명확한 문체로 쓴다.', '제외한 문단은 적지 않는다.',
  ])('%s → 분량 지시가 아니다', (rule) => expect(lengthDirection(rule)).toBeNull());
});

describe('실제 분량 지시는 계속 상한으로 읽는다', () => {
  test.each([
    '간결하게 요약한다.', '간결 요약으로 쓴다.', '간결한 요약으로 쓴다.', '간결한 검토의견을 쓴다.', '간결하고 정확하게 쓴다.', '간결하고 정확한 검토의견을 쓴다.',
    '짧게 쓴다.', '3문장 이내로 쓴다.', '한 문단으로 쓴다.', '간결체로 짧게 쓴다.', '간결 보고체로 간결하게 요약한다.',
  ])('%s', (rule) => {
    expect(lengthDirection(rule)).toBe('max');
    const compiled = compileRules({ reportConfig: withGlobal(rule, '자세히 쓴다.') });
    expect(compiled.conflicts.map((item) => item.axis)).toEqual(['length_bound']);
  });
});

describe('상위 규칙이 글 전체의 분량을 정했을 때만 하위 분량 규칙을 가린다', () => {
  const lower = '검토의견은 12문장 이내로 쓴다.';
  const compile = (upper: string) => compileRules({ reportConfig: withGlobal(lower), caseRules: [upper] });

  test.each(['정중한 문단형으로 간결하게 쓴다.', '제외한 문단은 간결하게 쓴다.', '정중하게 간결하게 쓴다.'])('%s → 하위 규칙이 남는다', (upper) => {
    const compiled = compile(upper);
    expect(compiled.notApplied).toEqual([]);
    expect(compiled.applied.map((item) => item.text)).toEqual(expect.arrayContaining([upper, lower]));
  });

  test('한 문단으로 간결하게 쓴다. → 하위 규칙을 가린다', () => {
    expect(compile('한 문단으로 간결하게 쓴다.').notApplied).toEqual([expect.objectContaining({ text: lower, category: 'shadowed' })]);
  });
});

test.each(['간결한 opinion을 쓴다.', '간결한 Opinion을 쓴다.', '간결한 detail을 쓴다.', '간결한 Detail을 쓴다.'])('%s → 영문 대상은 대소문자와 관계없이 분량 상한이다', (rule) => {
  expect(lengthDirection(rule)).toBe('max');
});
