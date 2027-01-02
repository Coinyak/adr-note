import {
  classifyDrugMatch,
  matchDrugPairs,
  preferMoreSpecificDrug,
  resolveUniqueDrugMatch,
} from '../utils/drugNameMatch';
import {
  collapseSpaces,
  createDrugStructureScope,
  identityKeyOf,
  type DrugStructureScope,
} from '../utils/drugStructure';
export {
  classifyDrugMatch,
  drugNameMatches,
  resolveUniqueDrugMatch,
  strengthsCompatible,
} from '../utils/drugNameMatch';
import {
  dedupePairEvalsWithScope,
  evaluationWeight,
} from './pairRecordIdentity';
import { normalizeModelText } from '../utils/modelText';
import { derivePairFactsForRows, derivePairFactsWithSources } from './scopedFactAuthority';
import { parseOutcomeState } from '../domain/dechallengeFacts';
import { hasExplicitRecoveryEvidence, selectPairScopedDetail } from '../domain/temporalFacts';

import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, PairEval, PolicyMode } from '../types/adr';
import { isOffTablePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { resolveChecklistSlot } from '../domain/scaleTotal';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { continuedActionState } from '../utils/continuedAction';
import { whoGradeNotice } from '../domain/gradeNotice';
import { summaryConflict } from '../domain/summaryValidity';
import { resolvePairScale, resolveRemoteCausalityScale } from './pairScale';
import { isLockedPair, offTablePairEval, retainsOffTablePair, splitOffTablePairs, tableNamesOf } from './offTablePairs';
import { resolveScopedAnswerOverrides } from './clarificationApply';
import { NO_ANSWER_OVERRIDES, resolveChecklistAnswerConflicts } from '../domain/clinicalFactAuthority';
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
  return collapseSpaces(normalizeModelText(value || '').normalize('NFKC')).toLowerCase();
}

function matchDrugRowsForPair<T extends { drug: string }>(
  drugs: readonly T[],
  pairDrug: string,
  scope?: DrugStructureScope,
): T[] {
  if (!pairDrug) return [];
  return resolveUniqueDrugMatch(drugs, pairDrug, (row) => row.drug, scope);
}

export function pairKey(term: string, drug: string): string {
  return `${normalizePairPart(term)}::${normalizePairPart(drug)}`;
}

/** 같은 이상반응과 표의 같은 약에서 빈 중복과 동일 내용 반복만 정리하고 독립 기록은 보존한다. */
export function dedupePairEvals(pairs: PairEval[]): PairEval[] {
  return dedupePairEvalsWithScope(pairs);
}

function mergeIncomingChecklist(
  kind: 'kor' | 'naranjo',
  incoming?: CausalityChecklistItem[],
  previous?: CausalityChecklistItem[],
): CausalityChecklistItem[] | undefined {
  const locked = previous?.filter((item) => item.locked) ?? [];
  if (!incoming?.length) return locked.length ? locked : incoming;
  if (!locked.length) return incoming;
  return mergeLockedChecklistItems(incoming, locked, kind);
}

export function replaceAiPairEvals(
  incomingPairs: Omit<PairEval, 'id'>[],
  previousPairs?: PairEval[],
  tableDrugs?: readonly string[],
): PairEval[] {
  const scope = createDrugStructureScope();
  const prevList = previousPairs ?? [];
  const matched = matchDrugPairs(
    incomingPairs,
    prevList,
    normalizePairPart,
    {
      scope,
      ...(tableDrugs?.length ? { disambiguate: { side: 'left', tableDrugs } } : {}),
    },
  );
  const matchedOld = new Set<PairEval>();
  const pairs = incomingPairs.map((pair, index): PairEval => {
    const prevIdx = matched.get(index);
    const old = prevIdx !== undefined ? prevList[prevIdx] : undefined;
    if (old) matchedOld.add(old);
    const drug = !old || scope.classify(old.drug, pair.drug) === 'exact'
      ? pair.drug
      : preferMoreSpecificDrug(pair.drug, old.drug);
    const aiKorItems = snapshotRawAiItems(pair.korItems, 'kor');
    const aiNaranjoItems = snapshotRawAiItems(pair.naranjoItems, 'naranjo');
    const aiKor = pair.kor && pair.kor !== '미평가' ? pair.kor : (!aiKorItems?.length ? '미평가' : undefined);
    const aiNaranjo = pair.naranjo && pair.naranjo !== '미평가' ? pair.naranjo : (!aiNaranjoItems?.length ? '미평가' : undefined);
    return {
      ...pair,
      drug,
      id: `ai_pair_${index}_${pair.term}`,
      aiWho: pair.who,
      ...(aiKor ? { aiKor } : {}),
      ...(aiNaranjo ? { aiNaranjo } : {}),
      ...(aiKorItems ? { aiKorItems } : {}),
      ...(aiNaranjoItems ? { aiNaranjoItems } : {}),
      ...(old?.whoLocked ? { who: old.who, whoLocked: true } : {}),
      korItems: mergeIncomingChecklist('kor', pair.korItems, old?.korItems),
      naranjoItems: mergeIncomingChecklist('naranjo', pair.naranjoItems, old?.naranjoItems),
    };
  });
  // AI가 새 응답에서 누락한 기존 잠금 쌍은 없던 AI 원답을 만들지 않고 그대로 보존한다.
  for (const old of prevList) {
    if (!matchedOld.has(old) && isLockedPair(old)) pairs.push(old);
  }
  return dedupePairEvalsWithScope(pairs, scope, tableDrugs);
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

/** 지금 문서가 말하는 쌍. 표의 행 쌍과 AI가 적은 표 밖 쌍이며, 지운 행이나 이름이 바뀐 표의 옛 평가는 뺀다. */
export function listedPairEvals(c: AdrCase): PairEval[] {
  const tableNames = tableNamesOf(c, normalizePairPart);
  const { terms, drugs } = tableNames;
  const hasSuspect = c.suspectRows.some((row) => !isPlaceholderText(row.drug));
  return (c.evalSummary.pairEvals ?? []).filter((pair) => {
    if (isOffTablePair(pair)) return retainsOffTablePair(pair, tableNames, normalizePairPart);
    const drug = normalizePairPart(pair.drug || '');
    return terms.includes(normalizePairPart(pair.term || ''))
      && (drug ? drugs.some((name) => classifyDrugMatch(name, drug) === 'exact') : !hasSuspect);
  });
}

function sameEpisodeFacts(rows: ReadonlyArray<{ startDate: string; endDate: string; action: string; rechallenge?: string; dose?: string }>): boolean {
  const first = rows[0];
  return rows.every((row) =>
    row.startDate === first.startDate
    && row.endDate === first.endDate
    && row.action === first.action
    && (row.rechallenge ?? '') === (first.rechallenge ?? '')
    && (row.dose ?? '') === (first.dose ?? ''));
}

/**
 * 대표 쌍의 이상반응 행과 약물 행. 쌍 평가가 없으면 이상반응 1건·의심약 1건 이하일 때만 특정한다.
 * 소유 쌍이나 약물을 명확히 식별할 수 없거나 동일 약 다중 회차 속성이 다르면 null을 반환한다.
 */
export function resolveRepresentativeRows(c: AdrCase, activePairs: readonly PairEval[]) {
  const realAdrs = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  const realSuspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  if (activePairs.length === 0) {
    if (realAdrs.length !== 1 || realSuspects.length > 1) return null;
    return { pair: null, adr: realAdrs[0], suspect: realSuspects[0] ?? null };
  }
  const repPair = uniqueRepresentativePair(activePairs) ?? (c.evalSummary.aiReview && activePairs.length === 1 ? activePairs[0] : null);
  // 표 밖 쌍이 대표면 표의 어느 행도 그 쌍의 근거가 아니다.
  if (!repPair || isOffTablePair(repPair)) return null;
  const adrKey = normalizePairPart(repPair.term);
  const matchedAdrs = realAdrs.filter((r) => normalizePairPart(r.term) === adrKey);
  if (matchedAdrs.length !== 1) return null;
  const pairDrug = repPair.drug ? normalizePairPart(repPair.drug) : '';
  const drugs = [...realSuspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
  const matchedRows = matchDrugRowsForPair(drugs, pairDrug);
  if (pairDrug && matchedRows.length === 0) return null;
  if (matchedRows.length > 1 && !sameEpisodeFacts(matchedRows)) return null;
  if (!pairDrug && realSuspects.length > 1) return null;
  const suspect = matchedRows[0] ?? (!pairDrug && realSuspects.length === 1 ? realSuspects[0] : null);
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
  prevPairs?: PairEval[],
  opts?: { preserveUnmatchedLocked?: boolean },
): Promise<PairEval[]> {
  const scope = createDrugStructureScope();
  const rows = c.adrRows.filter((r) => !isPlaceholderText(r.term));
  const suspects = c.suspectRows.filter((s) => !isPlaceholderText(s.drug));
  const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
  const rowByCanonical = new Map<string, typeof drugs>();
  const rowByIdentity = new Map<string, typeof drugs>();
  for (const row of drugs) {
    const struct = scope.read(row.drug);
    if (struct.canonical) {
      const list = rowByCanonical.get(struct.canonical);
      if (list) list.push(row);
      else rowByCanonical.set(struct.canonical, [row]);
    }
    const idKey = identityKeyOf(struct);
    const idList = rowByIdentity.get(idKey);
    if (idList) idList.push(row);
    else rowByIdentity.set(idKey, [row]);
  }
  const rowMatchCache = new Map<string, typeof drugs>();
  const resolveRows = (rawDrug: string): typeof drugs => {
    if (!rawDrug?.trim()) return [];
    const hit = rowMatchCache.get(rawDrug);
    if (hit) return hit;
    const struct = scope.read(rawDrug);
    let matched = struct.canonical ? rowByCanonical.get(struct.canonical) : undefined;
    if (!matched?.length) {
      const byId = rowByIdentity.get(identityKeyOf(struct));
      if (byId?.length) {
        const distinctCanons = new Set(byId.map((row) => scope.read(row.drug).canonical));
        matched = distinctCanons.size === 1 ? byId : [];
      }
    }
    if (!matched?.length) {
      matched = matchDrugRowsForPair(drugs, rawDrug, scope);
    }
    rowMatchCache.set(rawDrug, matched);
    return matched;
  };
  const { rowPairs: prevList, offTable, tableNames } = splitOffTablePairs(
    c,
    prevPairs || [],
    normalizePairPart,
    (drug) => (resolveRows(drug).length > 0 ? true : undefined),
    opts,
  );
  const out: PairEval[] = [];
  const extraOffTable: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const adrKey = normalizePairPart(adr.term);
    const rawTermPairs = prevList.filter((p) => normalizePairPart(p.term) === adrKey);
    const lockedTermPairs = rawTermPairs.filter(isLockedPair);
    const literalMatchedDrugs = new Set<string>();
    const exactMatchedDrugs = new Set<string>();
    for (const pair of rawTermPairs) {
      const matchedRows = resolveRows(pair.drug || '');
      if (matchedRows.length === 0) continue;
      const rowCanon = scope.read(matchedRows[0].drug).canonical;
      const rowIdKey = scope.key(matchedRows[0].drug);
      if (scope.read(pair.drug || '').canonical === rowCanon && evaluationWeight(pair) > 0) {
        literalMatchedDrugs.add(rowCanon);
      }
      if (scope.classify(matchedRows[0].drug, pair.drug || '') === 'exact') {
        exactMatchedDrugs.add(rowIdKey);
      }
    }
    // 같은 표 약 행에 원표기 소유자나 exact 쌍이 있으면 다른 표기·느슨한 쌍으로 덮지 않는다.
    // 독립 근거가 있는 쌍이나 복수 잠금 소유자 사이의 모호한 새 응답은 표 밖으로 분리 보존한다.
    const termPairs = rawTermPairs.filter((pair) => {
      const rawDrug = pair.drug || '';
      if (!isLockedPair(pair) && (pair.id.startsWith('ai_pair_') || isOffTablePair(pair))) {
        const matchingLocked = lockedTermPairs.filter((locked) => {
          const kind = scope.classify(locked.drug, rawDrug);
          return kind === 'exact' || kind === 'compatible';
        });
        if (matchingLocked.length >= 2) {
          extraOffTable.push(pair);
          return false;
        }
      }
      const matchedRows = resolveRows(rawDrug);
      if (matchedRows.length === 0) return true;
      const rowCanon = scope.read(matchedRows[0].drug).canonical;
      const pairCanon = scope.read(rawDrug).canonical;
      if (pairCanon !== rowCanon && literalMatchedDrugs.has(rowCanon)) {
        if (evaluationWeight(pair) === 0) return false;
        extraOffTable.push(pair);
        return false;
      }
      if (isLockedPair(pair)) return true;
      if (scope.classify(matchedRows[0].drug, rawDrug) === 'exact') return true;
      if (!exactMatchedDrugs.has(scope.key(matchedRows[0].drug))) return true;
      if (pair.id.startsWith('ai_pair_')) extraOffTable.push(pair);
      return false;
    });
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug || '';
      const matchedRows = resolveRows(pairDrug);
      const matchedSuspect = matchedRows.length > 0 ? matchedRows[0] : undefined;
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
      const bundle = derivePairFactsForRows(c, adr, matchedRows.length > 0 ? matchedRows : (suspect ? [suspect] : []));
      const { facts, authoritativeFacts, sources } = bundle;
      const continued = matchedRows.length > 0
        ? matchedRows.every((row) => row.action === '용량변경없음' || continuedActionState(c, row.drug || '', adr.term).continued)
        : (suspect?.action === '용량변경없음' || continuedActionState(c, suspect?.drug || '', adr.term).continued);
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
            currentSummary: candidate?.[kind],
            locked: (kind === 'kor' ? existingLocked.korItems : existingLocked.naranjoItems)?.filter((item) => item.locked || hasAiPairResponse || !c.evalSummary.aiReview),
            overrides,
            hasAiPairResponse: hasAiPairResponse || Boolean(c.evalSummary.aiReview),
            rule: kind === 'kor'
              ? { summary: computed.kor, items: computed.korItems }
              : { summary: computed.naranjo, items: computed.naranjoItems },
          })
        : { summary: '미평가', items: undefined, fromAi: false });
      const kor = scaleOf('kor');
      const naranjo = scaleOf('naranjo');
      const slotScoreOf = (items: readonly CausalityChecklistItem[] | undefined, kind: 'kor' | 'naranjo', slot: number): number | null => {
        const found = items?.find((item) => isAnsweredItem(item) && resolveChecklistSlot(item.label, kind) === slot);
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
        const aiK1 = slotScoreOf(savedAiKorItems, 'kor', 1);
        const aiK2 = slotScoreOf(savedAiKorItems, 'kor', 2);
        const aiN2 = slotScoreOf(savedAiNaranjoItems, 'naranjo', 2);
        const aiN3 = slotScoreOf(savedAiNaranjoItems, 'naranjo', 3);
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
      const answerConflicts = suspect
        ? [
            ...resolveChecklistAnswerConflicts('kor', kor.items, overrides),
            ...resolveChecklistAnswerConflicts('naranjo', naranjo.items, overrides),
          ]
        : [];
      const answerConflictText = answerConflicts.map((item) => item.message).join(' / ');
      // 쌍마다 한 줄만 알린다. 등급 안내가 있으면 문항 안내보다 먼저되, 평가자 답변 상충은 scaleConflict에 유지한다.
      const gradeNotice = suspect && rawAiWho
        ? whoGradeNotice({ aiWho: rawAiWho, facts: authoritativeFacts, overrides, continued, hasRecoveryEvidence, notRecovered: outcomeState === false })
        : '';
      const scaleConflict = answerConflictText || (gradeNotice ? '' : pairConflicts[0] ?? '');
      const gradeConflict = gradeNotice || scaleConflict;
      const aiCtcae = aiPair?.ctcae && aiPair.ctcae !== '미평가' ? aiPair.ctcae : '';
      const savedAiKor = hasAiPairResponse && hasKorRaw
        ? (inputKorSummary && inputKorSummary !== '미평가' ? inputKorSummary : (!savedAiKorItems ? '미평가' : undefined))
        : undefined;
      const savedAiNaranjo = hasAiPairResponse && hasNaranjoRaw
        ? (inputNaranjoSummary && inputNaranjoSummary !== '미평가' ? inputNaranjoSummary : (!savedAiNaranjoItems ? '미평가' : undefined))
        : undefined;
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (lockedWho || rawAiWho || (c.evalSummary.aiReview ? '미평가' : computed.who)) : '미평가',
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
  return dedupePairEvalsWithScope(
    [...out, ...[...offTable, ...extraOffTable].map((pair, index) => offTablePairEval(pair, index, tableNames))],
    scope,
    drugs.map((row) => row.drug),
  );
}
