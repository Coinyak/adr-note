import type { ReportConfig } from '../types/adr';
import { getActiveEvaluationProfile } from './reportConfig';
import { getUnsafeRuleReason } from './ruleSuggestion';

export const RULE_PRECEDENCE = [
  'clinical_facts',
  'safety_engine',
  'profile',
  'global',
] as const;

export type RuleApplicationScope = (typeof RULE_PRECEDENCE)[number];

/** User-facing names; internal enum values stay in stored data and prompts. */
export const RULE_SCOPE_LABELS: Record<RuleApplicationScope | 'case', string> = {
  clinical_facts: '임상 사실 보존',
  safety_engine: '안전성/규칙 엔진',
  profile: '문서별 규칙',
  case: '이번 보고서 규칙',
  global: '공통 규칙',
};

export interface AppliedRuleStatus {
  id: string;
  text: string;
  scope: RuleApplicationScope;
  source: 'system' | 'profile' | 'case' | 'global';
  priority: number;
}

export interface NotAppliedRuleStatus {
  id: string;
  text: string;
  scope: 'profile' | 'case' | 'global';
  reason: string;
}

export interface RuleConflictStatus {
  id: string;
  higherScope: RuleApplicationScope;
  lowerScope: RuleApplicationScope;
  ruleIds: [string, string];
  reason: string;
}

export interface RuleApplicationPlan {
  priority: readonly RuleApplicationScope[];
  applied: AppliedRuleStatus[];
  notApplied: NotAppliedRuleStatus[];
  conflicts: RuleConflictStatus[];
  modelContextLines: string[];
  signature: string;
}

const TONE_POLITE_RE = /(?:존댓말|정중|높임|습니다체|합니다체)/;
const TONE_CONCISE_RE = /(?:간결체|보고체|평서체|한다체|반말|개조식)/;

function lengthDirection(text: string): 'max' | 'min' | 'mixed' | null {
  const explicitMax = /(?:\d+\s*(?:문장|자)\s*(?:이내|이하|내외|로\s*(?:줄|제한))|한\s*문단|간결|짧게|분량(?:을|은|를)?\s*(?:줄|축소)|길이(?:를|는)?\s*(?:줄|축소))/;
  const explicitMin = /(?:\d+\s*(?:문장|자)\s*(?:이상|넘게|초과)|상세(?:하게|히|한|도)|자세(?:하게|히|한|도)|길게|풍부(?:하게|히)?|늘려|줄\s*바꿔|충분(?:한|히)?\s*(?:설명|분량|서술|길이|문장))/;
  const max = explicitMax.test(text);
  const min = explicitMin.test(text);
  const minCount = text.match(/(?:최소\s*)?(\d+)\s*(?:문장|자)\s*(?:이상|넘게|초과)/);
  const maxCount = text.match(/(?:최대\s*)?(\d+)\s*(?:문장|자)\s*(?:이내|이하|내외)/);
  if (minCount && maxCount) {
    return Number(minCount[1]) > Number(maxCount[1]) ? 'mixed' : 'min';
  }
  if (max && min) return 'mixed';
  if (max) return 'max';
  if (min) return 'min';
  return null;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function ruleId(scope: string, index: number): string {
  return `${scope}-rule-${index}`;
}

function conflictKey(a: string, b: string): [string, string] {
  return a <= b ? [a, b] : [b, a];
}

function textConflict(a: string, b: string): boolean {
  if (!a || !b) return false;
  const aLength = lengthDirection(a);
  const bLength = lengthDirection(b);
  // Two rules that both mention a length bound agree even if one also asks for
  // sufficient evidence; only a pure maximum vs a pure minimum conflict.
  const lengthConflict =
    (aLength === 'max' && bLength === 'min') ||
    (aLength === 'min' && bLength === 'max') ||
    (aLength === 'mixed' && bLength !== null) ||
    (bLength === 'mixed' && aLength !== null);
  const toneConflict =
    (TONE_POLITE_RE.test(a) && TONE_CONCISE_RE.test(b)) ||
    (TONE_POLITE_RE.test(b) && TONE_CONCISE_RE.test(a));
  return lengthConflict || toneConflict;
}

/**
 * Single deterministic rule hierarchy shared by prompts, UI, and model adapters.
 * Model choice is intentionally absent so every provider receives the same lines.
 */
export function analyzeRuleApplicationPlan(params: {
  reportConfig: ReportConfig;
  caseRules?: readonly string[];
  policy?: 'clinical' | 'strict';
}): RuleApplicationPlan {
  const { reportConfig, caseRules = [], policy = 'clinical' } = params;
  const applied: AppliedRuleStatus[] = [];
  const notApplied: NotAppliedRuleStatus[] = [];
  const conflicts: RuleConflictStatus[] = [];

  applied.push({
    id: 'clinical-fact-preservation',
    text: '원문의 약물·용량·날짜·검사값·인과성 등급·불확실성을 보존한다.',
    scope: 'clinical_facts',
    source: 'system',
    priority: 0,
  });
  applied.push({
    id: 'safety-engine',
    text: policy === 'strict'
      ? '안전성 규칙 엔진의 보수적 판정과 확인 필요 경고를 우선한다.'
      : 'WHO-UMC·KAERS·CTCAE와 앱의 안전성 가드를 우선한다.',
    scope: 'safety_engine',
    source: 'system',
    priority: 1,
  });

  const profile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const profileRules = Array.from(new Set(
    (reportConfig.activeEvaluationStyleRules ?? profile?.styleRules ?? [])
      .map(clean)
      .filter(Boolean),
  ));
  const profileCriteria = (
    reportConfig.activeEvaluationCriteria !== undefined
      ? reportConfig.activeEvaluationCriteria
      : profile?.criteria ?? ''
  ).trim();
  profileRules.forEach((text, index) => {
    const unsafeReason = getUnsafeRuleReason(text);
    if (unsafeReason) {
      notApplied.push({
        id: ruleId('profile', index),
        text,
        scope: 'profile',
        reason: `안전성 규칙이 우선함 · ${unsafeReason}`,
      });
      return;
    }
    applied.push({
      id: ruleId('profile', index),
      text,
      scope: 'profile',
      source: 'profile',
      priority: 2,
    });
  });
  // Profile criteria are the evaluation decision basis, not style instructions,
  // so the unsafe-expression filter intentionally does not remove them.
  if (profileCriteria) {
    applied.push({
      id: 'profile-criteria',
      text: profileCriteria,
      scope: 'profile',
      source: 'profile',
      priority: 2,
    });
  }

  const caseApplied = Array.from(new Set(caseRules.map(clean).filter(Boolean)));
  caseApplied.forEach((text, index) => {
    const unsafeReason = getUnsafeRuleReason(text);
    if (unsafeReason) {
      notApplied.push({
        id: ruleId('case', index),
        text,
        scope: 'case',
        reason: `안전성 규칙이 우선함 · ${unsafeReason}`,
      });
      return;
    }
    applied.push({
      id: ruleId('case', index),
      text,
      scope: 'profile',
      source: 'case',
      priority: 2,
    });
  });

  reportConfig.customRules.forEach((rule, index) => {
    const text = clean(rule.text);
    if (!text) return;
    if (!rule.enabled) {
      notApplied.push({
        id: rule.id || ruleId('global', index),
        text,
        scope: 'global',
        reason: '사용자 지정 해제',
      });
      return;
    }
    const unsafeReason = getUnsafeRuleReason(text);
    if (unsafeReason) {
      notApplied.push({
        id: rule.id || ruleId('global', index),
        text,
        scope: 'global',
        reason: `안전성 규칙이 우선함 · ${unsafeReason}`,
      });
      return;
    }
    applied.push({
      id: rule.id || ruleId('global', index),
      text,
      scope: 'global',
      source: 'global',
      priority: 3,
    });
  });

  const profileApplied = applied.filter((item) => item.scope === 'profile');
  const globalApplied = applied.filter((item) => item.scope === 'global');
  const compare = (
    higher: RuleApplicationScope,
    lower: RuleApplicationScope,
    higherRules: AppliedRuleStatus[],
    lowerRules: AppliedRuleStatus[],
  ) => {
    higherRules.forEach((high, highIndex) => {
      lowerRules.forEach((low, lowIndex) => {
        if (!textConflict(high.text, low.text)) return;
        conflicts.push({
          id: `${higher}-vs-${lower}:${highIndex}:${lowIndex}`,
          higherScope: higher,
          lowerScope: lower,
          ruleIds: conflictKey(high.id, low.id),
          reason: `${RULE_SCOPE_LABELS[higher]} 규칙을 우선하고 ${RULE_SCOPE_LABELS[lower]} 규칙은 충돌 항목에 적용하지 않습니다.`,
        });
      });
    });
  };
  compare('profile', 'global', profileApplied, globalApplied);
  compare('safety_engine', 'profile', applied.filter((item) => item.scope === 'safety_engine'), applied.filter((item) => item.scope === 'profile'));
  compare('safety_engine', 'global', applied.filter((item) => item.scope === 'safety_engine'), applied.filter((item) => item.scope === 'global'));
  compare('clinical_facts', 'profile', applied.filter((item) => item.scope === 'clinical_facts'), applied.filter((item) => item.scope === 'profile'));
  compare('clinical_facts', 'global', applied.filter((item) => item.scope === 'clinical_facts'), applied.filter((item) => item.scope === 'global'));

  // A conflict must remove the lower rule from the active instruction list.
  // Leaving it in both "applied" and "not applied" would send the model the
  // exact instruction the UI says was outranked.
  const conflictingLowerIds = new Set<string>();
  for (const conflict of conflicts) {
    const lowerRule = applied.find(
      (item) => item.scope === conflict.lowerScope && conflict.ruleIds.includes(item.id),
    );
    if (!lowerRule || conflictingLowerIds.has(lowerRule.id)) continue;
    conflictingLowerIds.add(lowerRule.id);
    if (!notApplied.some((item) => item.id === lowerRule.id)) {
      notApplied.push({
        id: lowerRule.id,
        text: lowerRule.text,
        scope: lowerRule.scope === 'profile' ? 'profile' : 'global',
        reason: `상위 ${RULE_SCOPE_LABELS[conflict.higherScope]} 규칙과 충돌 · ${RULE_SCOPE_LABELS[conflict.higherScope]} 규칙을 우선함`,
      });
    }
  }
  const effectiveApplied = applied.filter((item) => !conflictingLowerIds.has(item.id));

  const modelContextLines = [
    '[규칙 적용 우선순위]',
    ...RULE_PRECEDENCE.map((scope, index) => `${index + 1}. ${scope}`),
    '[적용할 규칙]',
    ...effectiveApplied.map((item) => `- [${item.scope}] ${item.text}`),
    ...(conflicts.length > 0
      ? ['[규칙 충돌]', ...conflicts.map((item) => `- ${item.reason}`)]
      : []),
  ];

  return {
    priority: RULE_PRECEDENCE,
    applied: effectiveApplied,
    notApplied,
    conflicts,
    modelContextLines,
    signature: modelContextLines.join('\n'),
  };
}

export function sameRuleApplicationForModels(plans: readonly RuleApplicationPlan[]): boolean {
  if (plans.length < 2) return true;
  return plans.every((plan) => plan.signature === plans[0].signature);
}

export function buildRuleApplicationPrompt(plan: RuleApplicationPlan): string {
  return [
    '[사용자 규칙 적용 계층 — 반드시 이 순서를 따른다]',
    '임상 사실 보존 > 안전성/규칙 엔진 > 문서별 규칙 > 공통 스타일 규칙',
    ...plan.modelContextLines.filter((line) => line !== '[적용하지 않는 규칙]'),
    '- 어떤 스타일 규칙도 약물·용량·날짜·검사값·인과성 등급·불확실성이나 안전성 판정을 변경할 수 없다.',
  ].join('\n');
}
