import { drugNameMatches } from '../utils/drugNameMatch';
import { normalizeModelText } from '../utils/modelText';
import { derivePairFactsWithSources } from './scopedFactAuthority';
import { computeKorGrade, computeNaranjoGrade, effectiveTemporalOk } from '../domain/causalityRules';
import { parseOutcomeState } from '../domain/dechallengeFacts';
import { hasExplicitRecoveryEvidence, selectPairScopedDetail } from '../domain/temporalFacts';

import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, PairEval, PolicyMode } from '../types/adr';
import { uniqueRepresentativePair } from '../domain/gradeStatus';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { continuedActionState } from '../utils/continuedAction';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import {
  AI_UNANSWERED_NOTE,
  buildProtectedFallbackChecklist,
  buildScaleOmittedFallback,
  countMissingChecklistSlots,
  fallbackChecklistItems,
  filterAiChecklistAgainstFacts,
  hasLockedKorSpecificTestPositive,
  isPositiveRecoveryOutcome,
  isSinglePairCase,
  isValidScaleSummary,
  sanitizeAndScoreAiChecklist,
  snapshotRawAiItems,
} from '../domain/causalityScoring';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
  extractWhoKey,
  formatCausalityScaleSummary,
  mergeLockedChecklistItems,
} from '../domain/evalChecklist';

/**
 * 이상반응 각 행을 대응 의심약과 짝지어 쌍별 등급을 계산한다.
 * AI가 준 등급이 있으면 그 값으로 덮되, 중대성·결과는 항상 adrRows의 값을 써서
 * 표·타임라인·채팅·검토의견이 한 값으로 일치하게 한다.
 */
/** 표·AI 응답·기존 쌍 평가가 같은 (이상반응, 의심약) 쌍을 가리키도록 하나의 키로 정규화한다. */
export function normalizePairPart(value: string): string {
  return normalizeModelText(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function stripParentheticalModifiers(value: string): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[\(（][^)）]*[\)）]/g, ' ')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractStrengthSet(value: string): string[] {
  const normalized = (value || '').normalize('NFKC').toLowerCase();
  const matches = normalized.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|%)\b/g);
  return matches ? Array.from(new Set(matches.map((m) => m.replace(/\s+/g, '')))) : [];
}

export function strengthsCompatible(a: string, b: string): boolean {
  const sA = extractStrengthSet(a);
  const sB = extractStrengthSet(b);
  if (sA.length === 0 || sB.length === 0) return true;
  return sA.some((item) => sB.includes(item));
}

function matchDrugForPair<T extends { drug: string }>(drugs: T[], pairDrug: string): T | undefined {
  if (!pairDrug) return undefined;
  const exact = drugs.filter((s) => normalizePairPart(s.drug) === pairDrug);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  const byName = drugs.filter((s) => drugNameMatches(s.drug, pairDrug));
  if (byName.length > 0) return byName.length === 1 ? byName[0] : undefined;
  const strippedPair = stripParentheticalModifiers(pairDrug);
  const byFallback = drugs.filter((s) => {
    if (!strengthsCompatible(s.drug, pairDrug)) return false;
    const strippedDrug = stripParentheticalModifiers(s.drug);
    return (
      drugNameMatches(pairDrug, s.drug) ||
      (Boolean(strippedPair) && drugNameMatches(s.drug, strippedPair)) ||
      (Boolean(strippedDrug) && drugNameMatches(pairDrug, strippedDrug)) ||
      (Boolean(strippedDrug) && Boolean(strippedPair) && (
        drugNameMatches(strippedDrug, strippedPair) ||
        drugNameMatches(strippedPair, strippedDrug)
      ))
    );
  });
  return byFallback.length === 1 ? byFallback[0] : undefined;
}

export function pairKey(term: string, drug: string): string {
  return `${normalizePairPart(term)}::${normalizePairPart(drug)}`;
}

/**
 * 같은 (의심약, 이상반응) 쌍이 교차곱이나 중복 AI 응답으로 여러 번 생기면
 * 표·검토의견이 같은 사건을 여러 건으로 오인하므로 하나만 남긴다.
 */
/** 평가자가 잠근 쌍, AI가 평가한 쌍, 빈 쌍 순서다. */
function evaluationWeight(pair: PairEval): number {
  if (pair.whoLocked || [...(pair.korItems ?? []), ...(pair.naranjoItems ?? [])].some((item) => item.locked)) return 2;
  return pair.source === 'ai' || Boolean(pair.aiWho && pair.aiWho !== '미평가') ? 1 : 0;
}

/** 같은 이상반응과 표의 같은 약을 가리키는 쌍은 하나만 남긴다. 빈 쌍이 먼저 와도 평가가 있는 쌍을 남긴다. */
export function dedupePairEvals(pairs: PairEval[]): PairEval[] {
  const kept = new Map<string, PairEval>();
  for (const pair of pairs) {
    const key = pairKey(pair.term, pair.drug);
    const previous = kept.get(key);
    if (!previous || evaluationWeight(pair) > evaluationWeight(previous)) kept.set(key, pair);
  }
  return [...kept.values()];
}

function mergeIncomingChecklist(
  incoming?: CausalityChecklistItem[],
  previous?: CausalityChecklistItem[],
): CausalityChecklistItem[] | undefined {
  const locked = previous?.filter((item) => item.locked) ?? [];
  if (!incoming?.length) return locked.length ? locked : incoming;
  if (!locked.length) return incoming;
  const merged = mergeLockedChecklistItems(incoming, locked);
  const coveredSlots = new Set(
    merged
      .filter((item) => item.locked)
      .map((item) => item.label.split('.')[0]?.trim())
      .filter(Boolean),
  );
  const missing = locked.filter((item) => {
    const prefix = item.label.split('.')[0]?.trim();
    return !prefix || !coveredSlots.has(prefix);
  });
  return missing.length ? [...merged, ...missing] : merged;
}

export function replaceAiPairEvals(
  incomingPairs: Omit<PairEval, 'id'>[],
  previousPairs?: PairEval[],
): PairEval[] {
  const previous = new Map(previousPairs?.map((pair) => [pairKey(pair.term, pair.drug), pair]));
  const pairs = incomingPairs.map((pair, index) => {
    const old = previous.get(pairKey(pair.term, pair.drug));
    const aiKorItems = snapshotRawAiItems(pair.korItems, 'kor');
    const aiNaranjoItems = snapshotRawAiItems(pair.naranjoItems, 'naranjo');
    const aiKor = pair.kor && pair.kor !== '미평가' ? pair.kor : (!aiKorItems?.length ? '미평가' : undefined);
    const aiNaranjo = pair.naranjo && pair.naranjo !== '미평가' ? pair.naranjo : (!aiNaranjoItems?.length ? '미평가' : undefined);
    return {
      ...pair,
      id: `ai_pair_${index}_${pair.term}`,
      aiWho: pair.who,
      ...(aiKor ? { aiKor } : {}),
      ...(aiNaranjo ? { aiNaranjo } : {}),
      ...(aiKorItems ? { aiKorItems } : {}),
      ...(aiNaranjoItems ? { aiNaranjoItems } : {}),
      ...(old?.whoLocked ? { who: old.who, whoLocked: true } : {}),
      korItems: mergeIncomingChecklist(pair.korItems, old?.korItems),
      naranjoItems: mergeIncomingChecklist(pair.naranjoItems, old?.naranjoItems),
    };
  });
  return dedupePairEvals(pairs);
}

export { drugNameMatches } from '../utils/drugNameMatch';

function hasPairSpecificTestPositive(
  c: AdrCase,
  facts: ClinicalFactsPayload,
  pairKorItems: readonly CausalityChecklistItem[] | undefined,
  singlePairCase: boolean,
): boolean {
  // 평가 모달의 수동 잠금은 사례 요약(evalSummary.korItems)에도 저장되므로 두 위치의 잠금을 모두 확인한다.
  // 사례 요약 잠금은 소유 쌍을 알 수 없으므로 단일 쌍 사례에서만 이 쌍의 근거로 인정한다.
  return facts.specificTestPositive === true
    || hasLockedKorSpecificTestPositive(pairKorItems)
    || (singlePairCase && hasLockedKorSpecificTestPositive(c.evalSummary.korItems));
}

/**
 * 대표 등급을 소유한 쌍을 유일하게 식별해 쌍별 평가와 동일한 근거(확인 질문 답변·특이검사 잠금)를 반환한다.
 * 소유 쌍이나 약물을 명확히 식별할 수 없으면 첫 의심약으로 대체하지 않고 null을 반환한다.
 */
export function resolveRepresentativePairFacts(
  c: AdrCase,
  activePairs: readonly PairEval[],
): {
  pair: PairEval | null;
  facts: ClinicalFactsPayload;
  authoritativeFacts: ClinicalFactsPayload;
} | null {
  const realAdrs = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const singlePairCase = isSinglePairCase({
    adrRows: c.adrRows,
    suspectRows: c.suspectRows,
    pairEvals: activePairs.length > 0 ? activePairs : c.evalSummary.pairEvals,
  });
  if (activePairs.length > 0) {
    const repPair = uniqueRepresentativePair(activePairs);
    if (!repPair) return null;
    const adrKey = normalizePairPart(repPair.term);
    const matchedAdrs = realAdrs.filter((r) => normalizePairPart(r.term) === adrKey);
    if (matchedAdrs.length !== 1) return null;
    const pairDrug = repPair.drug ? normalizePairPart(repPair.drug) : '';
    const drugs = [...realSuspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
    const matchedSuspect = matchDrugForPair(drugs, pairDrug);
    if (pairDrug && !matchedSuspect) return null;
    if (!pairDrug && realSuspects.length > 1) return null;
    const suspect = matchedSuspect ?? (!pairDrug && realSuspects.length === 1 ? realSuspects[0] : null);
    const base = derivePairFactsWithSources(c, matchedAdrs[0], suspect);
    const pairKorItems = matchedSuspect || (!pairDrug && singlePairCase) ? repPair.korItems : undefined;
    const specificTestPositive = hasPairSpecificTestPositive(c, base.authoritativeFacts, pairKorItems, singlePairCase);
    return {
      pair: repPair,
      facts: specificTestPositive ? { ...base.facts, specificTestPositive: true } : base.facts,
      authoritativeFacts: specificTestPositive
        ? { ...base.authoritativeFacts, specificTestPositive: true }
        : base.authoritativeFacts,
    };
  }
  if (realAdrs.length !== 1 || realSuspects.length > 1) return null;
  const suspect = realSuspects[0] ?? null;
  const base = derivePairFactsWithSources(c, realAdrs[0], suspect);
  const specificTestPositive = hasPairSpecificTestPositive(c, base.authoritativeFacts, undefined, true);
  return {
    pair: null,
    facts: specificTestPositive ? { ...base.facts, specificTestPositive: true } : base.facts,
    authoritativeFacts: specificTestPositive
      ? { ...base.authoritativeFacts, specificTestPositive: true }
      : base.authoritativeFacts,
  };
}

export async function buildPairEvalsForCase(
  c: AdrCase,
  policy: PolicyMode,
  prevPairs?: PairEval[]
): Promise<PairEval[]> {
  const rows = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  if (rows.length === 0) return [];
  const suspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const prevList = prevPairs || [];
  const singlePairCase = isSinglePairCase({ adrRows: c.adrRows, suspectRows: c.suspectRows, pairEvals: prevList });
  const out: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const adrKey = normalizePairPart(adr.term);
    const termPairs = prevList.filter((p) => normalizePairPart(p.term) === adrKey);
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug ? normalizePairPart(candidate.drug) : '';
      const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
      const matchedSuspect = matchDrugForPair(drugs, pairDrug);
      const suspect = matchedSuspect ?? (!pairDrug && suspects.length === 1 ? suspects[0] : null);
      // 기존 규칙 전용 쌍(source === 'rule'이고 저장된 AI 원답 없음)은 AI 응답으로 취급하지 않고 잠금만 유지한다.
      // 척도별로 저장된 원답(aiKor/aiKorItems, aiNaranjo/aiNaranjoItems)을 독립 판별해 한 척도만 있어도 보호한다.
      const hasKorRaw = Boolean(candidate?.aiKorItems?.length || candidate?.aiKor !== undefined);
      const hasNaranjoRaw = Boolean(candidate?.aiNaranjoItems?.length || candidate?.aiNaranjo !== undefined);
      const isRuleOnlyPrev = candidate?.source === 'rule' && !candidate?.aiWho && !hasKorRaw && !hasNaranjoRaw;
      const aiPair = (pairDrug && !matchedSuspect) || isRuleOnlyPrev ? undefined : candidate;
      const inputKorItems = hasKorRaw ? aiPair?.aiKorItems : aiPair?.korItems;
      const inputNaranjoItems = hasNaranjoRaw ? aiPair?.aiNaranjoItems : aiPair?.naranjoItems;
      const inputKorSummary = hasKorRaw ? aiPair?.aiKor : aiPair?.kor;
      const inputNaranjoSummary = hasNaranjoRaw ? aiPair?.aiNaranjo : aiPair?.naranjo;
      const bundle = derivePairFactsWithSources(c, adr, suspect);
      const { facts, authoritativeFacts, sources } = bundle;
      const continued = suspect?.action === '용량변경없음' || continuedActionState(c, suspect?.drug || '', adr.term).continued;
      // 평가자가 확인 질문에 직접 답한 '중단 후 호전'과 '대체원인'은 AI 문항보다 우선한다.
      const recoveryAnswered = sources.dechallenge === 'user_answer' && authoritativeFacts.dechallengeImproved === true;
      const evaluatorDechallengeNo = sources.dechallenge === 'user_answer' && authoritativeFacts.dechallengeImproved === false;
      const evaluatorDechallengeAnswered = recoveryAnswered || evaluatorDechallengeNo;
      const alternativeCauseAnswered = sources.concom === 'user_answer' || sources.nonDrug === 'user_answer';
      const sliceCase: AdrCase = {
        ...c,
        suspectRows: suspect ? [suspect] : [],
        adrRows: [adr],
      };
      const existingLocked = {
        korItems: matchedSuspect ? candidate?.korItems : undefined,
        naranjoItems: matchedSuspect ? candidate?.naranjoItems : undefined,
      };
      const lockedWho = matchedSuspect && candidate?.whoLocked ? candidate.who : '';
      const givenWho = aiPair?.aiWho || (lockedWho ? '' : aiPair?.who);
      const rawAiWho = givenWho && givenWho !== '미평가' ? givenWho : '';
      const hasUnlockedItems = (items?: readonly CausalityChecklistItem[]) =>
        Boolean(items?.some((item) => !item.locked));
      const hasAiKorItems = hasUnlockedItems(inputKorItems);
      const hasAiNaranjoItems = hasUnlockedItems(inputNaranjoItems);
      const hasAiPairResponse = Boolean(
        rawAiWho
        || hasAiKorItems
        || hasAiNaranjoItems
        || (inputKorSummary && inputKorSummary !== '미평가')
        || (inputNaranjoSummary && inputNaranjoSummary !== '미평가')
        || (aiPair?.ctcae && aiPair.ctcae !== '미평가'),
      );
      const remoteEval = await evaluateCausalitySafe(facts, policy, existingLocked).catch(() => null);
      const computed = remoteEval
        ? {
            who: remoteEval.whoGrade,
            kor: formatCausalityScaleSummary(remoteEval.korScore, remoteEval.korGrade),
            naranjo: formatCausalityScaleSummary(remoteEval.naranjoScore, remoteEval.naranjoGrade),
            ctcae: remoteEval.ctcaeSummary,
            korItems: remoteEval.korItems?.length
              ? enrichChecklistItems(remoteEval.korItems, 'kor')
              : mergeLockedChecklistItems(buildDefaultKorItems(facts, sliceCase), existingLocked.korItems),
            naranjoItems: remoteEval.naranjoItems?.length
              ? enrichChecklistItems(remoteEval.naranjoItems, 'naranjo')
              : mergeLockedChecklistItems(
                  buildDefaultNaranjoItems(facts, sliceCase),
                  existingLocked.naranjoItems,
                ),
          }
        : evaluateFactsLocalFallback(facts, policy, sliceCase, existingLocked);
      // AI가 답한 쌍에서만 표·답변·잠금 기준 폴백을 계산해 규칙 전용 쌍의 이중 계산을 피한다.
      const authoritativeComputed = hasAiPairResponse
        ? evaluateFactsLocalFallback(authoritativeFacts, policy, sliceCase, existingLocked)
        : null;
      const unassessablePair = Boolean(
        authoritativeComputed && extractWhoKey(authoritativeComputed.who) === 'Unassessable',
      );
      const rawKorUnlocked = hasAiKorItems ? inputKorItems?.filter((item) => !item.locked) : undefined;
      const rawNaranjoUnlocked = hasAiNaranjoItems ? inputNaranjoItems?.filter((item) => !item.locked) : undefined;
      const missingKorCount = hasAiKorItems ? countMissingChecklistSlots(inputKorItems, 'kor', existingLocked.korItems) : 0;
      const missingNaranjoCount = hasAiNaranjoItems ? countMissingChecklistSlots(inputNaranjoItems, 'naranjo', existingLocked.naranjoItems) : 0;
      // 표·평가자 답변으로 확정된 사실과 모순되는 AI 문항만 제외하고 나머지 AI 문항은 보존한다(잠금 전용 쌍은 제외).
      const validKorItems = authoritativeComputed && hasAiKorItems && inputKorItems
        ? filterAiChecklistAgainstFacts(inputKorItems, 'kor', authoritativeFacts, existingLocked.korItems, recoveryAnswered, alternativeCauseAnswered)
        : [];
      const validNaranjoItems = authoritativeComputed && hasAiNaranjoItems && inputNaranjoItems
        ? filterAiChecklistAgainstFacts(inputNaranjoItems, 'naranjo', authoritativeFacts, existingLocked.naranjoItems, recoveryAnswered, alternativeCauseAnswered)
        : [];
      const sanitizedKor = authoritativeComputed && validKorItems.length
        ? sanitizeAndScoreAiChecklist(
            validKorItems, 'kor', existingLocked.korItems,
            fallbackChecklistItems(authoritativeComputed.korItems, 'kor', authoritativeFacts, recoveryAnswered, alternativeCauseAnswered),
            AI_UNANSWERED_NOTE, inputKorItems,
          )
        : null;
      const sanitizedNaranjo = authoritativeComputed && validNaranjoItems.length
        ? sanitizeAndScoreAiChecklist(
            validNaranjoItems,
            'naranjo',
            existingLocked.naranjoItems,
            fallbackChecklistItems(authoritativeComputed.naranjoItems, 'naranjo', authoritativeFacts, recoveryAnswered, alternativeCauseAnswered),
            AI_UNANSWERED_NOTE, inputNaranjoItems,
          )
        : null;
      const slotScoreOf = (items: readonly CausalityChecklistItem[] | undefined, slot: number): number | null => {
        const found = items?.find((item) => item.label.trim().startsWith(`${slot}.`));
        return typeof found?.score === 'number' ? found.score : null;
      };
      const outcomeState = parseOutcomeState(adr.outcome);
      // 표가 미회복이 아닐 때만 본문 호전 기록을 '호전 여부 미상' 안내 생략용으로 참고한다(점수·등급·차단 미사용).
      const hasRecoveryEvidence =
        isPositiveRecoveryOutcome(adr.outcome)
        || (outcomeState !== false
          && facts.dechallengeImproved !== false
          && (facts.dechallengeImproved === true || hasExplicitRecoveryEvidence(selectPairScopedDetail(c, adr.term, suspect?.drug))));
      const specificTestPositive = hasPairSpecificTestPositive(c, authoritativeFacts, existingLocked.korItems, singlePairCase);
      const aiKorItemsRejected = hasAiKorItems && !sanitizedKor;
      const aiNaranjoItemsRejected = hasAiNaranjoItems && !sanitizedNaranjo;
      const hasConfirmedNegative =
        authoritativeFacts.temporalOk === false
        || evaluatorDechallengeNo
        || authoritativeFacts.concomCanExplain === true
        || authoritativeFacts.nonDrugExplain === true;
      const isHighSummaryContradicted = (summary: string, kind: 'kor' | 'naranjo') => {
        if (!hasConfirmedNegative) return false;
        const score = Number.parseInt(summary, 10);
        const grade = kind === 'kor' ? computeKorGrade(score) : computeNaranjoGrade(score);
        return grade === 'Probable' || grade === 'Certain' || grade === 'Definite';
      };
      const korLocked = Boolean(existingLocked.korItems?.some((item) => item.locked));
      const naranjoLocked = Boolean(existingLocked.naranjoItems?.some((item) => item.locked));
      const validKorSummary = !hasAiKorItems && isValidScaleSummary(inputKorSummary, 'kor');
      const validNaranjoSummary = !hasAiNaranjoItems && isValidScaleSummary(inputNaranjoSummary, 'naranjo');
      const korSummaryRejected = Boolean(suspect && !unassessablePair && !aiKorItemsRejected && validKorSummary && !korLocked && isHighSummaryContradicted(inputKorSummary!, 'kor'));
      const naranjoSummaryRejected = Boolean(suspect && !unassessablePair && !aiNaranjoItemsRejected && validNaranjoSummary && !naranjoLocked && isHighSummaryContradicted(inputNaranjoSummary!, 'naranjo'));
      const aiKor = !unassessablePair && !aiKorItemsRejected && validKorSummary && !korSummaryRejected ? inputKorSummary! : '';
      const aiNaranjo = !unassessablePair && !aiNaranjoItemsRejected && validNaranjoSummary && !naranjoSummaryRejected ? inputNaranjoSummary! : '';
      const korOmitted = hasAiPairResponse && Boolean(suspect) && !hasAiKorItems && !aiKor && !aiKorItemsRejected && !korSummaryRejected;
      const naranjoOmitted = hasAiPairResponse && Boolean(suspect) && !hasAiNaranjoItems && !aiNaranjo && !aiNaranjoItemsRejected && !naranjoSummaryRejected;
      // 표·AI 불일치 안내(a~d)는 등급이 Possible 이하이거나 본문 회복 문장이 있어도 유지한다.
      const pairConflicts: string[] = [];
      if (hasAiPairResponse && suspect) {
        const aiK1 = slotScoreOf(sanitizedKor?.aiAuthoredItems, 1);
        const aiK2 = slotScoreOf(sanitizedKor?.aiAuthoredItems, 2);
        const aiN2 = slotScoreOf(sanitizedNaranjo?.aiAuthoredItems, 2);
        const aiN3 = slotScoreOf(sanitizedNaranjo?.aiAuthoredItems, 3);
        if (!evaluatorDechallengeAnswered && ((aiK2 !== null && aiK2 > 0) || (aiN3 !== null && aiN3 > 0))) {
          if (outcomeState === false) {
            pairConflicts.push('표 결과(미회복)와 AI 호전 점수 충돌 — 확인 필요');
          } else if (!adr.outcome.trim() && facts.dechallengeImproved === false) {
            pairConflicts.push('결과 미입력·본문 호전 없음 단서와 AI 호전 점수 충돌 — 확인 필요');
          }
        }
        if (authoritativeFacts.temporalOk === true && (aiK1 === -3 || aiN2 === -1)) {
          pairConflicts.push('표 날짜(정순)와 AI 시간 역전 점수 충돌 — 확인 필요');
        }
        if (korSummaryRejected) pairConflicts.push('한국형: 확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
        else if (korOmitted) pairConflicts.push('한국형 척도 미응답');
        else if (missingKorCount > 0) pairConflicts.push(`한국형 개별 문항 미응답 ${missingKorCount}건`);
        else if (aiKor && !korLocked) pairConflicts.push('한국형: 문항 없이 총점만 제시됨');
        if (naranjoSummaryRejected) pairConflicts.push('Naranjo: 확인된 사실과 맞지 않아 요약 점수를 쓰지 않음');
        else if (naranjoOmitted) pairConflicts.push('Naranjo 척도 미응답');
        else if (missingNaranjoCount > 0) pairConflicts.push(`Naranjo 개별 문항 미응답 ${missingNaranjoCount}건`);
        else if (aiNaranjo && !naranjoLocked) pairConflicts.push('Naranjo: 문항 없이 총점만 제시됨');
      }
      const temporalConfirmedInFullFacts =
        effectiveTemporalOk(facts) === true
        && pairConflicts.length === 0
        && authoritativeFacts.dechallengeImproved !== false
        && authoritativeFacts.concomCanExplain !== true
        && authoritativeFacts.nonDrugExplain !== true;
      // 표·답변·잠금과 어긋나는 AI 등급만 대체하고, 미상이나 표-AI 충돌(a~d)은 안내로만 남긴다.
      const upgradeGuard = rawAiWho && authoritativeComputed
        ? assessAiCausalityUpgrade(
            authoritativeComputed.who,
            rawAiWho,
            {
              ...authoritativeFacts,
              specificTestPositive,
              hasRecoveryEvidence,
              continued,
              aiKorItems: hasAiKorItems ? (sanitizedKor?.aiAuthoredItems ?? []) : undefined,
            },
            { ruleWhoForDisplay: computed.who, advisoryConflicts: pairConflicts, temporalConfirmedInFullFacts },
          )
        : null;
      const blockedUpgrade = Boolean(upgradeGuard?.blocked);
      const aiWho = !unassessablePair && !blockedUpgrade ? rawAiWho : '';
      const scaleConflict = pairConflicts.join(' · ');
      const gradeConflict = blockedUpgrade
        ? [upgradeGuard?.message, ...pairConflicts].filter(Boolean).join(' · ')
        : (upgradeGuard?.message || scaleConflict);
      // WHO 상향 차단은 WHO 등급에만 적용한다. AI가 유효한 한국형·Naranjo 문항을 주었으면 보존한다.
      const useAiKorItems = Boolean(suspect && !unassessablePair && sanitizedKor);
      const useAiNaranjoItems = Boolean(suspect && !unassessablePair && sanitizedNaranjo);
      const aiCtcae = aiPair?.ctcae && aiPair.ctcae !== '미평가' ? aiPair.ctcae : '';
      const acceptedAiWho = aiWho;
      const acceptedAiKor = korLocked ? '' : aiKor;
      const acceptedAiNaranjo = naranjoLocked ? '' : aiNaranjo;
      // 척도 전체 누락은 '미평가'·빈 목록(잠금만 보존), 일부 기각·전부 기각·차단은 정순 가점 없이 미응답(0)으로 채운다.
      const omittedKor = suspect && authoritativeComputed && !useAiKorItems && !acceptedAiKor && !aiKorItemsRejected
        ? buildScaleOmittedFallback('kor', existingLocked.korItems)
        : null;
      const omittedNaranjo = suspect && authoritativeComputed && !useAiNaranjoItems && !acceptedAiNaranjo && !aiNaranjoItemsRejected
        ? buildScaleOmittedFallback('naranjo', existingLocked.naranjoItems)
        : null;
      const protectedKor = suspect && authoritativeComputed && !useAiKorItems && !acceptedAiKor && !omittedKor
        ? buildProtectedFallbackChecklist(
            authoritativeComputed.korItems, 'kor', authoritativeFacts,
            existingLocked.korItems, recoveryAnswered, alternativeCauseAnswered, inputKorItems,
          )
        : null;
      const protectedNaranjo = suspect && authoritativeComputed && !useAiNaranjoItems && !acceptedAiNaranjo && !omittedNaranjo
        ? buildProtectedFallbackChecklist(
            authoritativeComputed.naranjoItems, 'naranjo', authoritativeFacts,
            existingLocked.naranjoItems, recoveryAnswered, alternativeCauseAnswered, inputNaranjoItems,
          )
        : null;
      const fallbackWho = blockedUpgrade && authoritativeComputed ? authoritativeComputed.who : computed.who;
      const fallbackKorSummary = omittedKor ? omittedKor.summary : protectedKor ? protectedKor.summary : computed.kor;
      const fallbackNaranjoSummary = omittedNaranjo ? omittedNaranjo.summary : protectedNaranjo ? protectedNaranjo.summary : computed.naranjo;
      const fallbackKorItems = omittedKor ? omittedKor.items : protectedKor ? protectedKor.items : computed.korItems;
      const fallbackNaranjoItems = omittedNaranjo ? omittedNaranjo.items : protectedNaranjo ? protectedNaranjo.items : computed.naranjoItems;
      const hasAiKorContent = Boolean(sanitizedKor && sanitizedKor.aiAuthoredItems.length > 0);
      const hasAiNaranjoContent = Boolean(sanitizedNaranjo && sanitizedNaranjo.aiAuthoredItems.length > 0);
      const aiKorAccepted = (useAiKorItems && hasAiKorContent)
        || (Boolean(acceptedAiKor) && !hasAiKorItems);
      const aiNaranjoAccepted = (useAiNaranjoItems && hasAiNaranjoContent)
        || (Boolean(acceptedAiNaranjo) && !hasAiNaranjoItems);
      const savedAiKorItems = rawKorUnlocked?.length ? snapshotRawAiItems(rawKorUnlocked, 'kor') : undefined;
      const savedAiNaranjoItems = rawNaranjoUnlocked?.length ? snapshotRawAiItems(rawNaranjoUnlocked, 'naranjo') : undefined;
      const savedAiKor = hasAiPairResponse
        ? (inputKorSummary && inputKorSummary !== '미평가' ? inputKorSummary : (!savedAiKorItems?.length ? '미평가' : undefined))
        : undefined;
      const savedAiNaranjo = hasAiPairResponse
        ? (inputNaranjoSummary && inputNaranjoSummary !== '미평가' ? inputNaranjoSummary : (!savedAiNaranjoItems?.length ? '미평가' : undefined))
        : undefined;
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (lockedWho || acceptedAiWho || fallbackWho) : '미평가',
        ...(rawAiWho ? { aiWho: rawAiWho } : {}),
        ...(savedAiKor ? { aiKor: savedAiKor } : {}),
        ...(savedAiNaranjo ? { aiNaranjo: savedAiNaranjo } : {}),
        ...(savedAiKorItems ? { aiKorItems: savedAiKorItems } : {}),
        ...(savedAiNaranjoItems ? { aiNaranjoItems: savedAiNaranjoItems } : {}),
        ...(suspect ? { ruleWho: fallbackWho } : {}),
        ...(blockedUpgrade ? { whoBlocked: true } : {}),
        ...(lockedWho ? { whoLocked: true } : {}),
        kor: suspect ? (useAiKorItems ? sanitizedKor!.summary : acceptedAiKor || fallbackKorSummary) : '미평가',
        naranjo: suspect
          ? (useAiNaranjoItems ? sanitizedNaranjo!.summary : acceptedAiNaranjo || fallbackNaranjoSummary)
          : '미평가',
        ctcae: aiCtcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        source: acceptedAiWho || aiKorAccepted || aiNaranjoAccepted
          || (!unassessablePair && !blockedUpgrade && aiCtcae) ? 'ai' : 'rule',
        ...(gradeConflict ? { gradeConflict } : {}),
        ...(scaleConflict ? { scaleConflict } : {}),
        korItems: suspect
          ? (useAiKorItems ? sanitizedKor!.items : !acceptedAiKor ? fallbackKorItems : undefined)
          : undefined,
        naranjoItems: suspect
          ? (useAiNaranjoItems ? sanitizedNaranjo!.items : !acceptedAiNaranjo ? fallbackNaranjoItems : undefined)
          : undefined,
      });
    }
  }
  return dedupePairEvals(out);
}
