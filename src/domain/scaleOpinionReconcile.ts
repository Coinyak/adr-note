import type { CausalityChecklistItem } from '../types/adr';
import {
  canSafelySyncScaleMention,
  sentenceAround,
  type SyncPairTarget,
} from './opinionGradeContext';
import {
  comparedMention,
  normalizeScaleGradeKey,
  parseOpinionScaleMentions,
  type ScaleGradeOnlyMention,
  type ScaleMention,
} from './opinionGradeParser';
import {
  describeScaleTotal,
  KOR_ALLOWED_SCORES,
  NARANJO_ALLOWED_SCORES,
  SCALE_TOTAL_INCOMPLETE,
  SCALE_TOTAL_UNCOMPUTED,
} from './scaleTotal';

export type { ScaleMention };

export interface OpinionTextEdit {
  start: number;
  end: number;
  value: string;
}

export interface FieldConflict {
  found: string;
  expected: string;
  sentence: string;
  reason: string;
  autoFixable: boolean;
  spanStart?: number;
  spanEnd?: number;
  edits?: OpinionTextEdit[];
}

export interface FieldOutcome {
  conflict?: FieldConflict;
  synonymEdit?: OpinionTextEdit;
}

const SCALE_LABELS: Record<'kor' | 'naranjo', string> = {
  kor: '한국형',
  naranjo: 'Naranjo',
};

export function hasOverlappingEdits(edits: ReadonlyArray<OpinionTextEdit>): boolean {
  if (edits.length < 2) return false;
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start < sorted[i - 1].end) return true;
  }
  return false;
}

export function applyTextEdits(text: string, edits: ReadonlyArray<OpinionTextEdit>): string {
  if (edits.length === 0) return text;
  return [...edits]
    .sort((left, right) => right.start - left.start)
    .reduce((current, edit) => current.slice(0, edit.start) + edit.value + current.slice(edit.end), text);
}

function computeOfficialRange(allowed: Record<number, readonly number[]>): { min: number; max: number } {
  let min = 0;
  let max = 0;
  for (const values of Object.values(allowed)) {
    min += Math.min(...values);
    max += Math.max(...values);
  }
  return { min, max };
}

const OFFICIAL_SCORE_RANGES: Record<'kor' | 'naranjo', { min: number; max: number }> = {
  kor: computeOfficialRange(KOR_ALLOWED_SCORES),
  naranjo: computeOfficialRange(NARANJO_ALLOWED_SCORES),
};

function incompleteOrUncomputedLabel(
  expected: string,
  field: 'kor' | 'naranjo',
  items?: readonly CausalityChecklistItem[],
): string | null {
  if (items?.length) {
    const assessment = describeScaleTotal(items, field);
    if (assessment.status === 'invalid') return SCALE_TOTAL_UNCOMPUTED;
    if (assessment.status === 'incomplete') return `${SCALE_TOTAL_INCOMPLETE} (${assessment.answeredCount}/${assessment.totalCount}문항)`;
  }
  return expected.startsWith(SCALE_TOTAL_INCOMPLETE) || expected.startsWith(SCALE_TOTAL_UNCOMPUTED) ? expected : null;
}

function reconcileScaleGradeOnly(
  text: string,
  field: 'kor' | 'naranjo',
  expectedRaw: string,
  targetGrade: string,
  gradeOnly: readonly ScaleGradeOnlyMention[],
): FieldOutcome {
  const targetKey = normalizeScaleGradeKey(targetGrade);
  if (!targetKey) return {};
  const finalMention = comparedMention(gradeOnly, (mention) => mention.key === targetKey);
  if (!finalMention || finalMention.key === targetKey) return {};
  const found = finalMention.grade.trim();
  return {
    conflict: {
      found,
      expected: expectedRaw,
      sentence: sentenceAround(text, finalMention.start, finalMention.end),
      reason: `검토의견의 ${SCALE_LABELS[field]} 표기(${found})가 최종 평가표(${expectedRaw})와 다릅니다.`,
      autoFixable: false,
      spanStart: finalMention.start,
      spanEnd: finalMention.end,
      edits: [],
    },
  };
}

/** 한국형·Naranjo 표기를 최종 평가표와 대조하고, 안전한 단일 현재 결론만 최소 편집 후보로 반환한다. */
export function reconcileScaleText(
  text: string,
  field: 'kor' | 'naranjo',
  expectedRaw: string,
  items?: readonly CausalityChecklistItem[],
  preExtracted?: { scores: readonly ScaleMention[]; gradeOnly: readonly ScaleGradeOnlyMention[] },
  targetPair?: SyncPairTarget,
): FieldOutcome {
  const expected = expectedRaw.trim();
  if (!expected || expected === '미평가') return {};
  const scaleLabel = SCALE_LABELS[field];
  const parsed = preExtracted ?? (() => {
    const all = parseOpinionScaleMentions(text);
    return {
      scores: field === 'kor' ? all.kor : all.naranjo,
      gradeOnly: field === 'kor' ? all.korGradeOnly : all.naranjoGradeOnly,
    };
  })();
  const scoreMentions = parsed.scores;
  const nonFinalLabel = incompleteOrUncomputedLabel(expected, field, items);
  if (nonFinalLabel) {
    const lastScore = scoreMentions[scoreMentions.length - 1];
    const lastGrade = lastScore ? undefined : parsed.gradeOnly[parsed.gradeOnly.length - 1];
    const target = lastScore ?? lastGrade;
    if (!target) return {};
    const found = lastScore ? `${lastScore.score}점${lastScore.grade ? ` ${lastScore.grade.trim()}` : ''}` : lastGrade!.grade.trim();
    return {
      conflict: {
        found,
        expected: nonFinalLabel,
        sentence: sentenceAround(text, target.start, target.end),
        reason: `최종 평가표의 ${scaleLabel} 척도가 ${nonFinalLabel} 상태이므로 검토의견의 ${scaleLabel} 표기(${found})를 직접 확인해 주세요.`,
        autoFixable: false,
        spanStart: target.start,
        spanEnd: target.end,
        edits: [],
      },
    };
  }
  const expectedScore = expected.match(/(-?\d+)\s*점/)?.[1];
  const targetGrade = expected.match(/\(([^)]+)\)/)?.[1]?.trim();
  const targetGradeKey = targetGrade ? normalizeScaleGradeKey(targetGrade) : null;
  if (scoreMentions.length === 0) {
    return targetGrade
      ? reconcileScaleGradeOnly(text, field, expectedRaw, targetGrade, parsed.gradeOnly)
      : {};
  }
  const finalMention = comparedMention(scoreMentions, (mention) => mention.score === expectedScore);
  if (!finalMention) return {};
  const sentence = sentenceAround(text, finalMention.start, finalMention.end);
  const found = `${finalMention.score}점${finalMention.grade ? ` ${finalMention.grade.trim()}` : ''}`;
  const isUnassessable = expected.includes('평가불가');
  const paren = finalMention.paren;
  const isPureGrade = paren?.kind === 'pure_grade';
  const gradeMismatch = Boolean(isPureGrade && paren?.gradeKey && targetGradeKey && paren.gradeKey !== targetGradeKey);
  const mismatch = isUnassessable
    || (expectedScore !== undefined && finalMention.score !== expectedScore)
    || gradeMismatch;
  if (!mismatch) return {};

  const expectedOutOfRange = (() => {
    if (expectedScore === undefined || items?.length) return false;
    const numeric = Number(expectedScore);
    const range = OFFICIAL_SCORE_RANGES[field];
    return !Number.isFinite(numeric) || numeric < range.min || numeric > range.max;
  })();
  const hasAmbiguousMultipleScores = new Set(scoreMentions.map((m) => m.score)).size > 1;
  const safe = !expectedOutOfRange
    && !hasAmbiguousMultipleScores
    && canSafelySyncScaleMention(text, finalMention, scoreMentions, targetPair);

  const edits: OpinionTextEdit[] = [{ start: finalMention.valueStart, end: finalMention.end, value: expected }];

  const autoFixable = safe && edits.some((edit) => text.slice(edit.start, edit.end) !== edit.value);
  return {
    conflict: {
      found,
      expected: expectedRaw,
      sentence,
      reason: `검토의견의 ${scaleLabel} 표기(${found})가 최종 평가표(${expectedRaw})와 다릅니다.`,
      autoFixable,
      spanStart: finalMention.valueStart,
      spanEnd: finalMention.end,
      edits: autoFixable ? edits : [],
    },
  };
}
