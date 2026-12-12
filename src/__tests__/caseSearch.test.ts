import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { caseSearchHaystack, filterCasesBySearch } from '../utils/caseSearch';

function adrRow(term: string): AdrCase['adrRows'][number] {
  return {
    term,
    meddra: '',
    startDate: '',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
  };
}

function caseWith(over: Partial<AdrCase>): AdrCase {
  return { ...createBlankCase(), isBlank: false, ...over };
}

const alpha = caseWith({
  id: 'synthetic-alpha',
  title: '알파 보고서',
  shortLabel: '알파',
  patientName: '합성환자A',
  suspectedDrug: '아스피린',
  adrRows: [adrRow('두드러기')],
  dept: '내과',
  detail: '상세 ALPHA',
});
const beta = caseWith({
  id: 'synthetic-beta',
  title: '베타 보고서',
  shortLabel: '베타',
  patientName: '합성환자B',
  suspectedDrug: '와파린',
  adrRows: [adrRow('출혈')],
  dept: '순환기',
  detail: '상세 BETA',
});

describe('caseSearch', () => {
  test('returns every case in input order for an empty or whitespace query', () => {
    expect(filterCasesBySearch([alpha, beta], '').map((item) => item.id)).toEqual([
      'synthetic-alpha',
      'synthetic-beta',
    ]);
    expect(filterCasesBySearch([alpha, beta], '   ').map((item) => item.id)).toEqual([
      'synthetic-alpha',
      'synthetic-beta',
    ]);
  });

  test('matches the existing visible fields case-insensitively', () => {
    expect(filterCasesBySearch([alpha, beta], '알파').map((item) => item.id)).toEqual(['synthetic-alpha']);
    expect(filterCasesBySearch([alpha, beta], '합성환자B').map((item) => item.id)).toEqual(['synthetic-beta']);
    expect(filterCasesBySearch([alpha, beta], '아스피린').map((item) => item.id)).toEqual(['synthetic-alpha']);
    expect(filterCasesBySearch([alpha, beta], '출혈').map((item) => item.id)).toEqual(['synthetic-beta']);
    expect(filterCasesBySearch([alpha, beta], '순환기').map((item) => item.id)).toEqual(['synthetic-beta']);
    expect(filterCasesBySearch([alpha, beta], 'beta').map((item) => item.id)).toEqual(['synthetic-beta']);
    expect(filterCasesBySearch([alpha, beta], '없는검색어')).toEqual([]);
  });

  test('keeps the current haystack fields and does not mutate the input', () => {
    const haystack = caseSearchHaystack(alpha);
    for (const field of ['알파 보고서', '알파', '합성환자A', '아스피린', '두드러기', '내과', '상세 ALPHA']) {
      expect(haystack).toContain(field);
    }
    const source = [alpha, beta];
    const filtered = filterCasesBySearch(source, '알파');
    expect(source).toEqual([alpha, beta]);
    expect(filtered).not.toBe(source);
  });
});
