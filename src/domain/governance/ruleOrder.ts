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

/** 이미 있는 규칙을 다시 넣으면 켜고 가장 최근 자리로 옮긴다. */
export function addNewestCustomRule(rules: readonly CustomRule[], text: string): CustomRule[] {
  const clean = text.trim();
  const existing = rules.find((rule) => rule.text.trim() === clean);
  return [
    existing ? { ...existing, enabled: true } : { id: `cr_${Date.now()}`, text: clean, enabled: true },
    ...rules.filter((rule) => rule.text.trim() !== clean),
  ];
}

export function addNewestRuleText(rules: readonly string[], text: string): string[] {
  const clean = text.trim();
  return [...rules.filter((rule) => rule.trim() !== clean), clean];
}

/** 방금 넣은 규칙만 넣기 전 상태로 돌린다. 원래 있던 규칙이면 자리와 켜짐 여부를 되살린다. */
export function withdrawRule<T>(current: readonly T[], previous: readonly T[], isRule: (rule: T) => boolean): T[] {
  const others = current.filter((rule) => !isRule(rule));
  const index = previous.findIndex(isRule);
  return index < 0 ? others : [...others.slice(0, index), previous[index], ...others.slice(index)];
}
