import type { VerificationViolation } from '../../domain/verification/types';

/**
 * 단문·장문 V5가 공유하는 AI WHO 등급 해석.
 * 최상위 `who`가 없을 때는 단일 쌍(`pairs.length === 1`)의 `pairs[0].who`만 사용한다.
 */
export function resolveSinglePairAiWho(
  topLevelWho: string | undefined,
  pairs: readonly { who?: string }[] | undefined,
): string | undefined {
  if (topLevelWho && topLevelWho !== '미평가') return topLevelWho;
  const pairWho = pairs?.length === 1 ? pairs[0].who : undefined;
  return pairWho && pairWho !== '미평가' ? pairWho : undefined;
}

/**
 * Stage C 자동 수리 대상 위반만 고른다. V4·V6 오류만 수리한다.
 * V1·V3는 표시만 남기고, V5 자기모순은 수리하지 않고 등급만 다시 묻는다(`gradeRecheck.ts`).
 */
export function selectOpinionRepairInput(fatalViolations: readonly VerificationViolation[]): VerificationViolation[] {
  return fatalViolations.filter((item) => item.severity === 'error' && (item.code === 'V4' || item.code === 'V6'));
}
