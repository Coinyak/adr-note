import { applyScopedAnswers } from './clarificationApply';

import { evaluateCausalitySafe } from '../services/tauri/clinical';
import type { AdrCase, AdrRow, CausalityChecklistItem, PairEval, PolicyMode } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { assessAiCausalityUpgrade } from '../utils/clinicalInvariants';
import {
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
  return (value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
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

type PairEpisodeLike = Pick<
  PairEval,
  'term' | 'drug' | 'outcome' | 'sae' | 'adrStartDate' | 'adrEndDate' | 'adrTimeNote'
>;

function pairEpisodeKey(pair: PairEpisodeLike): string {
  return [
    pairKey(pair.term, pair.drug),
    normalizePairPart(pair.outcome || ''),
    normalizePairPart(pair.sae || ''),
    normalizePairPart(pair.adrStartDate || ''),
    normalizePairPart(pair.adrEndDate || ''),
    normalizePairPart(pair.adrTimeNote || ''),
  ].join('|');
}

function episodeFieldsOfRow(row: Pick<AdrRow, 'startDate' | 'endDate' | 'timeNote'>): Pick<PairEval, 'adrStartDate' | 'adrEndDate' | 'adrTimeNote'> {
  return {
    ...(row.startDate?.trim() ? { adrStartDate: row.startDate.trim() } : {}),
    ...(row.endDate?.trim() ? { adrEndDate: row.endDate.trim() } : {}),
    ...(row.timeNote?.trim() ? { adrTimeNote: row.timeNote.trim() } : {}),
  };
}

/**
 * 같은 (의심약, 이상반응) 쌍이 교차곱이나 중복 AI 응답으로 여러 번 생기면
 * 표·검토의견이 같은 사건을 여러 건으로 오인하므로 하나만 남긴다.
 * 다만 같은 약·증상이 다른 날짜·결과로 반복된 회차는 서로 다른 평가이므로 보존한다.
 */
export function dedupePairEvals(pairs: PairEval[]): PairEval[] {
  const seen = new Set<string>();
  const out: PairEval[] = [];
  for (const pair of pairs) {
    const key = pairEpisodeKey(pair);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pair);
  }
  return out;
}

/** 표의 이상반응 행 하나에 대응하는 쌍별 평가를 고른다. 같은 용어의 다른 회차는 날짜·결과로 구분한다. */
export function findPairEvalForAdrRow(
  row: Pick<AdrRow, 'term' | 'startDate' | 'endDate' | 'timeNote' | 'outcome' | 'sae'>,
  pairEvals: readonly PairEval[],
): PairEval | undefined {
  const termKey = normalizePairPart(row.term);
  if (!termKey) return undefined;
  const candidates = pairEvals.filter((pair) => normalizePairPart(pair.term) === termKey);
  if (candidates.length <= 1) return candidates[0];
  const outcomeKey = normalizePairPart(row.outcome);
  const saeKey = normalizePairPart(row.sae);
  const dateMatches = candidates.filter((pair) => {
    const hasEpisode = Boolean(pair.adrStartDate || pair.adrEndDate || pair.adrTimeNote);
    if (!hasEpisode) return false;
    return (!pair.adrStartDate || normalizePairPart(pair.adrStartDate) === normalizePairPart(row.startDate))
      && (!pair.adrEndDate || normalizePairPart(pair.adrEndDate) === normalizePairPart(row.endDate))
      && (!pair.adrTimeNote || normalizePairPart(pair.adrTimeNote) === normalizePairPart(row.timeNote));
  });
  if (dateMatches.length > 0) {
    const exact = dateMatches.find((pair) =>
      (!normalizePairPart(pair.outcome) || normalizePairPart(pair.outcome) === outcomeKey)
      && (!normalizePairPart(pair.sae) || normalizePairPart(pair.sae) === saeKey));
    if (exact) return exact;
    if (dateMatches.length === 1) {
      const only = dateMatches[0];
      if (!normalizePairPart(only.outcome) || !outcomeKey || normalizePairPart(only.outcome) === outcomeKey) return only;
    }
  }
  const byOutcomeSae = candidates.find((pair) =>
    normalizePairPart(pair.outcome) === outcomeKey && normalizePairPart(pair.sae) === saeKey);
  if (byOutcomeSae) return byOutcomeSae;
  const byOutcome = candidates.find((pair) => normalizePairPart(pair.outcome) === outcomeKey);
  return byOutcome ?? candidates[0];
}

/**
 * 이전 쌍을 이상반응 행에 배정한다. 같은 용어가 여러 회차로 반복되면
 * 회차 날짜·결과·중대성으로 먼저 구분하고, 구분 정보가 없는 명시 연결은
 * 순서로 추측하지 않는다.
 */
function assignPrevPairsToRows(rows: AdrRow[], prevList: PairEval[]): PairEval[][] {
  const assignments: PairEval[][] = rows.map(() => []);
  const rowsByTerm = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const key = normalizePairPart(row.term);
    const list = rowsByTerm.get(key) ?? [];
    list.push(index);
    rowsByTerm.set(key, list);
  });
  const prevByTerm = new Map<string, PairEval[]>();
  for (const prev of prevList) {
    const key = normalizePairPart(prev.term);
    const list = prevByTerm.get(key) ?? [];
    list.push(prev);
    prevByTerm.set(key, list);
  }
  for (const [termKey, rowIdxs] of rowsByTerm) {
    const prevs = prevByTerm.get(termKey) ?? [];
    if (prevs.length === 0) continue;
    if (rowIdxs.length === 1) {
      assignments[rowIdxs[0]].push(...prevs);
      continue;
    }
    const remaining = new Set(prevs);
    for (const prev of Array.from(remaining)) {
      if (!prev.adrStartDate && !prev.adrEndDate && !prev.adrTimeNote) continue;
      const matches = rowIdxs.filter((idx) => {
        const row = rows[idx];
        return (!prev.adrStartDate || normalizePairPart(row.startDate) === normalizePairPart(prev.adrStartDate))
          && (!prev.adrEndDate || normalizePairPart(row.endDate) === normalizePairPart(prev.adrEndDate))
          && (!prev.adrTimeNote || normalizePairPart(row.timeNote) === normalizePairPart(prev.adrTimeNote));
      });
      if (matches.length === 1) {
        assignments[matches[0]].push(prev);
        remaining.delete(prev);
      }
    }
    for (const prev of Array.from(remaining)) {
      const outcomeKey = normalizePairPart(prev.outcome || '');
      const saeKey = normalizePairPart(prev.sae || '');
      if (!outcomeKey && !saeKey) continue;
      const matches = rowIdxs.filter((idx) => {
        const row = rows[idx];
        return (!outcomeKey || normalizePairPart(row.outcome) === outcomeKey)
          && (!saeKey || normalizePairPart(row.sae) === saeKey);
      });
      if (matches.length > 0) {
        // 같은 결과·중대성을 가진 회차가 여럿이면 어느 한쪽으로 추측하지 않고
        // 해당하는 회차 모두에 명시 연결을 보존한다(중복 제거는 회차별).
        for (const idx of matches) assignments[idx].push(prev);
        remaining.delete(prev);
      }
    }
    if (remaining.size > 0) {
      const unmatchedRows = rowIdxs.filter((idx) => assignments[idx].length === 0);
      const undiscriminated = Array.from(remaining).every((prev) => !prev.outcome && !prev.sae);
      const targets = unmatchedRows.length > 0 ? unmatchedRows : (undiscriminated ? rowIdxs : []);
      for (const idx of targets) assignments[idx].push(...Array.from(remaining));
    }
  }
  return assignments;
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
  const previousByBase = new Map<string, PairEval[]>();
  for (const pair of previousPairs ?? []) {
    const key = pairKey(pair.term, pair.drug);
    const list = previousByBase.get(key) ?? [];
    list.push(pair);
    previousByBase.set(key, list);
  }
  const usedOld = new Set<PairEval>();
  const compatibleEpisode = (old: PairEval, pair: Omit<PairEval, 'id'>): boolean => {
    const oldOutcome = normalizePairPart(old.outcome || '');
    const newOutcome = normalizePairPart(pair.outcome || '');
    if (oldOutcome && newOutcome && oldOutcome !== newOutcome) return false;
    const oldSae = normalizePairPart(old.sae || '');
    const newSae = normalizePairPart(pair.sae || '');
    if (oldSae && newSae && oldSae !== newSae) return false;
    if (pair.adrStartDate && old.adrStartDate && normalizePairPart(pair.adrStartDate) !== normalizePairPart(old.adrStartDate)) {
      return false;
    }
    return true;
  };
  const findOldCandidates = (pair: Omit<PairEval, 'id'>): Array<PairEval | undefined> => {
    const candidates = (previousByBase.get(pairKey(pair.term, pair.drug)) ?? [])
      .filter((old) => !usedOld.has(old));
    if (candidates.length === 0) return [undefined];
    const exact = candidates.find((old) => pairEpisodeKey(old) === pairEpisodeKey(pair));
    if (exact) return [exact];
    const compatible = candidates.filter((old) => compatibleEpisode(old, pair));
    if (compatible.length === 0) return [undefined];
    if (compatible.length === 1) return [compatible[0]];
    const episodeKeys = new Set(compatible.map((old) => [
      old.adrStartDate || '', old.adrEndDate || '', old.adrTimeNote || '', old.outcome || '',
    ].join('|')));
    if (!pair.adrStartDate && episodeKeys.size > 1) {
      // AI가 같은 약·증상의 여러 회차를 한 쌍으로 합쳐 보내도 이전 회차별 날짜·잠금을 잃지 않는다.
      return compatible;
    }
    return [compatible[0]];
  };
  const pairs: PairEval[] = [];
  let pairIndex = 0;
  for (const pair of incomingPairs) {
    for (const old of findOldCandidates(pair)) {
      if (old) usedOld.add(old);
      pairs.push({
        ...pair,
        ...(old?.adrStartDate && !pair.adrStartDate ? { adrStartDate: old.adrStartDate } : {}),
        ...(old?.adrEndDate && !pair.adrEndDate ? { adrEndDate: old.adrEndDate } : {}),
        ...(old?.adrTimeNote && !pair.adrTimeNote ? { adrTimeNote: old.adrTimeNote } : {}),
        id: `ai_pair_${pairIndex}_${pair.term}`,
        korItems: mergeIncomingChecklist(pair.korItems, old?.korItems),
        naranjoItems: mergeIncomingChecklist(pair.naranjoItems, old?.naranjoItems),
      });
      pairIndex += 1;
    }
  }
  return dedupePairEvals(pairs);
}

const WHO_RANK: Record<string, number> = {
  Certain: 5,
  Probable: 4,
  Possible: 3,
  Conditional: 2,
  Unlikely: 1,
  Unassessable: 0,
};

/** 상단 판정 카드가 쌍별 표와 어긋나지 않도록 사례 대표 쌍 하나를 고른다. */
export function representativePairEval(pairs: PairEval[]): PairEval | null {
  if (pairs.length === 0) return null;
  const rank = (pair: PairEval): number => {
    const key = Object.keys(WHO_RANK).find((candidate) => pair.who.includes(candidate));
    return key ? WHO_RANK[key] : -1;
  };
  return pairs.reduce((best, pair) => (rank(pair) > rank(best) ? pair : best), pairs[0]);
}

function koreanGradeKey(kor: string): string {
  const match = (kor || '').match(/(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)/i);
  return match ? match[1].toLowerCase() : (kor || '').trim().toLowerCase();
}

function naranjoGradeKey(naranjo: string): string {
  const match = (naranjo || '').match(/(Definite|Probable|Possible|Doubtful|Unassessable|평가불가)/i);
  return match ? match[1].toLowerCase() : (naranjo || '').trim().toLowerCase();
}

/**
 * 상단 판정 카드는 대표값 하나만 보여 준다.
 * - 쌍이 하나면 그 쌍의 등급을 그대로 쓴다.
 * - 여러 쌍이어도 WHO-UMC·한국형·Naranjo 등급이 모두 같으면(만장일치) 대표 쌍을 쓴다.
 * - 등급이 섞여 있으면 null을 돌려 호출부가 선택한 기준 계산값을 유지하게 한다.
 */
export function representativePairForPanel(pairs: PairEval[]): PairEval | null {
  if (pairs.length === 0) return null;
  if (pairs.length === 1) return representativePairEval(pairs);
  const whoKeys = pairs.map((pair) => extractWhoKey(pair.who));
  if (whoKeys.some((key) => key === null)) return null;
  const uniformWho = new Set(whoKeys).size === 1;
  const uniformKor = new Set(pairs.map((pair) => koreanGradeKey(pair.kor))).size === 1;
  const uniformNaranjo = new Set(pairs.map((pair) => naranjoGradeKey(pair.naranjo))).size === 1;
  return uniformWho && uniformKor && uniformNaranjo ? representativePairEval(pairs) : null;
}

export function drugNameMatches(name: string, query: string): boolean {
  const value = name.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  let index = value.indexOf(needle);
  while (index >= 0) {
    const before = value[index - 1] || '';
    const after = value[index + needle.length] || '';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    index = value.indexOf(needle, index + 1);
  }
  return false;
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
  const assignedPrev = assignPrevPairsToRows(rows, prevList);
  const out: PairEval[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const adr = rows[i];
    const adrKey = normalizePairPart(adr.term);
    const termPairs = assignedPrev[i];
    for (const candidate of termPairs.length ? termPairs : [undefined]) {
      const pairDrug = candidate?.drug ? normalizePairPart(candidate.drug) : '';
      const drugs = [...suspects, ...c.concomRows.map((row) => ({ ...row, meddraCode: '', rechallenge: '', lot: '' }))];
      const matchedSuspect = matchDrugForPair(drugs, pairDrug);
      const suspect = matchedSuspect ?? (!pairDrug && suspects.length === 1 ? suspects[0] : null);
      const scopedQuestions = (c.editQuestionItems || []).filter(q => normalizePairPart(q.targetDrug || '') === normalizePairPart(suspect?.drug || '') && normalizePairPart(q.targetAdr || '') === adrKey);
      const aiPair = (pairDrug && !matchedSuspect) || scopedQuestions.length ? undefined : candidate;
      const facts = applyScopedAnswers(c, suspect?.drug || '', adr.term, deriveClinicalFactsForPair(c, adr, suspect));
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
      const rawAiWho = aiPair?.who && aiPair.who !== '미평가' ? aiPair.who : '';
      const sanitizedKor = aiPair?.korItems?.length
        ? sanitizeAndScoreAiChecklist(aiPair.korItems, 'kor', existingLocked.korItems, computed.korItems)
        : null;
      const sanitizedNaranjo = aiPair?.naranjoItems?.length
        ? sanitizeAndScoreAiChecklist(
            aiPair.naranjoItems,
            'naranjo',
            existingLocked.naranjoItems,
            computed.naranjoItems,
          )
        : null;
      const hasRecoveryEvidence = hasExplicitRecoveryEvidence(
        selectPairScopedDetail(c, adr.term, suspect?.drug),
      ) || isPositiveRecoveryOutcome(adr.outcome);
      // 평가 모달의 수동 잠금은 사례 요약(evalSummary.korItems)에도 저장되므로 두 위치의 잠금을 모두 확인한다.
      // 사례 요약 잠금은 소유 쌍을 알 수 없으므로 단일 쌍 사례에서만 이 쌍의 근거로 인정한다.
      const specificTestPositive = facts.specificTestPositive === true
        || hasLockedKorSpecificTestPositive(existingLocked.korItems)
        || (singlePairCase && hasLockedKorSpecificTestPositive(c.evalSummary.korItems));
      // AI가 제시한 등급·체크리스트가 객관적 모순·자기모순에 해당하면 확정하지 않고 규칙 등급을 유지한다.
      const upgradeGuard = rawAiWho
        ? assessAiCausalityUpgrade(computed.who, rawAiWho, {
            ...facts,
            specificTestPositive,
            hasRecoveryEvidence,
            aiKorItems: sanitizedKor?.aiAuthoredItems ?? aiPair?.korItems?.filter((item) => !item.locked),
          })
        : null;
      const blockedUpgrade = Boolean(upgradeGuard?.blocked);
      const aiWho = !unassessablePair && !blockedUpgrade ? rawAiWho : '';
      const aiKor = !unassessablePair && !blockedUpgrade && aiPair?.kor && aiPair.kor !== '미평가' ? aiPair.kor : '';
      const aiNaranjo = !unassessablePair && !blockedUpgrade && aiPair?.naranjo && aiPair.naranjo !== '미평가' ? aiPair.naranjo : '';
      const aiCtcae = aiPair?.ctcae && aiPair.ctcae !== '미평가' ? aiPair.ctcae : '';
      const acceptedAiWho = blockedUpgrade ? '' : aiWho;
      const acceptedAiKor = blockedUpgrade || existingLocked.korItems?.some((item) => item.locked) ? '' : aiKor;
      const acceptedAiNaranjo = blockedUpgrade || existingLocked.naranjoItems?.some((item) => item.locked) ? '' : aiNaranjo;
      const useAiKorItems = Boolean(suspect && !unassessablePair && !blockedUpgrade && sanitizedKor);
      const useAiNaranjoItems = Boolean(suspect && !unassessablePair && !blockedUpgrade && sanitizedNaranjo);
      const hasAiKorContent = Boolean(aiPair?.korItems?.some((item) => !item.locked));
      const hasAiNaranjoContent = Boolean(aiPair?.naranjoItems?.some((item) => !item.locked));
      const aiKorAccepted = (useAiKorItems && hasAiKorContent) || Boolean(acceptedAiKor);
      const aiNaranjoAccepted = (useAiNaranjoItems && hasAiNaranjoContent) || Boolean(acceptedAiNaranjo);
      out.push({
        id: `pair_${i}_${out.length}_${adr.term}`,
        term: adr.term,
        drug: suspect?.drug.trim() || '',
        who: suspect ? (acceptedAiWho || computed.who) : '미평가',
        kor: suspect ? (useAiKorItems ? sanitizedKor!.summary : acceptedAiKor || computed.kor) : '미평가',
        naranjo: suspect
          ? (useAiNaranjoItems ? sanitizedNaranjo!.summary : acceptedAiNaranjo || computed.naranjo)
          : '미평가',
        ctcae: aiCtcae || computed.ctcae,
        sae: adr.sae,
        outcome: adr.outcome,
        ...episodeFieldsOfRow(adr),
        source: acceptedAiWho || aiKorAccepted || aiNaranjoAccepted
          || (!unassessablePair && !blockedUpgrade && aiCtcae) ? 'ai' : 'rule',
        ...(blockedUpgrade && upgradeGuard?.message ? { gradeConflict: upgradeGuard.message } : {}),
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
