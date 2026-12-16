import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { analyzeRuleApplicationPlan, buildRuleApplicationPrompt, sameRuleApplicationForModels } from '../utils/ruleApplication';

describe('rule application transparency', () => {
  test('keeps clinical facts above profile and common style rules', () => {
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationProfileName: '합성 방식',
        activeEvaluationCriteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
        activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
        customRules: [
          { id: 'global_style', text: '검토의견은 간결체로 쓴다.', enabled: true },
          { id: 'global_clinical_guard', text: '임상 사실을 바꾸지 않는다.', enabled: true },
        ],
      },
      caseRules: ['한 문단으로 쓴다.'],
      policy: 'clinical',
    });

    expect(plan.priority).toEqual(['tier1_safety', 'tier1_guideline', 'case', 'profile', 'writing_settings', 'global', 'fallback']);
    expect(plan.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile-vs-global:0:0', ruleIds: expect.any(Array) }),
    ]));
    expect(plan.applied.some((item) => item.scope === 'tier1_safety')).toBe(true);
    expect(plan.applied.some((item) => item.scope === 'tier1_guideline')).toBe(true);
    expect(plan.applied.some((item) => item.scope === 'profile')).toBe(true);
    // The outranked global rule must not remain active as well.
    expect(plan.applied.some((item) => item.text === '검토의견은 간결체로 쓴다.')).toBe(false);
    expect(plan.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '검토의견은 간결체로 쓴다.' }),
    ]));
    const activeLines = plan.modelContextLines.join('\n');
    expect(activeLines).not.toContain('검토의견은 간결체로 쓴다.');
  });


  test('field names and incompatible sentence ranges do not create false or missed conflicts', () => {
    const detailField = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
        customRules: [{ id: 'detail-field', text: '상세내용의 오탈자를 수정한다.', enabled: true }],
      },
      policy: 'clinical',
    });
    expect(detailField.conflicts).toHaveLength(0);
    expect(detailField.applied.some((item) => item.text === '상세내용의 오탈자를 수정한다.')).toBe(true);

    const incompatible = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationStyleRules: ['최대 3문장 이내로 쓴다.'],
        customRules: [{ id: 'longer', text: '최소 10문장 이상 자세히 쓴다.', enabled: true }],
      },
      policy: 'clinical',
    });
    expect(incompatible.conflicts).toHaveLength(1);
    expect(incompatible.applied.some((item) => item.text.includes('10문장'))).toBe(false);
  });

  test('unsafe profile and case rules are excluded while profile criteria remain the decision basis', () => {
    const unsafe = '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.';
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationCriteria: '중단 후 호전이 확인되지 않으면 미상으로 유지한다.',
        activeEvaluationStyleRules: [unsafe, '검토의견은 존댓말로 쓴다.'],
      },
      caseRules: [unsafe, '한 문단으로 쓴다.'],
      policy: 'clinical',
    });
    expect(plan.applied.some((item) => item.text === unsafe)).toBe(false);
    expect(plan.notApplied.filter((item) => item.text === unsafe)).toHaveLength(2);
    expect(plan.modelContextLines.join('\n')).not.toContain(unsafe);
    expect(plan.applied.some((item) => item.text === '검토의견은 존댓말로 쓴다.')).toBe(true);
    expect(plan.applied.some((item) => item.text === '한 문단으로 쓴다.')).toBe(true);
    expect(plan.applied.some((item) => item.id === 'profile-criteria')).toBe(true);
  });

  test('evidence sufficiency is not treated as a length conflict', () => {
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationStyleRules: ['검토의견은 간결체로 쓴다.'],
        customRules: [
          { id: 'evidence', text: '검토의견은 충분한 근거를 검토한 뒤 간결하게 쓴다.', enabled: true },
        ],
      },
      caseRules: [],
      policy: 'clinical',
    });
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.applied.some((item) => item.text === '검토의견은 충분한 근거를 검토한 뒤 간결하게 쓴다.')).toBe(true);
  });

  test('reports disabled rules as not applied and keeps the same set for every model', () => {
    const plan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationStyleRules: ['현재 방식 규칙'],
        customRules: [
          { id: 'enabled', text: '활성 공통 규칙', enabled: true },
          { id: 'disabled', text: '비활성 공통 규칙', enabled: false },
        ],
      },
      caseRules: ['이번 문서 규칙'],
      policy: 'strict',
    });
    expect(plan.applied.map((item) => item.text)).toEqual(expect.arrayContaining([
      '현재 방식 규칙', '활성 공통 규칙', '이번 문서 규칙',
    ]));
    const withDisabled = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationStyleRules: ['현재 방식 규칙'],
        customRules: [
          { id: 'enabled', text: '활성 공통 규칙', enabled: true },
          { id: 'disabled', text: '비활성 공통 규칙', enabled: false },
        ],
      },
      caseRules: ['이번 문서 규칙'],
      policy: 'strict',
    });
    expect(withDisabled.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '비활성 공통 규칙', reason: '사용자 지정 해제' }),
    ]));
    const secondModelPlan = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        activeEvaluationProfileId: 'profile_synthetic',
        activeEvaluationStyleRules: ['현재 방식 규칙'],
        customRules: [
          { id: 'enabled', text: '활성 공통 규칙', enabled: true },
          { id: 'disabled', text: '비활성 공통 규칙', enabled: false },
        ],
      },
      caseRules: ['이번 문서 규칙'],
      policy: 'strict',
    });
    expect(sameRuleApplicationForModels([plan, secondModelPlan])).toBe(true);
    expect(plan.modelContextLines.join('\n')).toContain('현재 방식 규칙');
    expect(plan.modelContextLines.join('\n')).toContain('활성 공통 규칙');
    expect(plan.modelContextLines.join('\n')).toContain('이번 문서 규칙');
  });

  test('removed rules disappear from the next model context without persisting stale text', () => {
    const before = analyzeRuleApplicationPlan({
      reportConfig: {
        ...DEFAULT_REPORT_CONFIG,
        customRules: [{ id: 'temporary', text: '해제할 임시 규칙', enabled: true }],
      },
      caseRules: [],
      policy: 'clinical',
    });
    const after = analyzeRuleApplicationPlan({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [] },
      caseRules: [],
      policy: 'clinical',
    });
    expect(before.modelContextLines.join('\n')).toContain('해제할 임시 규칙');
    expect(after.modelContextLines.join('\n')).not.toContain('해제할 임시 규칙');
    expect(sameRuleApplicationForModels([before, after])).toBe(false);
  });

  test('the same rule plan is passed to different models and reflects case-rule removal', () => {
    const config = {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'global_synthetic', text: '공통 합성 규칙', enabled: true }],
      activeEvaluationProfileId: 'profile_synthetic',
      activeEvaluationStyleRules: ['방식 합성 규칙'],
    };
    const first = analyzeRuleApplicationPlan({ reportConfig: config, caseRules: ['문서 합성 규칙'], policy: 'clinical' });
    const secondModel = analyzeRuleApplicationPlan({ reportConfig: config, caseRules: ['문서 합성 규칙'], policy: 'clinical' });
    const afterRemoval = analyzeRuleApplicationPlan({ reportConfig: config, caseRules: [], policy: 'clinical' });
    expect(sameRuleApplicationForModels([first, secondModel])).toBe(true);
    expect(first.modelContextLines.join('\n')).toContain('문서 합성 규칙');
    expect(afterRemoval.modelContextLines.join('\n')).not.toContain('문서 합성 규칙');
  });
});


test('model context omits excluded rule text while notApplied keeps it for the UI', () => {
  const unsafe = '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.';
  const plan = analyzeRuleApplicationPlan({
    reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'unsafe', text: unsafe, enabled: true }] },
    policy: 'clinical',
  });
  expect(plan.notApplied.some((item) => item.text === unsafe)).toBe(true);
  expect(plan.modelContextLines.join('\n')).not.toContain(unsafe);
  expect(buildRuleApplicationPrompt(plan)).not.toContain(unsafe);
});
