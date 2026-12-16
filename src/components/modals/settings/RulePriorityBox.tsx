import type { PolicyMode, ReportConfig, WritingSettings } from '../../../types/adr';
import { analyzeRuleApplicationPlan, RULE_SCOPE_LABELS } from '../../../utils/ruleApplication';

const DESCRIPTION_STYLE = { fontSize: 11, color: 'var(--ink-soft)', margin: '0 0 6px' } as const;

export function RulePriorityBox({ reportConfig, policy, writingSettings, caseRules }: {
  reportConfig: ReportConfig;
  policy: PolicyMode;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
}) {
  const plan = analyzeRuleApplicationPlan({ reportConfig, policy, writingSettings, caseRules });
  return (
        <div className="cfg-box" role="region" aria-label="규칙 적용 우선순위">
          <h4>규칙 적용 순서</h4>
          <p style={DESCRIPTION_STYLE}>
            {plan.priority.map((scope) => RULE_SCOPE_LABELS[scope]).join(' > ')}
          </p>
          <p style={DESCRIPTION_STYLE}>
            스타일 규칙은 표현만 바꿀 수 있으며 약물·용량·날짜·검사값·인과성 등급·불확실성·안전성 판정을 변경할 수 없습니다.
          </p>
          <p style={DESCRIPTION_STYLE}>
            적용 {plan.applied.length}건 · 적용하지 못함 {plan.notApplied.length}건 · 충돌 {plan.conflicts.length}건
          </p>
          {plan.notApplied.length > 0 && (
            <details>
              <summary>적용하지 못한 규칙과 사유</summary>
              <ul>
                {plan.notApplied.map((item) => (
                  <li key={item.id}>
                    {item.text}
                    <span> — {RULE_SCOPE_LABELS[item.scope]} · {item.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
  );
}
