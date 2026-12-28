import type { AdrCase, MeddraTag } from '../types/adr';

import { searchMeddraSafe, type MeddraSearchHit } from '../services/tauri/meddra';
import { hasHangul } from './meddraFormat';
import {
  aliasAppearsInTerm,
  aliasNegatedInClause,
  compactMeddraKey,
  equivalentMeddraKeys,
  normalizeMeddraLexical as normalize,
} from './meddraLexical';
import { CHAT_MEDDRA_PREFERRED_OVER_LITERAL, MEDDRA_EQUIVALENT_GROUPS } from '../domain/meddraSynonyms';

export type MeddraSearcher = (query: string) => Promise<MeddraSearchHit[] | null>;

export interface AutoMeddraMatch {
  term: string;
  code: string;
}

function findAutoMeddraHit(term: string, hits: MeddraSearchHit[]): MeddraSearchHit | null {
  const target = normalize(term);
  if (!target) return null;
  const equivalents = equivalentMeddraKeys(term);
  const exactByCode = new Map<string, MeddraSearchHit>();
  for (const hit of hits) {
    if (!equivalents.has(compactMeddraKey(hit.term))) continue;
    if (!exactByCode.has(hit.code)) exactByCode.set(hit.code, hit);
  }
  if (exactByCode.size > 0) {
    const exactHits = Array.from(exactByCode.values());
    if (exactHits.length === 1) return exactHits[0];
    const preferredKeys = CHAT_MEDDRA_PREFERRED_OVER_LITERAL[compactMeddraKey(term)] ?? [];
    if (preferredKeys.length > 0) {
      const preferred = exactHits.filter((hit) => preferredKeys.includes(compactMeddraKey(hit.term)));
      const preferredCodes = new Set(preferred.map((hit) => hit.code));
      if (preferredCodes.size === 1) return preferred[0];
    }
    return null;
  }
  const positiveClauses = term
    .split(/[\n\r.;,。；，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const containedByCode = new Map<string, { hit: MeddraSearchHit; length: number }>();
  for (const hit of hits) {
    const candidate = normalize(hit.term);
    if (candidate.length < 2 || target === candidate) continue;
    const matches = positiveClauses.some((clause) => {
      const normClause = normalize(clause);
      return normClause.includes(candidate) && !aliasNegatedInClause(hit.term, clause);
    });
    if (!matches) continue;
    const existing = containedByCode.get(hit.code);
    if (!existing || candidate.length > existing.length) {
      containedByCode.set(hit.code, { hit, length: candidate.length });
    }
  }
  const contained = Array.from(containedByCode.values());
  if (contained.length === 0) return null;
  const maxLength = Math.max(...contained.map((entry) => entry.length));
  const best = contained.filter((entry) => entry.length === maxLength);
  if (new Set(best.map((entry) => entry.hit.code)).size > 1) return null;
  return best[0].hit;
}

/**
 * 자동 매핑은 정확 일치 또는 이상반응명 안에 표준 LLT가 포함된 경우만 채택한다.
 * 무관한 용어(예: 역설적 반응 → 구역)로 잘못 매핑되지 않도록 역방향 포함은 쓰지 않는다.
 */
export function pickAutoMeddraHit(term: string, hits: MeddraSearchHit[]): AutoMeddraMatch | null {
  const hit = findAutoMeddraHit(term, hits);
  return hit ? { term: hit.term, code: hit.code } : null;
}

/**
 * SQLite가 `WHERE term LIKE '%query%'`로 부분 일치를 찾으므로,
 * 괄호·수식어가 붙은 원문은 그대로 조회하면 0건이 될 수 있다.
 * 괄호 안팎과 구분자로 나눈 핵심 후보어를 2차 조회에 사용한다.
 */
export function meddraCandidateQueries(term: string): string[] {
  const found = new Set<string>();
  const push = (value: string) => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2) found.add(clean);
  };
  for (const match of term.matchAll(/[(（]([^)）]+)[)）]/g)) {
    for (const part of match[1].split(/[/,;+·]/)) push(part);
  }
  for (const part of term.replace(/[(（][^)）]*[)）]/g, ' ').split(/[\s,;/·+]+/)) push(part);
  found.delete(term.replace(/\s+/g, ' ').trim());
  const normalizedTerm = normalize(term);
  for (const group of MEDDRA_EQUIVALENT_GROUPS) {
    if (!group.some((alias) => aliasAppearsInTerm(alias, term))) continue;
    for (const alias of group) {
      if (normalize(alias) !== normalizedTerm) push(alias);
    }
  }
  return Array.from(found);
}

/** 영문 LLT로 매칭됐어도 같은 code의 한국어 LLT가 있으면 한국어 표시명을 쓴다. */
async function preferKoreanMeddraHit(
  hit: MeddraSearchHit,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<MeddraSearchHit> {
  if (hasHangul(hit.term) || signal?.aborted) return hit;
  try {
    const sameCode = await search(hit.code);
    const korean = (sameCode ?? []).find(
      (row) => row.code === hit.code && row.lang.toLowerCase() === 'ko' && hasHangul(row.term),
    );
    if (korean) return { ...hit, term: korean.term, lang: 'ko' };
  } catch {
    // 한국어 표시명 조회 실패는 매칭 자체를 취소하지 않는다.
  }
  return hit;
}

/** 로컬 MedDRA 인덱스가 없거나 웹 미리보기면 searchMeddraSafe가 null을 돌려주므로 안전하게 no-op 된다. */
export async function lookupMeddraForTerms(
  terms: string[],
  signal?: AbortSignal,
  search: MeddraSearcher = searchMeddraSafe,
): Promise<Map<string, AutoMeddraMatch>> {
  const unique = Array.from(new Set(terms.map((term) => term.trim()).filter(Boolean)));
  const map = new Map<string, AutoMeddraMatch>();
  await Promise.all(unique.map(async (term) => {
    if (signal?.aborted) return;
    try {
      const hits = await search(term);
      let match = findAutoMeddraHit(term, hits ?? []);
      if (!match) {
        const pool = [...(hits ?? [])];
        const seenCodes = new Set(pool.map((hit) => hit.code));
        for (const query of meddraCandidateQueries(term)) {
          if (signal?.aborted) return;
          const extra = await search(query);
          for (const hit of extra ?? []) {
            if (seenCodes.has(hit.code)) continue;
            seenCodes.add(hit.code);
            pool.push(hit);
          }
        }
        match = findAutoMeddraHit(term, pool);
      }
      if (match && !signal?.aborted) {
        const display = await preferKoreanMeddraHit(match, search, signal);
        map.set(term, { term: display.term, code: display.code });
      }
    } catch {
      // 인덱스 미로드·IPC 오류는 자동 매핑만 건너뛴다.
    }
  }));
  return map;
}

/** adrRows의 meddra가 비어 있는 행만 자동 매칭 결과로 채우고 사례 MedDRA 목록도 갱신한다. */
export function enrichCaseMeddra(c: AdrCase, map: Map<string, AutoMeddraMatch>): AdrCase {
  if (map.size === 0) return c;
  let changed = false;
  const tags: MeddraTag[] = [...c.meddra];
  const adrRows = c.adrRows.map((row) => {
    if (row.meddra.trim()) return row;
    const hit = map.get(row.term.trim());
    if (!hit) return row;
    changed = true;
    if (!tags.some((tag) => tag.code === hit.code)) {
      tags.unshift(hasHangul(hit.term)
        ? { ko: hit.term, en: hit.term, code: hit.code, source: 'auto' }
        : { ko: '', en: hit.term, code: hit.code, source: 'auto' });
    }
    return { ...row, meddra: hit.code };
  });
  return changed ? { ...c, adrRows, meddra: tags } : c;
}

/** 구조화 제안 안의 이상반응 행도 적용 전에 MedDRA 코드로 채운다. */
export function enrichAdrRowsWithMeddra<T extends { term: string; meddra: string; meddraLabel?: string }>(
  rows: T[],
  map: Map<string, AutoMeddraMatch>,
): T[] {
  if (map.size === 0) return rows;
  return rows.map((row) => {
    if (row.meddra.trim()) return row;
    const hit = map.get(row.term.trim());
    return hit ? { ...row, meddra: hit.code, meddraLabel: hit.term } : row;
  });
}
