import type { AdrCase } from '../types/adr';
import { caseSearchHaystack, filterCasesBySearch } from './caseSearch';

const CHOSEONG = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

/** Converts Hangul syllables to their initial consonants and lowercases the rest. */
export function extractChoseong(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code >= 0xac00 && code <= 0xd7a3) {
        return CHOSEONG[Math.floor((code - 0xac00) / 588)] ?? ch;
      }
      return ch.toLowerCase();
    })
    .join('');
}

export interface CaseSearchExperimentResult {
  baseline: AdrCase[];
  experimental: AdrCase[];
  added: AdrCase[];
}

/**
 * Experiment only: keep every existing substring result and add documents whose
 * initial-consonant form contains a Hangul query's initial-consonant form.
 * This is not wired into HomeLibrary.
 */
export function compareCaseSearch(cases: readonly AdrCase[], query: string): CaseSearchExperimentResult {
  const baseline = filterCasesBySearch(cases, query);
  const needle = query.trim().toLowerCase();
  if (!needle || !/[가-힣ㄱ-ㅎ]/.test(needle)) {
    return { baseline, experimental: baseline, added: [] };
  }
  const choseongNeedle = extractChoseong(needle).replace(/\s+/g, '');
  if (choseongNeedle.length < 2) {
    return { baseline, experimental: baseline, added: [] };
  }
  const baselineIds = new Set(baseline.map((item) => item.id));
  const added = cases.filter((item) => (
    !baselineIds.has(item.id)
    && extractChoseong(caseSearchHaystack(item)).replace(/\s+/g, '').includes(choseongNeedle)
  ));
  const addedIds = new Set(added.map((item) => item.id));
  const experimental = cases.filter((item) => baselineIds.has(item.id) || addedIds.has(item.id));
  return { baseline, experimental, added };
}
