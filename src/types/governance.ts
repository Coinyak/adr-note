import type { PolicyMode, ReportConfig, WritingFormat } from './adr';

/** 축 A: 원문에서 어떤 범위를 추출·보존할지 정하는 사용자 추출 정책. */
export type ExtractionScope = 'core_adr_focused' | 'balanced' | 'comprehensive_raw';

/** 표현·구성 슬롯. 사용자가 값을 지정하면 해당 슬롯의 앱 기본 문구는 방출하지 않는다. */
export type GovernanceSlot =
  | 'detailStructure'
  | 'opinionStructure'
  | 'toneEnding'
  | 'length'
  | 'toolMention'
  | 'opinionSections'
  | 'extractionScope'
  | 'languageStyle';

/** 6단계(폴백 포함 7단계) 단일 규칙 우선순위. */
export type GovernanceScope =
  | 'tier1_safety'
  | 'tier1_guideline'
  | 'case'
  | 'profile'
  | 'writing_settings'
  | 'global'
  | 'fallback';

export type GovernanceConflictAxis =
  | 'tone_ending'
  | 'length_bound'
  | 'format_layout'
  | 'extraction_scope'
  | 'terminology_lang'
  | 'section_inclusion'
  | 'tier1_safety';

export const GOVERNANCE_SCOPE_LABELS: Record<GovernanceScope, string> = {
  tier1_safety: 'Tier 1 · 원문 사실·안전',
  tier1_guideline: 'Tier 1 · 공식 가이드라인',
  case: '이번 보고서 규칙',
  profile: '평가 방식',
  writing_settings: '쓰기 설정',
  global: '공통 규칙',
  fallback: '앱 기본값',
};

export const GOVERNANCE_PRIORITY = [
  'tier1_safety',
  'tier1_guideline',
  'case',
  'profile',
  'writing_settings',
  'global',
  'fallback',
] as const satisfies readonly GovernanceScope[];

export const GOVERNANCE_CONFLICT_AXIS_LABELS: Record<GovernanceConflictAxis, string> = {
  tone_ending: '문장 어미',
  length_bound: '분량 상·하한',
  format_layout: '서식·줄바꿈',
  extraction_scope: '추출 범위',
  terminology_lang: '용어·도구 표기',
  section_inclusion: '섹션 포함·제외',
  tier1_safety: 'Tier 1 안전',
};

export interface ExtractionPolicySettings {
  extractionScope?: ExtractionScope;
  folding?: {
    foldRepeatedVitals?: boolean;
    foldNegativeRos?: boolean;
    foldScheduledOrders?: boolean;
    foldSignatures?: boolean;
  };
  toneEnding?: 'concise' | 'polite';
  presentationFormat?: WritingFormat;
  languageStyle?: 'clinical_prose' | 'concise_report';
}

export type GovernanceRequestScope = 'write' | 'edit' | 'review' | 'question' | 'stepC' | 'chat' | 'settings';

export interface RuleCompilerInput {
  reportConfig: ReportConfig;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  writingSettings?: ExtractionPolicySettings & {
    format?: WritingFormat;
    length?: 'short' | 'standard' | 'detailed';
    instructions?: string;
  };
  patientNames?: readonly string[];
  /** 규칙을 사용할 요청 단계. 다른 단계 전용 규칙은 범위 밖으로 표시한다. */
  requestScope?: GovernanceRequestScope;
}

export interface CompiledSlot {
  slot: GovernanceSlot;
  value: string;
  source: GovernanceScope;
  priority: number;
  overridden: boolean;
}

export interface CompiledRule {
  id: string;
  text: string;
  scope: GovernanceScope;
  source: 'system' | 'case' | 'profile' | 'writing' | 'global' | 'fallback';
  priority: number;
  slot?: GovernanceSlot;
}

export interface CompiledRuleConflict {
  id: string;
  axis: GovernanceConflictAxis;
  higherScope: GovernanceScope;
  lowerScope: GovernanceScope;
  ruleIds: [string, string];
  reason: string;
}

export type NotAppliedRuleCategory =
  | 'disabled'
  | 'out_of_scope'
  | 'safety'
  | 'same_scope_conflict'
  | 'priority_conflict'
  | 'shadowed'
  | 'unmeetable';

export const NOT_APPLIED_CATEGORY_LABELS: Record<NotAppliedRuleCategory, string> = {
  disabled: '비활성',
  out_of_scope: '범위 밖',
  safety: '안전 제한',
  same_scope_conflict: '같은 목록 충돌',
  priority_conflict: '상위 규칙 우선',
  shadowed: '상위 슬롯에 가려짐',
  unmeetable: '동시 이행 불가',
};

export interface NotAppliedCompiledRule {
  id: string;
  text: string;
  scope: GovernanceScope;
  reason: string;
  category?: NotAppliedRuleCategory;
}

export interface ShadowedCompiledRule {
  id: string;
  text: string;
  scope: GovernanceScope;
  shadowedBy: GovernanceScope;
  slots: GovernanceSlot[];
}

export interface UnmeetableRuleCombination {
  ruleId: string;
  ruleText: string;
  reason: string;
}

export interface CompiledRuleSet {
  priority: readonly GovernanceScope[];
  applied: CompiledRule[];
  notApplied: NotAppliedCompiledRule[];
  conflicts: CompiledRuleConflict[];
  shadowedRules: ShadowedCompiledRule[];
  unmeetable: UnmeetableRuleCombination[];
  slots: CompiledSlot[];
  /** 이름이 있는 활성 평가 방식만 프롬프트에 한 번 표시한다. */
  profileName?: string;
  promptBlock: string;
  signature: string;
}

export interface EvaluationPromptSettings {
  evalTools: ReportConfig['evalTools'];
  opinionParts: ReportConfig['opinionParts'];
}
