import { describe, expect, it } from 'vitest';
import { extractAnalyteEntries } from '../domain/verification/numericAnalytes';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { createOwnRowEvidence } from '../domain/verification/numericOwnRow';
import { buildUnreadNumericIndex } from '../domain/verification/numericUnread';

const checkOpinion = (sourceText: string, opinion: string) =>
  verifyNumericFormulationGuard({ sourceText, opinion });

describe('numeric range unit preservation and matching', () => {
  it('preserves normalized units on output range entries without altering scalar format', () => {
    const entries = extractAnalyteEntries('Hb 8~10 mg/dL').get('Hb') ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0].rangeBounds).toEqual(['8', '10']);
    expect(entries[0].rangeUnit).toBe('mg/dl');
    expect(entries[0].unit).toBe('');
  });

  it('blocks direct and combined lab ranges whose unit contradicts source', () => {
    const cases: Array<[string, string]> = [
      ['Hb 8~10 g / dL', 'Hb 8~10 mg/dL'],
      ['Hb 8~10 g/dL', 'Hb 8~10 mg/dL'],
      ['Hb 8 g/dL, Hb 10 g/dL', 'Hb 8~10 mg/dL'],
      ['Hb 8 g/dL, Hb 10 mg/dL', 'Hb 8~10 g/dL'],
      ['Hb 8 g/dL, Hb 10 mg/dL', 'Hb 8~10 mg/dL'],
      ['Hb 12.1, 8~10 g/dL', 'Hb 8~10 mg/dL'],
      ['Hb 8 g/dL, 10 mg/dL', 'Hb 8~10 g/dL'],
      ['Hb 8 g/dL, 10 mg/dL', 'Hb 8~10 mg/dL'],
    ];

    for (const [source, opinion] of cases) {
      const result = checkOpinion(source, opinion);
      expect(result.ok, `${source} -> ${opinion}`).toBe(false);
      expect(result.violations.some((v) => v.code === 'V3' && v.severity === 'error'), `${source} -> ${opinion}`).toBe(true);
    }
  });

  it('keeps matching units and existing one-sided unitless tolerance', () => {
    const validCases: Array<[string, string]> = [
      ['Hb 8~10 g/dL', 'Hb 8~10 g/dL'],
      ['Hb 8 g/dL, Hb 10 g/dL', 'Hb 8~10 g/dL'],
      ['Hb 8 g/dL, Hb 10 g/dL', 'Hb 8~10'],
      ['Hb 8~10', 'Hb 8~10 g/dL'],
      ['Hb 8, Hb 10 g/dL', 'Hb 8~10 g/dL'],
      ['Hb 12.1, 8~10 g/dL', 'Hb 8~10 g/dL'],
      ['Hb 8 g/dL, 10 g/dL', 'Hb 8~10 g/dL'],
    ];

    for (const [source, opinion] of validCases) {
      const result = checkOpinion(source, opinion);
      expect(result.ok, `${source} -> ${opinion}`).toBe(true);
      expect(result.violations, `${source} -> ${opinion}`).toHaveLength(0);
    }
  });

  it('checks range units across multiple spans', () => {
    const spans = [
      { spanId: 'S1', rawExcerpt: 'Hb 8 g/dL' },
      { spanId: 'S2', rawExcerpt: 'Hb 10 g/dL' },
    ];
    const rawText = 'Hb 8 g/dL\nHb 10 g/dL';
    expect(verifyNumericFormulationGuard({ rawText, spans, opinion: 'Hb 8~10 g/dL' }).ok).toBe(true);
    expect(verifyNumericFormulationGuard({ rawText, spans, opinion: 'Hb 8~10 mg/dL' }).ok).toBe(false);

    const mixedSpans = [
      { spanId: 'S1', rawExcerpt: 'Hb 8 g/dL' },
      { spanId: 'S2', rawExcerpt: 'Hb 10 mg/dL' },
    ];
    expect(verifyNumericFormulationGuard({ rawText: 'Hb 8 g/dL\nHb 10 mg/dL', spans: mixedSpans, opinion: 'Hb 8~10 g/dL' }).ok).toBe(false);
  });

  it('preserves units in unread numeric index and own-row confirmed candidates', () => {
    const index = buildUnreadNumericIndex('Hb 8 g/dL, 10~12 g/dL');
    expect(index.hasAnalyteRangeBound('Hb', '8', 'g/dl')).toBe(true);
    expect(index.hasAnalyteRangeBound('Hb', '8', 'mg/dl')).toBe(false);
    expect(index.hasAnalyteRangeBound('Hb', '10', 'g/dl')).toBe(true);
    expect(index.hasAnalyteRangeBound('Hb', '10', 'mg/dl')).toBe(false);
    expect(index.hasAnalyteRangeBound('Hb', '12', 'g/dl')).toBe(true);
    expect(index.hasAnalyteRangeBound('Hb', '12', 'mg/dl')).toBe(false);
    expect(index.hasAnalyteRangeBound('Hb', '10')).toBe(true);

    const own = createOwnRowEvidence([{ note: 'Hb 8~10 g/dL' }], []);
    expect(own.hasRange('Hb', ['8', '10'], 'g/dl')).toBe(true);
    expect(own.hasRange('Hb', ['8', '10'], 'mg/dl')).toBe(false);
    expect(own.hasRange('Hb', ['8', '10'])).toBe(true);

    const warned = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1 g/dL',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb 8~10 g/dL' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8~10 g/dL' }],
    });
    expect(warned.ok).toBe(true);
    expect(warned.violations.some((v) => v.severity === 'warning')).toBe(true);

    const blocked = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1 g/dL',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb 8~10 g/dL' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8~10 mg/dL' }],
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.violations.some((v) => v.severity === 'error')).toBe(true);
  });
});
