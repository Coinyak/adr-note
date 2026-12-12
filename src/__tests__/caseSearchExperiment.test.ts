import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { compareCaseSearch, extractChoseong } from '../utils/caseSearchExperiment';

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

const urticaria = caseWith({ id: 'urticaria', title: '두드러기 보고서', adrRows: [adrRow('두드러기')] });
const recurrence = caseWith({ id: 'recurrence', title: '두드러기 재발', adrRows: [adrRow('두드러기')] });
const rash = caseWith({ id: 'rash', title: '발진 보고서', adrRows: [adrRow('발진')] });
const headache = caseWith({ id: 'headache', title: '두통 보고서', adrRows: [adrRow('두통')] });
const english = caseWith({ id: 'english', title: 'Rash case', adrRows: [adrRow('Rash')] });

const all = [headache, urticaria, rash, recurrence, english];

describe('case search initial-consonant experiment', () => {
  test('converts Hangul syllables to initial consonants and keeps other text', () => {
    expect(extractChoseong('두드러기')).toBe('ㄷㄷㄹㄱ');
    expect(extractChoseong('발진')).toBe('ㅂㅈ');
    expect(extractChoseong('Rash 발진')).toBe('rash ㅂㅈ');
  });

  test('adds initial-consonant matches without dropping baseline substring matches', () => {
    const byInitial = compareCaseSearch(all, 'ㄷㄷㄹㄱ');
    expect(byInitial.baseline).toEqual([]);
    expect(byInitial.experimental.map((item) => item.id)).toEqual(['urticaria', 'recurrence']);
    expect(byInitial.added.map((item) => item.id)).toEqual(['urticaria', 'recurrence']);

    const bySubstring = compareCaseSearch(all, '발진');
    expect(bySubstring.baseline.map((item) => item.id)).toEqual(['rash']);
    expect(bySubstring.experimental.map((item) => item.id)).toEqual(['rash']);
    expect(bySubstring.added).toEqual([]);

    const hangul = compareCaseSearch(all, '두드러기');
    expect(hangul.baseline.map((item) => item.id)).toEqual(['urticaria', 'recurrence']);
    expect(hangul.experimental.map((item) => item.id)).toEqual(['urticaria', 'recurrence']);
  });

  test('documents the field-boundary false positive for a normal Hangul query', () => {
    const boundary = caseWith({ id: 'boundary', title: '비', shortLabel: '지' });
    const result = compareCaseSearch([boundary], '발진');
    expect(result.baseline).toEqual([]);
    expect(result.added.map((item) => item.id)).toEqual(['boundary']);
  });

  test('keeps input order and ignores one-consonant or non-Hangul queries', () => {
    expect(compareCaseSearch(all, 'ㄷ').added).toEqual([]);
    expect(compareCaseSearch(all, 'rash').experimental.map((item) => item.id)).toEqual(['english']);
    expect(compareCaseSearch(all, 'ㅂㅈ').experimental.map((item) => item.id)).toEqual(['rash']);
  });
});
