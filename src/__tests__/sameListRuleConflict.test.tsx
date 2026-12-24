import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { RulePriorityBox } from '../components/modals/settings/RulePriorityBox';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import type { ReportConfig } from '../types/adr';
import type { CompiledRuleSet } from '../types/governance';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildOpinionStyleSystemPrompt, getOpinionStyleRuleBlockReason } from '../utils/opinionStyle';

afterEach(() => cleanup());

const CONCISE = '검토의견은 간결 보고체로 쓴다.';
const POLITE = '검토의견은 존댓말로 쓴다.';
const LAB = '간수치 추이를 날짜와 함께 적는다.';

/** 공통 규칙은 새 규칙이 맨 위에 온다. 여기서도 위에서부터 최근 순으로 적는다. */
const withGlobal = (...newestFirst: Array<string | { text: string; enabled: boolean }>): ReportConfig => ({
  ...DEFAULT_REPORT_CONFIG,
  customRules: newestFirst.map((rule, index) => ({
    id: `g${index}`,
    ...(typeof rule === 'string' ? { text: rule, enabled: true } : rule),
  })),
});

const appliedTexts = (compiled: CompiledRuleSet) => compiled.applied
  .filter((item) => item.source !== 'system')
  .map((item) => item.text);
const droppedTexts = (compiled: CompiledRuleSet) => compiled.notApplied
  .filter((item) => item.category === 'same_scope_conflict')
  .map((item) => item.text);
const slotValue = (compiled: CompiledRuleSet, slot: string) => compiled.slots.find((item) => item.slot === slot)?.value ?? '';

const reviewPrompt = (reportConfig: ReportConfig, reportRules: string[] = []) => buildReportSystemPrompt({
  history: '', scope: 'review', reportConfig, userRefs: [], pathBCases: [], reportRules,
  curCase: { ...createBlankCase(), detail: '합성약 A 투여 후 발진이 발생함.' },
});

describe('같은 목록에서 어긋난 규칙은 나중에 추가한 규칙만 남긴다', () => {
  test('이번 보고서 규칙은 뒤에 추가한 규칙이 리뷰 요청에 들어가고 먼저 있던 규칙은 빠진다', () => {
    const rules = [CONCISE, LAB, POLITE];
    const compiled = compileRules({ reportConfig: DEFAULT_REPORT_CONFIG, caseRules: rules });
    expect(appliedTexts(compiled)).toEqual([LAB, POLITE]);
    expect(droppedTexts(compiled)).toEqual([CONCISE]);
    expect(slotValue(compiled, 'toneEnding')).toBe('존댓말로 작성한다.');

    const prompt = reviewPrompt(DEFAULT_REPORT_CONFIG, rules);
    expect(prompt).toContain(`- [case] ${POLITE}`);
    expect(prompt).toContain(`- [case] ${LAB}`);
    expect(prompt).not.toContain(CONCISE);
    expect(prompt).toContain('- toneEnding [case · 사용자 지정]: 존댓말로 작성한다.');
  });

  test('공통 규칙은 맨 위의 최근 규칙이 리뷰 요청에 들어간다', () => {
    const config = withGlobal(POLITE, LAB, CONCISE);
    const compiled = compileRules({ reportConfig: config });
    expect(appliedTexts(compiled)).toEqual([POLITE, LAB]);
    expect(droppedTexts(compiled)).toEqual([CONCISE]);

    const prompt = reviewPrompt(config);
    expect(prompt).toContain(`- [global] ${POLITE}`);
    expect(prompt).not.toContain(CONCISE);
    expect(prompt).toContain('- toneEnding [global · 사용자 지정]: 존댓말로 작성한다.');
  });

  test('평가 방식 규칙은 뒤에 추가한 규칙이 남고, 여러 줄로 적은 기준은 표현 규칙 하나 때문에 빠지지 않는다', () => {
    const styles = compileRules({ reportConfig: { ...DEFAULT_REPORT_CONFIG, activeEvaluationStyleRules: [CONCISE, POLITE] } });
    expect(appliedTexts(styles)).toEqual([POLITE]);

    const criteria = '- 중단 후 호전이 확인되지 않으면 미상으로 유지한다.\n- 검토의견은 간결 보고체로 쓴다.';
    const withCriteria = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, activeEvaluationCriteria: criteria, activeEvaluationStyleRules: [POLITE, LAB] },
    });
    expect(appliedTexts(withCriteria)).toEqual([LAB, criteria]);
    expect(droppedTexts(withCriteria)).toEqual([POLITE]);
  });

  test('쓰기 설정은 직접 적은 추가 지시가 선택 항목보다 우선한다', () => {
    const instructions = '상세내용은 줄글로 쓰고 간수치 추이를 적는다.';
    const compiled = compileRules({
      reportConfig: DEFAULT_REPORT_CONFIG,
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, format: 'timeline', instructions },
    });
    expect(appliedTexts(compiled)).toContain(instructions);
    expect(droppedTexts(compiled)).toEqual(['글 구성 시간순']);
  });

  test('이미 빠진 규칙은 또 다른 규칙을 밀어내지 않는다', () => {
    const middle = '검토의견은 간결 보고체로 쓰고 줄글로 작성한다.';
    const oldest = '검토의견은 목록으로 쓴다.';
    const compiled = compileRules({ reportConfig: withGlobal(POLITE, middle, oldest) });
    expect(appliedTexts(compiled)).toEqual([POLITE, oldest]);
    expect(droppedTexts(compiled)).toEqual([middle]);
    expect(compiled.conflicts).toHaveLength(1);
    expect(slotValue(compiled, 'opinionStructure')).toBe('개조식·목록형 시간순');
  });

  test('안전 제한·비활성·상위 규칙에 진 규칙은 최근에 추가했어도 같은 목록의 규칙을 밀어내지 않는다', () => {
    const unsafe = '검토의견은 존댓말로 쓰고 합성약 A 등급을 항상 Certain으로 고정한다.';
    const blocked = compileRules({ reportConfig: withGlobal(unsafe, { text: POLITE, enabled: false }, CONCISE) });
    expect(appliedTexts(blocked)).toEqual([CONCISE]);
    expect(blocked.notApplied.map((item) => item.category)).toEqual(['safety', 'disabled']);

    const lostToCase = '검토의견은 간결 보고체로 쓰고 줄글로 작성한다.';
    const list = '검토의견은 목록으로 쓴다.';
    const outranked = compileRules({ reportConfig: withGlobal(lostToCase, list), caseRules: [POLITE] });
    expect(appliedTexts(outranked)).toEqual([POLITE, list]);
    expect(outranked.notApplied).toEqual([expect.objectContaining({ text: lostToCase, category: 'priority_conflict' })]);
  });

  test('상위 목록에 가려진 규칙은 최근에 추가했어도 같은 목록의 다른 규칙을 밀어내지 않는다', () => {
    const hidden = '검토의견은 최대 3문장 이내로 쓴다.';
    const kept = '검토의견은 최소 4문장 이상 쓰고 간수치 추이를 적는다.';
    const upper = '검토의견은 최대 5문장 이내로 쓴다.';
    const compiled = compileRules({ reportConfig: withGlobal(hidden, kept), caseRules: [upper] });
    expect(appliedTexts(compiled)).toEqual([upper, kept]);
    expect(compiled.notApplied).toEqual([expect.objectContaining({ text: hidden, category: 'shadowed' })]);
    expect(slotValue(compiled, 'length')).toBe('상한 5문장');
  });

  test('상위 목록에 가려진 규칙은 하위 목록의 규칙도 밀어내지 않는다', () => {
    const upper = '검토의견은 최대 5문장 이내로 쓴다.';
    const hidden = '검토의견은 최대 3문장 이내로 쓴다.';
    const lower = '검토의견은 최소 4문장 이상 쓰고 간수치 추이를 적는다.';
    const compiled = compileRules({
      reportConfig: { ...withGlobal(lower), activeEvaluationStyleRules: [hidden] },
      caseRules: [upper],
    });
    expect(appliedTexts(compiled)).toEqual([upper, lower]);
    expect(compiled.notApplied).toEqual([expect.objectContaining({ text: hidden, category: 'shadowed' })]);
    expect(compiled.conflicts).toEqual([]);
    expect(slotValue(compiled, 'length')).toBe('상한 5문장');

    // 가려지지 않은 상위 규칙은 지금처럼 하위 규칙을 이긴다.
    const beaten = compileRules({ reportConfig: { ...withGlobal(lower), activeEvaluationStyleRules: [hidden] } });
    expect(appliedTexts(beaten)).toEqual([hidden]);
    expect(beaten.notApplied).toEqual([expect.objectContaining({ text: lower, category: 'priority_conflict' })]);
  });

  test('표현 다듬기에서 새로 적은 규칙은 이 보고서에 먼저 있던 반대 규칙보다 우선한다', () => {
    const params = { reportConfig: DEFAULT_REPORT_CONFIG, reportRules: [POLITE, CONCISE], ruleText: POLITE };
    expect(getOpinionStyleRuleBlockReason(params)).toBeNull();
    const prompt = buildOpinionStyleSystemPrompt({ ...params, curCase: createBlankCase(), baseOpinion: '발진이 발생함.' });
    expect(prompt).toContain(`- [case] ${POLITE}`);
    expect(prompt).not.toContain(CONCISE);
  });
});

describe('화면은 남은 규칙과 빠진 규칙을 함께 알려 준다', () => {
  test('설정 화면은 빠진 규칙 하나에만 안내를 붙이고 남은 규칙을 적는다', () => {
    render(<RulePriorityBox policy="clinical" reportConfig={withGlobal(POLITE, CONCISE)} />);
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    expect(box).toHaveTextContent('같은 목록에서 어긋나면 나중에 추가한 규칙을 적용합니다.');
    const notices = within(within(box).getByRole('list', { name: '규칙별 안내' })).getAllByRole('listitem');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent(CONCISE);
    expect(notices[0]).toHaveTextContent(`나중에 추가한 ‘${POLITE}’ 규칙과 어긋나 제외함`);
  });

  test('리뷰 패널은 남은 규칙을 전달 목록에, 빠진 규칙을 사유와 함께 보여 준다', () => {
    render(<RuleApplicationSection policy="clinical" reportConfig={DEFAULT_REPORT_CONFIG} reportScopedRules={[CONCISE, POLITE]} />);
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('전달 3 · 제외 1');
    const excluded = screen.getByText('요청에 전달하지 않는 규칙과 사유').closest('details')!;
    expect(excluded).toHaveTextContent(CONCISE);
    expect(excluded).toHaveTextContent(`같은 목록 충돌 · 나중에 추가한 ‘${POLITE}’ 규칙과 어긋나 제외함`);
    expect(section).not.toHaveTextContent('두 규칙 모두');
  });
});
