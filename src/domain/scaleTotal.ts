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

export interface ScoreItemSpec {
  label: string;
  okScore: number;
  noScore: number;
}

export const KOR_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 시간적 선후관계', okScore: 3, noScore: -3 },
  { label: '2. 감량 또는 중단', okScore: 3, noScore: -2 },
  { label: '3. 이상사례 과거력', okScore: 1, noScore: -1 },
  { label: '4. 병용약물', okScore: 2, noScore: -3 },
  { label: '5. 비약물요인', okScore: 1, noScore: -1 },
  { label: '6. 약물에 대해 알려진 정보', okScore: 3, noScore: 0 },
  { label: '7. 재투약', okScore: 3, noScore: -2 },
  { label: '8. 특이적인 검사', okScore: 3, noScore: -1 },
];

export const NARANJO_SCORE_SPEC: ScoreItemSpec[] = [
  { label: '1. 기존 보고 여부', okScore: 1, noScore: 0 },
  { label: '2. 의심약 투여 후 발생', okScore: 2, noScore: -1 },
  { label: '3. 중단/길항제 후 호전', okScore: 1, noScore: 0 },
  { label: '4. 재투여 시 재발', okScore: 2, noScore: -1 },
  { label: '5. 대체 원인 존재 여부', okScore: 2, noScore: -1 },
  { label: '6. 위약 투여 시 재발', okScore: 1, noScore: -1 },
  { label: '7. 혈중 독성 농도', okScore: 1, noScore: 0 },
  { label: '8. 용량/속도 반응', okScore: 1, noScore: 0 },
  { label: '9. 과거 유사 반응', okScore: 1, noScore: 0 },
  { label: '10. 객관적 증거', okScore: 1, noScore: 0 },
];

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

/** 문항 라벨의 1-based 슬롯 번호를 공용 규칙으로 판별한다. */
export function resolveChecklistSlot(label: string, kind?: 'kor' | 'naranjo'): number | null {
  const text = (label || '').trim();
  if (!text) return null;
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : kind === 'naranjo' ? NARANJO_SCORE_SPEC : null;
  const prefix = text.match(/^(?:Q\s*)?(\d+)\s*[.)\]:-]?\s*/i);
  if (prefix) {
    const slot = Number(prefix[1]);
    if (specs) return slot >= 1 && slot <= specs.length ? slot : null;
    return Number.isInteger(slot) && slot > 0 ? slot : null;
  }
  if (!specs) return null;
  const lowered = text.toLowerCase();
  const found = specs.findIndex((spec) => {
    const body = spec.label.replace(/^\d+\.\s*/, '').toLowerCase();
    return lowered === spec.label.toLowerCase() || lowered === body || lowered.includes(body);
  });
  return found >= 0 ? found + 1 : null;
}

/** 중복 슬롯이 있으면 평가자가 잠근 문항을 미잠금 문항보다 우선해 매핑한다. */
export function mapChecklistItemsBySlot(
  items: readonly CausalityChecklistItem[],
  kind: 'kor' | 'naranjo',
): Map<number, CausalityChecklistItem> {
  const bySlot = new Map<number, CausalityChecklistItem>();
  for (const item of items) {
    const slot = resolveChecklistSlot(item.label, kind);
    if (slot === null) continue;
    const prev = bySlot.get(slot);
    if (!prev || (!prev.locked && item.locked)) {
      bySlot.set(slot, item);
    }
  }
  return bySlot;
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
  const bySlot = mapChecklistItemsBySlot(items, kind);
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

const GRADE_NAMES: Record<string, string> = {
  certain: 'top', definite: 'top', probable: 'Probable', possible: 'Possible', unlikely: 'Unlikely', doubtful: 'Doubtful',
  '확실': 'top', '확실함': 'top', '상당히 확실': 'Probable', '상당히 확실함': 'Probable', '가능': 'Possible', '가능함': 'Possible',
  '가능성 적음': 'bottom', '가능성 낮음': 'bottom', '의심': 'bottom', '의심스러움': 'bottom',
};

interface ParsedSummaryParts {
  total: number;
  hasGradeText: boolean;
  gradeRecognized: boolean;
  impossible: boolean;
}

function parseSummaryParts(summary: string, kind: 'kor' | 'naranjo'): ParsedSummaryParts | null {
  const match = /^\s*(-?\d+)\s*점(?:\s*\((.*)\))?\s*$/.exec(summary);
  if (!match) return null;
  const total = Number(match[1]);
  const allowed = Object.values(kind === 'kor' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES);
  const min = allowed.reduce((sum, scores) => sum + Math.min(...scores), 0);
  const max = allowed.reduce((sum, scores) => sum + Math.max(...scores), 0);
  const gradeText = match[2]?.trim().toLowerCase() ?? '';
  const hasGradeText = gradeText.length > 0;
  const name = GRADE_NAMES[gradeText];
  const gradeRecognized = Boolean(name);
  let impossible = total < min || total > max;
  if (!impossible && name) {
    const expected = kind === 'kor' ? computeKorGrade(total) : computeNaranjoGrade(total);
    const [top, bottom] = kind === 'kor' ? ['Certain', 'Unlikely'] : ['Definite', 'Doubtful'];
    impossible = (name === 'top' ? top : name === 'bottom' ? bottom : name) !== expected;
  }
  return { total, hasGradeText, gradeRecognized, impossible };
}

/** 문항 없이 온 'N점 (등급)' 요약이 척도에 있을 수 없는 값인지. 글은 고치지 않는다. 읽을 수 없는 형식은 판단하지 않는다. */
export function isImpossibleSummary(summary: string, kind: 'kor' | 'naranjo'): boolean {
  return parseSummaryParts(summary, kind)?.impossible ?? false;
}

/**
 * 문항 없는 요약에서 검증된 공식 정수 점수만 추출한다.
 * 미완성·미산정·미평가·평가불가·범위 밖·등급 불일치·알 수 없는 괄호 문구는 null이다.
 */
export function parseValidSummaryScore(summary: string, kind: 'kor' | 'naranjo'): number | null {
  const parsed = parseSummaryParts(summary, kind);
  if (!parsed || parsed.impossible || (parsed.hasGradeText && !parsed.gradeRecognized)) return null;
  return parsed.total;
}

/** 문항 없이 저장된 구형 총점 요약 문자열이 있는지 여부(유효·모순 포함). */
export function hasLegacySummaryText(storedSummary: string | undefined, kind: 'kor' | 'naranjo'): boolean {
  return Boolean(storedSummary && (parseValidSummaryScore(storedSummary, kind) !== null || isImpossibleSummary(storedSummary, kind)));
}

/**
 * 구형 요약만 있던 문서에 사용자가 메모만 잠가 둔 오버레이 상태인지 판별한다.
 * 표시용 빈 행을 저장하지 않으므로, 모든 저장 행이 잠긴 미응답 메모일 때만 구형 메모 오버레이로 본다.
 * 미잠금 미응답 행이 하나라도 있거나 AI 원문항·응답 문항·유효 구형 요약이 없으면 false를 반환한다.
 */
export function isLegacySummaryNoteOnlyOverlay(
  storedSummary: string,
  items: readonly CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
  aiItems?: readonly CausalityChecklistItem[],
): boolean {
  if (!items?.length || aiItems?.length) return false;
  if (parseValidSummaryScore(storedSummary, kind) === null) return false;
  return items.every((item) => Boolean(item.locked) && Boolean(item.unanswered));
}

/**
 * 저장된 요약 문자열을 문항 완결성 기준에 맞춰 표시한다(저장 형식 무변경).
 * 문항 자체가 없는 구형 요약·구형 메모 전용 오버레이·평가불가는 유지하고, 완결 문항은 합계·등급을 항상 재계산해 일치시킨다.
 */
export function resolveEffectiveScaleSummary(
  storedSummary: string,
  items: readonly CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
  aiItems?: readonly CausalityChecklistItem[],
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
    if (isLegacySummaryNoteOnlyOverlay(storedSummary, items, kind, aiItems)) return storedSummary;
    return `${SCALE_TOTAL_INCOMPLETE} (${assessment.answeredCount}/${assessment.totalCount}문항)`;
  }
  return formatCompleteScaleTotal(assessment.total ?? 0, kind);
}

/**
 * 대표 쌍 비교에 쓰는 유효 점수. 표시 문자열의 숫자를 추출하지 않고 문항 합산 결과를 우선 사용하며,
 * 문항이 없는 구형 요약과 구형 메모 전용 오버레이에서만 검증된 요약 점수를 반환한다.
 */
export function resolveEffectiveScaleScore(
  storedSummary: string,
  items: readonly CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
  aiItems?: readonly CausalityChecklistItem[],
): number | null {
  const summary = (storedSummary || '').trim();
  if (summary.includes('평가불가')) return null;
  if (items?.length) {
    if ((!summary || summary === '미평가') && !items.some((item) => item.locked)) return null;
    const assessment = describeScaleTotal(items, kind);
    if (assessment.status === 'complete') return assessment.total;
    if (isLegacySummaryNoteOnlyOverlay(storedSummary, items, kind, aiItems)) {
      return parseValidSummaryScore(storedSummary, kind);
    }
    return null;
  }
  return parseValidSummaryScore(storedSummary, kind);
}
