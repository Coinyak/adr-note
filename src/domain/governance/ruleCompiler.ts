import type { PolicyMode, ReportConfig } from '../../types/adr';
import {
  GOVERNANCE_PRIORITY,
  GOVERNANCE_SCOPE_LABELS,
  type CompiledRule,
  type CompiledRuleConflict,
  type CompiledRuleSet,
  type CompiledSlot,
  type EvaluationPromptSettings,
  type GovernanceConflictAxis,
  type GovernanceScope,
  type GovernanceSlot,
  type NotAppliedCompiledRule,
  type RuleCompilerInput,
  type ShadowedCompiledRule,
  type UnmeetableRuleCombination,
} from '../../types/governance';
import { getActiveEvaluationProfile } from '../../utils/reportConfig';
export type { CompiledRuleSet } from '../../types/governance';
import {
  classifySlotValues,
  detectRuleConflicts,
  detectRuleConflictsWithin,
  getTier1SafetyReason,
  isExtremeLengthRestriction,
  lengthDirection,
} from './ruleConflicts';

const WRITING_FORMAT_TEXT: Record<string, string> = {
  emr_extract: 'EMR 발췌·정리',
  timeline: '시간순',
  prose: '문단형',
  custom: '사용자 지정 서식',
};
const WRITING_LENGTH_TEXT: Record<string, string> = {
  short: '짧게',
  standard: '기본',
  detailed: '자세히',
};
const EXTRACTION_SCOPE_TEXT: Record<string, string> = {
  core_adr_focused: '핵심 ADR 중심',
  balanced: '균형',
  comprehensive_raw: '원문 포괄 보존',
};
const SLOT_ORDER: readonly GovernanceSlot[] = [
  'structure',
  'toneEnding',
  'length',
  'toolMention',
  'opinionSections',
  'extractionScope',
  'languageStyle',
];

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function uniqueRules(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of texts) {
    const value = clean(raw);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function ruleId(scope: GovernanceScope, index: number): string {
  return `${scope}-rule-${index}`;
}

function sourceForScope(scope: GovernanceScope): CompiledRule['source'] {
  if (scope === 'case') return 'case';
  if (scope === 'profile') return 'profile';
  if (scope === 'writing_settings') return 'writing';
  if (scope === 'global') return 'global';
  if (scope === 'fallback') return 'fallback';
  return 'system';
}

function defaultSlots(input: RuleCompilerInput): Record<GovernanceSlot, string> {
  const { reportConfig, writingSettings } = input;
  const format = writingSettings?.format ?? 'timeline';
  const detailStyle = reportConfig.detailStyle;
  const structure = format === 'prose' || (detailStyle === 'prose' && format !== 'emr_extract')
    ? '자연스러운 한국어 서술형 줄글 문단'
    : format === 'emr_extract'
      ? 'EMR 발췌·정리 형식'
      : format === 'custom'
        ? '사용자 지정 서식'
        : '시각·날짜가 드러나는 시간순 임상 경과 정리(핵심 경과 요약 + 투약·이상반응 타임라인)';
  const ending = writingSettings?.toneEnding ?? reportConfig.ending;
  const toneEnding = ending === 'polite'
    ? '검토의견 문체는 자연스럽고 정중한 임상 서술문(예: ~보입니다, ~판단됩니다, ~권고합니다)으로 통일한다.'
    : '검토의견 문체는 지나치게 끊어지는 개조식/보고체 단편을 피하고, 자연스럽게 이어지는 임상 서술문(예: ~하였다, ~보인다, ~판단된다)으로 작성한다.';
  const length = writingSettings?.length === 'short'
    ? '핵심 사실을 빠뜨리지 않는 간결한 초안을 작성합니다.'
    : writingSettings?.length === 'detailed'
      ? '입력에서 확인된 경과와 세부 사실을 충실하게 정리합니다.'
      : '중복을 줄이고 확인된 사실을 읽기 쉽게 정리합니다.';
  const evalSettings = resolveEvaluationPromptSettings(reportConfig);
  const enabledParts = OPINION_PART_DEFS
    .filter(([key]) => evalSettings.opinionParts[key])
    .map(([, label]) => label);
  const opinionSections = enabledParts.length > 0
    ? `검토의견 구성: ${enabledParts.join(', ')} 항목을 포함하고 비활성 항목은 서술하지 않는다.`
    : '검토의견에 별도 구성 항목을 강제하지 않는다.';
  const hasEvalTools = Object.values(evalSettings.evalTools).some(Boolean);
  return {
    structure,
    toneEnding,
    length,
    // 활성 평가 도구가 있으면 약어 생략 폴백 대신 도구 이름을 자연스럽게 연결한다.
    toolMention: hasEvalTools
      ? '평가 도구 이름(WHO-UMC·한국형·Naranjo·CTCAE)을 필요한 곳에 자연스럽게 연결한다. JSON의 causality.who 형식은 유지한다.'
      : '판정 도구 약어 없이 등급과 근거를 자연스럽게 연결한다. JSON의 causality.who 형식은 유지한다.',
    opinionSections,
    extractionScope: `추출 범위: ${EXTRACTION_SCOPE_TEXT[writingSettings?.extractionScope ?? 'balanced']}`,
    languageStyle: writingSettings?.languageStyle === 'concise_report'
      ? '한국어 보고체로 핵심 위주로 서술한다.'
      : '한국어로 자연스럽게 이어지는 임상 서술문으로 작성한다.',
  };
}

export const OPINION_PART_DEFS: ReadonlyArray<readonly [keyof ReportConfig['opinionParts'], string]> = [
  ['clinical', '임상 경과·인과성 서술'],
  ['concomDiff', '병용약·대체원인 감별'],
  ['literature', '문헌·허가사항 근거'],
  ['causality', '공식 인과성 평가 결과'],
  ['severity', '중대성·CTCAE 중증도'],
  ['rechallenge', '재투여·중단 후 경과'],
];

export const EVAL_TOOL_DEFS: ReadonlyArray<readonly [keyof ReportConfig['evalTools'], string]> = [
  ['who', 'WHO-UMC 6범주'],
  ['kor', '한국형 v2.0'],
  ['naranjo', 'Naranjo'],
  ['ctcae', 'NCI CTCAE v6.0'],
];

export function resolveEvaluationPromptSettings(reportConfig: ReportConfig): EvaluationPromptSettings {
  // 평가 방식 적용·편집 시 App이 프로필 값을 reportConfig에 동기화하므로
  // 현재 reportConfig의 평가 도구·검토의견 구성 6종을 그대로 신뢰한다.
  return {
    evalTools: { ...reportConfig.evalTools },
    opinionParts: { ...reportConfig.opinionParts },
  };
}

/** 평가 도구·검토의견 구성 6종을 리뷰 AI 프롬프트에 빠짐없이 반영한다. */
export function buildEvaluationPromptBlock(
  reportConfig: ReportConfig,
  opts?: { skipOpinionParts?: boolean },
): string {
  const { evalTools, opinionParts } = resolveEvaluationPromptSettings(reportConfig);
  const enabledTools = EVAL_TOOL_DEFS.filter(([key]) => evalTools[key]).map(([, label]) => label);
  const disabledTools = EVAL_TOOL_DEFS.filter(([key]) => !evalTools[key]).map(([, label]) => label);
  const enabledParts = OPINION_PART_DEFS.filter(([key]) => opinionParts[key]).map(([, label]) => label);
  const disabledParts = OPINION_PART_DEFS.filter(([key]) => !opinionParts[key]).map(([, label]) => label);
  return [
    '[평가 도구 · 검토의견 구성 — 현재 사용자 설정]',
    enabledTools.length > 0
      ? `- 사용할 평가 도구: ${enabledTools.join(', ')}. 각 도구를 실제 근거로 평가해 해당 필드와 검토의견에 반영한다.`
      : '- 사용할 평가 도구가 지정되지 않았다. 도구를 강제하지 말고 원문 근거 중심으로 서술한다.',
    disabledTools.length > 0
      ? `- 사용하지 않는 평가 도구: ${disabledTools.join(', ')}. 해당 척도 평가를 강제하거나 미평가 사유를 임의로 지어내지 않는다.`
      : '',
    ...(opts?.skipOpinionParts
      ? []
      : [
          enabledParts.length > 0
            ? `- 검토의견에 포함할 구성: ${enabledParts.join(', ')}.`
            : '- 검토의견에 별도 구성 항목을 강제하지 않는다.',
          disabledParts.length > 0
            ? `- 검토의견에서 서술하지 않을 구성: ${disabledParts.join(', ')}.`
            : '',
        ]),
  ].filter(Boolean).join('\n');
}

/** 사용자 규칙·프로필·쓰기 설정을 단일 우선순위로 컴파일한다. */
export function compileRules(input: RuleCompilerInput): CompiledRuleSet {
  const { reportConfig, caseRules = [], policy = 'clinical', writingSettings, patientNames = [] } = input;
  const applied: CompiledRule[] = [];
  const notApplied: NotAppliedCompiledRule[] = [];
  const conflicts: CompiledRuleConflict[] = [];
  const shadowedRules: ShadowedCompiledRule[] = [];
  const unmeetable: UnmeetableRuleCombination[] = [];

  // P0 / P1 — Tier 1 불변 계층
  applied.push({
    id: 'tier1-safety',
    text: '원문의 약물·용량·날짜·검사값·인과성 등급·불확실성을 보존한다.',
    scope: 'tier1_safety',
    source: 'system',
    priority: 0,
  });
  applied.push({
    id: 'tier1-guideline',
    text: policy === 'strict'
      ? 'WHO-UMC·한국형 v2.0·Naranjo·NCI CTCAE v6.0·ICH E2B(R3)·법정 SAE 공식 기준과 교차검증 결과 및 보수적 안전성 경고를 우선한다.'
      : 'WHO-UMC·한국형 v2.0·Naranjo·NCI CTCAE v6.0·ICH E2B(R3)·법정 SAE 공식 기준과 교차검증 결과를 우선한다.',
    scope: 'tier1_guideline',
    source: 'system',
    priority: 1,
  });

  const addUserRule = (
    scope: GovernanceScope,
    text: string,
    index: number,
    idPrefix: string = scope,
  ) => {
    const value = clean(text);
    const unsafe = getTier1SafetyReason(value, patientNames);
    if (unsafe) {
      const unsafeId = `${idPrefix}-${index}`;
      notApplied.push({
        id: unsafeId,
        text: value,
        scope,
        reason: `안전성 규칙이 우선함 · ${unsafe}`,
      });
      conflicts.push({
        id: `tier1_safety-vs-${scope}:${index}`,
        axis: 'tier1_safety',
        higherScope: 'tier1_safety',
        lowerScope: scope,
        ruleIds: ['tier1-safety', unsafeId],
        reason: `Tier 1 안전 규칙을 우선하고 ${GOVERNANCE_SCOPE_LABELS[scope]} 규칙은 적용하지 않습니다(${unsafe}).`,
      });
      return;
    }
    applied.push({
      id: scope === 'case' ? ruleId('case', index) : `${idPrefix}-${index}`,
      text: value,
      scope,
      source: sourceForScope(scope),
      priority: GOVERNANCE_PRIORITY.indexOf(scope),
    });
  };

  // P2 — 이번 보고서 한정 규칙 (caseRules)
  uniqueRules(caseRules).forEach((text, index) => addUserRule('case', text, index, 'case'));

  // P3 — 활성 평가 방식 프로필: styleRules + criteria(등급 고정 안전필터 적용)
  const profile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const profileRules = uniqueRules(
    reportConfig.activeEvaluationStyleRules ?? profile?.styleRules ?? [],
  );
  profileRules.forEach((text, index) => addUserRule('profile', text, index, 'profile'));
  const profileCriteria = (
    reportConfig.activeEvaluationCriteria !== undefined
      ? reportConfig.activeEvaluationCriteria
      : profile?.criteria ?? ''
  ).trim();
  if (profileCriteria) {
    const unsafe = getTier1SafetyReason(profileCriteria, patientNames);
    if (unsafe) {
      notApplied.push({
        id: 'profile-criteria',
        text: profileCriteria,
        scope: 'profile',
        reason: `안전성 규칙이 우선함 · ${unsafe}`,
      });
      conflicts.push({
        id: 'tier1_safety-vs-profile:criteria',
        axis: 'tier1_safety',
        higherScope: 'tier1_safety',
        lowerScope: 'profile',
        ruleIds: ['tier1-safety', 'profile-criteria'],
        reason: `Tier 1 안전 규칙을 우선하고 평가 방식 기준은 적용하지 않습니다(${unsafe}).`,
      });
    } else {
      applied.push({
        id: 'profile-criteria',
        text: profileCriteria,
        scope: 'profile',
        source: 'profile',
        priority: GOVERNANCE_PRIORITY.indexOf('profile'),
      });
    }
  }

  // P4 — 쓰기 설정 (추출 범위·서식·분량·문체·추가 지시)
  const writingRules: string[] = [];
  if (writingSettings) {
    if (writingSettings.extractionScope) {
      writingRules.push(`추출 범위: ${EXTRACTION_SCOPE_TEXT[writingSettings.extractionScope]}`);
    }
    if (writingSettings.format) {
      writingRules.push(`글 구성 ${WRITING_FORMAT_TEXT[writingSettings.format] ?? writingSettings.format}`);
    }
    if (writingSettings.length) {
      writingRules.push(`분량 ${WRITING_LENGTH_TEXT[writingSettings.length] ?? writingSettings.length}`);
    }
    if (writingSettings.toneEnding) {
      writingRules.push(writingSettings.toneEnding === 'polite' ? '문체 존댓말' : '문체 간결 보고체');
    }
    if (writingSettings.instructions?.trim()) {
      writingRules.push(writingSettings.instructions.trim());
    }
  }
  uniqueRules(writingRules).forEach((text, index) =>
    addUserRule('writing_settings', text, index, 'writing'),
  );

  // P5 — 공통 작성 규칙
  (reportConfig.customRules ?? []).forEach((rule, index) => {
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
    addUserRule('global', text, index, rule.id || ruleId('global', index));
  });

  // 7축 충돌 탐지: 상위 Tier가 하위 Tier의 반대 규칙을 제거한다.
  const conflictingLower = new Set<string>();
  const scopeRules = (scope: GovernanceScope) =>
    applied
      .filter((item) => item.scope === scope)
      .map((item) => ({ id: item.id, text: item.text, scope: item.scope, priority: item.priority }));
  for (let hi = 0; hi < GOVERNANCE_PRIORITY.length; hi += 1) {
    for (let li = hi + 1; li < GOVERNANCE_PRIORITY.length; li += 1) {
      const highScope = GOVERNANCE_PRIORITY[hi];
      const lowScope = GOVERNANCE_PRIORITY[li];
      if (highScope === 'fallback' || lowScope === 'fallback') continue;
      const highRules = scopeRules(highScope);
      const lowRules = scopeRules(lowScope);
      if (highRules.length === 0 || lowRules.length === 0) continue;
      const detected = detectRuleConflicts(
        highRules,
        lowRules,
        GOVERNANCE_SCOPE_LABELS[highScope],
        GOVERNANCE_SCOPE_LABELS[lowScope],
      );
      for (const conflict of detected) {
        const highIndex = highRules.findIndex((rule) => rule.id === conflict.higherId);
        const lowIndex = lowRules.findIndex((rule) => rule.id === conflict.lowerId);
        const lowRule = lowRules[lowIndex];
        conflicts.push({
          id: `${highScope}-vs-${lowScope}:${highIndex}:${lowIndex}`,
          axis: conflict.axis as GovernanceConflictAxis,
          higherScope: highScope,
          lowerScope: lowScope,
          ruleIds: conflict.higherId <= conflict.lowerId
            ? [conflict.higherId, conflict.lowerId]
            : [conflict.lowerId, conflict.higherId],
          reason: conflict.reason,
        });
        conflictingLower.add(lowRule.id);
        if (!notApplied.some((item) => item.id === lowRule.id)) {
          notApplied.push({
            id: lowRule.id,
            text: lowRule.text,
            scope: lowScope,
            reason: `상위 ${GOVERNANCE_SCOPE_LABELS[highScope]} 규칙과 충돌 · ${GOVERNANCE_SCOPE_LABELS[highScope]} 규칙을 우선함`,
          });
        }
      }
    }
  }

  // 같은 계층 내부 모순: 같은 목록의 두 규칙이 반대 값을 요구하면 둘 다 적용하지 않는다.
  for (const scope of GOVERNANCE_PRIORITY) {
    if (scope === 'tier1_safety' || scope === 'tier1_guideline' || scope === 'fallback') continue;
    const candidates = scopeRules(scope).filter((rule) => !conflictingLower.has(rule.id));
    if (candidates.length < 2) continue;
    const detected = detectRuleConflictsWithin(candidates, GOVERNANCE_SCOPE_LABELS[scope]);
    for (const conflict of detected) {
      conflicts.push({
        id: `same-${scope}:${conflict.higherId}:${conflict.lowerId}`,
        axis: conflict.axis as GovernanceConflictAxis,
        higherScope: scope,
        lowerScope: scope,
        ruleIds: conflict.higherId <= conflict.lowerId
          ? [conflict.higherId, conflict.lowerId]
          : [conflict.lowerId, conflict.higherId],
        reason: conflict.reason,
      });
      for (const id of [conflict.higherId, conflict.lowerId]) {
        conflictingLower.add(id);
        const rule = candidates.find((item) => item.id === id);
        if (rule && !notApplied.some((item) => item.id === id)) {
          notApplied.push({
            id,
            text: rule.text,
            scope,
            reason: '같은 목록의 다른 규칙과 상충함',
          });
        }
      }
    }
  }
  const conflictFreeRules = applied.filter((item) => !conflictingLower.has(item.id));

  // 죽은 규칙 탐지: 모든 슬롯이 상위 계층에 의해 가려져 실제로 적용될 슬롯이 없는 하위 규칙을 찾는다.
  const EXPLICIT_LENGTH_CUE_RE = /(?:분량|문장|글자|줄\s*(?:수|이내|이하)|(?:간결|짧게|핵심만)\s*(?:요약|정리)|간결하게\s*요약|짧게\s*작성|상세(?:하게|히)|자세(?:하게|히)|길게\s*(?:쓰|서술|작성)|한\s*문단)/;
  const slotsForShadowing = (text: string): GovernanceSlot[] => {
    const classified = classifySlotValues(text);
    return SLOT_ORDER.filter((slot) => {
      if (classified[slot] === undefined) return false;
      if (slot === 'length') return EXPLICIT_LENGTH_CUE_RE.test(text);
      return true;
    });
  };
  const ruleSlots = new Map<string, GovernanceSlot[]>();
  for (const rule of conflictFreeRules) {
    if (rule.source === 'system' || rule.scope === 'fallback') continue;
    const slotsForRule = slotsForShadowing(rule.text);
    if (slotsForRule.length > 0) ruleSlots.set(rule.id, slotsForRule);
  }
  const slotOwners = new Map<GovernanceSlot, GovernanceScope>();
  for (const slot of SLOT_ORDER) {
    for (const scope of GOVERNANCE_PRIORITY) {
      if (scope === 'tier1_safety' || scope === 'tier1_guideline' || scope === 'fallback') continue;
      if (conflictFreeRules.some((rule) => rule.scope === scope && ruleSlots.get(rule.id)?.includes(slot))) {
        slotOwners.set(slot, scope);
        break;
      }
    }
  }
  const shadowedIds = new Set<string>();
  for (const rule of conflictFreeRules) {
    if (rule.source === 'system' || rule.scope === 'fallback') continue;
    const slotsForRule = ruleSlots.get(rule.id);
    if (!slotsForRule?.length) continue;
    const rulePriority = GOVERNANCE_PRIORITY.indexOf(rule.scope);
    let shadowedBy: GovernanceScope | null = null;
    let fullyShadowed = true;
    for (const slot of slotsForRule) {
      const owner = slotOwners.get(slot);
      if (!owner || GOVERNANCE_PRIORITY.indexOf(owner) >= rulePriority) {
        fullyShadowed = false;
        break;
      }
      if (!shadowedBy || GOVERNANCE_PRIORITY.indexOf(owner) < GOVERNANCE_PRIORITY.indexOf(shadowedBy)) {
        shadowedBy = owner;
      }
    }
    if (!fullyShadowed || !shadowedBy) continue;
    shadowedIds.add(rule.id);
    shadowedRules.push({
      id: rule.id,
      text: rule.text,
      scope: rule.scope,
      shadowedBy,
      slots: [...slotsForRule],
    });
    if (!notApplied.some((item) => item.id === rule.id)) {
      notApplied.push({
        id: rule.id,
        text: rule.text,
        scope: rule.scope,
        reason: `상위 '${GOVERNANCE_SCOPE_LABELS[shadowedBy]}'에 가려 미적용됨`,
      });
    }
  }
  const activeRules = conflictFreeRules.filter((item) => !shadowedIds.has(item.id));

  // 이행 불가 조합: 극단적 분량 제한과 다수의 검토의견 필수 구성이 동시에 요구되는 경우를 찾는다.
  const mandatoryPartsCount = OPINION_PART_DEFS.filter(([key]) => reportConfig.opinionParts[key]).length;
  if (mandatoryPartsCount >= 5) {
    for (const rule of activeRules) {
      if (rule.source === 'system' || !isExtremeLengthRestriction(rule.text)) continue;
      unmeetable.push({
        ruleId: rule.id,
        ruleText: rule.text,
        reason: `분량 제한과 검토의견 필수 구성 ${mandatoryPartsCount}개가 함께 적용되어 이행하기 어려울 수 있습니다.`,
      });
    }
  }

  // 슬롯 컴파일: P2~P5 사용자 값이 있는 슬롯은 앱 기본 문구를 전혀 방출하지 않는다.
  const defaults = defaultSlots(input);
  const slots: CompiledSlot[] = SLOT_ORDER.map((slot) => {
    for (const scope of GOVERNANCE_PRIORITY) {
      if (scope === 'tier1_safety' || scope === 'tier1_guideline' || scope === 'fallback') continue;
      const matching = activeRules.filter(
        (item) => item.scope === scope && classifySlotValues(item.text)[slot] !== undefined,
      );
      if (matching.length > 0) {
        return {
          slot,
          value: matching.map((item) => item.text).join(' '),
          source: scope,
          priority: GOVERNANCE_PRIORITY.indexOf(scope),
          overridden: true,
        };
      }
    }
    // 쓰기 설정의 추출 범위·문체처럼 명시 필드는 규칙 문구 분류와 무관하게 슬롯 값으로 반영한다.
    if (slot === 'extractionScope' && writingSettings?.extractionScope) {
      return {
        slot,
        value: `추출 범위: ${EXTRACTION_SCOPE_TEXT[writingSettings.extractionScope]}`,
        source: 'writing_settings',
        priority: GOVERNANCE_PRIORITY.indexOf('writing_settings'),
        overridden: true,
      };
    }
    if (slot === 'toneEnding' && writingSettings?.toneEnding) {
      return {
        slot,
        value: writingSettings.toneEnding === 'polite' ? '존댓말로 작성한다.' : '간결 보고체로 작성한다.',
        source: 'writing_settings',
        priority: GOVERNANCE_PRIORITY.indexOf('writing_settings'),
        overridden: true,
      };
    }
    return {
      slot,
      value: defaults[slot],
      source: 'fallback',
      priority: GOVERNANCE_PRIORITY.length - 1,
      overridden: false,
    };
  });

  const promptBlock = buildCompiledRulePrompt({
    priority: GOVERNANCE_PRIORITY,
    applied: activeRules,
    notApplied,
    conflicts,
    slots,
  });

  return {
    priority: GOVERNANCE_PRIORITY,
    applied: activeRules,
    notApplied,
    conflicts,
    shadowedRules,
    unmeetable,
    slots,
    promptBlock,
    signature: promptBlock,
  };
}

export function buildCompiledRulePrompt(
  compiled: Pick<CompiledRuleSet, 'priority' | 'applied' | 'notApplied' | 'conflicts' | 'slots'>,
): string {
  const slotLines = compiled.slots.map((slot) =>
    `- ${slot.slot} [${slot.source}${slot.overridden ? ' · 사용자 지정' : ' · 앱 폴백'}]: ${slot.value}`,
  );
  return [
    '[규칙 적용 우선순위]',
    ...compiled.priority.map((scope, index) => `${index}. ${scope} — ${GOVERNANCE_SCOPE_LABELS[scope]}`),
    '[적용할 규칙]',
    ...compiled.applied.map((item) => `- [${item.scope}] ${item.text}`),
    ...(compiled.conflicts.length > 0
      ? ['[규칙 충돌]', ...compiled.conflicts.map((item) => `- ${item.reason}`)]
      : []),
    '[슬롯별 적용 값 — 사용자 지정 슬롯은 앱 기본 문구를 대체한다]',
    ...slotLines,
    '- 어떤 스타일 규칙도 약물·용량·날짜·검사값·인과성 등급·불확실성이나 안전성 판정을 변경할 수 없다.',
  ].join('\n');
}

export function resolvePolicy(input: { policy?: PolicyMode }): PolicyMode {
  return input.policy === 'strict' ? 'strict' : 'clinical';
}

export { lengthDirection, classifySlotValues };
