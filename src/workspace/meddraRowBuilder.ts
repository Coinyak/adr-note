import type { MeddraDecision, MeddraLltRow, MeddraRowStatus, MeddraTermRole } from '../types/meddra';
import type { BilingualMeddraHit, ChatMeddraLookupItem } from './meddraTypes';
import type { MeddraSearcher } from './meddraAutoMatch';
import { compactMeddraKey, foldMeddraSpelling } from './meddraLexical';
import { CHAT_MEDDRA_PREFERRED_OVER_LITERAL } from '../domain/meddraSynonyms';
import { expandChatMeddraQueries, lookupMeddraItemForChat } from './meddraQueryLookup';
import { groupKeyForRow, stripMeddraCodeTokens } from '../domain/meddraTable';
import { meddraConfirmationBases, meddraConfirmationBlockReason, meddraInterpretationBlockReason } from '../domain/meddraEvidence';

export interface MeddraRowBuildContext {
  original: string;
  role: MeddraTermRole;
  targetDrug?: string;
  sourceLabel?: string;
  decision?: MeddraDecision;
  idPrefix: string;
  search: MeddraSearcher;
  signal?: AbortSignal;
  note?: string;
}

export interface ResolvedQueryResult {
  query: string;
  exact?: BilingualMeddraHit;
  corrected?: boolean;
  preferred?: boolean;
  literalExact: boolean;
  sameNameCandidates: BilingualMeddraHit[];
  otherCandidates: BilingualMeddraHit[];
}

function sameOfficialName(a: BilingualMeddraHit, b: BilingualMeddraHit): boolean {
  if (a.code === b.code) return false;
  const aKo = a.koTerm ? compactMeddraKey(a.koTerm) : '';
  const bKo = b.koTerm ? compactMeddraKey(b.koTerm) : '';
  if (aKo && bKo && aKo === bKo) return true;
  const aEn = a.enTerm ? compactMeddraKey(a.enTerm) : '';
  const bEn = b.enTerm ? compactMeddraKey(b.enTerm) : '';
  return Boolean(aEn && bEn && aEn === bEn);
}

function matchesExpandedExact(query: string, candidate: BilingualMeddraHit): boolean {
  const expanded = expandChatMeddraQueries(query);
  const terms = [candidate.koTerm, candidate.enTerm, candidate.primaryTerm].filter(
    (value): value is string => Boolean(value?.trim()),
  );
  return terms.some(
    (term) =>
      expanded.exactKeys.has(compactMeddraKey(term)) ||
      expanded.foldedExactKeys.has(foldMeddraSpelling(term)),
  );
}

/** Classifies one lookup result into an exact representative and ambiguous alternatives. */
export function classifyLookupItem(rawQuery: string, item: ChatMeddraLookupItem): ResolvedQueryResult {
  const query = stripMeddraCodeTokens(rawQuery);
  if (!item.exact) {
    return { query, literalExact: false, sameNameCandidates: [], otherCandidates: item.candidates };
  }
  const exact = item.exact;
  const queryCompact = compactMeddraKey(query);
  const confirmationBases = meddraConfirmationBases(query).map(compactMeddraKey);
  const exactCompact = compactMeddraKey(exact.primaryTerm);
  const exactKoCompact = exact.koTerm ? compactMeddraKey(exact.koTerm) : '';
  const exactEnCompact = exact.enTerm ? compactMeddraKey(exact.enTerm) : '';
  const literalExact = confirmationBases.some((base) =>
    base === exactCompact ||
    (Boolean(exactEnCompact) && base === exactEnCompact) ||
    (Boolean(exactKoCompact) && base === exactKoCompact),
  );
  const preferredKeys = CHAT_MEDDRA_PREFERRED_OVER_LITERAL[queryCompact] ?? [];
  const preferred =
    preferredKeys.length > 0 &&
    [exact.koTerm, exact.enTerm, exact.primaryTerm].some(
      (term) => Boolean(term && preferredKeys.includes(compactMeddraKey(term))),
    );
  const hasHangulQuery = /[가-힣]/.test(query);
  const sameNameCandidates: BilingualMeddraHit[] = [];
  const otherCandidates: BilingualMeddraHit[] = [];
  for (const candidate of item.candidates) {
    if (candidate.code === exact.code) continue;
    if (sameOfficialName(exact, candidate)) {
      const sameEnExact = Boolean(
        exact.enTerm && candidate.enTerm && compactMeddraKey(candidate.enTerm) === compactMeddraKey(exact.enTerm),
      );
      if (hasHangulQuery || sameEnExact) {
        if (preferred || !literalExact || hasHangulQuery) sameNameCandidates.push(candidate);
      }
      continue;
    }
    if (hasHangulQuery) {
      if (preferred) {
        const literalCandidate = queryCompact === compactMeddraKey(candidate.primaryTerm);
        if (literalCandidate) {
          sameNameCandidates.push(candidate);
          continue;
        }
      } else if (!literalExact && matchesExpandedExact(query, candidate)) {
        sameNameCandidates.push(candidate);
        continue;
      }
    } else if (!literalExact && matchesExpandedExact(query, candidate)) {
      sameNameCandidates.push(candidate);
      continue;
    }
    otherCandidates.push(candidate);
  }
  return {
    query,
    exact,
    literalExact,
    preferred,
    corrected: item.corrected,
    sameNameCandidates,
    otherCandidates,
  };
}

export async function resolveQueryResult(
  rawQuery: string,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<ResolvedQueryResult> {
  const query = stripMeddraCodeTokens(rawQuery);
  if (!query) {
    return { query: '', literalExact: false, sameNameCandidates: [], otherCandidates: [] };
  }
  const item = await lookupMeddraItemForChat(query, search, signal);
  return classifyLookupItem(query, item);
}

function baseRowFromHit(
  hit: BilingualMeddraHit,
  context: MeddraRowBuildContext,
  status: MeddraRowStatus,
  id: string,
  note?: string,
): MeddraLltRow {
  return {
    id,
    original: context.original,
    code: hit.code,
    koName: hit.koTerm?.trim() || undefined,
    enName: hit.enTerm?.trim() || undefined,
    ...(hit.ptCode ? { ptCode: hit.ptCode } : {}),
    status,
    role: context.role,
    ...(context.targetDrug ? { targetDrug: context.targetDrug } : {}),
    ...(context.sourceLabel ? { sourceLabel: context.sourceLabel } : {}),
    note,
    groupKey: groupKeyForRow(context),
  };
}

function applyDecisionStatus(
  base: Exclude<MeddraRowStatus, 'unmatched'>,
  decision: MeddraDecision | undefined,
  contextNote?: string,
): { status: MeddraRowStatus; note?: string } {
  if (decision === 'defer') return { status: 'needs-check', note: contextNote || '확인 필요' };
  return { status: base };
}

function sortByCode(hits: BilingualMeddraHit[]): BilingualMeddraHit[] {
  return hits.slice().sort((a, b) => a.code.localeCompare(b.code, 'en'));
}

function rowsFromSingleResult(
  result: ResolvedQueryResult,
  context: MeddraRowBuildContext,
  startIndex: number,
): MeddraLltRow[] {
  if (!result.exact) return [];
  const exact = result.exact;
  const hasHangulQuery = /[가-힣]/.test(result.query);
  const rows: MeddraLltRow[] = [];
  let index = startIndex;
  if (result.corrected) {
    const mapped = applyDecisionStatus('candidate', context.decision, context.note);
    rows.push(baseRowFromHit(exact, context, mapped.status, `${context.idPrefix}:${index++}`, mapped.note ?? '철자 보정 후보'));
    return rows;
  }
  const originalDisambiguatesQuery =
    !hasHangulQuery &&
    compactMeddraKey(context.original).includes(compactMeddraKey(result.query));
  if (result.literalExact && originalDisambiguatesQuery) {
    const mapped = applyDecisionStatus('confirmed', context.decision, context.note);
    rows.push(baseRowFromHit(exact, context, mapped.status, `${context.idPrefix}:${index++}`, mapped.note));
    return rows;
  }
  const ambiguousSameName = result.sameNameCandidates.length > 0 && !result.preferred;
  if (ambiguousSameName) {
    const combined = sortByCode([exact, ...result.sameNameCandidates]);
    for (const hit of combined) {
      const mapped = applyDecisionStatus('candidate', context.decision, context.note);
      rows.push(
        baseRowFromHit(
          hit,
          context,
          mapped.status,
          `${context.idPrefix}:${index++}`,
          mapped.note ?? '동일 이름의 복수 코드 — 선택 필요',
        ),
      );
    }
    return rows;
  }
  if (result.preferred && result.sameNameCandidates.length > 0) {
    const mapped = applyDecisionStatus('confirmed', context.decision, context.note);
    rows.push(baseRowFromHit(exact, context, mapped.status, `${context.idPrefix}:${index++}`, mapped.note));
    for (const candidate of sortByCode(result.sameNameCandidates)) {
      rows.push(baseRowFromHit(candidate, context, 'candidate', `${context.idPrefix}:${index++}`));
    }
    return rows;
  }
  const mapped = applyDecisionStatus('confirmed', context.decision, context.note);
  rows.push(baseRowFromHit(exact, context, mapped.status, `${context.idPrefix}:${index++}`, mapped.note));
  return rows;
}

function rowsFromCandidates(
  candidates: BilingualMeddraHit[],
  context: MeddraRowBuildContext,
  startIndex: number,
  note?: string,
): MeddraLltRow[] {
  const unique = new Map<string, BilingualMeddraHit>();
  for (const candidate of candidates) {
    if (!unique.has(candidate.code)) unique.set(candidate.code, candidate);
  }
  const list = sortByCode(Array.from(unique.values())).slice(0, 5);
  return list.map((hit, offset) => {
    const mapped = applyDecisionStatus('candidate', context.decision, context.note);
    return baseRowFromHit(
      hit,
      context,
      mapped.status,
      `${context.idPrefix}:${startIndex + offset}`,
      mapped.note ?? note,
    );
  });
}

/**
 * Resolves model-provided queries into rows. Codes are only ever taken from local DB hits;
 * 8-digit numbers inside model queries are stripped before searching.
 */
export async function buildRowsForQueries(
  queries: readonly string[],
  context: MeddraRowBuildContext,
): Promise<MeddraLltRow[]> {
  const cleanQueries = Array.from(
    new Set(
      queries
        .map((query) => stripMeddraCodeTokens(query))
        .filter((query) => query.length >= 2),
    ),
  ).slice(0, 6);
  const blockedReason = meddraInterpretationBlockReason(context.original, cleanQueries);
  const effectiveContext: MeddraRowBuildContext = blockedReason && context.decision !== 'defer'
    ? { ...context, decision: 'defer', note: [context.note, blockedReason].filter(Boolean).join(' / ') }
    : context;
  if (cleanQueries.length === 0) {
    if (effectiveContext.decision === 'defer') {
      return [needsCheckRow(effectiveContext, effectiveContext.note ?? '확인 필요')];
    }
    return [unmatchedRow(effectiveContext, effectiveContext.note ?? '검색어 없음')];
  }
  const results: ResolvedQueryResult[] = [];
  for (const query of cleanQueries) {
    if (effectiveContext.signal?.aborted) break;
    results.push(await resolveQueryResult(query, effectiveContext.search, effectiveContext.signal));
  }
  const exactResults = results.filter((result) => result.exact);
  if (exactResults.length > 0) {
    const distinctExactCodes = new Set(exactResults.map((result) => result.exact!.code));
    if (distinctExactCodes.size > 1) {
      const hits = exactResults.flatMap((result) => [result.exact!, ...result.sameNameCandidates]);
      return rowsFromCandidates(hits, effectiveContext, 0);
    }
    const primary = exactResults[0];
    const sameName = dedupeHits(exactResults.flatMap((result) => result.sameNameCandidates));
    const merged: ResolvedQueryResult = {
      ...primary,
      sameNameCandidates: dedupeHits([...primary.sameNameCandidates, ...sameName]),
    };
    const originalCompact = compactMeddraKey(effectiveContext.original);
    const primaryQueryCompact = compactMeddraKey(merged.query);
    if (
      merged.sameNameCandidates.length === 0 &&
      merged.exact?.koTerm &&
      !/[가-힣]/.test(merged.query) &&
      !originalCompact.includes(primaryQueryCompact) &&
      !cleanQueries.some((q) => compactMeddraKey(q) === compactMeddraKey(merged.exact!.koTerm!)) &&
      !effectiveContext.signal?.aborted
    ) {
      const koCheck = await resolveQueryResult(merged.exact.koTerm, effectiveContext.search, effectiveContext.signal);
      const koAlternatives = [
        ...(koCheck.exact ? [koCheck.exact] : []),
        ...koCheck.sameNameCandidates,
      ].filter((candidate) => candidate.code !== merged.exact!.code && sameOfficialName(merged.exact!, candidate));
      if (koAlternatives.length > 0) {
        merged.sameNameCandidates = dedupeHits([...merged.sameNameCandidates, ...koAlternatives]);
      }
    }
    return rowsFromSingleResult(merged, effectiveContext, 0);
  }
  const allCandidates = dedupeHits(results.flatMap((result) => result.otherCandidates));
  if (allCandidates.length > 0) {
    return rowsFromCandidates(allCandidates, effectiveContext, 0, '유사 후보');
  }
  if (effectiveContext.decision === 'defer') {
    return [needsCheckRow(effectiveContext, effectiveContext.note ?? '확인 필요')];
  }
  return [unmatchedRow(effectiveContext, effectiveContext.note ?? '로컬 DB 일치 항목 없음')];
}

function dedupeHits(hits: BilingualMeddraHit[]): BilingualMeddraHit[] {
  const map = new Map<string, BilingualMeddraHit>();
  for (const hit of hits) if (!map.has(hit.code)) map.set(hit.code, hit);
  return Array.from(map.values());
}

export function needsCheckRow(context: MeddraRowBuildContext, note: string): MeddraLltRow {
  return {
    id: `${context.idPrefix}:0`,
    original: context.original,
    status: 'needs-check',
    role: context.role,
    ...(context.targetDrug ? { targetDrug: context.targetDrug } : {}),
    ...(context.sourceLabel ? { sourceLabel: context.sourceLabel } : {}),
    note: stripMeddraCodeTokens(note) || '확인 필요',
    groupKey: groupKeyForRow(context),
  };
}

export function unmatchedRow(context: MeddraRowBuildContext, note: string): MeddraLltRow {
  return {
    id: `${context.idPrefix}:0`,
    original: context.original,
    status: 'unmatched',
    role: context.role,
    ...(context.targetDrug ? { targetDrug: context.targetDrug } : {}),
    ...(context.sourceLabel ? { sourceLabel: context.sourceLabel } : {}),
    note: stripMeddraCodeTokens(note) || '로컬 DB 일치 항목 없음',
    groupKey: groupKeyForRow(context),
  };
}

/** Resolves a local lookup item that already came from `lookupMeddraItemForChat`. */
export function buildRowsForLookupItem(
  item: ChatMeddraLookupItem,
  context: MeddraRowBuildContext,
): MeddraLltRow[] {
  const result = classifyLookupItem(item.input, item);
  if (item.exact) {
    return rowsFromSingleResult(result, context, 0);
  }
  if (item.candidates.length > 0) {
    return rowsFromCandidates(item.candidates, context, 0, item.ambiguousCandidates ? '철자 보정 후보' : '유사 후보');
  }
  return [unmatchedRow(context, '로컬 DB 일치 항목 없음')];
}

/** Resolves an explicit 8-digit code strictly against local DB rows. */
export async function buildRowsForExplicitCode(
  original: string,
  code: string,
  context: MeddraRowBuildContext,
): Promise<MeddraLltRow[]> {
  let hits: Awaited<ReturnType<MeddraSearcher>>;
  try {
    hits = await context.search(code);
  } catch {
    return [needsCheckRow({ ...context, original }, '로컬 MedDRA 조회 실패 — 확인 필요')];
  }
  if (hits === null) {
    return [needsCheckRow({ ...context, original }, '로컬 MedDRA 조회 실패 — 확인 필요')];
  }
  const sameCode = hits.filter((row) => row.code === code);
  if (sameCode.length === 0) {
    return [unmatchedRow({ ...context, original }, '로컬 DB 일치 항목 없음')];
  }
  const ko = sameCode.find((row) => row.lang.toLowerCase() === 'ko' || /[가-힣]/.test(row.term));
  const en = sameCode.find((row) => row !== ko && (row.lang.toLowerCase() === 'en' || !/[가-힣]/.test(row.term)));
  const hit: BilingualMeddraHit = {
    code,
    ptCode: ko?.ptCode || en?.ptCode || '',
    ...(ko ? { koTerm: ko.term } : {}),
    ...(en ? { enTerm: en.term } : {}),
    primaryTerm: ko?.term || en?.term || sameCode[0].term,
  };
  const strippedOriginal = stripMeddraCodeTokens(original)
    .replace(/\(\s*\)|（\s*）/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const blockedReason = strippedOriginal ? meddraConfirmationBlockReason(strippedOriginal) : null;
  const effectiveContext: MeddraRowBuildContext = blockedReason && context.decision !== 'defer'
    ? { ...context, decision: 'defer', note: [context.note, blockedReason].filter(Boolean).join(' / ') }
    : context;
  const mapped = applyDecisionStatus('confirmed', effectiveContext.decision, effectiveContext.note);
  return [
    baseRowFromHit(
      hit,
      { ...effectiveContext, original },
      mapped.status,
      `${effectiveContext.idPrefix}:0`,
      mapped.note,
    ),
  ];
}

/** Enriches rows with the official PT term when the parent code differs from the LLT code. */
export async function attachMeddraPtTerms(
  rows: MeddraLltRow[],
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<MeddraLltRow[]> {
  const ptCodes = Array.from(
    new Set(rows.map((row) => row.ptCode).filter((code): code is string => Boolean(code && code.trim()))),
  ).filter((ptCode) => rows.some((row) => row.code !== ptCode));
  if (ptCodes.length === 0 || signal?.aborted) return rows;
  const ptNames = new Map<string, string>();
  for (const ptCode of ptCodes.slice(0, 4)) {
    if (signal?.aborted) break;
    try {
      const hits = (await search(ptCode)) ?? [];
      const same = hits.filter((row) => row.code === ptCode);
      const name = same.find((row) => /[가-힣]/.test(row.term))?.term || same[0]?.term;
      if (name?.trim()) ptNames.set(ptCode, name.trim());
    } catch {
      /* PT display is optional */
    }
  }
  return rows.map((row) =>
    row.ptCode && ptNames.has(row.ptCode) ? { ...row, ptTerm: ptNames.get(row.ptCode) } : row,
  );
}
