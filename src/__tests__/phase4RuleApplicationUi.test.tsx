import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';

test('rule UI lists every applied rule without filtering by saved profile text', () => {
  const profileRule = '검토의견은 존댓말로 쓴다.';
  const config = {
    ...DEFAULT_REPORT_CONFIG,
    activeEvaluationProfileId: 'profile_synthetic',
    activeEvaluationCriteria: `${profileRule}\n추가 기준`,
    activeEvaluationStyleRules: [profileRule],
  };
  render(
    <RuleApplicationSection
      reportConfig={config}
      reportScopedRules={['이번 문서 규칙']}
      policy="clinical"
    />,
  );
  const section = screen.getByRole('region', { name: '사용자 규칙 적용 결과' });
  expect(within(section).getByText(profileRule)).toBeInTheDocument();
  expect(within(section).getByText('이번 문서 규칙')).toBeInTheDocument();
});
