import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../../types/adr';
import { analyzeRuleApplicationPlan } from '../../utils/ruleApplication';
import { CheckpointSection } from './CheckpointSection';
import { EvaluationHistoryCompare } from './EvaluationHistoryCompare';
import { RuleApplicationSection } from './RuleApplicationSection';

export function ReviewAuxDetails({
  curCase,
  reportConfig,
  reportScopedRules,
  policy,
  writingSettings,
  onRestoreCheckpoint,
}: {
  curCase: AdrCase;
  reportConfig?: ReportConfig;
  reportScopedRules: readonly string[];
  policy: PolicyMode;
  writingSettings?: WritingSettings;
  onRestoreCheckpoint?: (checkpointId: string) => void;
}) {
  const checkpoints = curCase.checkpoints ?? [];
  const rulePlan = reportConfig
    ? analyzeRuleApplicationPlan({
        reportConfig,
        caseRules: reportScopedRules,
        policy,
        writingSettings,
        requestScope: 'review',
      })
    : null;
  return (
            <details className="card review-aux-details">
              <summary className="review-aux-summary">
                <span className="card-title"><span className="dot-ind blue" />이력 · 복원 · 규칙</span>
                <span className="review-aux-summary-badges">
                  {checkpoints.length > 0 && <span className="rule-badge-pill">복원 {checkpoints.length}</span>}
                  {(curCase.evaluationHistory?.length ?? 0) >= 2 && <span className="rule-badge-pill">비교</span>}
                  {rulePlan && rulePlan.conflicts.length > 0 && <span className="rule-badge-pill">규칙 충돌 {rulePlan.conflicts.length}</span>}
                </span>
              </summary>
              <div className="review-aux-body">
              <CheckpointSection checkpoints={checkpoints} onRestoreCheckpoint={onRestoreCheckpoint} />
              <EvaluationHistoryCompare curCase={curCase} />
              <RuleApplicationSection
                reportConfig={reportConfig}
                reportScopedRules={reportScopedRules}
                policy={policy}
                writingSettings={writingSettings}
                curCase={curCase}
              />
            </div>
            </details>
  );
}
