import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ReportConfig } from '../types/adr';
import { analyzeRuleApplicationPlan, evaluateRuleCompliance } from '../utils/ruleApplication';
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
