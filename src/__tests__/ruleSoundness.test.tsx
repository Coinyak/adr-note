import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { RulePriorityBox } from '../components/modals/settings/RulePriorityBox';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

afterEach(() => cleanup());

const FIVE_PARTS = {
  clinical: true,
  concomDiff: true,
  literature: true,
  causality: true,
  severity: true,
  rechallenge: false,
};

describe('사용자 규칙 건전성 — Consistent / Live / Meetable', () => {
  test('같은 공통 규칙 목록 안의 모순을 탐지하고 맨 위의 최근 규칙만 적용한다', () => {
    const compiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [
          { id: 'g_polite', text: '검토의견은 존댓말로 쓴다.', enabled: true },
          { id: 'g_concise', text: '검토의견은 간결체로 쓴다.', enabled: true },
        ],
      },
    });
    expect(compiled.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ axis: 'tone_ending', higherScope: 'global', lowerScope: 'global' }),
    ]));
    expect(compiled.applied.filter((item) => item.scope === 'global').map((item) => item.text)).toEqual(['검토의견은 존댓말로 쓴다.']);
    expect(compiled.notApplied).toEqual([expect.objectContaining({
      text: '검토의견은 간결체로 쓴다.',
      category: 'same_scope_conflict',
      reason: '나중에 추가한 ‘검토의견은 존댓말로 쓴다.’ 규칙과 어긋나 제외함',
    })]);
  });

  test('이번 보고서 임시 규칙 목록 안의 모순도 탐지하고 뒤에 추가한 규칙만 적용한다', () => {
    const compiled = compileRules({
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: ['검토의견은 최대 3문장 이내로 쓴다.', '검토의견은 최소 10문장 이상 자세히 쓴다.'],
    });
    expect(compiled.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ axis: 'length_bound', higherScope: 'case', lowerScope: 'case' }),
    ]));
    expect(compiled.applied.filter((item) => item.scope === 'case').map((item) => item.text)).toEqual(['검토의견은 최소 10문장 이상 자세히 쓴다.']);
  });

  test('상위 평가 방식 슬롯에 완전히 가려진 공통 규칙을 shadowedRules로 판별한다', () => {
    const compiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationCriteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
        activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
        customRules: [{ id: 'dup_tone', text: '검토의견은 정중한 존댓말로 쓴다.', enabled: true }],
      },
    });
    expect(compiled.shadowedRules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '검토의견은 정중한 존댓말로 쓴다.', scope: 'global', shadowedBy: 'profile', slots: ['toneEnding'] }),
    ]));
    const notApplied = compiled.notApplied.find((item) => item.text === '검토의견은 정중한 존댓말로 쓴다.');
    expect(notApplied?.reason).toContain("상위 '평가 방식'에 가려 미적용됨");
    expect(compiled.applied.some((item) => item.text === '검토의견은 정중한 존댓말로 쓴다.')).toBe(false);
    expect(compiled.promptBlock).not.toContain('정중한 존댓말');
  });

  test('일부 슬롯이라도 하위 규칙이 실제로 소유하면 죽은 규칙으로 보지 않는다', () => {
    const compiled = compileRules({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
        customRules: [
          { id: 'live_rule', text: '검토의견은 존댓말로 쓰고 문단형 줄글로 작성한다.', enabled: true },
          { id: 'free_rule', text: '추적 경과를 명확히 적는다.', enabled: true },
        ],
      },
    });
    expect(compiled.shadowedRules.some((item) => item.text.includes('문단형 줄글') || item.text.includes('추적 경과'))).toBe(false);
    expect(compiled.applied.some((item) => item.text.includes('문단형 줄글'))).toBe(true);
    expect(compiled.applied.some((item) => item.text.includes('추적 경과'))).toBe(true);
  });

  test('극단적 분량 제한과 5개 이상 필수 검토의견 구성이 겹치면 unmeetable로 탐지한다', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      opinionParts: FIVE_PARTS,
      activeEvaluationStyleRules: ['검토의견은 2~3문장 이내로 간결하게 쓴다.'],
    };
    const compiled = compileRules({ reportConfig: config });
    expect(compiled.unmeetable).toHaveLength(1);
    expect(compiled.unmeetable[0].reason).toContain('필수 구성 5개');
    expect(compiled.unmeetable[0].ruleText).toContain('2~3문장');

    const summaryRule = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, opinionParts: FIVE_PARTS },
      writingSettings: { ...DEFAULT_WRITING_SETTINGS, instructions: '간결 요약으로 작성한다.' },
    });
    expect(summaryRule.unmeetable.some((item) => item.ruleText.includes('간결 요약'))).toBe(true);

    const fourParts = compileRules({
      reportConfig: { ...config, opinionParts: { ...FIVE_PARTS, severity: false } },
    });
    expect(fourParts.unmeetable).toHaveLength(0);
  });

  test('설정 화면 RulePriorityBox는 규칙 아래 조용한 1줄 안내만 표시하고 버튼을 추가하지 않는다', () => {
    render(
      <RulePriorityBox
        policy="clinical"
        reportConfig={{
          ...DEFAULT_REPORT_CONFIG,
          opinionParts: FIVE_PARTS,
          activeEvaluationCriteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
          activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
          customRules: [
            { id: 'dup_tone', text: '검토의견은 정중한 존댓말로 쓴다.', enabled: true },
            { id: 'g_en', text: '검토의견은 영어로 쓴다.', enabled: true },
            { id: 'g_ko', text: '검토의견은 한국어로 쓴다.', enabled: true },
          ],
        }}
        writingSettings={{ ...DEFAULT_WRITING_SETTINGS, instructions: '검토의견은 2~3문장 이내로 간결하게 쓴다.' }}
      />,
    );
    const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
    const notices = within(box).getByRole('list', { name: '규칙별 안내' });
    expect(notices).toHaveTextContent("상위 '평가 방식'에 가려 미적용됨");
    expect(notices).toHaveTextContent('나중에 추가한 ‘검토의견은 영어로 쓴다.’ 규칙과 어긋나 제외함');
    expect(notices).toHaveTextContent('필수 구성 5개');
    expect(within(box).queryAllByRole('button')).toHaveLength(0);
  });

  test('리뷰 패널 RuleApplicationSection도 같은 계획을 읽어 충돌과 미적용을 일관되게 보여 준다', () => {
    render(
      <RuleApplicationSection
        policy="clinical"
        reportScopedRules={['검토의견은 존댓말로 쓴다.']}
        reportConfig={{
          ...DEFAULT_REPORT_CONFIG,
          activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
        }}
      />,
    );
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('충돌 1건');
    expect(section).toHaveTextContent('검토의견은 간결체로 쓴다.');
    expect(within(section).queryAllByRole('button')).toHaveLength(0);
  });
});
