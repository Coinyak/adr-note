import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { BilingualMeddraHit } from './meddraTypes';
import { hasHangul } from './meddraFormat';

type MeddraSearcher = (query: string) => Promise<MeddraSearchHit[] | null>;

export async function pairBilingualMeddraHit(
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

const STEM_GENERIC_STOPWORDS = new Set([
  '보호', '예방', '목적', '치료', '관리', '관련', '유발', '증상', '질환', '장애', '약물', '투여', '복용', '없음', '있음', '확인', '이상', '반응',
  'syndrome', 'disease', 'disorder', 'unknown', 'rare', 'protection',
]);

export async function findStemMeddraCandidates(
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
