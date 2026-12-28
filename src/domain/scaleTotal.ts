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

/** 문항 점수의 합. 공식 배점에 없는 점수가 하나라도 있으면 null이다. */
export function scaleTotalOf(items: readonly CausalityChecklistItem[], kind: 'kor' | 'naranjo'): number | null {
  const allowed = kind === 'kor' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES;
  let total = 0;
  for (const item of items) {
    const score = item.score || 0;
    const slot = Number(/^\D{0,2}(\d+)/.exec(item.label)?.[1]);
    // 평가자가 직접 잠근 값은 그대로 합산한다.
    if (!item.locked && allowed[slot] && !allowed[slot].includes(score)) return null;
    total += score;
  }
  return total;
}
