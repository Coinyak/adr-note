import type { CustomRule } from '../../types/adr';
import type { GovernanceScope } from '../../types/governance';

/**
 * 저장 파일에는 규칙을 추가한 시각이 없어 목록 순서가 유일한 기록이다.
 * 공통 규칙은 새 규칙을 맨 위에, 나머지 목록은 맨 아래에 둔다. 규칙을 넣는 곳은 모두 아래 두 함수를 쓴다.
 * 평가 방식의 기준과 쓰기 설정의 추가 지시는 목록 맨 끝에 놓여, 같은 목록의 다른 항목보다 먼저 온다.
 */
export function newestRulesFirst<T>(scope: GovernanceScope, rules: readonly T[]): T[] {
  return scope === 'global' ? [...rules] : [...rules].reverse();
}

/** 규칙 문장을 비교하고 전달할 때 쓰는 한 가지 정리 방식. 띄어쓰기 수만 다르면 같은 규칙이다. */
export function cleanRuleText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isSameRule(a: string, b: string): boolean {
  return cleanRuleText(a) === cleanRuleText(b);
}

/** 이미 있는 규칙을 다시 넣으면 켜고 가장 최근 자리로 옮긴다. */
export function addNewestCustomRule(rules: readonly CustomRule[], text: string): CustomRule[] {
  const existing = rules.find((rule) => isSameRule(rule.text, text));
  return [
    existing ? { ...existing, enabled: true } : { id: `cr_${Date.now()}`, text: text.trim(), enabled: true },
    ...rules.filter((rule) => !isSameRule(rule.text, text)),
  ];
}

export function addNewestRuleText(rules: readonly string[], text: string): string[] {
  return [...rules.filter((rule) => !isSameRule(rule, text)), text.trim()];
}

const textOf = (rule: string | CustomRule) => (typeof rule === 'string' ? rule : rule.text);

/**
 * 규칙 하나를 넣은 일만 되돌린다. 그 뒤에 사용자가 지우거나 끄거나 옮긴 것은 그대로 둔다.
 * 자리 번호는 그 사이 달라질 수 있으므로, 넣기 전에 더 최근이던 규칙들 바로 뒤로 돌린다.
 */
export function withdrawRule<T extends string | CustomRule>(
  scope: GovernanceScope, current: readonly T[], previous: readonly T[], text: string,
): T[] {
  const isRule = (rule: T) => isSameRule(textOf(rule), text);
  const now = newestRulesFirst(scope, current);
  const before = newestRulesFirst(scope, previous);
  const position = now.findIndex(isRule);
  if (position < 0) return [...current];
  const others = now.filter((rule) => !isRule(rule));
  const index = before.findIndex(isRule);
  if (index < 0) return newestRulesFirst(scope, others);
  const wasNewer = others.map((rule) => before.slice(0, index).some((item) => isSameRule(textOf(item), textOf(rule))));
  const target = Math.max(position, wasNewer.lastIndexOf(true) + 1);
  const old = before[index];
  // 넣기 전에 꺼져 있던 규칙은 그때 상태로 돌린다. 켜져 있던 규칙은 지금 상태를 따른다.
  const restored = typeof old !== 'string' && !old.enabled ? old : now[position];
  return newestRulesFirst(scope, [...others.slice(0, target), restored, ...others.slice(target)]);
}
