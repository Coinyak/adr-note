import type { AdrCase, EvalSummary, PairEval } from '../types/adr';
import { representativePair } from '../domain/gradeStatus';
import { pairKey } from './pairEvaluation';

/** 어떤 쌍들에 대해 고른 대표 등급인지 나타낸다. */
const pairSetKey = (pairs: readonly PairEval[] = []) => pairs.map((pair) => pairKey(pair.term, pair.drug)).sort().join('|');

/** choosePairWho에서 특정 쌍이 아니라 평가 창에서 고른 대표 등급을 가리킨다. */
export const CASE_GRADE = 'case';

/** 평가자가 고르지 않았을 때 쓰는 등급. */
const automaticWho = (pair: PairEval) => (pair.whoBlocked ? pair.ruleWho : pair.aiWho || pair.ruleWho) || pair.who;

/** 다시 계산해도 평가자가 고른 대표 등급을 지킨다. 약이나 이상반응이 바뀌면 이어 쓰지 않는다. */
export function keptWho(previous: EvalSummary, pairs: readonly PairEval[]): Partial<EvalSummary> {
  return previous.whoLockedFor && previous.whoLockedFor === pairSetKey(pairs)
    ? { who: previous.who, whoLockedFor: previous.whoLockedFor }
    : { whoLockedFor: undefined };
}

/** 쌍별 등급이 바뀐 뒤 상단 요약을 대표 쌍에 맞춘다. 세 척도와 문항이 서로 다른 쌍의 값이 되지 않게 함께 옮긴다. */
function withRepresentative(summary: EvalSummary, pairEvals: PairEval[], keepWho: boolean): EvalSummary {
  const next = representativePair(pairEvals);
  const moved = next?.id !== representativePair(summary.pairEvals)?.id;
  const locked = (items?: EvalSummary['korItems']) => items?.some((item) => item.locked);
  return {
    ...summary,
    pairEvals,
    ...(keepWho ? {} : { who: next?.who ?? '미평가' }),
    ...(next && moved && !locked(summary.korItems) ? { kor: next.kor, korItems: next.korItems } : {}),
    ...(next && moved && !locked(summary.naranjoItems) ? { naranjo: next.naranjo, naranjoItems: next.naranjoItems } : {}),
  };
}

/**
 * 쌍별 비교에서 등급을 고른다. null이면 선택을 풀고 자동 판정으로 되돌린다.
 * 평가 창에서 고른 대표 등급은 쌍별 선택보다 우선하며, 화면에 그렇게 알린다.
 */
export function choosePairWho(c: AdrCase, pairId: string, who: string | null): AdrCase {
  const pairEvals = (c.evalSummary.pairEvals ?? []).map((pair) => (pair.id !== pairId ? pair
    : who === null ? { ...pair, who: automaticWho(pair), whoLocked: undefined } : { ...pair, who, whoLocked: true }));
  const only = pairEvals.length === 1 ? pairEvals[0] : null;
  const whoLockedFor = only ? (only.whoLocked ? pairSetKey(pairEvals) : undefined) : pairId === CASE_GRADE ? undefined : c.evalSummary.whoLockedFor;
  return { ...c, evalSummary: { ...withRepresentative(c.evalSummary, pairEvals, Boolean(whoLockedFor && !only)), whoLockedFor, whoChecks: undefined } };
}

/** 평가 창에서 고친 값을 반영한다. 직접 고른 WHO 등급은 다시 계산해도 남도록 표시한다. */
export function applyEvalSummaryPatch(c: AdrCase, patch: Partial<EvalSummary>): AdrCase {
  const next = { ...c, evalSummary: { ...c.evalSummary, ...patch } };
  const pairs = c.evalSummary.pairEvals ?? [];
  if ('whoLockedFor' in patch && pairs.length > 0) {
    const pairEvals = pairs.map((pair) => (pair.whoLocked ? { ...pair, who: automaticWho(pair), whoLocked: undefined } : pair));
    return { ...next, evalSummary: { ...withRepresentative(c.evalSummary, pairEvals, false), ...patch } };
  }
  if (!patch.who || pairs.length === 0) return next;
  const pairEvals = pairs.length === 1 ? [{ ...pairs[0], who: patch.who, whoLocked: true }] : pairs;
  return { ...next, evalSummary: { ...next.evalSummary, pairEvals, whoLockedFor: pairSetKey(pairs) } };
}
