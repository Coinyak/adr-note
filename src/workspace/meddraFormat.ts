import type { BilingualMeddraHit } from './meddraTypes';

export function stripExplicitCodeFromTerm(rawTerm: string): string {
  return rawTerm
    .replace(/(?:[(（]\s*)?(?<![\d-])10\d{6}(?![\d-])(?:\s*[)）])?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

export function formatBilingualMeddraLltWithPt(hit: BilingualMeddraHit): string {
  const base = formatBilingualMeddraLlt(hit);
  return hit.ptCode && hit.ptCode !== hit.code ? `${base} [상위 PT: ${hit.ptCode}]` : base;
}

export function formatCandidateList(candidates: readonly BilingualMeddraHit[]): string {
  return candidates.map((candidate) => formatBilingualMeddraLlt(candidate)).join(' · ');
}

export function hasHangul(value: string): boolean {
  return /[가-힣]/.test(value);
}
