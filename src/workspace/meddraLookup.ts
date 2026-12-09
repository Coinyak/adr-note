import type { AdrCase, MeddraTag } from '../types/adr';
import { getMeddraStatusSafe, searchMeddraSafe, type MeddraSearchHit, type MeddraStatus } from '../services/tauriBridge';
import { extractMeddraLookupTerms, type LocalChatAction } from '../utils/chatActions';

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

const CHAT_MEDDRA_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ...MEDDRA_EQUIVALENT_GROUPS,
  ['HTN', 'Hypertension', '고혈압'],
  [
    'Hyper TG',
    'HyperTG',
    'TG 상승',
    'Hypertriglyceridaemia',
    'Hypertriglyceridemia',
    'Blood triglycerides increased',
    '고중성지방혈증',
    '혈중 중성지방 증가',
  ],
  ['Dyslipidemia', 'Dyslipidaemia', '이상지질혈증'],
  ['Fatty liver', 'Hepatic steatosis', '지방간', '간 지방증'],
  ['DM', 'T2DM', 'T1DM', 'Diabetes mellitus', 'Type 2 diabetes mellitus', '당뇨병', '제2형 당뇨병'],
  [
    'Coronary atherosclerosis',
    'CAD',
    'Arteriosclerosis coronary artery',
    'Coronary artery disease',
    '관상동맥 죽상경화증',
    '관상동맥 동맥경화증',
  ],
  [
    'Carotid atherosclerosis',
    'Carotid arteriosclerosis',
    'Carotid artery atherosclerosis',
    '경동맥 동맥경화증',
    '경동맥 죽상경화증',
  ],
  [
    '다리 부종',
    '하지 부종',
    'Leg edema',
    'Leg oedema',
    'Oedema peripheral',
    'Peripheral swelling',
    '말초 부종',
  ],
  ['CKD', 'Chronic kidney disease', '만성 신장 질환', '만성 콩팥병'],
  ['AKI', 'Acute kidney injury', '급성 신장 손상'],
  ['AF', 'Atrial fibrillation', '심방 세동'],
  ['CHF', 'Cardiac failure', 'Heart failure', '심부전'],
  ['MI', 'Myocardial infarction', '심근 경색증', '심근경색'],
  ['GERD', 'Gastrooesophageal reflux disease', 'Gastroesophageal reflux disease', '위식도 역류 질환'],
  ['UTI', 'Urinary tract infection', '요로 감염'],
  ['DILI', 'Drug-induced liver injury', '약물 유도 간 손상'],
  ['SJS', 'Stevens-Johnson syndrome', '스티븐스-존슨 증후군'],
  ['TEN', 'Toxic epidermal necrolysis', '독성 표피 괴사 용해'],
  ['DRESS', 'Drug reaction with eosinophilia and systemic symptoms'],
  ['Anemia', 'Anaemia', '빈혈'],
  ['Diarrhea', 'Diarrhoea', '설사'],
  ['Hemorrhage', 'Haemorrhage', '출혈'],
  ['Fever', 'Pyrexia', '발열'],
];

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

function meddraSpellingVariants(term: string): string[] {
  const variants = new Set<string>();
  for (const [pattern, replacement] of SPELLING_REPLACEMENTS) {
    const next = term.replace(pattern, replacement).trim();
    if (next && next.toLowerCase() !== term.toLowerCase()) variants.add(next);
  }
  return Array.from(variants);
}

function stripClinicalCourseModifiers(term: string): string[] {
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

  const koCourseStripped = term
    .replace(
      /^.*?(?:투여|복용|사용)\s*(?:중단|감량|후)[^\n]{0,20}(?:지속되는|발생한|유발된|나타난|관련된|관련)\s*/,
      '',
    )
    .trim();
  push(koCourseStripped);

  const words = koCourseStripped.split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    push(words.slice(-2).join(' '));
  }
  return variants;
}

function foldMeddraSpelling(value: string): string {
  return compactKey(value).replace(/ae/g, 'e').replace(/oe/g, 'e');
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
  return compactKey(candidate) === compactKey(alias) || compactKey(candidate).includes(compactKey(alias));
}

function expandChatMeddraQueries(rawTerm: string): { queries: string[]; exactKeys: Set<string>; foldedExactKeys: Set<string> } {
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
    exactKeys.add(compactKey(q));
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
  return { queries, exactKeys, foldedExactKeys };
}

export interface BilingualMeddraHit {
  code: string;
  ptCode: string;
  koTerm?: string;
  enTerm?: string;
  primaryTerm: string;
}

export interface ChatMeddraLookupItem {
  input: string;
  exact?: BilingualMeddraHit;
  candidates: BilingualMeddraHit[];
}

async function pairBilingualMeddraHit(
  hit: MeddraSearchHit,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<BilingualMeddraHit> {
  let siblings: MeddraSearchHit[] = [];
  if (!signal?.aborted) {
    try {
      siblings = (await search(hit.code)) ?? [];
    } catch {
      siblings = [];
    }
  }
  const sameCode = siblings.filter((row) => row.code === hit.code);
  const all = sameCode.length > 0 ? sameCode : [hit];
  const ko = all.find((row) => row.lang.toLowerCase() === 'ko' || hasHangul(row.term));
  const en = all.find(
    (row) => row !== ko && (row.lang.toLowerCase() === 'en' || !hasHangul(row.term)),
  );
  return {
    code: hit.code,
    ptCode: ko?.ptCode || en?.ptCode || hit.ptCode || '',
    ...(ko ? { koTerm: ko.term } : {}),
    ...(en ? { enTerm: en.term } : {}),
    primaryTerm: ko?.term || en?.term || hit.term,
  };
}

async function searchWithTypoFallback(
  rawTerm: string,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<{ exactHit?: MeddraSearchHit; candidateHits: MeddraSearchHit[] }> {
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
  if (scored[0].dist <= 1) {
    return { exactHit: scored[0].hit, candidateHits: [] };
  }
  return { candidateHits: scored.slice(0, 3).map((entry) => entry.hit) };
}

/** Queries local MedDRA DB for one chat term using spelling, clinical modifier, abbreviation, and typo fallbacks. */
export async function lookupMeddraItemForChat(
  rawTerm: string,
  search: MeddraSearcher = searchMeddraSafe,
  signal?: AbortSignal,
): Promise<ChatMeddraLookupItem> {
  const { queries, exactKeys, foldedExactKeys } = expandChatMeddraQueries(rawTerm);
  const pool: MeddraSearchHit[] = [];
  const seen = new Set<string>();
  let exactHit: MeddraSearchHit | undefined;

  for (const query of queries) {
    if (signal?.aborted) break;
    const hits = (await search(query)) ?? [];
    for (const hit of hits) {
      const key = `${hit.code}:${hit.lang}:${hit.term}`;
      if (!seen.has(key)) {
        seen.add(key);
        pool.push(hit);
      }
      if (
        !exactHit &&
        (exactKeys.has(compactKey(hit.term)) || foldedExactKeys.has(foldMeddraSpelling(hit.term)))
      ) {
        exactHit = hit;
      }
    }
    if (exactHit) break;
  }

  if (exactHit) {
    return {
      input: rawTerm,
      exact: await pairBilingualMeddraHit(exactHit, search, signal),
      candidates: [],
    };
  }

  if (pool.length === 0) {
    const typo = await searchWithTypoFallback(rawTerm, search, signal);
    if (typo.exactHit) {
      return {
        input: rawTerm,
        exact: await pairBilingualMeddraHit(typo.exactHit, search, signal),
        candidates: [],
      };
    }
    if (typo.candidateHits.length > 0) {
      const paired = await Promise.all(
        typo.candidateHits.map((hit) => pairBilingualMeddraHit(hit, search, signal)),
      );
      return { input: rawTerm, candidates: paired };
    }
  }

  const dedupedByCode: MeddraSearchHit[] = [];
  const seenCodes = new Set<string>();
  for (const hit of pool) {
    if (seenCodes.has(hit.code)) continue;
    seenCodes.add(hit.code);
    dedupedByCode.push(hit);
    if (dedupedByCode.length >= 3) break;
  }
  const candidates = await Promise.all(
    dedupedByCode.map((hit) => pairBilingualMeddraHit(hit, search, signal)),
  );
  return { input: rawTerm, candidates };
}

function formatBilingualLabel(hit: BilingualMeddraHit): string {
  const parts = [hit.koTerm, hit.enTerm].filter((value): value is string => Boolean(value?.trim()));
  return parts.length > 0 ? parts.join(' / ') : hit.primaryTerm;
}

function formatMeddraCodeBadge(hit: BilingualMeddraHit): string {
  return hit.ptCode && hit.ptCode !== hit.code
    ? `LLT ${hit.code} · PT ${hit.ptCode}`
    : `LLT ${hit.code}`;
}

export interface LocalMeddraChatDeps {
  getStatus?: () => Promise<MeddraStatus | null>;
  search?: MeddraSearcher;
  signal?: AbortSignal;
}

/**
 * Resolves a direct MedDRA code lookup chat request against the local SQLite `meddra_llt` table
 * without calling an LLM, web search, or modifying the active report.
 */
export async function resolveLocalMeddraChat(
  text: string,
  curCase: AdrCase,
  deps: LocalMeddraChatDeps = {},
): Promise<LocalChatAction> {
  const getStatus = deps.getStatus ?? getMeddraStatusSafe;
  const search = deps.search ?? searchMeddraSafe;
  const status = await getStatus();

  if (!status) {
    return {
      reply:
        '현재 웹 미리보기 모드에서는 로컬 MedDRA 데이터베이스에 접근할 수 없어요. 데스크톱 앱에서 공식 MedDRA `llt.asc` 파일을 임포트한 뒤 다시 요청해 주세요.',
      meta: '로컬 MedDRA 안내',
    };
  }
  if (status.totalCount === 0) {
    return {
      reply:
        '이 PC의 작업공간에 공식 MedDRA 데이터(`llt.asc`)가 아직 등록되어 있지 않아요.\n상단 `[참고자료 · 사전 → MedDRA]`에서 한국어/영문 `llt.asc` 파일을 임포트하면 채팅에서 바로 8자리 LLT/PT 코드를 조회해 드립니다.',
      meta: '로컬 MedDRA 미임포트',
    };
  }

  const { terms, fromCurrentCase } = extractMeddraLookupTerms(text, curCase);
  if (terms.length === 0) {
    return {
      reply: `로컬 MedDRA DB에 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 연결되어 있어요. 조회할 증상이나 질환명을 함께 입력해 주세요.`,
      meta: '로컬 MedDRA 조회',
    };
  }

  const results = await Promise.all(
    terms.map((term) => lookupMeddraItemForChat(term, search, deps.signal)),
  );
  const lines = results.map((item, idx) => {
    if (item.exact) {
      return `${idx + 1}. **${item.input}** → ${formatBilingualLabel(item.exact)} (\`${formatMeddraCodeBadge(item.exact)}\`)`;
    }
    if (item.candidates.length > 0) {
      const candText = item.candidates
        .map((c) => `${formatBilingualLabel(c)} (${formatMeddraCodeBadge(c)})`)
        .join(', ');
      return `${idx + 1}. **${item.input}** → 유사 후보: ${candText}`;
    }
    return `${idx + 1}. **${item.input}** → 로컬 DB 일치 항목 없음 (키워드를 줄여 \`[참고자료 · 사전 → MedDRA]\`에서 검색해 보세요)`;
  });

  const scopeNote = fromCurrentCase ? '현재 보고서의 이상반응/진단 항목을 기준으로 조회했어요.\n' : '';
  return {
    reply: [
      `로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)`,
      '',
      ...lines,
      '',
      `${scopeNote}위 코드는 앱에 저장된 공식 MedDRA 인덱스에서 직접 조회했으며, 보고서 본문과 표는 수정하지 않았습니다.`,
    ].join('\n'),
    meta: '로컬 MedDRA 조회',
  };
}

/**
 * Builds verified local MedDRA lookup context to inject into LLM prompts for analytical
 * MedDRA questions so the model cites local DB codes instead of guessing or searching the web.
 */
export async function buildMeddraPromptContext(
  text: string,
  curCase: AdrCase,
  signal?: AbortSignal,
  deps: LocalMeddraChatDeps = {},
): Promise<string> {
  const getStatus = deps.getStatus ?? getMeddraStatusSafe;
  const search = deps.search ?? searchMeddraSafe;
  const status = await getStatus();
  if (!status) {
    return '[로컬 MedDRA DB 상태] 웹 미리보기 환경이라 로컬 MedDRA DB에 접근할 수 없습니다. 8자리 숫자를 임의로 생성하지 마세요.';
  }
  if (status.totalCount === 0) {
    return '[로컬 MedDRA DB 상태] 이 PC의 작업공간에 공식 MedDRA 파일(llt.asc)이 아직 임포트되지 않았습니다. 임의의 8자리 MedDRA 숫자 코드를 추측하지 말고 [참고자료 · 사전 → MedDRA]에서 임포트하도록 안내하세요.';
  }

  const { terms } = extractMeddraLookupTerms(text, curCase);
  const queryTerms = terms.slice(0, 10);
  if (queryTerms.length === 0) {
    return `[로컬 MedDRA DB 연결됨] 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 등록되어 있습니다. 조회 결과가 없는 8자리 숫자를 임의로 만들지 마세요.`;
  }

  const items = await Promise.all(
    queryTerms.map((term) => lookupMeddraItemForChat(term, search, signal)),
  );
  const lines = items.map((item) => {
    if (item.exact) {
      return `- ${item.input}: ${formatBilingualLabel(item.exact)} (${formatMeddraCodeBadge(item.exact)})`;
    }
    if (item.candidates.length > 0) {
      return `- ${item.input} (후보): ${item.candidates
        .map((c) => `${formatBilingualLabel(c)} (${formatMeddraCodeBadge(c)})`)
        .join('; ')}`;
    }
    return `- ${item.input}: 로컬 DB 일치 항목 없음`;
  });

  return [
    `[로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)]`,
    ...lines,
    '위 로컬 MedDRA DB 결과에 없는 8자리 숫자 코드를 임의로 생성하거나 웹 검색을 호출하지 마세요.',
  ].join('\n');
}
