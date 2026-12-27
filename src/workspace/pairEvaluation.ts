import { drugNameMatches } from '../utils/drugNameMatch';
import { normalizeModelText } from '../utils/modelText';
import { applyScopedAnswers } from './clarificationApply';

import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, AdrRow, CausalityChecklistItem, PairEval, PolicyMode, SuspectRow } from '../types/adr';
import { uniqueRepresentativePair } from '../domain/gradeStatus';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { continuedActionState } from '../utils/continuedAction';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import {
  fallbackChecklistItems,
  filterAiChecklistAgainstFacts,
  hasLockedKorSpecificTestPositive,
  isPositiveRecoveryOutcome,
  isSinglePairCase,
  sanitizeAndScoreAiChecklist,
} from '../domain/causalityScoring';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  deriveClinicalFactsForPair,
  enrichChecklistItems,
  evaluateFactsLocalFallback,
  extractWhoKey,
  formatCausalityScaleSummary,
  hasExplicitRecoveryEvidence,
  mergeLockedChecklistItems,
  selectPairScopedDetail,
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
    return {
      ...pair,
      id: `ai_pair_${index}_${pair.term}`,
      aiWho: pair.who,
      ...(old?.whoLocked ? { who: old.who, whoLocked: true } : {}),
      korItems: mergeIncomingChecklist(pair.korItems, old?.korItems),
      naranjoItems: mergeIncomingChecklist(pair.naranjoItems, old?.naranjoItems),
    };
  });
  return dedupePairEvals(pairs);
}

export { drugNameMatches } from '../utils/drugNameMatch';

function deriveScopedPairFacts(
  c: AdrCase,
  adr: AdrRow,
  suspect: Pick<SuspectRow, 'drug' | 'startDate' | 'startTime' | 'action' | 'rechallenge'> | null,
): ClinicalFactsPayload {
  return applyScopedAnswers(c, suspect?.drug || '', adr.term, deriveClinicalFactsForPair(c, adr, suspect));
}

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
): { pair: PairEval | null; facts: ClinicalFactsPayload } | null {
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
    const baseFacts = deriveScopedPairFacts(c, matchedAdrs[0], suspect);
    const pairKorItems = matchedSuspect || (!pairDrug && singlePairCase) ? repPair.korItems : undefined;
    const specificTestPositive = hasPairSpecificTestPositive(c, baseFacts, pairKorItems, singlePairCase);
    return {
      pair: repPair,
      facts: specificTestPositive ? { ...baseFacts, specificTestPositive: true } : baseFacts,
    };
  }
  if (realAdrs.length !== 1 || realSuspects.length > 1) return null;
  const suspect = realSuspects[0] ?? null;
  const baseFacts = deriveScopedPairFacts(c, realAdrs[0], suspect);
  const specificTestPositive = hasPairSpecificTestPositive(c, baseFacts, undefined, true);
  return {
    pair: null,
    facts: specificTestPositive ? { ...baseFacts, specificTestPositive: true } : baseFacts,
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
      // 확인 질문이 있다는 이유만으로 후보 쌍을 버리지 않는다. 답변은 아래 applyScopedAnswers가
      // 사실에 반영하고, 근거 없는 WHO 상향만 상향 가드에서 차단한다.
      const aiPair = pairDrug && !matchedSuspect ? undefined : candidate;
      const facts = deriveScopedPairFacts(c, adr, suspect);
      const continued = suspect?.action === '용량변경없음' || continuedActionState(c, suspect?.drug || '', adr.term).continued;
      // 평가자가 확인 질문에 직접 답한 '중단 후 호전'과 '대체원인'은 AI 문항보다 우선한다.
      const recoveryAnswered = applyScopedAnswers(
        c, suspect?.drug || '', adr.term, { dechallengeImproved: null as boolean | null },
      ).dechallengeImproved === true;
      const altAnswered = applyScopedAnswers(
        c, suspect?.drug || '', adr.term, { concomCanExplain: null as boolean | null, nonDrugExplain: null as boolean | null },
      );
      const alternativeCauseAnswered = altAnswered.concomCanExplain !== null || altAnswered.nonDrugExplain !== null;
      const sliceCase: AdrCase = {
        ...c,
        suspectRows: suspect ? [suspect] : [],
        adrRows: [adr],
      };
      const existingLocked = {
        korItems: matchedSuspect ? candidate?.korItems : undefined,
        naranjoItems: matchedSuspect ? candidate?.naranjoItems : undefined,
      };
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
      // '미평가'는 AI가 값을 주지 않았다는 뜻이고, 전언·기록 미확인 사례(Unassessable)에서는
      // 이전 저장된 일반 등급을 재사용하지 않는다. 다만 AI가 Possible 이상으로 올린 경우에는
      // 등급을 채택하지 않더라도 상향 불일치(gradeConflict)는 표시해야 한다.
      const unassessablePair = extractWhoKey(computed.who) === 'Unassessable';
      const lockedWho = matchedSuspect && candidate?.whoLocked ? candidate.who : '';
      const givenWho = aiPair?.aiWho || (lockedWho ? '' : aiPair?.who);
      const rawAiWho = givenWho && givenWho !== '미평가' ? givenWho : '';
      // 확정된 공통 사실과 모순되는 AI 문항만 제외하고 나머지 AI 문항은 보존한다.
      const validKorItems = aiPair?.korItems?.length
        ? filterAiChecklistAgainstFacts(aiPair.korItems, 'kor', facts, existingLocked.korItems, recoveryAnswered, alternativeCauseAnswered)
        : [];
      const validNaranjoItems = aiPair?.naranjoItems?.length
        ? filterAiChecklistAgainstFacts(aiPair.naranjoItems, 'naranjo', facts, existingLocked.naranjoItems, recoveryAnswered, alternativeCauseAnswered)
        : [];
      const sanitizedKor = validKorItems.length
        ? sanitizeAndScoreAiChecklist(
            validKorItems, 'kor', existingLocked.korItems,
            fallbackChecklistItems(computed.korItems, 'kor', facts, recoveryAnswered, alternativeCauseAnswered),
          )
        : null;
      const sanitizedNaranjo = validNaranjoItems.length
        ? sanitizeAndScoreAiChecklist(
            validNaranjoItems,
            'naranjo',
            existingLocked.naranjoItems,
            fallbackChecklistItems(computed.naranjoItems, 'naranjo', facts, recoveryAnswered, alternativeCauseAnswered),
          )
        : null;
      const hasRecoveryEvidence = hasExplicitRecoveryEvidence(
        selectPairScopedDetail(c, adr.term, suspect?.drug),
      ) || isPositiveRecoveryOutcome(adr.outcome);
      const specificTestPositive = hasPairSpecificTestPositive(c, facts, existingLocked.korItems, singlePairCase);
      // 확인된 사실과 어긋나는 AI 등급만 규칙 등급으로 바꾸고, 확인하지 못한 기준은 알리기만 한다.
      const upgradeGuard = rawAiWho
        ? assessAiCausalityUpgrade(computed.who, rawAiWho, {
            ...facts,
            specificTestPositive,
            hasRecoveryEvidence,
            continued,
            aiKorItems: aiPair?.korItems?.length
              ? (sanitizedKor?.aiAuthoredItems ?? [])
              : aiPair?.korItems?.filter((item) => !item.locked),
          })
        : null;
      const blockedUpgrade = Boolean(upgradeGuard?.blocked);
      const aiWho = !unassessablePair && !blockedUpgrade ? rawAiWho : '';
      // WHO 상향 차단은 WHO 등급에만 적용한다. AI가 유효한 한국형·Naranjo 문항을 주었으면
      // 그 문항과 요약은 지우지 않고 보존한다.
      const useAiKorItems = Boolean(suspect && !unassessablePair && sanitizedKor);
      const useAiNaranjoItems = Boolean(suspect && !unassessablePair && sanitizedNaranjo);
      // AI 문항이 모두 사실 모순으로 제외되면 AI 요약 문자열도 쓰지 않고 규칙 계산을 따른다.
      const aiKorItemsRejected = Boolean(aiPair?.korItems?.length) && !sanitizedKor;
      const aiNaranjoItemsRejected = Boolean(aiPair?.naranjoItems?.length) && !sanitizedNaranjo;
      const aiKor = !unassessablePair && !aiKorItemsRejected && aiPair?.kor && aiPair.kor !== '미평가' ? aiPair.kor : '';
      const aiNaranjo = !unassessablePair && !aiNaranjoItemsRejected && aiPair?.naranjo && aiPair.naranjo !== '미평가' ? aiPair.naranjo : '';
      const aiCtcae = aiPair?.ctcae && aiPair.ctcae !== '미평가' ? aiPair.ctcae : '';
      const acceptedAiWho = aiWho;
      const acceptedAiKor = existingLocked.korItems?.some((item) => item.locked)
        || (blockedUpgrade && !useAiKorItems) ? '' : aiKor;
      const acceptedAiNaranjo = existingLocked.naranjoItems?.some((item) => item.locked)
        || (blockedUpgrade && !useAiNaranjoItems) ? '' : aiNaranjo;
      const hasAiKorContent = Boolean(sanitizedKor && sanitizedKor.aiAuthoredItems.length > 0);
      const hasAiNaranjoContent = Boolean(sanitizedNaranjo && sanitizedNaranjo.aiAuthoredItems.length > 0);
      const aiKorAccepted = (useAiKorItems && hasAiKorContent)
        || (Boolean(acceptedAiKor) && !aiPair?.korItems?.length);
      const aiNaranjoAccepted = (useAiNaranjoItems && hasAiNaranjoContent)
        || (Boolean(acceptedAiNaranjo) && !aiPair?.naranjoItems?.length);
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (lockedWho || acceptedAiWho || computed.who) : '미평가',
        ...(rawAiWho ? { aiWho: rawAiWho } : {}),
        ...(suspect ? { ruleWho: computed.who } : {}),
        ...(blockedUpgrade ? { whoBlocked: true } : {}),
        ...(lockedWho ? { whoLocked: true } : {}),
        kor: suspect ? (useAiKorItems ? sanitizedKor!.summary : acceptedAiKor || computed.kor) : '미평가',
        naranjo: suspect
          ? (useAiNaranjoItems ? sanitizedNaranjo!.summary : acceptedAiNaranjo || computed.naranjo)
          : '미평가',
        ctcae: aiCtcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        source: acceptedAiWho || aiKorAccepted || aiNaranjoAccepted
          || (!unassessablePair && !blockedUpgrade && aiCtcae) ? 'ai' : 'rule',
        ...(upgradeGuard?.message ? { gradeConflict: upgradeGuard.message } : {}),
        korItems: suspect
          ? (useAiKorItems ? sanitizedKor!.items : !acceptedAiKor ? computed.korItems : undefined)
          : undefined,
        naranjoItems: suspect
          ? (useAiNaranjoItems ? sanitizedNaranjo!.items : !acceptedAiNaranjo ? computed.naranjoItems : undefined)
          : undefined,
      });
    }
  }
  return dedupePairEvals(out);
}
