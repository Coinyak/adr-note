import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ReportConfig } from '../types/adr';
import { analyzeRuleApplicationPlan, evaluateRuleCompliance } from '../utils/ruleApplication';
import { classifySlotValues } from '../domain/governance/ruleConflicts';
import { compileRules } from '../domain/governance/ruleCompiler';
import { finalizeEvaluationMetadata } from '../workspace/evaluationHistory';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';

afterEach(() => cleanup());

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_compliance',
    isBlank: false,
    rawEmr: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    detail: '합성약 A 10mg 투여 후 발진이 발생하였다.',
    ...over,
  };
}

function configWith(rules: string[], over: Partial<ReportConfig> = {}): ReportConfig {
  return {
    ...DEFAULT_REPORT_CONFIG,
    customRules: rules.map((text, index) => ({ id: `rule_${index}`, text, enabled: true })),
    ...over,
  };
}

const politeRule = '검토의견은 존댓말로 쓴다.';

function executed(
  caseItem: AdrCase,
  config: ReportConfig,
  provider = 'synthetic-provider',
  model = 'synthetic-model',
): AdrCase {
  return finalizeEvaluationMetadata(
    { ...caseItem, reviewedAt: '2026-12-21T00:00:00.000Z' },
    { reportConfig: config, caseRules: [], policy: 'clinical', provider, model },
  );
}

describe('U03 — 실행 근거가 있는 규칙만 결과 준수를 평가한다', () => {
  test('규칙만 추가하고 AI를 호출하지 않은 문서는 모델 미준수나 준수 확정을 표시하지 않는다', () => {
    const config = configWith([politeRule]);
    const caseItem = caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다.' });
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={caseItem} />);
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
    expect(section).toHaveTextContent('결과 확인 불가');
    expect(section).toHaveTextContent('실행 기록');

    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    const compliance = evaluateRuleCompliance(plan, caseItem, config);
    expect(compliance.find((item) => item.text === politeRule)?.compliance).toBe('unverifiable');
  });

  test('프로필 전환·저장만 한 뒤 새 설정의 규칙을 과거 실행 결과로 재판정하지 않는다', () => {
    const previous = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다.' }),
      configWith(['검토의견은 간결체로 쓴다.']),
    );
    const switched = { ...previous, opinion: '합성약 A 투여 후 발진이 발생한다.' };
    const newConfig = configWith([politeRule], {
      activeEvaluationProfileId: 'profile_other',
      activeEvaluationProfileName: '합성 다른 방식',
      activeEvaluationCriteria: politeRule,
    });
    render(<RuleApplicationSection reportConfig={newConfig} reportScopedRules={[]} policy="clinical" curCase={switched} />);
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
  });

  test('실제 AI 실행 당시 규칙 스냅샷이 있고 현재 의견이 그 결과와 같을 때만 준수·미준수를 판정한다', () => {
    const plain = caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다.' });
    const config = configWith([politeRule]);
    const violated = executed(plain, config);
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={violated} />);
    let section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('모델 미준수');
    cleanup();

    const politeCase = caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다.' });
    const compliant = executed(politeCase, config);
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={compliant} />);
    section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent(/· 결과 준수/);
    expect(section).not.toHaveTextContent('모델 미준수');
    cleanup();

    // 이후 사용자 편집으로 결과가 바뀌면 그 실행의 준수를 재판정하지 않는다.
    const edited = { ...compliant, opinion: '합성약 A 투여 후 발진이 발생한다.', customOpinionEdited: true };
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={edited} />);
    section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
  });

  test('상세내용과 문체를 함께 판정하는 규칙도 상세내용 스냅샷이 없으면 확인 불가로 둔다', () => {
    const rule = '상세내용은 문단형으로 정중하게 작성한다.';
    const config = configWith([rule]);
    const current = executed(caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다.' }), config);
    const editedDetail = { ...current, detail: '사용자가 상세내용을 직접 수정하였다.' };
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    expect(evaluateRuleCompliance(plan, editedDetail, config)
      .find((item) => item.text === rule)?.compliance).toBe('unverifiable');
  });

  test('지연된 이전 응답의 실행 기록은 현재 결과를 평가하지 않는다', () => {
    const config = configWith([politeRule]);
    const current = executed(caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다.' }), config);
    const stale = executed(caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다.' }), config);
    const delayed = {
      ...current,
      evaluationHistory: [...(current.evaluationHistory || []), ...(stale.evaluationHistory || [])],
    };
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    expect(evaluateRuleCompliance(plan, delayed, config)
      .find((item) => item.text === politeRule)?.compliance).toBe('unverifiable');
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={delayed} />);
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
  });

  test('N07 — 부정된 존댓말 지시를 뒤집지 않고 간결체 요청을 그대로 판정한다', () => {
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

    const conciseRule = '존댓말 쓰지 말고 간결체로 쓴다.';
    const config = configWith([conciseRule]);
    const conciseCase = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다. 호흡곤란은 없었다.' }),
      config,
    );
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    expect(evaluateRuleCompliance(plan, conciseCase, config)
      .find((item) => item.text === conciseRule)?.compliance).toBe('compliant');

    const politeCase = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다.' }),
      config,
    );
    expect(evaluateRuleCompliance(plan, politeCase, config)
      .find((item) => item.text === conciseRule)?.compliance).toBe('violated');
  });

  test.each([
    ['모든 문장을 존댓말로 쓴다.', '모든 문장 존댓말'],
    ['모든 문장 존댓말로 작성한다.', '모든 문장 존댓말'],
  ])('N07 — 모든 문장 존댓말 요청은 마지막 어미만 보지 않고 모든 문장을 확인한다 (%s)', (rule) => {
    const config = configWith([rule]);
    const mixed = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다. 이후 증상은 호전되었습니다.' }),
      config,
    );
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    const judged = evaluateRuleCompliance(plan, mixed, config).find((item) => item.text === rule);
    expect(judged?.compliance).toBe('violated');
    expect(judged?.complianceReason).toContain('존댓말 어미로 끝나지 않습니다');

    const allPolite = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다. 이후 증상은 호전되었습니다.' }),
      config,
    );
    expect(evaluateRuleCompliance(plan, allPolite, config)
      .find((item) => item.text === rule)?.compliance).toBe('compliant');

    const unknown = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다. 합성 이상반응.' }),
      config,
    );
    expect(evaluateRuleCompliance(plan, unknown, config)
      .find((item) => item.text === rule)?.compliance).toBe('unverifiable');
  });

  test('N07 — 상세내용 목록과 검토의견 문단 서식을 합치지 않고 스냅샷이 없으면 확인 불가로 둔다', () => {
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

    const config = configWith([both]);
    const compiled = compileRules({ reportConfig: config });
    expect(compiled.conflicts.some((item) => item.axis === 'format_layout')).toBe(false);
    expect(compiled.slots.find((slot) => slot.slot === 'detailStructure')?.value).toContain('목록');
    expect(compiled.slots.find((slot) => slot.slot === 'opinionStructure')?.value).toContain('문단형');

    const caseItem = executed(
      caseWith({
        detail: '- 합성약 A 투여\n- 발진 발생',
        opinion: '합성약 A 투여 후 발진이 발생하였습니다.',
      }),
      config,
    );
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    const judged = evaluateRuleCompliance(plan, caseItem, config).find((item) => item.text === both);
    expect(judged?.compliance).toBe('unverifiable');
    expect(judged?.complianceReason).toContain('상세내용');
    expect(judged?.complianceReason).toContain('스냅샷');

    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={caseItem} />);
    const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).toHaveTextContent('결과 확인 불가');
    expect(section).not.toHaveTextContent('모델 미준수');
  });

  test('N07 — 실행 스냅샷이 없는 모든 문장 존댓말 규칙은 전달하되 결과는 확인 불가로 표시한다', () => {
    const rule = '모든 문장 존댓말로 작성한다.';
    const config = configWith([rule]);
    const unexecuted = caseWith({ opinion: '합성약 A 투여 후 발진이 발생하였습니다.' });
    const plan = analyzeRuleApplicationPlan({ reportConfig: config, policy: 'clinical', requestScope: 'review' });
    expect(plan.applied.some((item) => item.text === rule)).toBe(true);
    const judged = evaluateRuleCompliance(plan, unexecuted, config).find((item) => item.text === rule);
    expect(judged?.compliance).toBe('unverifiable');
    expect(judged?.complianceReason).toContain('실행 기록');
  });

  test('로컬 대체 의견과 문서 전환·재열기의 이력 없는 문서는 모델 미준수로 표시하지 않는다', () => {
    const config = configWith([politeRule]);
    const localCase = executed(
      caseWith({ opinion: '합성약 A 투여 후 발진이 발생한다.' }),
      config,
      'rules',
      'local',
    );
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={localCase} />);
    let section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
    cleanup();

    // 문서를 전환해 실행 기록이 없는 문서를 열면(재시작·재열기 포함) 새 규칙을 판정하지 않는다.
    const reopened = caseWith({
      id: 'other_doc',
      opinion: '합성약 A 투여 후 발진이 발생한다.',
      evaluationHistory: [],
    });
    render(<RuleApplicationSection reportConfig={config} reportScopedRules={[]} policy="clinical" curCase={reopened} />);
    section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
    expect(section).not.toHaveTextContent('모델 미준수');
    expect(section).not.toHaveTextContent(/· 결과 준수/);
  });
});
