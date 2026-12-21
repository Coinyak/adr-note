import { searchMeddraSafe, type MeddraSearchHit } from '../services/tauri/meddra';
import { extractMeddraCodes } from '../domain/chatActions';
import { hasHangul, stripExplicitCodeFromTerm } from './meddraFormat';
import type { BilingualMeddraHit, ChatMeddraLookupItem } from './meddraTypes';
import {
  aliasAppearsInTerm,
  compactMeddraKey,
  foldMeddraSpelling,
  normalizeMeddraLexical as normalize,
} from './meddraLexical';
import { CHAT_MEDDRA_PREFERRED_OVER_LITERAL, CHAT_MEDDRA_SYNONYM_GROUPS } from './meddraSynonyms';
import { pairBilingualMeddraHit } from './meddraStem';
import { stripMeddraLeadingQualifier, stripMeddraQualifierSuffix } from '../domain/meddraEvidence';

import type { MeddraSearcher } from './meddraAutoMatch';
export type { MeddraSearcher } from './meddraAutoMatch';

const SPELLING_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bedema\b/gi, 'oedema'],
  [/\boedema\b/gi, 'edema'],
  [/emia\b/gi, 'aemia'],
  [/aemia\b/gi, 'emia'],
  [/rhea\b/gi, 'rrhoea'],
  [/rrhoea\b/gi, 'rhea'],
  [/hemorrhag/gi, 'haemorrhag'],
  [/haemorrhag/gi, 'hemorrhag'],
  [/esophag/gi, 'oesophag'],
  [/oesophag/gi, 'esophag'],
  [/pediatr/gi, 'paediatr'],
  [/paediatr/gi, 'pediatr'],
  [/fetal/gi, 'foetal'],
  [/foetal/gi, 'fetal'],
];

export function meddraSpellingVariants(term: string): string[] {
  const variants = new Set<string>();
  for (const [pattern, replacement] of SPELLING_REPLACEMENTS) {
    const next = term.replace(pattern, replacement).trim();
    if (next && next.toLowerCase() !== term.toLowerCase()) variants.add(next);
  }
  return Array.from(variants);
}

export function stripClinicalCourseModifiers(term: string): string[] {
  const variants: string[] = [];
  const push = (value: string) => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && clean.toLowerCase() !== term.toLowerCase() && !variants.includes(clean)) {
      variants.push(clean);
    }
  };
  const enStripped = term
    .replace(/^(?:severe|mild|moderate|acute|chronic|persistent|recurrent|intermittent|suspected|drug[- ]induced)\s+/i, '')
    .trim();
  push(enStripped);

  const withoutParens = term.replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  push(withoutParens);

  const deAnnotated = withoutParens
    .replace(/\b(?:r\/o|rule\s*out|suspected)\b\.?\s*/gi, ' ')
    .replace(/\b(?:rt|lt|bilateral|b\/l)\b\.?\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  push(deAnnotated);

  const deLeveled = deAnnotated
    .replace(/\b[CLT]\d(?:-[CLT]?\d)?\b\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  push(deLeveled);

  push(stripMeddraQualifierSuffix(term));
  push(stripMeddraLeadingQualifier(term));
  push(stripMeddraLeadingQualifier(stripMeddraQualifierSuffix(term)));

  const koCourseStripped = term
    .replace(
      /^.*?(?:투여|복용|사용)\s*(?:중단|감량|후)[^\n]{0,20}(?:지속되는|발생한|유발된|나타난|관련된|관련)\s*/,
      '',
    )
    .trim();
  push(koCourseStripped);
  return variants;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function aliasMatchesWholeTerm(alias: string, candidate: string): boolean {
  const normCandidate = normalize(candidate);
  const normAlias = normalize(alias);
  if (!normAlias) return false;
  if (/^[a-z0-9\s-]+$/i.test(alias.trim())) {
    const escaped = normAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(normCandidate);
  }
  return compactMeddraKey(candidate) === compactMeddraKey(alias) || compactMeddraKey(candidate).includes(compactMeddraKey(alias));
}

export function expandChatMeddraQueries(rawTerm: string): { queries: string[]; exactKeys: Set<string>; foldedExactKeys: Set<string> } {
  const queries: string[] = [];
  const exactKeys = new Set<string>();
  const foldedExactKeys = new Set<string>();
  const pushQuery = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && !queries.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      queries.push(clean);
    }
  };
  const pushExact = (q: string) => {
    exactKeys.add(compactMeddraKey(q));
    foldedExactKeys.add(foldMeddraSpelling(q));
  };

  pushQuery(rawTerm);
  pushExact(rawTerm);
  for (const variant of stripClinicalCourseModifiers(rawTerm)) {
    pushQuery(variant);
    pushExact(variant);
  }
  const baseQueries = [...queries];
  for (const base of baseQueries) {
    for (const spelled of meddraSpellingVariants(base)) {
      pushQuery(spelled);
      pushExact(spelled);
    }
  }
  if (!/[,;·]/.test(rawTerm)) {
    for (const group of CHAT_MEDDRA_SYNONYM_GROUPS) {
      const matched = baseQueries.some((base) => group.some((alias) => aliasMatchesWholeTerm(alias, base)));
      if (!matched) continue;
      for (const alias of group) {
        pushQuery(alias);
        pushExact(alias);
        for (const spelled of meddraSpellingVariants(alias)) {
          pushQuery(spelled);
          pushExact(spelled);
        }
      }
    }
  }
  return { queries, exactKeys, foldedExactKeys };
}

export async function searchWithTypoFallback(
  rawTerm: string,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<{ exactHit?: MeddraSearchHit; candidateHits: MeddraSearchHit[]; ambiguous?: boolean; corrected?: boolean }> {
  const words = rawTerm
    .trim()
    .split(/\s+/)
    .filter((w) => /^[a-z]{5,}$/i.test(w));
  if (words.length !== 1 || signal?.aborted) {
    return { candidateHits: [] };
  }
  const target = words[0];
  const foldedTarget = foldMeddraSpelling(target);
  const probeSources = [target, ...meddraSpellingVariants(target)];
  const probes = Array.from(
    new Set(
      probeSources
        .flatMap((src) => [src.slice(-6), src.slice(-5), src.slice(0, 4)])
        .filter((p) => p.length >= 4),
    ),
  );
  const pool: MeddraSearchHit[] = [];
  const seen = new Set<string>();
  for (const probe of probes) {
    if (signal?.aborted) break;
    const hits = (await search(probe)) ?? [];
    for (const hit of hits) {
      const key = `${hit.code}:${hit.lang}:${hit.term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pool.push(hit);
    }
  }
  const maxDist = target.length >= 7 ? 2 : 1;
  const scored = pool
    .map((hit) => ({
      hit,
      dist: levenshtein(foldedTarget, foldMeddraSpelling(hit.term)),
    }))
    .filter((entry) => entry.dist <= maxDist)
    .sort((a, b) => a.dist - b.dist || a.hit.term.length - b.hit.term.length);
  if (scored.length === 0) return { candidateHits: [] };
  const minDist = scored[0].dist;
  const nearestByCode = new Map<string, MeddraSearchHit>();
  for (const entry of scored) {
    if (entry.dist !== minDist) break;
    if (!nearestByCode.has(entry.hit.code)) nearestByCode.set(entry.hit.code, entry.hit);
  }
  const nearest = Array.from(nearestByCode.values())
    .sort((a, b) => a.code.localeCompare(b.code, 'en'));
  if (nearest.length === 1 && minDist <= 1) {
    return { exactHit: nearest[0], candidateHits: [], corrected: true };
  }
  return {
    candidateHits: nearest,
    ambiguous: nearest.length > 1,
  };
}

/** Queries local MedDRA DB for one chat term using spelling, clinical modifier, abbreviation, and typo fallbacks. */
export async function lookupMeddraItemForChat(
  rawTerm: string,
  search: MeddraSearcher = searchMeddraSafe,
  signal?: AbortSignal,
): Promise<ChatMeddraLookupItem> {
  const explicitCode = extractMeddraCodes(rawTerm)[0];
  const textWithoutCode = explicitCode ? stripExplicitCodeFromTerm(rawTerm) : rawTerm;
  const expanded = explicitCode
    ? textWithoutCode.length >= 2
      ? expandChatMeddraQueries(textWithoutCode)
      : { queries: [] as string[], exactKeys: new Set<string>(), foldedExactKeys: new Set<string>() }
    : expandChatMeddraQueries(rawTerm);
  const queries = (explicitCode ? [explicitCode, ...expanded.queries] : expanded.queries).slice(0, 10);
  const { exactKeys, foldedExactKeys } = expanded;
  const pool: MeddraSearchHit[] = [];
  const seen = new Set<string>();

  const addHits = (hits: MeddraSearchHit[] | null | undefined) => {
    for (const hit of hits ?? []) {
      const key = `${hit.code}:${hit.lang}:${hit.term}`;
      if (!seen.has(key)) {
        seen.add(key);
        pool.push(hit);
      }
    }
  };

  for (const query of queries) {
    if (signal?.aborted) break;
    addHits(await search(query));
  }

  let exactHit: MeddraSearchHit | undefined;
  if (explicitCode) {
    const codeMatches = pool.filter((hit) => hit.code === explicitCode);
    exactHit =
      codeMatches.find((hit) => hit.lang.toLowerCase() === 'ko' || hasHangul(hit.term)) ??
      codeMatches[0];
  } else {
    const preferredKeys = CHAT_MEDDRA_PREFERRED_OVER_LITERAL[compactMeddraKey(rawTerm)] ?? [];
    const rawCompact = compactMeddraKey(rawTerm);
    const rawFolded = foldMeddraSpelling(rawTerm);
    exactHit =
      (preferredKeys.length > 0
        ? pool.find((hit) => preferredKeys.includes(compactMeddraKey(hit.term)))
        : undefined) ??
      pool.find(
        (hit) =>
          compactMeddraKey(hit.term) === rawCompact || foldMeddraSpelling(hit.term) === rawFolded,
      ) ??
      pool.find(
        (hit) =>
          exactKeys.has(compactMeddraKey(hit.term)) || foldedExactKeys.has(foldMeddraSpelling(hit.term)),
      );
  }

  if (exactHit) {
    if (
      exactHit.ptCode &&
      exactHit.ptCode !== exactHit.code &&
      !pool.some((hit) => hit.code === exactHit!.ptCode) &&
      !signal?.aborted
    ) {
      addHits(await search(exactHit.ptCode));
    }
    if (explicitCode && textWithoutCode.length < 2 && !signal?.aborted) {
      const siblingCodes = new Set(pool.map((hit) => hit.code));
      if (siblingCodes.size < 2) {
        const termExpanded = expandChatMeddraQueries(exactHit.term);
        for (const q of termExpanded.queries.slice(0, 4)) {
          if (signal?.aborted) break;
          addHits(await search(q));
        }
      }
    }

    const repByCode = new Map<string, MeddraSearchHit>();
    for (const hit of pool) {
      if (hit.code === exactHit.code) continue;
      const existing = repByCode.get(hit.code);
      if (!existing || (existing.lang.toLowerCase() !== 'ko' && hit.lang.toLowerCase() === 'ko')) {
        repByCode.set(hit.code, hit);
      }
    }
    const scoreCandidate = (hit: MeddraSearchHit): number => {
      if (exactHit?.ptCode && (hit.code === exactHit.ptCode || hit.ptCode === exactHit.ptCode)) {
        return 0;
      }
      if (exactKeys.has(compactMeddraKey(hit.term)) || foldedExactKeys.has(foldMeddraSpelling(hit.term))) {
        return 1;
      }
      return 2;
    };
    const sortedAltHits = Array.from(repByCode.values())
      .sort(
        (a, b) =>
          scoreCandidate(a) - scoreCandidate(b) ||
          a.term.length - b.term.length ||
          a.code.localeCompare(b.code, 'en'),
      )
      .slice(0, 4);
    const [pairedExact, ...pairedCandidates] = await Promise.all([
      pairBilingualMeddraHit(exactHit, search, signal),
      ...sortedAltHits.map((hit) => pairBilingualMeddraHit(hit, search, signal)),
    ]);
    return {
      input: rawTerm,
      exact: pairedExact,
      candidates: pairedCandidates,
    };
  }

  if (pool.length === 0 && !explicitCode) {
    const typo = await searchWithTypoFallback(rawTerm, search, signal);
    if (typo.exactHit) {
      return {
        input: rawTerm,
        exact: await pairBilingualMeddraHit(typo.exactHit, search, signal),
        candidates: [],
        ...(typo.corrected ? { corrected: true } : {}),
      };
    }
    if (typo.candidateHits.length > 0) {
      const paired = await Promise.all(
        typo.candidateHits.map((hit) => pairBilingualMeddraHit(hit, search, signal)),
      );
      return {
        input: rawTerm,
        candidates: paired,
        ...(typo.ambiguous ? { ambiguousCandidates: true } : {}),
      };
    }
  }

  const candidatePool = explicitCode ? pool.filter((hit) => hit.code !== explicitCode) : pool;
  const dedupedByCode: MeddraSearchHit[] = [];
  const seenCodes = new Set<string>();
  for (const hit of candidatePool) {
    if (seenCodes.has(hit.code)) continue;
    seenCodes.add(hit.code);
    dedupedByCode.push(hit);
    if (dedupedByCode.length >= 5) break;
  }
  const candidates = await Promise.all(
    dedupedByCode.map((hit) => pairBilingualMeddraHit(hit, search, signal)),
  );
  return { input: rawTerm, candidates };
}

export { aliasAppearsInTerm };
export type { BilingualMeddraHit };
