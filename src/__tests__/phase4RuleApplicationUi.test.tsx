import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { RuleApplicationSection } from '../components/rightpanel/RuleApplicationSection';
import { RulePriorityBox } from '../components/modals/settings/RulePriorityBox';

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
  const section = screen.getByRole('region', { name: '사용자 규칙 적용 계획' });
  expect(within(section).getByText(profileRule)).toBeInTheDocument();
  expect(within(section).getByText('이번 문서 규칙')).toBeInTheDocument();
});


test('settings rule priority box exposes Korean scope labels and not-applied reasons', () => {
  const config = {
    ...DEFAULT_REPORT_CONFIG,
    customRules: [
      { id: 'off', text: '해제한 합성 규칙', enabled: false },
      { id: 'unsafe', text: '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.', enabled: true },
    ],
  };
  render(<RulePriorityBox reportConfig={config} policy="clinical" />);
  const box = screen.getByRole('region', { name: '규칙 적용 우선순위' });
  expect(box).toHaveTextContent('해제한 합성 규칙');
  expect(box).toHaveTextContent('공통 규칙 · 비활성 · 사용자 지정 해제');
  expect(box).toHaveTextContent('안전성 규칙이 우선함');
});
