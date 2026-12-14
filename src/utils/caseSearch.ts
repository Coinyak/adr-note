import type { AdrCase } from '../types/adr';
import { getDerivedDrug } from '../domain/adrUpdate';

/** The visible document fields searched by the home library. */
export function caseSearchHaystack(item: AdrCase): string {
  return [
    item.title,
    item.shortLabel,
    item.patientName,
    getDerivedDrug(item),
    item.adrRows.map((row) => row.term).join(' '),
    item.dept,
    item.detail,
  ].join(' ');
}

/**
 * Preserves the existing home-library behavior: empty search returns every
 * document in input order, and a non-empty search is a case-insensitive
 * substring match across the visible fields.
 */
export function filterCasesBySearch(cases: readonly AdrCase[], query: string): AdrCase[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...cases];
  return cases.filter((item) => caseSearchHaystack(item).toLowerCase().includes(needle));
}
