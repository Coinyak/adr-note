import type { EvalSummary, PairEval } from '../types/adr';
import { extractWhoKey, WHO_GRADE_ORDER } from './evalChecklistOpinion';
import { resolveEffectiveScaleScore, resolveEffectiveScaleSummary } from './scaleTotal';

const differs = (pe: PairEval) => Boolean(pe.aiWho && pe.ruleWho) && extractWhoKey(pe.aiWho!) !== extractWhoKey(pe.ruleWho!);

/** 이 쌍의 등급을 평가자가 확인해야 하는지. 평가자가 골랐거나 척도·표 안내만 있으면 WHO 선택을 강요하지 않는다. */
export const needsGradeCheck = (pe: PairEval) =>
  Boolean(pe.gradeConflict) && !pe.whoLocked && pe.gradeConflict !== pe.scaleConflict;

/** AI 등급 대신 규칙 등급을 표시하고 있는지. */
export const showsRuleGrade = (pe: PairEval) =>
  needsGradeCheck(pe) && Boolean(pe.aiWho) && extractWhoKey(pe.who) !== extractWhoKey(pe.aiWho!);

/** AI 값이 없어 규칙 계산을 보여 주는 범위. AI가 준 값처럼 보이지 않게 화면과 보고 문구에 적는다. */
export function ruleOrigin(pe: PairEval): 'all' | 'who' | '' {
  const aiAnswered = pe.aiWho !== undefined || pe.aiKor !== undefined || pe.aiNaranjo !== undefined
    || Boolean(pe.aiKorItems || pe.aiNaranjoItems);
  const computed = [...(pe.korItems ?? []), ...(pe.naranjoItems ?? [])].some((item) => !item.locked);
  if (!aiAnswered) return pe.source === 'rule' && computed ? 'all' : '';
  return !pe.aiWho && !pe.whoLocked && extractWhoKey(pe.who) !== null ? 'who' : '';
}

/** 쌍별 등급의 상태. 화면, 채팅, 표가 같은 말을 쓰도록 여기서만 정한다. */
export function gradeStatusLabel(pe: PairEval): string {
  if (pe.whoLocked) return '평가자 선택';
  if (!needsGradeCheck(pe)) return '';
  return showsRuleGrade(pe) ? '등급 확인 · 규칙 등급 표시' : '등급 확인';
}

/** AI 등급과 규칙 등급이 다르거나, 평가자가 골랐거나, 비어 있는 등급을 규칙 계산으로 채울 수 있으면 고를 내용이 있다. */
export const hasGradeChoice = (pe: PairEval) => Boolean(pe.whoLocked || pe.gradeConflict) || differs(pe)
  || Boolean(pe.ruleWho && pe.who === '미평가');

const scaleScoreOf = (pe: PairEval, kind: 'kor' | 'naranjo'): number | null => resolveEffectiveScaleScore(
  pe[kind],
  kind === 'kor' ? pe.korItems : pe.naranjoItems,
  kind,
  kind === 'kor' ? pe.aiKorItems : pe.aiNaranjoItems,
);
const compareScaleScore = (a: number | null, b: number | null): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a - b;
const whoIndex = (who: string) => WHO_GRADE_ORDER.indexOf(extractWhoKey(who) as (typeof WHO_GRADE_ORDER)[number]);
const isHigher = (a: PairEval, b: PairEval) =>
  (whoIndex(a.who) - whoIndex(b.who)
    || compareScaleScore(scaleScoreOf(a, 'kor'), scaleScoreOf(b, 'kor'))
    || compareScaleScore(scaleScoreOf(a, 'naranjo'), scaleScoreOf(b, 'naranjo'))) > 0;

/** 앱이 규칙 계산 등급을 보여 주고 있는 쌍. */
const ruleGraded = (pe: PairEval) => !pe.whoLocked && !pe.aiWho && pe.ruleWho !== undefined
  && extractWhoKey(pe.who) === extractWhoKey(pe.ruleWho);

/** 표에 없는 이름으로 AI가 적은 쌍. */
export const isOffTablePair = (pe: PairEval) => Boolean(pe.id?.startsWith('off_'));

/**
 * 대표가 될 수 있는 쌍. 표의 AI·평가자 등급 쌍, 표 밖 쌍, 표의 규칙 등급 쌍 순으로 앞 단계가 있으면 뒤는 보지 않는다.
 * AI의 등급 표기는 읽지 못해도 남긴다.
 */
function candidates(pairs: readonly PairEval[]): PairEval[] {
  const judged = pairs.filter((pe) => !ruleGraded(pe) && pe.who && pe.who !== '미평가');
  const onTable = judged.filter((pe) => !isOffTablePair(pe));
  if (onTable.length > 0) return onTable;
  if (judged.length > 0) return judged;
  const graded = pairs.filter((pe) => extractWhoKey(pe.who) !== null);
  // 등급이 하나도 없어도 AI가 매긴 척도나 평가자가 잠근 문항은 표에 있는 그 약의 쌍에서 보여 준다.
  return graded.length > 0 ? graded : pairs.filter((pe) => pe.drug && !isOffTablePair(pe) && (pe.source === 'ai'
    || [...(pe.korItems ?? []), ...(pe.naranjoItems ?? [])].some((item) => item.locked)));
}

/** 상단 판정 카드의 대표 쌍. 후보 중 WHO, 한국형, Naranjo 순으로 가장 높은 쌍이다. */
export function representativePair(pairs: readonly PairEval[] = []): PairEval | null {
  return candidates(pairs)
    .reduce<PairEval | null>((best, pe) => (!best || isHigher(pe, best) ? pe : best), null);
}

/** 대표 등급. AI 리뷰가 반영된 사례에서 등급 있는 쌍이 없으면 AI가 보고서 전체에 적은 등급이다. */
export function representativeWho(pairs: readonly PairEval[], aiReview?: EvalSummary['aiReview']): string {
  const who = representativePair(pairs)?.who;
  return (aiReview && extractWhoKey(who ?? '') === null ? aiReview.who : undefined) ?? who ?? '미평가';
}

/** AI 리뷰가 반영된 사례에서 아무도 매기지 않은 등급의 화면·복사 문구. */
export const gradeText = (value: string, aiReview?: EvalSummary['aiReview']) =>
  aiReview && value === '미평가' ? '등급 미확인' : value;

/** 최고 등급이 동점 없이 한 쌍으로 특정될 때만 대표 쌍을 돌려준다. 소유가 모호하면 null이다. */
export function uniqueRepresentativePair(pairs: readonly PairEval[] = []): PairEval | null {
  const graded = candidates(pairs);
  const best = representativePair(graded);
  if (!best) return null;
  const tiedCount = graded.filter((pe) => !isHigher(best, pe)).length;
  return tiedCount === 1 ? best : null;
}

/** 쌍마다 등급이 다를 때, 대표 등급이 어느 쌍의 것인지 알린다. */
export function representativeNote(pairs: readonly PairEval[] = []): string {
  const effectiveKey = (pe: PairEval) => `${pe.who}|${resolveEffectiveScaleSummary(pe.kor, pe.korItems, 'kor', pe.aiKorItems)}|${resolveEffectiveScaleSummary(pe.naranjo, pe.naranjoItems, 'naranjo', pe.aiNaranjoItems)}`;
  if (new Set(pairs.map(effectiveKey)).size < 2) return '';
  const source = representativePair(pairs);
  if (!source || source.who === '미평가') return '';
  const label = isOffTablePair(source) ? 'AI가 적은 쌍'
    : pairs.some((pe) => isHigher(pe, source)) ? '표의 쌍' : '가장 높은 쌍';
  return `${label}(${[source.drug, source.term].filter(Boolean).join(' — ')}) 기준`;
}
