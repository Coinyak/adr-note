import type { AdrCase, MeddraTag } from '../types/adr';
import { searchMeddraSafe, type MeddraSearchHit } from '../services/tauriBridge';

const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
/** 공백 차이(`호중구감소증` ↔ `호중구 감소증`)를 같은 표기로 비교하기 위한 키. */
const compactKey = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').trim().toLowerCase();

/**
 * 공식 MedDRA 한국어/영문 LLT 사이의 범용 표기 차이를 보완한다.
 * 첫 항목은 표시명으로 우선 사용할 공식 한국어 용어다.
 * 명시된 동의어만 사용하므로 역방향 포함(무관한 용어) 매핑은 열리지 않는다.
 */
const MEDDRA_EQUIVALENT_GROUPS: readonly (readonly string[])[] = [
  [
    '혈액 크레아틴 인산 활성 효소 증가',
    'CPK 증가',
    '크레아틴키나아제 상승',
    '크레아티닌키나아제 상승',
    'CK 상승',
    'Blood creatine phosphokinase increased',
    'Creatine phosphokinase increased',
  ],
  ['어지러움', '어지럼증', 'Dizziness'],
  ['두근거림', '심계항진', 'Palpitations'],
  ['중성구 감소증', '호중구 감소증', '호중구감소증', 'Neutropenia'],
  ['두드러기', 'Urticaria', 'Hives'],
  ['발진', 'Rash'],
  ['가려움', '소양감', '가려움증', '소양증', 'Pruritus', 'Itching'],
  ['부종', 'Oedema', 'Edema'],
];

function aliasNegatedInClause(alias: string, clause: string): boolean {
  const escaped = alias.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  if (!escaped) return false;
  return (
    new RegExp(`${escaped}[^.\\n,;]{0,8}(?:없|아닌|아니|제외|배제|부정|소실)`).test(clause) ||
    new RegExp(`(?:no|without|absence\\s+of)\\s+${escaped}\\b`, 'i').test(clause)
  );
}

function aliasAppearsInTerm(alias: string, term: string): boolean {
  const trimmed = alias.trim();
  if (!trimmed) return false;
  const clauses = term.split(/[\n\r.;,。；，]+/).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (aliasNegatedInClause(trimmed, clause)) continue;
    // 영문 약어는 단어 경계에서만 인정해 `myxedema`를 `edema`로 오인하지 않는다.
    if (/^[a-z][a-z\s-]*$/i.test(trimmed)) {
      const pattern = trimmed
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+');
      if (new RegExp(`(^|[^a-z])${pattern}(?=$|[^a-z])`, 'i').test(normalize(clause))) return true;
    } else if (compactKey(clause).includes(compactKey(trimmed))) {
      return true;
    }
  }
  return false;
}

function equivalentKeys(term: string): Set<string> {
  const keys = new Set<string>([compactKey(term)]);
  for (const group of MEDDRA_EQUIVALENT_GROUPS) {
    if (!group.some((alias) => aliasAppearsInTerm(alias, term))) continue;
    for (const alias of group) keys.add(compactKey(alias));
  }
  return keys;
}

function hasHangul(value: string): boolean {
  return /[가-힣]/.test(value);
}

export interface AutoMeddraMatch {
  term: string;
  code: string;
}

function findAutoMeddraHit(term: string, hits: MeddraSearchHit[]): MeddraSearchHit | null {
  const target = normalize(term);
  if (!target) return null;
  // 공백 제거 비교와 표준 동의어를 정확 일치로 인정한다.
  const equivalents = equivalentKeys(term);
  const exact = hits.find((hit) => equivalents.has(compactKey(hit.term)));
  if (exact) return exact;
  // 정확 일치가 없으면 원문 안에 표준 LLT가 포함된 정방향만 인정하되 부정 표현은 제외한다.
  const positiveClauses = term
    .split(/[\n\r.;,。；，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const contained = hits
    .filter((hit) => {
      const candidate = normalize(hit.term);
      if (candidate.length < 2 || target === candidate) return false;
      return positiveClauses.some((clause) => {
        const normClause = normalize(clause);
        return normClause.includes(candidate) && !aliasNegatedInClause(hit.term, clause);
      });
    })
    .sort((a, b) => normalize(b.term).length - normalize(a.term).length)[0];
  return contained ?? null;
}

/**
 * 자동 매핑은 정확 일치 또는 이상반응명 안에 표준 LLT가 포함된 경우만 채택한다.
 * 무관한 용어(예: 역설적 반응 → 구역)로 잘못 매핑되지 않도록 역방향 포함은 쓰지 않는다.
 */
export function pickAutoMeddraHit(term: string, hits: MeddraSearchHit[]): AutoMeddraMatch | null {
  const hit = findAutoMeddraHit(term, hits);
  return hit ? { term: hit.term, code: hit.code } : null;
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
  // 공식 MedDRA 표기 차이(동의어·띄어쓰기)를 보완하는 2차 조회 후보.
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
        // 엄격 규칙은 그대로 유지한다: 정확 일치 우선, 아니면 원문 안에 표준 LLT가 포함된 정방향만.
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
      tags.unshift({ ko: hit.term, en: hit.term, code: hit.code });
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
