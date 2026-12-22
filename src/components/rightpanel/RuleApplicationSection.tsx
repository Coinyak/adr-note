import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../../types/adr';
import {
  analyzeRuleApplicationPlan,
  notAppliedCategoryLabel,
  RULE_SCOPE_LABELS,
  ruleTargetLabels,
} from '../../utils/ruleApplication';
import { countOpinionMetrics } from '../../utils/opinionStyle';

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
  const opinion = curCase?.opinion.trim() ?? '';
  const { sentences, chars } = countOpinionMetrics(opinion);
  // 규칙 개수나 배열 위치가 아니라 실제 적용·제외 항목으로 사용자 규칙 존재를 판단한다.
  const hasUserRules = rulePlan.applied.some((item) => item.source !== 'system')
    || rulePlan.notApplied.length > 0;
  return (
    <section className="card rule-application-card phase4-review-card" role="region" aria-label="사용자 규칙 적용 계획">
      <div className="card-head">
        <div className="card-title"><span className="dot-ind green" />다음 요청에 전달할 규칙</div>
        <span className="rule-badge-pill">전달 {rulePlan.applied.length} · 제외 {rulePlan.notApplied.length}</span>
      </div>
      <p className="rule-priority-line">
        {rulePlan.priority.map((scope) => RULE_SCOPE_LABELS[scope]).join(' > ')}
      </p>
      <p className="rule-priority-line">
        현재 설정 기준으로 다음 요청에 전달할 계획입니다. AI가 규칙을 지켰는지는 자동으로 판정하지 않으니 결과를 보고 확인해 주세요.
        {opinion && ` 현재 검토의견은 ${sentences}문장 · ${chars}자입니다.`}
      </p>
      <details className="rule-status-details" open={rulePlan.notApplied.length > 0 || rulePlan.conflicts.length > 0}>
        <summary>요청에 전달할 규칙</summary>
        <ul>
          {rulePlan.applied.map((item) => (
            <li key={item.id}>
              <span>{RULE_SCOPE_LABELS[item.scope]}</span>{item.text}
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
