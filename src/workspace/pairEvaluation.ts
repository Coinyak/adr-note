import { drugNameMatches } from '../utils/drugNameMatch';
import { normalizeModelText } from '../utils/modelText';
import { derivePairFactsWithSources } from './scopedFactAuthority';
import { parseOutcomeState } from '../domain/dechallengeFacts';
import { hasExplicitRecoveryEvidence, selectPairScopedDetail } from '../domain/temporalFacts';

import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, PairEval, PolicyMode } from '../types/adr';
import { isOffTablePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { continuedActionState } from '../utils/continuedAction';
import { whoGradeNotice } from '../domain/gradeNotice';
import { summaryConflict } from '../domain/summaryValidity';
import { resolvePairScale, resolveRemoteCausalityScale } from './pairScale';
import { offTablePairEval, retainsTableNames, splitOffTablePairs, tableNamesOf } from './offTablePairs';
import { resolveScopedAnswerOverrides } from './clarificationApply';
import { NO_ANSWER_OVERRIDES } from '../domain/clinicalFactAuthority';
import {
  hasLockedKorSpecificTestPositive,
  isAnsweredItem,
  isPositiveRecoveryOutcome,
  isSinglePairCase,
  snapshotRawAiItems,
} from '../domain/causalityScoring';
import {
  evaluateFactsLocalFallback,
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
  // 같은 이름의 행이 여럿이면(투여 회차별 행) 같은 약이므로 첫 행을 쓴다.
  if (exact.length > 0) return exact[0];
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

/** 지금 문서가 말하는 쌍. 표의 행 쌍과 AI가 적은 표 밖 쌍이며, 지운 행이나 이름이 바뀐 표의 옛 평가는 뺀다. */
export function listedPairEvals(c: AdrCase): PairEval[] {
  const tableNames = tableNamesOf(c, normalizePairPart);
  const { terms, drugs } = tableNames;
  const hasSuspect = c.suspectRows.some((row) => !isPlaceholderText(row.drug));
  return (c.evalSummary.pairEvals ?? []).filter((pair) => {
    if (isOffTablePair(pair)) return retainsTableNames(pair.tableNames, tableNames);
    const drug = normalizePairPart(pair.drug || '');
    return terms.includes(normalizePairPart(pair.term || '')) && (drug ? drugs.includes(drug) : !hasSuspect);
  });
}

/**
 * 대표 쌍의 이상반응 행과 약물 행. 쌍 평가가 없으면 이상반응 1건·의심약 1건 이하일 때만 특정한다.
 * 소유 쌍이나 약물을 명확히 식별할 수 없으면 첫 의심약으로 대체하지 않고 null을 반환한다.
 */
export function resolveRepresentativeRows(c: AdrCase, activePairs: readonly PairEval[]) {
  const realAdrs = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  if (activePairs.length === 0) {
    if (realAdrs.length !== 1 || realSuspects.length > 1) return null;
    return { pair: null, adr: realAdrs[0], suspect: realSuspects[0] ?? null };
  }
  const repPair = uniqueRepresentativePair(activePairs);
  // 표 밖 쌍이 대표면 표의 어느 행도 그 쌍의 근거가 아니다.
  if (!repPair || isOffTablePair(repPair)) return null;
  const adrKey = normalizePairPart(repPair.term);
  const matchedAdrs = realAdrs.filter((r) => normalizePairPart(r.term) === adrKey);
  if (matchedAdrs.length !== 1) return null;
  const pairDrug = repPair.drug ? normalizePairPart(repPair.drug) : '';
  const drugs = [...realSuspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
  const matchedSuspect = matchDrugForPair(drugs, pairDrug);
  if (pairDrug && !matchedSuspect) return null;
  if (!pairDrug && realSuspects.length > 1) return null;
  const suspect = matchedSuspect ?? (!pairDrug && realSuspects.length === 1 ? realSuspects[0] : null);
  return { pair: repPair, adr: matchedAdrs[0], suspect };
}

/**
 * 대표 등급을 소유한 쌍을 유일하게 식별해 쌍별 평가와 동일한 근거(확인 질문 답변·특이검사 잠금)를 반환한다.
 */
export function resolveRepresentativePairFacts(
  c: AdrCase,
  activePairs: readonly PairEval[],
): {
  pair: PairEval | null;
  facts: ClinicalFactsPayload;
  authoritativeFacts: ClinicalFactsPayload;
} | null {
  const rows = resolveRepresentativeRows(c, activePairs);
  if (!rows) return null;
  const { pair, adr, suspect } = rows;
  const singlePairCase = !pair || isSinglePairCase({ adrRows: c.adrRows, suspectRows: c.suspectRows, pairEvals: activePairs });
  const base = derivePairFactsWithSources(c, adr, suspect);
  // 약을 적지 않은 쌍의 잠금 문항은 단일 쌍 사례에서만 이 쌍의 근거로 인정한다.
  const pairKorItems = pair && (normalizePairPart(pair.drug || '') || singlePairCase) ? pair.korItems : undefined;
  const specificTestPositive = hasPairSpecificTestPositive(c, base.authoritativeFacts, pairKorItems, singlePairCase);
  return {
    pair,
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
  const suspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
  const { rowPairs: prevList, offTable, tableNames } = splitOffTablePairs(c, prevPairs || [], normalizePairPart, (drug) => matchDrugForPair(drugs, drug));
  const out: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const adrKey = normalizePairPart(adr.term);
    const termPairs = prevList.filter((p) => normalizePairPart(p.term) === adrKey);
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug ? normalizePairPart(candidate.drug) : '';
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
      // 평가자가 확인 질문에 직접 답한 값만 AI보다 우선한다.
      const overrides = suspect ? resolveScopedAnswerOverrides(c, suspect.drug, adr.term) : NO_ANSWER_OVERRIDES;
      const evaluatorDechallengeAnswered = sources.dechallenge === 'user_answer' && authoritativeFacts.dechallengeImproved !== null;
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
      const givenWho = aiPair?.aiWho || (lockedWho || hasKorRaw || hasNaranjoRaw ? '' : aiPair?.who);
      const rawAiWho = givenWho && givenWho !== '미평가' ? givenWho : '';
      const savedAiKorItems = snapshotRawAiItems(inputKorItems, 'kor');
      const savedAiNaranjoItems = snapshotRawAiItems(inputNaranjoItems, 'naranjo');
      const hasAiPairResponse = Boolean(
        rawAiWho
        || savedAiKorItems
        || savedAiNaranjoItems
        || (inputKorSummary && inputKorSummary !== '미평가')
        || (inputNaranjoSummary && inputNaranjoSummary !== '미평가')
        || (aiPair?.ctcae && aiPair.ctcae !== '미평가'),
      );
      const remoteEval = await evaluateCausalitySafe(facts, policy, existingLocked).catch(() => null);
      const remoteKor = remoteEval
        ? resolveRemoteCausalityScale({
            kind: 'kor',
            remoteItems: remoteEval.korItems,
            remoteScore: remoteEval.korScore,
            remoteGrade: remoteEval.korGrade,
            facts,
            targetCase: sliceCase,
            existingLocked: existingLocked.korItems,
          })
        : null;
      const remoteNar = remoteEval
        ? resolveRemoteCausalityScale({
            kind: 'naranjo',
            remoteItems: remoteEval.naranjoItems,
            remoteScore: remoteEval.naranjoScore,
            remoteGrade: remoteEval.naranjoGrade,
            facts,
            targetCase: sliceCase,
            existingLocked: existingLocked.naranjoItems,
          })
        : null;
      const computed = remoteEval
        ? {
            who: remoteEval.whoGrade,
            kor: remoteKor!.summary,
            naranjo: remoteNar!.summary,
            ctcae: remoteEval.ctcaeSummary,
            korItems: remoteKor!.items,
            naranjoItems: remoteNar!.items,
          }
        : evaluateFactsLocalFallback(facts, policy, sliceCase, existingLocked);
      const scaleOf = (kind: 'kor' | 'naranjo') => (suspect
        ? resolvePairScale({
            kind,
            aiItems: kind === 'kor' ? savedAiKorItems : savedAiNaranjoItems,
            aiSummary: kind === 'kor' ? inputKorSummary : inputNaranjoSummary,
            locked: kind === 'kor' ? existingLocked.korItems : existingLocked.naranjoItems,
            overrides,
            hasAiPairResponse,
            rule: kind === 'kor'
              ? { summary: computed.kor, items: computed.korItems }
              : { summary: computed.naranjo, items: computed.naranjoItems },
          })
        : { summary: '미평가', items: undefined, fromAi: false });
      const kor = scaleOf('kor');
      const naranjo = scaleOf('naranjo');
      const slotScoreOf = (items: readonly CausalityChecklistItem[] | undefined, slot: number): number | null => {
        const found = items?.find((item) => isAnsweredItem(item) && item.label.startsWith(`${slot}.`));
        return found ? found.score : null;
      };
      const outcomeState = parseOutcomeState(adr.outcome);
      // 표가 미회복이 아닐 때만 본문 호전 기록을 '중단 후 경과 모름' 안내 생략용으로 참고한다(점수·등급 미사용).
      const hasRecoveryEvidence =
        isPositiveRecoveryOutcome(adr.outcome)
        || (outcomeState !== false
          && facts.dechallengeImproved !== false
          && (facts.dechallengeImproved === true || hasExplicitRecoveryEvidence(selectPairScopedDetail(c, adr.term, suspect?.drug))));
      // 표와 AI 문항이 어긋나는 곳. 점수는 그대로 두고 알리기만 한다.
      const pairConflicts: string[] = [];
      if (suspect) {
        const aiK1 = slotScoreOf(savedAiKorItems, 1);
        const aiK2 = slotScoreOf(savedAiKorItems, 2);
        const aiN2 = slotScoreOf(savedAiNaranjoItems, 2);
        const aiN3 = slotScoreOf(savedAiNaranjoItems, 3);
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
      }
      const impossible = summaryConflict(kor.items ? '' : kor.summary, naranjo.items ? '' : naranjo.summary);
      if (impossible) pairConflicts.push(impossible);
      // 쌍마다 한 줄만 알린다. 등급 안내가 있으면 문항 안내보다 먼저다.
      const gradeNotice = suspect && rawAiWho
        ? whoGradeNotice({ aiWho: rawAiWho, facts: authoritativeFacts, overrides, continued, hasRecoveryEvidence, notRecovered: outcomeState === false })
        : '';
      const scaleConflict = gradeNotice ? '' : pairConflicts[0] ?? '';
      const gradeConflict = gradeNotice || scaleConflict;
      const aiCtcae = aiPair?.ctcae && aiPair.ctcae !== '미평가' ? aiPair.ctcae : '';
      const savedAiKor = hasAiPairResponse
        ? (inputKorSummary && inputKorSummary !== '미평가' ? inputKorSummary : (!savedAiKorItems ? '미평가' : undefined))
        : undefined;
      const savedAiNaranjo = hasAiPairResponse
        ? (inputNaranjoSummary && inputNaranjoSummary !== '미평가' ? inputNaranjoSummary : (!savedAiNaranjoItems ? '미평가' : undefined))
        : undefined;
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (lockedWho || rawAiWho || computed.who) : '미평가',
        ...(rawAiWho ? { aiWho: rawAiWho } : {}),
        ...(rawAiWho && aiPair?.aiFirstWho ? { aiFirstWho: aiPair.aiFirstWho } : {}),
        ...(savedAiKor ? { aiKor: savedAiKor } : {}),
        ...(savedAiNaranjo ? { aiNaranjo: savedAiNaranjo } : {}),
        ...(savedAiKorItems ? { aiKorItems: savedAiKorItems } : {}),
        ...(savedAiNaranjoItems ? { aiNaranjoItems: savedAiNaranjoItems } : {}),
        ...(suspect ? { ruleWho: computed.who } : {}),
        ...(lockedWho ? { whoLocked: true } : {}),
        kor: kor.summary,
        naranjo: naranjo.summary,
        ctcae: aiCtcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        source: rawAiWho || aiCtcae || kor.fromAi || naranjo.fromAi ? 'ai' : 'rule',
        ...(gradeConflict ? { gradeConflict } : {}),
        ...(scaleConflict ? { scaleConflict } : {}),
        korItems: kor.items,
        naranjoItems: naranjo.items,
      });
    }
  }
  return dedupePairEvals([...out, ...offTable.map((pair, index) => offTablePairEval(pair, index, tableNames))]);
}
