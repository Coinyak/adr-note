import type { PolicyMode } from '../../types/adr';
import {
  GOVERNANCE_PRIORITY,
  GOVERNANCE_SCOPE_LABELS,
  type CompiledRule,
  type CompiledRuleConflict,
  type CompiledRuleSet,
  type CompiledSlot,
  type GovernanceConflictAxis,
  type GovernanceScope,
  type GovernanceSlot,
  type NotAppliedCompiledRule,
  type RuleCompilerInput,
  type ShadowedCompiledRule,
  type UnmeetableRuleCombination,
} from '../../types/governance';
import { getActiveEvaluationProfile } from '../../utils/reportConfig';
import { outOfScopeReason } from './ruleScope';
import {
  EXTRACTION_SCOPE_TEXT,
  OPINION_PART_DEFS,
  SLOT_ORDER,
  WRITING_FORMAT_TEXT,
  WRITING_LENGTH_TEXT,
  defaultSlots,
} from './ruleDefaults';
export type { CompiledRuleSet } from '../../types/governance';
export {
  EVAL_TOOL_DEFS,
  OPINION_PART_DEFS,
  SLOT_ORDER,
  buildEvaluationPromptBlock,
  resolveEvaluationPromptSettings,
} from './ruleDefaults';
import {
  classifySlotValues,
  detectRuleConflicts,
  detectRuleConflictsWithin,
  getTier1SafetyReason,
  isExtremeLengthRestriction,
  lengthBoundsByUnit,
  lengthDirection,
  type SlotRuleMatch,
} from './ruleConflicts';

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

function describeLengthSlot(texts: readonly string[]): string {
  const joined = texts.join(' ');
  const parts = lengthBoundsByUnit(joined).flatMap(({ min, max, unit }) => [
    ...(max !== undefined ? [`상한 ${max}${unit}`] : []),
    ...(min !== undefined ? [`하한 ${min}${unit}`] : []),
  ]);
  if (parts.length > 0) return parts.join(', ');
  const direction = lengthDirection(joined);
  if (direction === 'max') return '상한 있음';
  if (direction === 'min') return '하한 있음';
  if (direction === 'mixed') return '상·하한 지정';
  return '사용자 지정';
}

/**
 * 슬롯에는 사용자 규칙 원문을 통째로 반복하지 않고 판정된 짧은 값만 담는다.
 * 원문은 `[적용할 규칙]`에 한 번만 전달되므로 긴 평가 기준이 슬롯마다 복제되지 않는다.
 */
function summarizeSlotValue(
  slot: GovernanceSlot,
  matched: ReadonlyArray<{ text: string; classified: SlotRuleMatch }>,
): string {
  const values: string[] = Array.from(new Set(matched.flatMap((item) => {
    const value = item.classified[slot];
    return value === undefined ? [] : [String(value)];
  })));
  switch (slot) {
    case 'detailStructure':
    case 'opinionStructure':
      return values
        .map((value) => (value === 'prose' ? '문단형 줄글' : '개조식·목록형 시간순'))
        .join(', ');
    case 'toneEnding':
      return values
        .map((value) => (value === 'polite' ? '존댓말로 작성한다.' : '간결 보고체로 작성한다.'))
        .join(' ');
    case 'length':
      return describeLengthSlot(matched.map((item) => item.text));
    case 'toolMention':
      return values.includes('suppress')
        ? '판정 도구 약어 없이 등급과 근거를 연결한다. JSON의 causality.who 형식은 유지한다.'
        : '평가 도구 약어를 필요한 곳에 표기한다. JSON의 causality.who 형식은 유지한다.';
    case 'opinionSections':
      return values.includes('exclude')
        ? '사용자 지정대로 검토의견의 해당 구성을 제외한다([적용할 규칙] 참조).'
        : '사용자 지정 검토의견 구성을 포함한다([적용할 규칙] 참조).';
    case 'extractionScope':
      return values
        .map((value) => `추출 범위: ${EXTRACTION_SCOPE_TEXT[value as keyof typeof EXTRACTION_SCOPE_TEXT] ?? value}`)
        .join(', ');
    case 'languageStyle':
      return values
        .map((value) => (value === 'en' ? '영어로 작성한다.' : '한국어로 작성한다.'))
        .join(' ');
    default:
      return values.join(' ');
  }
}

/** 사용자 규칙·프로필·쓰기 설정을 단일 우선순위로 컴파일한다. */
export function compileRules(input: RuleCompilerInput): CompiledRuleSet {
  const { reportConfig, caseRules = [], policy = 'clinical', writingSettings, patientNames = [], requestScope } = input;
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
    const outOfScope = outOfScopeReason(value, requestScope);
    if (outOfScope) {
      notApplied.push({
        id: `${idPrefix}-${index}`,
        text: value,
        scope,
        reason: outOfScope,
        category: 'out_of_scope',
      });
      return;
    }
    const unsafe = getTier1SafetyReason(value, patientNames);
    if (unsafe) {
      const unsafeId = `${idPrefix}-${index}`;
      notApplied.push({
        id: unsafeId,
        text: value,
        scope,
        reason: `안전성 규칙이 우선함 · ${unsafe}`,
        category: 'safety',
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
    const outOfScope = outOfScopeReason(profileCriteria, requestScope);
    if (outOfScope) {
      notApplied.push({
        id: 'profile-criteria',
        text: profileCriteria,
        scope: 'profile',
        reason: outOfScope,
        category: 'out_of_scope',
      });
    } else {
      const unsafe = getTier1SafetyReason(profileCriteria, patientNames);
      if (unsafe) {
        notApplied.push({
          id: 'profile-criteria',
          text: profileCriteria,
          scope: 'profile',
          reason: `안전성 규칙이 우선함 · ${unsafe}`,
          category: 'safety',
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
        category: 'disabled',
      });
      return;
    }
    addUserRule('global', text, index, rule.id || ruleId('global', index));
  });

  // 7축 충돌 탐지: 상위 Tier가 먼저 같은 목록 내부 모순을 정리한 뒤 하위 Tier의 반대 규칙을 제거한다.
  const conflictingLower = new Set<string>();
  const allScopeRules = (scope: GovernanceScope) =>
    applied
      .filter((item) => item.scope === scope)
      .map((item) => ({ id: item.id, text: item.text, scope: item.scope, priority: item.priority }));
  const activeScopeRules = (scope: GovernanceScope) =>
    allScopeRules(scope).filter((item) => !conflictingLower.has(item.id));
  for (let hi = 0; hi < GOVERNANCE_PRIORITY.length; hi += 1) {
    const highScope = GOVERNANCE_PRIORITY[hi];
    if (highScope === 'tier1_safety' || highScope === 'tier1_guideline' || highScope === 'fallback') continue;
    const highAll = allScopeRules(highScope);
    const highRules = activeScopeRules(highScope);
    if (highRules.length >= 2) {
      const detected = detectRuleConflictsWithin(highRules, GOVERNANCE_SCOPE_LABELS[highScope]);
      for (const conflict of detected) {
        conflicts.push({
          id: `same-${highScope}:${conflict.higherId}:${conflict.lowerId}`,
          axis: conflict.axis as GovernanceConflictAxis,
          higherScope: highScope,
          lowerScope: highScope,
          ruleIds: conflict.higherId <= conflict.lowerId
            ? [conflict.higherId, conflict.lowerId]
            : [conflict.lowerId, conflict.higherId],
          reason: conflict.reason,
        });
        for (const id of [conflict.higherId, conflict.lowerId]) {
          conflictingLower.add(id);
          const rule = highRules.find((item) => item.id === id);
          if (rule && !notApplied.some((item) => item.id === id)) {
            notApplied.push({
              id,
              text: rule.text,
              scope: highScope,
              reason: '같은 목록의 다른 규칙과 상충함',
              category: 'same_scope_conflict',
            });
          }
        }
      }
    }
    const survivingHigh = activeScopeRules(highScope);
    if (survivingHigh.length === 0) continue;
    for (let li = hi + 1; li < GOVERNANCE_PRIORITY.length; li += 1) {
      const lowScope = GOVERNANCE_PRIORITY[li];
      if (lowScope === 'fallback') continue;
      const lowAll = allScopeRules(lowScope);
      const lowRules = activeScopeRules(lowScope);
      if (lowRules.length === 0) continue;
      const detected = detectRuleConflicts(
        survivingHigh,
        lowRules,
        GOVERNANCE_SCOPE_LABELS[highScope],
        GOVERNANCE_SCOPE_LABELS[lowScope],
      );
      for (const conflict of detected) {
        const highIndex = highAll.findIndex((rule) => rule.id === conflict.higherId);
        const lowIndex = lowAll.findIndex((rule) => rule.id === conflict.lowerId);
        const lowRule = lowAll[lowIndex];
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
            category: 'priority_conflict',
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
  const hasExtraInstruction = (text: string, slots: GovernanceSlot[]): boolean => {
    if (slots.length === 0) return false;
    const clauses = text
      .split(/(?:\r?\n|[.;]+|\s+(?:쓰고|작성하고|하고|쓰며|작성하며|하며|이며|이고|되고|두고|유지하고|포함하고|제외하고|빼고|넣고)\s+)/)
      .map(clean)
      .filter(Boolean);
    if (clauses.length <= 1) return false;
    return clauses.some((clause) => Object.keys(classifySlotValues(clause)).length === 0);
  };
  const shadowedIds = new Set<string>();
  for (const rule of conflictFreeRules) {
    if (rule.source === 'system' || rule.scope === 'fallback') continue;
    const slotsForRule = ruleSlots.get(rule.id);
    if (!slotsForRule?.length || hasExtraInstruction(rule.text, slotsForRule)) continue;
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
        category: 'shadowed',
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
  const writingRuleActive = (text: string) =>
    activeRules.some((rule) => rule.scope === 'writing_settings' && rule.text === clean(text));
  const slots: CompiledSlot[] = SLOT_ORDER.map((slot) => {
    for (const scope of GOVERNANCE_PRIORITY) {
      if (scope === 'tier1_safety' || scope === 'tier1_guideline' || scope === 'fallback') continue;
      const matching = activeRules
        .filter((item) => item.scope === scope)
        .map((item) => ({ text: item.text, classified: classifySlotValues(item.text) }))
        .filter((item) => item.classified[slot] !== undefined);
      if (matching.length > 0) {
        return {
          slot,
          value: summarizeSlotValue(slot, matching),
          source: scope,
          priority: GOVERNANCE_PRIORITY.indexOf(scope),
          overridden: true,
        };
      }
    }
    // 쓰기 설정의 추출 범위·문체처럼 명시 필드는 충돌로 제외되지 않은 경우에만 슬롯 값으로 반영한다.
    if (slot === 'extractionScope' && writingSettings?.extractionScope) {
      const ruleText = `추출 범위: ${EXTRACTION_SCOPE_TEXT[writingSettings.extractionScope]}`;
      if (writingRuleActive(ruleText)) {
        return {
          slot,
          value: ruleText,
          source: 'writing_settings',
          priority: GOVERNANCE_PRIORITY.indexOf('writing_settings'),
          overridden: true,
        };
      }
    }
    if (slot === 'toneEnding' && writingSettings?.toneEnding) {
      const ruleText = writingSettings.toneEnding === 'polite' ? '문체 존댓말' : '문체 간결 보고체';
      if (writingRuleActive(ruleText)) {
        return {
          slot,
          value: writingSettings.toneEnding === 'polite' ? '존댓말로 작성한다.' : '간결 보고체로 작성한다.',
          source: 'writing_settings',
          priority: GOVERNANCE_PRIORITY.indexOf('writing_settings'),
          overridden: true,
        };
      }
    }
    return {
      slot,
      value: defaults[slot],
      source: 'fallback',
      priority: GOVERNANCE_PRIORITY.length - 1,
      overridden: false,
    };
  });

  const activeProfile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const profileName = activeProfile
    ? reportConfig.activeEvaluationProfileName?.trim() || activeProfile.name
    : '';
  const promptBlock = buildCompiledRulePrompt({
    priority: GOVERNANCE_PRIORITY,
    applied: activeRules,
    notApplied,
    conflicts,
    slots,
    ...(profileName ? { profileName } : {}),
  });

  return {
    priority: GOVERNANCE_PRIORITY,
    applied: activeRules,
    notApplied,
    conflicts,
    shadowedRules,
    unmeetable,
    slots,
    ...(profileName ? { profileName } : {}),
    promptBlock,
    signature: promptBlock,
  };
}

export function buildCompiledRulePrompt(
  compiled: Pick<CompiledRuleSet, 'priority' | 'applied' | 'notApplied' | 'conflicts' | 'slots' | 'profileName'>,
): string {
  const slotLines = compiled.slots.map((slot) =>
    `- ${slot.slot} [${slot.source}${slot.overridden ? ' · 사용자 지정' : ' · 앱 폴백'}]: ${slot.value}`,
  );
  // 활성 평가 방식 기준은 Tier 1 안전 필터를 통과한 경우에만 한 번 출력한다.
  // `[적용할 규칙]` 목록에서는 같은 문장을 반복하지 않는다.
  const profileRule = compiled.applied.find((item) => item.id === 'profile-criteria');
  const showProfileBlock = Boolean(profileRule && compiled.profileName?.trim());
  const appliedLines = compiled.applied
    .filter((item) => !(showProfileBlock && item.id === 'profile-criteria'))
    .map((item) => `- [${item.scope}] ${item.text}`);
  return [
    '[규칙 적용 우선순위]',
    ...compiled.priority.map((scope, index) => `${index}. ${scope} — ${GOVERNANCE_SCOPE_LABELS[scope]}`),
    '[적용할 규칙]',
    ...appliedLines,
    ...(showProfileBlock && profileRule
      ? [`[선택한 평가 방식: ${compiled.profileName}]\n${profileRule.text}`]
      : []),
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
