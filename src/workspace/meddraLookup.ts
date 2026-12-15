import type { AdrCase, ChatMessage, MeddraTag } from '../types/adr';

import { getMeddraStatusSafe, searchMeddraSafe, type MeddraSearchHit, type MeddraStatus } from '../services/tauri/meddra';
import { extractMeddraCodes, extractMeddraLookupTerms, type LocalChatAction } from '../domain/chatActions';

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
  ['Dyslipidemia', 'Dyslipidaemia', 'DL', '이상지질혈증'],
  ['Fatty liver', 'Hepatic steatosis', '지방간', '간 지방증'],
  ['DM', 'T2DM', 'T1DM', 'Diabetes mellitus', 'Type 2 diabetes mellitus', '당뇨병', '제2형 당뇨병', '당뇨'],
  ['COPD', 'Chronic obstructive pulmonary disease', '만성 폐쇄성 폐질환', '만성폐쇄성폐질환'],
  ['Encephalitis', '뇌염'],
  ['Dysphagia', '연하 곤란', '연하곤란', '삼킴 곤란'],
  ['VF palsy', 'Vocal fold palsy', 'Vocal cord paralysis', 'Vocal cord palsy', '성대 마비', '성대마비'],
  ['Radiculopathy', '신경근병증', '신경근 병증'],
  [
    'Primary CNS lymphoma',
    'Primary central nervous system lymphoma',
    '원발성 중추신경계 림프종',
    '중추신경계 림프종',
  ],
  [
    'Neuro-Behcet disease',
    'Neuro-Behcet',
    'neuroBehcet ds',
    'Behcet syndrome',
    '베체트병',
    '신경 베체트병',
  ],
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

/**
 * 임상 약어·동음이의어 중 공식 한국어 LLT가 임상 의도와 다른 경우 우선 추천할 표준 용어 키.
 * 예: "당뇨"는 LLT에 요당(Glycosuria)으로 등재되어 있어 당뇨병(Diabetes mellitus)을 우선 제시하고 요당은 다른 후보로 둔다.
 */
const CHAT_MEDDRA_PREFERRED_OVER_LITERAL: Record<string, readonly string[]> = {
  당뇨: ['당뇨병', 'diabetesmellitus'],
};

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
  /** Multiple distinct codes share the minimum typo distance; do not auto-resolve with AI. */
  ambiguousCandidates?: boolean;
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
): Promise<{ exactHit?: MeddraSearchHit; candidateHits: MeddraSearchHit[]; ambiguous?: boolean }> {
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
    return { exactHit: nearest[0], candidateHits: [] };
  }
  return {
    candidateHits: nearest,
    ambiguous: nearest.length > 1,
  };
}

function stripExplicitCodeFromTerm(rawTerm: string): string {
  return rawTerm
    .replace(/(?:[(（]\s*)?(?<![\d-])10\d{6}(?![\d-])(?:\s*[)）])?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
    const preferredKeys = CHAT_MEDDRA_PREFERRED_OVER_LITERAL[compactKey(rawTerm)] ?? [];
    const rawCompact = compactKey(rawTerm);
    const rawFolded = foldMeddraSpelling(rawTerm);
    exactHit =
      (preferredKeys.length > 0
        ? pool.find((hit) => preferredKeys.includes(compactKey(hit.term)))
        : undefined) ??
      pool.find(
        (hit) =>
          compactKey(hit.term) === rawCompact || foldMeddraSpelling(hit.term) === rawFolded,
      ) ??
      pool.find(
        (hit) =>
          exactKeys.has(compactKey(hit.term)) || foldedExactKeys.has(foldMeddraSpelling(hit.term)),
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
      if (exactKeys.has(compactKey(hit.term)) || foldedExactKeys.has(foldMeddraSpelling(hit.term))) {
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

/** Formats a matched LLT entry as `한글 (코드번호) | 영문`, falling back when only one language exists. */
export function formatBilingualMeddraLlt(hit: BilingualMeddraHit): string {
  const ko = hit.koTerm?.trim();
  const en = hit.enTerm?.trim();
  if (ko && en) return `${ko} (${hit.code}) | ${en}`;
  if (ko) return `${ko} (${hit.code})`;
  if (en) return `${en} (${hit.code})`;
  return `${hit.primaryTerm} (${hit.code})`;
}

function formatBilingualMeddraLltWithPt(hit: BilingualMeddraHit): string {
  const base = formatBilingualMeddraLlt(hit);
  return hit.ptCode && hit.ptCode !== hit.code ? `${base} [상위 PT: ${hit.ptCode}]` : base;
}

function formatCandidateList(candidates: readonly BilingualMeddraHit[]): string {
  return candidates.map((candidate) => formatBilingualMeddraLlt(candidate)).join(' · ');
}

export interface MeddraAiExpansionConcept {
  label: string;
  queries: string[];
}

export interface MeddraAiExpansionSuggestion {
  input: string;
  concepts: MeddraAiExpansionConcept[];
}

export type MeddraAiExpander = (
  items: { input: string; candidates: BilingualMeddraHit[] }[],
  status: MeddraStatus,
  signal?: AbortSignal,
) => Promise<MeddraAiExpansionSuggestion[] | null>;

export interface LocalMeddraChatDeps {
  getStatus?: () => Promise<MeddraStatus | null>;
  search?: MeddraSearcher;
  expandUnmatchedWithAi?: MeddraAiExpander;
  signal?: AbortSignal;
  /** 후속 질문 라우터가 확인한 검색어. 있으면 메시지 본문 재추출 대신 이 값을 쓴다. */
  terms?: string[];
  fromCurrentCase?: boolean;
  recentMessages?: readonly ChatMessage[];
}

/**
 * Builds a concise system/user prompt instructing the LLM to translate EMR shorthand or
 * multi-concept clinical problem lines into official MedDRA LLT/PT search keywords without
 * guessing numeric MedDRA codes or invoking web search tools.
 */
export function buildMeddraAiExpansionPrompt(
  items: { input: string; candidates: BilingualMeddraHit[] }[],
  status: MeddraStatus,
): { systemPrompt: string; userPrompt: string } {
  const loadedLanguages =
    status.koCount > 0 && status.enCount === 0
      ? `현재 로컬 DB에는 한국어 MedDRA만 ${status.koCount.toLocaleString()}건 임포트되어 있고 영문 MedDRA는 0건입니다. 따라서 queries는 반드시 공식 한국어 MedDRA LLT/PT 표준 용어를 최우선으로 제시하세요(예: 연하 곤란, 성대 마비, 신경근병증, 원발성 중추신경계 림프종, 뇌염, 요추 추간판 변성 등).`
      : status.koCount === 0 && status.enCount > 0
        ? `현재 로컬 DB에는 영문 MedDRA만 ${status.enCount.toLocaleString()}건 임포트되어 있습니다. queries는 공식 영문 MedDRA LLT/PT 표준 용어를 최우선으로 제시하세요.`
        : `현재 로컬 DB에는 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 모두 임포트되어 있습니다. queries에 한국어와 영문 공식 MedDRA LLT/PT 검색어를 함께 제시하세요.`;

  const systemPrompt = [
    '당신은 임상 EMR 진단명·약어·문제 목록을 로컬 공식 MedDRA DB 검색용 표준 LLT/PT 키워드로 변환하는 도우미입니다.',
    loadedLanguages,
    '규칙:',
    '1. 8자리 숫자 MedDRA 코드는 절대 직접 생성하거나 추측하지 마세요.',
    '2. 웹 검색이나 외부 도구 호출, 보고서 작성 없이 입력 항목만 임상적으로 해석하세요.',
    '3. 한 줄에 쉼표나 슬래시로 여러 질환·소견이 묶여 있으면 개념(concepts)별로 분리하세요.',
    '4. R/O, Rt/Lt, 본원/OS/OL, f/u loss 같은 병원 경과·방향 표기는 제거하고 핵심 의학 개념만 queries에 1~4개 넣으세요.',
    '5. 입력이 약물 목적·보호 표현처럼 정확한 LLT가 없을 가능성이 크면(예: "위장 보호") 원문을 그대로 반복하지 말고 가장 관련 있는 상위/인접 공식 MedDRA LLT·PT 검색어(예: 위장관 장애, 소화불량, 위염 등) 2~4개를 queries에 함께 제시하세요.',
    '6. 아래 JSON 스키마만 단독으로 출력하세요.',
    '{"items":[{"input":"원문 항목","concepts":[{"label":"임상 개념명","queries":["공식 MedDRA LLT 검색어1","검색어2"]}]}]}',
  ].join('\n');

  const lines = items.map((item, idx) => {
    const candNote =
      item.candidates.length > 0
        ? ` (참고 유사후보: ${item.candidates.map((c) => `${c.primaryTerm}`).join(', ')})`
        : '';
    return `${idx + 1}. ${item.input}${candNote}`;
  });
  const userPrompt = ['다음 미일치 EMR 항목들의 공식 MedDRA DB 검색 키워드를 JSON으로 반환해 주세요.', ...lines].join(
    '\n',
  );
  return { systemPrompt, userPrompt };
}

function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) start = idx;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          results.push(text.slice(start, idx + 1));
          start = -1;
        }
      }
    }
  }
  return results;
}

function normalizeExpansionQueries(rawQueries: unknown): string[] {
  if (!Array.isArray(rawQueries)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawQueries) {
    if (typeof raw !== 'string') continue;
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (clean.length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Parses Stage-2 LLM term expansion output from fenced JSON or balanced JSON blocks.
 */
export function parseMeddraAiExpansion(raw: string): MeddraAiExpansionSuggestion[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidates: string[] = [];
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(...extractBalancedJsonObjects(trimmed));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { items?: unknown };
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) continue;
      const items: MeddraAiExpansionSuggestion[] = [];
      for (const rawItem of parsed.items) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const record = rawItem as Record<string, unknown>;
        const input = typeof record.input === 'string' ? record.input.trim() : '';
        if (!input) continue;
        const concepts: MeddraAiExpansionConcept[] = [];
        if (Array.isArray(record.concepts)) {
          for (const rawConcept of record.concepts) {
            if (!rawConcept || typeof rawConcept !== 'object') continue;
            const cRec = rawConcept as Record<string, unknown>;
            const queries = normalizeExpansionQueries(cRec.queries);
            if (queries.length === 0) continue;
            const label =
              typeof cRec.label === 'string' && cRec.label.trim() ? cRec.label.trim() : queries[0];
            concepts.push({ label, queries });
            if (concepts.length >= 4) break;
          }
        } else {
          const flatQueries = normalizeExpansionQueries(record.queries);
          if (flatQueries.length > 0) {
            concepts.push({ label: input, queries: flatQueries });
          }
        }
        if (concepts.length > 0) {
          items.push({ input, concepts });
        }
      }
      if (items.length > 0) return items;
    } catch {
      continue;
    }
  }
  return null;
}

interface ResolvedMeddraConcept {
  label: string;
  exact: BilingualMeddraHit | null;
  candidates: BilingualMeddraHit[];
}

async function resolveExpandedConcept(
  concept: MeddraAiExpansionConcept,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<ResolvedMeddraConcept> {
  const candidateMap = new Map<string, BilingualMeddraHit>();
  let exact: BilingualMeddraHit | null = null;
  for (const query of concept.queries) {
    if (signal?.aborted) break;
    const hit = await lookupMeddraItemForChat(query, search, signal);
    if (hit.exact) {
      if (!exact) {
        exact = hit.exact;
      } else if (hit.exact.code !== exact.code && !candidateMap.has(hit.exact.code)) {
        candidateMap.set(hit.exact.code, hit.exact);
      }
    }
    for (const cand of hit.candidates) {
      if (cand.code !== exact?.code && !candidateMap.has(cand.code)) {
        candidateMap.set(cand.code, cand);
      }
    }
  }
  return {
    label: concept.label,
    exact,
    candidates: Array.from(candidateMap.values()).slice(0, 4),
  };
}

const STEM_GENERIC_STOPWORDS = new Set([
  '보호', '예방', '목적', '치료', '관리', '관련', '유발', '증상', '질환', '장애', '약물', '투여', '복용', '없음', '있음', '확인', '이상', '반응',
  'syndrome', 'disease', 'disorder', 'unknown', 'rare', 'protection',
]);

async function findStemMeddraCandidates(
  rawTerm: string,
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<BilingualMeddraHit[]> {
  const fullNormalized = rawTerm.normalize('NFKC').trim().toLowerCase();
  const tokens = rawTerm
    .normalize('NFKC')
    .split(/[\s,;/·+()（）]+/)
    .map((token) => token.trim())
    .filter(
      (token) =>
        token.length >= 2 &&
        token.toLowerCase() !== fullNormalized &&
        !STEM_GENERIC_STOPWORDS.has(token.toLowerCase()),
    );
  if (tokens.length === 0) return [];
  const pool: MeddraSearchHit[] = [];
  const seenCodes = new Set<string>();
  for (const token of tokens.slice(0, 3)) {
    if (signal?.aborted) break;
    const hits = await search(token);
    for (const hit of hits ?? []) {
      if (seenCodes.has(hit.code)) continue;
      seenCodes.add(hit.code);
      pool.push(hit);
      if (pool.length >= 5) break;
    }
    if (pool.length >= 5) break;
  }
  return Promise.all(pool.slice(0, 4).map((hit) => pairBilingualMeddraHit(hit, search, signal)));
}

/**
 * Resolves a direct MedDRA code lookup chat request against the local SQLite `meddra_llt` table
 * without calling web search or modifying the active report. Unmatched EMR abbreviations or
 * multi-concept items optionally use Stage-2 AI clinical interpretation and re-verify every code
 * strictly against local SQLite hits.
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
      meddra: { outcome: 'unavailable', terms: [] },
    };
  }
  if (status.totalCount === 0) {
    return {
      reply:
        '이 PC의 작업공간에 공식 MedDRA 데이터(`llt.asc`)가 아직 등록되어 있지 않아요.\n상단 `[참고자료 · 사전 → MedDRA]`에서 한국어/영문 `llt.asc` 파일을 임포트하면 채팅에서 바로 8자리 LLT/PT 코드를 조회해 드립니다.',
      meta: '로컬 MedDRA 미임포트',
      meddra: { outcome: 'no-index', terms: [] },
    };
  }

  const extracted = deps.terms
    ? { terms: deps.terms.filter(Boolean), fromCurrentCase: Boolean(deps.fromCurrentCase) }
    : extractMeddraLookupTerms(text, curCase);
  const { terms, fromCurrentCase } = extracted;
  if (terms.length === 0) {
    return {
      reply: `로컬 MedDRA DB에 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 연결되어 있어요. 조회할 증상이나 질환명을 함께 입력해 주세요.`,
      meta: '로컬 MedDRA 조회',
      // DB는 연결됐지만 실제 검색을 실행하지 않은 경우다. 검색 후 0건(no-match)과 구분한다.
      meddra: { outcome: 'no-terms', terms: [], fromCurrentCase },
    };
  }

  const results = await Promise.all(
    terms.map((term) => lookupMeddraItemForChat(term, search, deps.signal)),
  );
  // A minimum-distance tie between distinct codes is shown as candidates and is not
  // sent to the AI expander; there is no single term the model should confirm.
  // Explicit 8-digit codes are validated against the local DB only. Sending an
  // unmatched code to the AI term expander would invent a different concept.
  const unmatched = results.filter(
    (item) =>
      !item.exact &&
      !item.ambiguousCandidates &&
      extractMeddraCodes(item.input).length === 0,
  );
  const aiResolvedByInput = new Map<string, ResolvedMeddraConcept[]>();
  let usedAiInterpretation = false;

  if (unmatched.length > 0 && deps.expandUnmatchedWithAi && !deps.signal?.aborted) {
    try {
      const suggestions = await deps.expandUnmatchedWithAi(
        unmatched.map((item) => ({ input: item.input, candidates: item.candidates })),
        status,
        deps.signal,
      );
      if (suggestions && suggestions.length > 0 && !deps.signal?.aborted) {
        usedAiInterpretation = true;
        const suggestionByKey = new Map(
          suggestions.map((s) => [s.input.trim().toLowerCase(), s] as const),
        );
        await Promise.all(
          unmatched.map(async (item, idx) => {
            const matchedSuggestion =
              suggestionByKey.get(item.input.trim().toLowerCase()) ??
              (suggestions.length === unmatched.length ? suggestions[idx] : undefined);
            if (!matchedSuggestion) return;
            const resolvedConcepts = await Promise.all(
              matchedSuggestion.concepts.map((concept) =>
                resolveExpandedConcept(concept, search, deps.signal),
              ),
            );
            aiResolvedByInput.set(item.input, resolvedConcepts);
          }),
        );
      }
    } catch {
      if (deps.signal?.aborted) {
        return {
          reply: 'MedDRA 조회를 중단했습니다.',
          meta: '로컬 MedDRA 조회',
        };
      }
    }
  }

  const stemFallbackByInput = new Map<string, BilingualMeddraHit[]>();
  for (const item of unmatched) {
    if (deps.signal?.aborted) break;
    const concepts = aiResolvedByInput.get(item.input);
    const hasAiHit = concepts?.some((c) => Boolean(c.exact) || c.candidates.length > 0);
    if (!hasAiHit && item.candidates.length === 0) {
      const stemHits = await findStemMeddraCandidates(item.input, search, deps.signal);
      if (stemHits.length > 0) stemFallbackByInput.set(item.input, stemHits);
    }
  }

  let hasUnmatchedRemaining = false;
  const notFoundHint = '키워드를 줄여 `[참고자료 · 사전 → MedDRA]`에서 검색해 보세요';
  const lines = results.map((item, idx) => {
    if (item.exact) {
      const primary = `${idx + 1}. **${item.input}** → ${formatBilingualMeddraLlt(item.exact)}`;
      return item.candidates.length > 0
        ? `${primary}\n   - 다른 후보: ${formatCandidateList(item.candidates)}`
        : primary;
    }
    const aiConcepts = aiResolvedByInput.get(item.input);
    const stemFallback = stemFallbackByInput.get(item.input) ?? [];
    if (aiConcepts && aiConcepts.length === 1) {
      const only = aiConcepts[0];
      if (only.exact) {
        const primary = `${idx + 1}. **${item.input}** (해석: ${only.label}) → ${formatBilingualMeddraLlt(only.exact)}`;
        return only.candidates.length > 0
          ? `${primary}\n   - 다른 후보: ${formatCandidateList(only.candidates)}`
          : primary;
      }
      if (only.candidates.length > 0) {
        hasUnmatchedRemaining = true;
        return `${idx + 1}. **${item.input}** (해석: ${only.label}) → 유사 후보: ${formatCandidateList(only.candidates)}`;
      }
      if (stemFallback.length > 0) {
        hasUnmatchedRemaining = true;
        return `${idx + 1}. **${item.input}** (해석: ${only.label}) → 유사 후보: ${formatCandidateList(stemFallback)}`;
      }
      hasUnmatchedRemaining = true;
      return `${idx + 1}. **${item.input}** (해석: ${only.label}) → 로컬 DB 일치 항목 없음 (${notFoundHint})`;
    }
    if (aiConcepts && aiConcepts.length > 1) {
      const subLines = aiConcepts.map((c) => {
        if (c.exact) {
          const base = `   - ${c.label} → ${formatBilingualMeddraLlt(c.exact)}`;
          return c.candidates.length > 0 ? `${base} (다른 후보: ${formatCandidateList(c.candidates)})` : base;
        }
        if (c.candidates.length > 0) {
          hasUnmatchedRemaining = true;
          return `   - ${c.label} → 유사 후보: ${formatCandidateList(c.candidates)}`;
        }
        hasUnmatchedRemaining = true;
        return `   - ${c.label} → 로컬 DB 일치 항목 없음`;
      });
      return `${idx + 1}. **${item.input}**\n${subLines.join('\n')}`;
    }
    hasUnmatchedRemaining = true;
    if (item.candidates.length > 0) {
      return `${idx + 1}. **${item.input}** → 유사 후보: ${formatCandidateList(item.candidates)}`;
    }
    if (stemFallback.length > 0) {
      return `${idx + 1}. **${item.input}** → 유사 후보: ${formatCandidateList(stemFallback)}`;
    }
    return `${idx + 1}. **${item.input}** → 로컬 DB 일치 항목 없음 (${notFoundHint})`;
  });

  const scopeNote = fromCurrentCase ? '현재 보고서의 이상반응/진단 항목을 기준으로 조회했어요.\n' : '';
  const englishDbNote =
    hasUnmatchedRemaining && status.koCount > 0 && status.enCount === 0
      ? `참고: 현재 로컬 DB에 한국어 MedDRA만 ${status.koCount.toLocaleString()}건 등록되어 있어 영문 전용 용어가 일치하지 않을 수 있습니다. 영문 \`llt.asc\`를 추가 임포트하면 영문 조회도 바로 일치합니다.\n`
      : '';
  const matchedInputs = new Set<string>();
  for (const item of results) {
    if (item.exact) matchedInputs.add(item.input);
    const concepts = aiResolvedByInput.get(item.input);
    if (concepts?.some((concept) => Boolean(concept.exact))) matchedInputs.add(item.input);
  }
  const items = results.map((item) => ({ input: item.input, matched: matchedInputs.has(item.input) }));
  return {
    reply: [
      `로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)`,
      '',
      ...lines,
      '',
      `${scopeNote}${englishDbNote}위 코드는 앱에 저장된 공식 MedDRA 인덱스에서 직접 조회했으며, 보고서 본문과 표는 수정하지 않았습니다.`,
    ].join('\n'),
    meta: usedAiInterpretation ? '로컬 MedDRA 조회 · AI 용어 해석' : '로컬 MedDRA 조회',
    meddra: {
      outcome: items.some((item) => item.matched) ? 'matched' : 'no-match',
      terms,
      fromCurrentCase,
      items,
    },
  };
}

/**
 * Builds verified local MedDRA lookup context to inject into LLM prompts for analytical
 * MedDRA questions so the model cites local DB codes instead of guessing or searching the web.
 */
export interface MeddraReplyCodeCheck {
  code: string;
  found: boolean;
  term?: string;
}

/**
 * AI 응답에 등장한 모든 8자리 MedDRA 코드(`10xxxxxx`)를 로컬 SQLite에서
 * 사후 검증한다. 모델이 만든 코드를 그대로 신뢰하지 않기 위한 읽기 전용 검사다.
 */
export async function verifyMeddraCodesInReply(
  text: string,
  signal?: AbortSignal,
  deps: { status?: MeddraStatus | null; search?: MeddraSearcher } = {},
): Promise<MeddraReplyCodeCheck[]> {
  const codes = extractMeddraCodes(text);
  if (codes.length === 0 || signal?.aborted) return [];
  const status = deps.status !== undefined
    ? deps.status
    : await getMeddraStatusSafe().catch(() => null);
  if (!status || status.totalCount === 0) return [];
  const search = deps.search ?? searchMeddraSafe;
  const checks = await Promise.all(
    codes.map(async (code) => {
      if (signal?.aborted) return null;
      const hits = await search(code).catch(() => null);
      const hit = (hits ?? []).find((row) => row.code === code);
      return hit ? { code, found: true, term: hit.term } : { code, found: false };
    }),
  );
  return checks.filter((check): check is MeddraReplyCodeCheck => check !== null);
}

/** 확인되지 않은 코드가 있을 때만 짧은 검증 안내를 반환한다. */
export function formatMeddraVerificationNote(checks: MeddraReplyCodeCheck[]): string {
  const invalid = checks.filter((check) => !check.found);
  if (invalid.length === 0) return '';
  return `MedDRA 코드 확인: 로컬 DB에서 확인되지 않은 코드 ${invalid.length}건 — ${invalid
    .map((check) => check.code)
    .join(', ')}. 코드를 다시 확인하세요.`;
}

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

  const collectRecentCodes = (): string[] => {
    if (!deps.recentMessages?.length) return [];
    const recentCodes: string[] = [];
    const seenCodes = new Set<string>();
    for (let i = deps.recentMessages.length - 1; i >= 0; i -= 1) {
      for (const code of extractMeddraCodes(deps.recentMessages[i].text)) {
        if (!seenCodes.has(code)) {
          seenCodes.add(code);
          recentCodes.push(code);
        }
      }
      if (recentCodes.length >= 6) break;
    }
    return recentCodes;
  };

  const collectRecentLookupTerms = (): string[] => {
    if (!deps.recentMessages?.length) return [];
    const found: string[] = [];
    const seenTerms = new Set<string>();
    for (let i = deps.recentMessages.length - 1; i >= 0; i -= 1) {
      const msg = deps.recentMessages[i];
      for (const term of msg.meddraLookup?.terms ?? []) {
        const clean = term.trim();
        if (clean && !seenTerms.has(clean)) {
          seenTerms.add(clean);
          found.push(clean);
        }
      }
      if (found.length >= 4) break;
    }
    return found;
  };

  const isSimilarityFollowUp = /(?:비슷|유사|추천|대체|대신|어울리|다른\s*(?:거|것|표현|용어|코드|후보)|없어|없나|있을까)/i.test(text);
  const explicitCodes = extractMeddraCodes(text);
  const extracted = extractMeddraLookupTerms(text, curCase);
  const filteredExtractedTerms = isSimilarityFollowUp
    ? []
    : extracted.terms.filter((term) => !/(?:비슷한|유사한|없어|추천|다른\s*거)/.test(term));
  let queryTerms: string[] = [];
  if (explicitCodes.length > 0) {
    queryTerms = [...explicitCodes];
    if (!extracted.fromCurrentCase) {
      for (const term of filteredExtractedTerms) {
        if (!queryTerms.some((code) => term.includes(code))) {
          queryTerms.push(term);
        }
      }
    }
  } else if (!extracted.fromCurrentCase && filteredExtractedTerms.length > 0) {
    queryTerms = filteredExtractedTerms;
  } else if (deps.recentMessages?.length) {
    const recentCodes = collectRecentCodes();
    const recentTerms = recentCodes.length === 0 ? collectRecentLookupTerms() : [];
    queryTerms = recentCodes.length > 0 ? recentCodes : (recentTerms.length > 0 ? recentTerms : filteredExtractedTerms);
  } else {
    queryTerms = filteredExtractedTerms;
  }
  queryTerms = queryTerms.slice(0, 10);

  if (queryTerms.length === 0) {
    return `[로컬 MedDRA DB 연결됨] 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 등록되어 있습니다. 조회 결과가 없는 8자리 숫자를 임의로 만들지 마세요.`;
  }

  let items = await Promise.all(
    queryTerms.map((term) => lookupMeddraItemForChat(term, search, signal)),
  );
  if (
    explicitCodes.length === 0 &&
    deps.recentMessages?.length &&
    items.every((item) => !item.exact && item.candidates.length === 0)
  ) {
    const recentCodes = collectRecentCodes();
    if (recentCodes.length > 0) {
      items = await Promise.all(
        recentCodes.map((code) => lookupMeddraItemForChat(code, search, signal)),
      );
    } else {
      const recentTerms = collectRecentLookupTerms();
      const targetTerms = recentTerms.length > 0 ? recentTerms : queryTerms;
      const stemAugmented = await Promise.all(
        targetTerms.map(async (term) => {
          const direct = await lookupMeddraItemForChat(term, search, signal);
          if (direct.exact || direct.candidates.length > 0) return direct;
          const stemCandidates = await findStemMeddraCandidates(term, search, signal);
          return { ...direct, candidates: stemCandidates };
        }),
      );
      items = stemAugmented;
    }
  }
  const recentUnmatchedTerms = collectRecentLookupTerms();
  const hasRecentNoMatch = Boolean(
    deps.recentMessages?.some((msg) => msg.meddraLookup?.outcome === 'no-match'),
  );
  const hasAnyExact = !hasRecentNoMatch && items.some((item) => Boolean(item.exact));
  const lines = items.map((item) => {
    if (item.exact) {
      const altNote =
        item.candidates.length > 0
          ? ` | 다른 후보: ${item.candidates.map((c) => formatBilingualMeddraLltWithPt(c)).join(' · ')}`
          : '';
      return `- ${item.input}: ${formatBilingualMeddraLltWithPt(item.exact)}${altNote}`;
    }
    if (item.candidates.length > 0) {
      return `- ${item.input} (유사 후보): ${item.candidates
        .map((c) => formatBilingualMeddraLltWithPt(c))
        .join(' · ')}`;
    }
    return `- ${item.input}: 로컬 DB 일치 항목 없음`;
  });

  return [
    `[로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)]`,
    ...(hasRecentNoMatch && recentUnmatchedTerms.length > 0
      ? [`- 직전 미일치 검색어: ${recentUnmatchedTerms.join(', ')} (아래는 연관 어근으로 찾은 유사 후보)`]
      : []),
    ...lines,
    '답변 시 공식 LLT 코드는 반드시 `한글 (코드번호) | 영문` 형식으로 표기하고, 다른 후보도 함께 안내하세요.',
    ...(!hasAnyExact
      ? ['직전 조회에서 정확히 일치하는 MedDRA 용어가 없었습니다. 위 유사 후보와 대화 맥락을 바탕으로 왜 일치 항목이 없었는지(예: 예방·보호 목적 표현 vs 이상반응/질환명) 자연스럽게 설명하고, 목적에 가장 가까운 검증된 후보 코드를 추천하세요.']
      : []),
    '위 결과에 [상위 PT: ...]가 표시된 코드는 해당 PT 아래의 LLT이므로 별도의 PT로 혼동하지 마세요.',
    '위 로컬 MedDRA DB 결과에 없는 8자리 숫자 코드를 임의로 생성하거나 웹 검색을 호출하지 마세요.',
  ].join('\n');
}
