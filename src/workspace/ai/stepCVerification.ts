import type { VerificationViolation } from '../../domain/verification/types';
import type { StepCAiPair } from './longEmrPipelineSupport';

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
 * Stage C 자동 수리 대상 위반만 고른다.
 * V1·V3는 수리 호출을 하지 않고 표시만 남기며,
 * V5 오류는 단일 쌍 AI 자기모순(`details.repairable === true`)만 수리한다.
 */
export function selectOpinionRepairInput(fatalViolations: readonly VerificationViolation[]): {
  repairable: VerificationViolation[];
  hasGradeRepair: boolean;
} {
  const repairable = fatalViolations.filter(
    (item) => item.severity === 'error'
      && item.code !== 'V1'
      && item.code !== 'V3'
      && (item.code !== 'V5' || item.details?.repairable === true),
  );
  const hasGradeRepair = repairable.some((item) => item.code === 'V5');
  return { repairable, hasGradeRepair };
}

/** 등급 수리 대상이 아니면 수리 응답이 바꾼 `aiWho`·`aiPairs`를 검증과 채택 모두에서 무시한다. */
export function maskNonGradeRepairFields<T extends { aiWho: string; aiPairs: StepCAiPair[] }>(
  candidate: T,
  original: Pick<T, 'aiWho' | 'aiPairs'>,
  hasGradeRepair: boolean,
): T {
  if (hasGradeRepair) return candidate;
  return {
    ...candidate,
    aiWho: original.aiWho,
    aiPairs: original.aiPairs,
  };
}
