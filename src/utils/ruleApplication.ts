import type { PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import {
  GOVERNANCE_PRIORITY,
  GOVERNANCE_SCOPE_LABELS,
  NOT_APPLIED_CATEGORY_LABELS,
  type CompiledSlot,
  type GovernanceConflictAxis,
  type GovernanceRequestScope,
  type GovernanceScope,
  type NotAppliedRuleCategory,
  type ShadowedCompiledRule,
  type UnmeetableRuleCombination,
} from '../types/governance';
import { compileRules } from '../domain/governance/ruleCompiler';
import { classifySlotValues } from '../domain/governance/ruleConflicts';

export const RULE_PRECEDENCE = GOVERNANCE_PRIORITY;
export type RuleApplicationScope = GovernanceScope;
/** User-facing names; internal enum values stay in stored data and prompts. */
export const RULE_SCOPE_LABELS: Record<GovernanceScope, string> = GOVERNANCE_SCOPE_LABELS;
export { NOT_APPLIED_CATEGORY_LABELS };
export type { NotAppliedRuleCategory };

export interface AppliedRuleStatus {
  id: string;
  text: string;
  scope: GovernanceScope;
  source: 'system' | 'case' | 'profile' | 'writing' | 'global' | 'fallback';
  priority: number;
}

export interface NotAppliedRuleStatus {
  id: string;
  text: string;
  scope: GovernanceScope;
  reason: string;
  category?: NotAppliedRuleCategory;
}

export function notAppliedCategoryLabel(item: NotAppliedRuleStatus): string {
  return (item.category ? NOT_APPLIED_CATEGORY_LABELS[item.category] : '') || '제외';
}

export interface RuleConflictStatus {
  id: string;
  axis: GovernanceConflictAxis;
  higherScope: GovernanceScope;
  lowerScope: GovernanceScope;
  ruleIds: [string, string];
  reason: string;
}

export interface RuleApplicationPlan {
  priority: readonly GovernanceScope[];
  applied: AppliedRuleStatus[];
  notApplied: NotAppliedRuleStatus[];
  conflicts: RuleConflictStatus[];
  shadowedRules: ShadowedCompiledRule[];
  unmeetable: UnmeetableRuleCombination[];
  slots: CompiledSlot[];
  modelContextLines: string[];
  promptBlock: string;
  signature: string;
}

/**
 * Single deterministic rule hierarchy shared by prompts, UI, and model adapters.
 * Model choice is intentionally absent so every provider receives the same lines.
 * `RuleCompiler` owns priority, slot compilation, 7-axis conflicts and Tier 1 safety.
 */
export function analyzeRuleApplicationPlan(params: {
  reportConfig: ReportConfig;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  writingSettings?: WritingSettings;
  patientNames?: readonly string[];
  requestScope?: GovernanceRequestScope;
}): RuleApplicationPlan {
  const compiled = compileRules({
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    policy: params.policy,
    writingSettings: params.writingSettings,
    patientNames: params.patientNames,
    requestScope: params.requestScope,
  });
  const applied = compiled.applied as AppliedRuleStatus[];
  const notApplied = compiled.notApplied as NotAppliedRuleStatus[];
  const conflicts = compiled.conflicts as RuleConflictStatus[];
  return {
    priority: compiled.priority,
    applied,
    notApplied,
    conflicts,
    shadowedRules: compiled.shadowedRules,
    unmeetable: compiled.unmeetable,
    slots: compiled.slots,
    modelContextLines: compiled.promptBlock.split('\n'),
    promptBlock: compiled.promptBlock,
    signature: compiled.signature,
  };
}

export function sameRuleApplicationForModels(plans: readonly RuleApplicationPlan[]): boolean {
  if (plans.length < 2) return true;
  return plans.every((plan) => plan.signature === plans[0].signature);
}

export function buildRuleApplicationPrompt(plan: RuleApplicationPlan): string {
  return plan.promptBlock || plan.modelContextLines.join('\n');
}

const SLOT_TARGET_LABELS: Record<string, string> = {
  detailStructure: '상세내용 서식',
  opinionStructure: '검토의견 서식',
  structure: '서식',
  toneEnding: '문체·어미',
  length: '분량',
  toolMention: '평가 도구 표기',
  opinionSections: '검토의견 구성',
  extractionScope: '추출 범위',
  languageStyle: '언어',
};

/** 규칙이 통제하는 대상(서식·어미·분량 등)을 사용자에게 표시할 라벨로 반환한다. */
export function ruleTargetLabels(text: string): string[] {
  const slots = Object.keys(classifySlotValues(text));
  const labels = slots.map((slot) => SLOT_TARGET_LABELS[slot]).filter(Boolean);
  return Array.from(new Set(labels.length > 0 ? labels : ['임상 기준·표현']));
}
