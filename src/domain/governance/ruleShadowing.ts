import { GOVERNANCE_PRIORITY, type GovernanceScope, type GovernanceSlot } from '../../types/governance';
import { classifySlotValues } from './ruleConflicts';
import { SLOT_ORDER } from './ruleDefaults';

type ScopedRule = { text: string; scope: GovernanceScope };
export type SlotOwners = Map<GovernanceSlot, GovernanceScope>;

/**
 * 분량을 가리키는 말인지는 classifySlotValues가 정한다. 여기서는 그중 글 전체의 분량을 정한 규칙만 고른다.
 * `간결하게 쓴다` 같은 방향만으로 가림을 판정하면 `12문장 이내로 쓴다`처럼 함께 지킬 수 있는 규칙이 빠진다.
 */
const EXPLICIT_LENGTH_CUE_RE = /(?:분량|문장|글자|줄\s*(?:수|이내|이하)|(?:간결|짧게|핵심만)\s*(?:요약|정리)|간결하게\s*요약|짧게\s*작성|상세(?:하게|히)|자세(?:하게|히)|길게\s*(?:쓰|서술|작성)|한\s*문단)/;

function slotsForShadowing(text: string): GovernanceSlot[] {
  const classified = classifySlotValues(text);
  return SLOT_ORDER.filter((slot) => {
    if (classified[slot] === undefined) return false;
    if (slot === 'length') return EXPLICIT_LENGTH_CUE_RE.test(text);
    return true;
  });
}

function hasExtraInstruction(text: string): boolean {
  const clauses = text
    .split(/(?:\r?\n|[.;]+|\s+(?:쓰고|작성하고|하고|쓰며|작성하며|하며|이며|이고|되고|두고|유지하고|포함하고|제외하고|빼고|넣고)\s+)/)
    .map((clause) => clause.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (clauses.length <= 1) return false;
  return clauses.some((clause) => Object.keys(classifySlotValues(clause)).length === 0);
}

/** 남은 규칙이 정한 슬롯을 그 목록의 것으로 기록한다. 우선순위가 높은 목록부터 부른다. */
export function claimSlots(owners: SlotOwners, rules: readonly ScopedRule[]): void {
  for (const rule of rules) {
    for (const slot of slotsForShadowing(rule.text)) {
      if (!owners.has(slot)) owners.set(slot, rule.scope);
    }
  }
}

/** 규칙이 정하는 슬롯을 모두 상위 목록이 이미 정했고 다른 지시가 없으면, 가장 높은 목록과 슬롯을 돌려준다. */
export function findShadow(
  owners: ReadonlyMap<GovernanceSlot, GovernanceScope>,
  rule: ScopedRule,
): { shadowedBy: GovernanceScope; slots: GovernanceSlot[] } | null {
  const slots = slotsForShadowing(rule.text);
  if (slots.length === 0 || hasExtraInstruction(rule.text)) return null;
  const rulePriority = GOVERNANCE_PRIORITY.indexOf(rule.scope);
  const ownerPriorities = slots.map((slot) => {
    const owner = owners.get(slot);
    return owner ? GOVERNANCE_PRIORITY.indexOf(owner) : rulePriority;
  });
  if (ownerPriorities.some((priority) => priority >= rulePriority)) return null;
  return { shadowedBy: GOVERNANCE_PRIORITY[Math.min(...ownerPriorities)], slots };
}
