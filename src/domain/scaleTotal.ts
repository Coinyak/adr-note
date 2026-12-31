/** 척도 합산의 단일 경로. 점수는 고치지 않고, 공식 배점에 없는 점수가 섞인 척도만 합산하지 않는다. */
import type { CausalityChecklistItem } from '../types/adr';

/** 한국형 v2.0 8문항별 공식 허용 점수. */
export const KOR_ALLOWED_SCORES: Record<number, readonly number[]> = {
  1: [3, 0, -3],
  2: [3, 0, -2],
  3: [1, 0, -1],
  4: [2, 0, -3],
  5: [1, 0, -1],
  6: [3, 2, 0],
  7: [3, 0, -2],
  8: [3, 0, -1],
};

/** Naranjo 10문항별 공식 허용 점수. */
export const NARANJO_ALLOWED_SCORES: Record<number, readonly number[]> = {
  1: [1, 0],
  2: [2, 0, -1],
  3: [1, 0],
  4: [2, 0, -1],
  5: [2, 0, -1],
  6: [1, 0, -1],
  7: [1, 0],
  8: [1, 0],
  9: [1, 0],
  10: [1, 0],
};

export const SCALE_TOTAL_UNCOMPUTED = '미산정';
export const SCALE_TOTAL_INCOMPLETE = '미완성';

export type ScaleTotalStatus = 'empty' | 'invalid' | 'incomplete' | 'complete';

export interface ScaleTotalAssessment {
  status: ScaleTotalStatus;
  total: number | null;
  answeredCount: number;
  unansweredCount: number;
  totalCount: number;
}

function expectedSlotsOf(allowed: Record<number, readonly number[]>): number[] {
  return Object.keys(allowed).map(Number).sort((a, b) => a - b);
}

function slotNumberOf(label: string): number {
  return Number(/^\D{0,2}(\d+)/.exec(label)?.[1]);
}

/** 척도의 응답 완결성과 합산 가능 여부를 함께 계산한다. 범위 밖(invalid)이 미완성(incomplete)보다 우선한다. */
export function describeScaleTotal(
  items: readonly CausalityChecklistItem[],
  kind: 'kor' | 'naranjo',
): ScaleTotalAssessment {
  const allowed = kind === 'kor' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES;
  const expectedSlots = expectedSlotsOf(allowed);
  const totalCount = expectedSlots.length;
  if (items.length === 0) {
    return { status: 'empty', total: 0, answeredCount: 0, unansweredCount: 0, totalCount };
  }
  const bySlot = new Map<number, CausalityChecklistItem>();
  for (const item of items) {
    const slot = slotNumberOf(item.label);
    if (Number.isInteger(slot) && slot in allowed && !bySlot.has(slot)) {
      bySlot.set(slot, item);
    }
  }
  let total = 0;
  let hasInvalid = false;
  let unansweredCount = 0;
  for (const slot of expectedSlots) {
    const item = bySlot.get(slot);
    if (!item || item.unanswered) {
      unansweredCount += 1;
      continue;
    }
    const score = item.score || 0;
    // 평가자가 직접 잠근 값은 그대로 합산한다.
    if (!item.locked && !allowed[slot].includes(score)) {
      hasInvalid = true;
    }
    total += score;
  }
  const answeredCount = totalCount - unansweredCount;
  if (hasInvalid) {
    return { status: 'invalid', total: null, answeredCount, unansweredCount, totalCount };
  }
  if (unansweredCount > 0) {
    return { status: 'incomplete', total: null, answeredCount, unansweredCount, totalCount };
  }
  return { status: 'complete', total, answeredCount, unansweredCount: 0, totalCount };
}

/** 문항 점수의 합. 공식 배점에 없는 점수가 하나라도 있으면 null이다. */
export function scaleTotalOf(items: readonly CausalityChecklistItem[], kind: 'kor' | 'naranjo'): number | null {
  return describeScaleTotal(items, kind).total;
}

/** 한국형 v2.0 총점의 공식 등급 문자열을 반환한다. */
export function computeKorGrade(score: number): string {
  return score >= 12 ? 'Certain' : score >= 6 ? 'Probable' : score >= 2 ? 'Possible' : 'Unlikely';
}

/** Naranjo 총점의 공식 등급 문자열을 반환한다. */
export function computeNaranjoGrade(score: number): string {
  return score >= 9 ? 'Definite' : score >= 5 ? 'Probable' : score >= 1 ? 'Possible' : 'Doubtful';
}

/** 완결된 척도 총점을 공식 등급과 함께 표준 요약 문자열로 포맷한다. */
export function formatCompleteScaleTotal(total: number, kind: 'kor' | 'naranjo'): string {
  return `${total}점 (${kind === 'kor' ? computeKorGrade(total) : computeNaranjoGrade(total)})`;
}

/**
 * 저장된 요약 문자열을 문항 완결성 기준에 맞춰 표시한다(저장 형식 무변경).
 * 문항 자체가 없는 구형 요약과 평가불가는 유지하고, 완결 문항은 합계·등급을 항상 재계산해 일치시킨다.
 */
export function resolveEffectiveScaleSummary(
  storedSummary: string,
  items: readonly CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
): string {
  const summary = (storedSummary || '').trim();
  if (!items?.length || summary.includes('평가불가')) {
    return storedSummary;
  }
  if ((!summary || summary === '미평가') && !items.some((item) => item.locked)) {
    return storedSummary;
  }
  const assessment = describeScaleTotal(items, kind);
  if (assessment.status === 'invalid') return SCALE_TOTAL_UNCOMPUTED;
  if (assessment.status === 'incomplete') {
    return `${SCALE_TOTAL_INCOMPLETE} (${assessment.answeredCount}/${assessment.totalCount}문항)`;
  }
  return formatCompleteScaleTotal(assessment.total ?? 0, kind);
}
