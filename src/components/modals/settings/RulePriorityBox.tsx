import type { PolicyMode, ReportConfig, WritingSettings } from '../../../types/adr';
import {
  analyzeRuleApplicationPlan,
  notAppliedCategoryLabel,
  RULE_SCOPE_LABELS,
  ruleTargetLabels,
} from '../../../utils/ruleApplication';

const DESCRIPTION_STYLE = { fontSize: 11, color: 'var(--ink-soft)', margin: '0 0 6px' } as const;
const INLINE_NOTE_STYLE = { fontSize: 11, color: 'var(--ink-soft)', marginTop: 1 } as const;

export function RulePriorityBox({ reportConfig, policy, writingSettings, caseRules }: {
  reportConfig: ReportConfig;
  policy: PolicyMode;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
}) {
  const plan = analyzeRuleApplicationPlan({ reportConfig, policy, writingSettings, caseRules });
  const notAppliedById = new Map(plan.notApplied.map((item) => [item.id, item]));
  const noticeRows: Array<{ key: string; text: string; note: string }> = [];
  const seen = new Set<string>();
  const addNotice = (key: string, text: string, note: string) => {
    const uniqueKey = `${key}:${note}`;
    if (seen.has(uniqueKey)) return;
    seen.add(uniqueKey);
    noticeRows.push({ key: uniqueKey, text, note });
  };
  for (const shadowed of plan.shadowedRules) {
    addNotice(shadowed.id, shadowed.text, `상위 '${RULE_SCOPE_LABELS[shadowed.shadowedBy]}'에 가려 미적용됨 · 대상: ${ruleTargetLabels(shadowed.text).join(', ')}`);
  }
  for (const conflict of plan.conflicts) {
    if (conflict.higherScope === conflict.lowerScope) {
      for (const id of conflict.ruleIds) {
        const rule = notAppliedById.get(id);
        if (rule) addNotice(id, rule.text, `같은 목록의 다른 규칙과 상충함 · 대상: ${ruleTargetLabels(rule.text).join(', ')}`);
      }
      continue;
    }
    for (const id of conflict.ruleIds) {
      const rule = notAppliedById.get(id);
      if (rule && rule.scope === conflict.lowerScope) {
        addNotice(id, rule.text, `상위 '${RULE_SCOPE_LABELS[conflict.higherScope]}' 규칙과 충돌해 미적용됨 · 대상: ${ruleTargetLabels(rule.text).join(', ')}`);
      }
    }
  }
  for (const item of plan.unmeetable) {
    addNotice(`unmeetable:${item.ruleId}`, item.ruleText, `동시 이행 불가 · ${item.reason} · 대상: ${ruleTargetLabels(item.ruleText).join(', ')}`);
  }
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
            전체 설정 기준 전달 대상 {plan.applied.length}건 · 전달하지 않음 {plan.notApplied.length}건 · 충돌 {plan.conflicts.length}건. 쓰기·교정·리뷰 등 단계 전용 규칙은 해당 단계 요청에만 전달합니다.
            전달 여부와 실제 결과 준수는 구분하며, 문장별 임상 판단의 최종 결과 준수는 자동으로 판정하지 않습니다.
            표현·서식 등 확인 가능한 항목은 리뷰 화면에서 전달된 규칙별로 결과 준수·모델 미준수·결과 확인 불가를 대조해 표시합니다.
          </p>
          {noticeRows.length > 0 && (
            <ul aria-label="규칙별 안내" style={{ listStyle: 'none', margin: '4px 0 8px', padding: 0, display: 'grid', gap: 4 }}>
              {noticeRows.map((row) => (
                <li key={row.key}>
                  <div style={{ fontSize: 11.5, color: 'var(--ink)' }}>{row.text}</div>
                  <div className="rule-inline-note" style={INLINE_NOTE_STYLE}>{row.note}</div>
                </li>
              ))}
            </ul>
          )}
          {plan.notApplied.length > 0 && (
            <details open>
              <summary>전달하지 않는 규칙과 사유</summary>
              <ul>
                {plan.notApplied.map((item) => (
                  <li key={item.id}>
                    {item.text}
                    <span> — {RULE_SCOPE_LABELS[item.scope]} · {notAppliedCategoryLabel(item)} · {item.reason} · 대상: {ruleTargetLabels(item.text).join(', ')}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
  );
}
