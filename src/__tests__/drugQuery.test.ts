import { describe, expect, test } from 'vitest';
import {
  collectCitationExpectedTerms,
  extractEnglishGeneric,
  hasCitationIdentifier,
  resolveLiteratureTarget,
} from '../utils/drugQuery';

describe('drugQuery', () => {
  test('extracts English generic inside parentheses and preserves kpicQuery and displayDrug', () => {
    const resolved = resolveLiteratureTarget({
      drug: '다잘렉스주 100mg/5mL (Daratumumab · IV)',
      kpicQuery: '다잘렉스주',
    });
    expect(resolved).toEqual({
      displayDrug: '다잘렉스주 100mg/5mL',
      drugQuery: '다잘렉스주',
      genericEn: 'daratumumab',
    });
  });

  test('extracts standalone English drug names and strips doses, routes, and salts', () => {
    expect(extractEnglishGeneric('Acetaminophen 650mg PO')).toBe('acetaminophen');
    expect(extractEnglishGeneric('Ceftriaxone sodium 2g IV')).toBe('ceftriaxone');
    expect(extractEnglishGeneric('Amphotericin B 50mg IV')).toBe('amphotericin b');
  });

  test('falls back to built-in Korean generic mapping when only Korean name is present', () => {
    expect(extractEnglishGeneric('벨케이드주')).toBe('bortezomib');
    expect(extractEnglishGeneric('이소니아지드정 300mg')).toBe('isoniazid');
  });

  test('returns undefined when no English generic or mapping exists', () => {
    expect(extractEnglishGeneric('미지의신약정 10mg')).toBeUndefined();
    expect(extractEnglishGeneric('미지의신약정 10 mg')).toBeUndefined();
  });

  test('detects PMID and DOI identifiers without matching dates or registration numbers', () => {
    expect(hasCitationIdentifier('PMID: 12345678 참고')).toBe(true);
    expect(hasCitationIdentifier('https://pubmed.ncbi.nlm.nih.gov/87654321/')).toBe(true);
    expect(hasCitationIdentifier('10.1056/NEJMoa2024001')).toBe(true);
    expect(hasCitationIdentifier('등록번호 2405-8831, 2026-05-21, 10.5mg 투여')).toBe(false);
  });

  test('collects unique drug and reaction terms for citation audit context', () => {
    const terms = collectCitationExpectedTerms({
      suspectedDrug: 'Daratumumab',
      suspectRows: [{
        drug: '다잘렉스주 100mg/5mL (Daratumumab · IV)',
        kpicQuery: '다잘렉스주',
        dose: '1',
        doseNote: '',
        freq: '1',
        interval: '1',
        startDate: '',
        endDate: '',
        indication: '',
        meddraCode: '',
        action: '',
        rechallenge: '',
        lot: '',
      }],
      adrRows: [{
        term: '주입관련반응',
        meddra: '',
        startDate: '',
        endDate: '',
        timeNote: '',
        outcome: '',
        sae: '',
        action: '',
      }],
    });
    expect(terms).toContain('daratumumab');
    expect(terms).toContain('주입관련반응');
  });
});
