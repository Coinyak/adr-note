import type { PolicyMode, ReportConfig } from '../../types/adr';
import { analyzeRuleApplicationPlan, RULE_SCOPE_LABELS } from '../../utils/ruleApplication';

export function RuleApplicationSection({
  reportConfig,
  reportScopedRules,
  policy,
  activeProfile,
}: {
  reportConfig?: ReportConfig;
  reportScopedRules: readonly string[];
  policy: PolicyMode;
  activeProfile?: { criteria?: string } | null;
}) {
  if (!reportConfig) return null;
  const rulePlan = analyzeRuleApplicationPlan({
    reportConfig,
    caseRules: reportScopedRules,
    policy,
  });
  return (
              <section className="card rule-application-card phase4-review-card" role="region" aria-label="사용자 규칙 적용 결과">
                <div className="card-head">
                  <div className="card-title"><span className="dot-ind green" />규칙 적용 결과</div>
                  <span className="rule-badge-pill">적용 {rulePlan.applied.length} · 미적용 {rulePlan.notApplied.length}</span>
                </div>
                <p className="rule-priority-line">
                  임상 사실 보존 &gt; 안전성/규칙 엔진 &gt; 문서별 규칙 &gt; 공통 스타일 규칙
                </p>
                <details className="rule-status-details" open={rulePlan.conflicts.length > 0}>
                  <summary>적용한 규칙</summary>
                  <ul>
                    {rulePlan.applied
                      .filter((item) => !(item.scope === 'profile' && activeProfile?.criteria?.includes(item.text)))
                      .map((item) => <li key={item.id}><span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}</li>)}
                  </ul>
                </details>
                {rulePlan.applied.length === 2 && (
                  <p className="rule-priority-line">현재 별도 사용자 규칙은 없고 임상 사실·안전성 기준만 적용 중입니다.</p>
                )}
                {rulePlan.notApplied.length > 0 && (
                  <details className="rule-status-details">
                    <summary>적용하지 못한 규칙</summary>
                    <ul>
                      {rulePlan.notApplied.map((item) => (
                        <li key={item.id}><span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}<em>{item.reason}</em></li>
                      ))}
                    </ul>
                  </details>
                )}
                {rulePlan.conflicts.length > 0 && (
                  <div role="status" className="rule-conflict-note">
                    충돌 {rulePlan.conflicts.length}건 · {rulePlan.conflicts[0].reason}
                  </div>
                )}
              </section>
  );
}
