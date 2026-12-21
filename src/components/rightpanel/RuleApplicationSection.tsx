import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../../types/adr';
import {
  analyzeRuleApplicationPlan,
  evaluateRuleCompliance,
  notAppliedCategoryLabel,
  RULE_COMPLIANCE_LABELS,
  RULE_SCOPE_LABELS,
  ruleTargetLabels,
} from '../../utils/ruleApplication';

export function RuleApplicationSection({
  reportConfig,
  reportScopedRules,
  policy,
  writingSettings,
  curCase,
}: {
  reportConfig?: ReportConfig;
  reportScopedRules: readonly string[];
  policy: PolicyMode;
  writingSettings?: WritingSettings;
  curCase?: AdrCase;
}) {
  if (!reportConfig) return null;
  const rulePlan = analyzeRuleApplicationPlan({
    reportConfig,
    caseRules: reportScopedRules,
    policy,
    writingSettings,
    requestScope: 'review',
  });
  const compliance = evaluateRuleCompliance(rulePlan, curCase, reportConfig);
  const violatedCount = compliance.filter((item) => item.compliance === 'violated').length;
  // 규칙 개수나 배열 위치가 아니라 실제 적용·제외 항목으로 사용자 규칙 존재를 판단한다.
  const hasUserRules = rulePlan.applied.some((item) => item.source !== 'system')
    || rulePlan.notApplied.length > 0;
  return (
    <section className="card rule-application-card phase4-review-card" role="region" aria-label="사용자 규칙 적용 계획">
      <div className="card-head">
        <div className="card-title"><span className="dot-ind green" />다음 요청에 전달할 규칙</div>
        <span className="rule-badge-pill">전달 {rulePlan.applied.length} · 제외 {rulePlan.notApplied.length}{violatedCount > 0 ? ` · 모델 미준수 ${violatedCount}` : ''}</span>
      </div>
      <p className="rule-priority-line">
        {rulePlan.priority.map((scope) => RULE_SCOPE_LABELS[scope]).join(' > ')}
      </p>
      <p className="rule-priority-line">
        현재 설정 기준으로 다음 요청에 전달할 계획입니다. 전달 여부와 최종 결과 준수는 구분하며, 문장별 임상 판단의 최종 결과에서 지켰는지는 자동으로 판정하지 않습니다(확인 불가).
      </p>
      <details className="rule-status-details" open={rulePlan.notApplied.length > 0 || rulePlan.conflicts.length > 0}>
        <summary>요청에 전달할 규칙</summary>
        <ul>
          {compliance.map((item) => (
            <li key={item.id}>
              <span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}
              <em>대상: {item.target} · {RULE_COMPLIANCE_LABELS[item.compliance]}{item.complianceReason ? ` · ${item.complianceReason}` : ''}</em>
            </li>
          ))}
        </ul>
      </details>
      {!hasUserRules && (
        <p className="rule-priority-line">현재 별도 사용자 규칙은 없고 임상 사실·안전성 기준만 전달합니다.</p>
      )}
      {rulePlan.notApplied.length > 0 && (
        <details className="rule-status-details" open>
          <summary>요청에 전달하지 않는 규칙과 사유</summary>
          <ul>
            {rulePlan.notApplied.map((item) => (
              <li key={item.id}>
                <span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}
                <em>{notAppliedCategoryLabel(item)} · {item.reason} · 대상: {ruleTargetLabels(item.text).join(', ')}</em>
              </li>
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
