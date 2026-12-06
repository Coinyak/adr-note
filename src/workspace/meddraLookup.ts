import type { AdrCase, MeddraTag } from '../types/adr';
import { searchMeddraSafe, type MeddraSearchHit } from '../services/tauriBridge';

const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export interface AutoMeddraMatch {
  term: string;
  code: string;
}

/**
 * 자동 매핑은 정확 일치 또는 이상반응명 안에 표준 LLT가 포함된 경우만 채택한다.
 * 무관한 용어(예: 역설적 반응 → 구역)로 잘못 매핑되지 않도록 역방향 포함은 쓰지 않는다.
 */
export function pickAutoMeddraHit(term: string, hits: MeddraSearchHit[]): AutoMeddraMatch | null {
  const target = normalize(term);
  if (!target) return null;
  const exact = hits.find((hit) => normalize(hit.term) === target);
  if (exact) return { term: exact.term, code: exact.code };
  const contained = hits
    .filter((hit) => {
      const candidate = normalize(hit.term);
      return candidate.length >= 2 && target !== candidate && target.includes(candidate);
    })
    .sort((a, b) => normalize(b.term).length - normalize(a.term).length)[0];
  return contained ? { term: contained.term, code: contained.code } : null;
}

type MeddraSearcher = (query: string) => Promise<MeddraSearchHit[] | null>;

/**
 * SQLite가 `WHERE term LIKE '%query%'`로 부분 일치를 찾으므로,
 * 괄호·수식어가 붙은 원문은 그대로 조회하면 0건이 될 수 있다.
 * 괄호 안팎과 구분자로 나눈 핵심 후보어를 2차 조회에 사용한다.
 */
function meddraCandidateQueries(term: string): string[] {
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
  return Array.from(found);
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
      let match = pickAutoMeddraHit(term, hits ?? []);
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
        // 엄격 규칙은 그대로 유지한다: 정확 일치 우선, 아니면 원문 안에 표준 LLT가 포함된 정방향만.
        match = pickAutoMeddraHit(term, pool);
      }
      if (match) map.set(term, match);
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
      tags.unshift({ ko: hit.term, en: hit.term, code: hit.code });
    }
    return { ...row, meddra: hit.code };
  });
  return changed ? { ...c, adrRows, meddra: tags } : c;
}

/** 구조화 제안 안의 이상반응 행도 적용 전에 MedDRA 코드로 채운다. */
export function enrichAdrRowsWithMeddra<T extends { term: string; meddra: string }>(
  rows: T[],
  map: Map<string, AutoMeddraMatch>,
): T[] {
  if (map.size === 0) return rows;
  return rows.map((row) => {
    if (row.meddra.trim()) return row;
    const hit = map.get(row.term.trim());
    return hit ? { ...row, meddra: hit.code } : row;
  });
}
