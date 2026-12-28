import { describe, expect, it } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const errorsOf = (result: ReturnType<typeof verifyNumericFormulationGuard>) =>
  result.violations.filter((v) => v.severity === 'error');

describe('verifyNumericFormulationGuard own-row evidence', () => {
  it('warns instead of erroring for own confirmed range and unparsed marker values', () => {
    const feverRow = { term: '발열', timeNote: 'BT 36.7~37.2℃' };
    const rangeRes = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃',
      confirmed: { adrRows: [feverRow] },
      adrRows: [feverRow],
    });
    expect(rangeRes.ok).toBe(true);
    expect(rangeRes.violations.some((v) => v.severity === 'error')).toBe(false);
    expect(rangeRes.tamperedTokens).toEqual([]);
    expect(rangeRes.violations.map((v) => v.severity)).toEqual(['warning']);
    expect(rangeRes.violations[0].message).toContain('평가자가 적은 BT 범위(36.7~37.2°c)');

    const markerRes = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3' }],
    });
    expect(markerRes.ok).toBe(true);
    expect(markerRes.violations.some((v) => v.severity === 'error')).toBe(false);
    expect(markerRes.violations.map((v) => v.severity)).toEqual(['warning']);
    expect(markerRes.violations[0].message).toContain('평가자가 적은 Hb 수치(8.3)');
  });

  it('passes silently when raw lacks the analyte and preserves cross-span range grounding', () => {
    const noRawRange = verifyNumericFormulationGuard({
      rawText: '발열 호소',
      confirmed: { adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃' }] },
      adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃' }],
    });
    const noRawMarker = verifyNumericFormulationGuard({
      rawText: '어지러움 호소',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3' }],
    });
    const crossSpan = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃\nBT 37.2℃',
      spans: [
        { spanId: 'S1', rawExcerpt: 'BT 36.7℃' },
        { spanId: 'S2', rawExcerpt: 'BT 37.2℃' },
      ],
      adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃', evidenceSpans: [{ spanId: 'S1', quote: 'BT 36.7℃' }] }],
    });

    expect(noRawRange.violations).toEqual([]);
    expect(noRawMarker.violations).toEqual([]);
    expect(errorsOf(crossSpan)).toEqual([]);
  });

  it('excludes values from other confirmed rows and sibling rows', () => {
    const otherRange = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃',
      confirmed: { adrRows: [{ term: '두통', timeNote: 'BT 36.7~37.2℃' }] },
      adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃' }],
    });
    const otherMarker = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: '두통', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3' }],
    });
    const sibling = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃',
      confirmed: {
        adrRows: [
          { term: '발열', startDate: '2026-01-01', timeNote: 'BT 36.7℃' },
          { term: '발열', startDate: '2026-01-05', timeNote: 'BT 36.7~37.2℃' },
        ],
      },
      adrRows: [
        { term: '발열', startDate: '2026-01-01', timeNote: 'BT 36.7~37.2℃' },
        { term: '발열', startDate: '2026-01-05', timeNote: 'BT 36.7~37.2℃' },
      ],
    });

    expect(errorsOf(otherRange)).toHaveLength(1);
    expect(errorsOf(otherMarker)).toHaveLength(1);
    expect(errorsOf(sibling).map((v) => v.details?.rowIndex)).toEqual([0]);
  });

  it('blocks altered values, unit mismatches, added comparators, and uncited scalar spans', () => {
    const alteredRange = verifyNumericFormulationGuard({
      rawText: 'BT 36.7℃',
      confirmed: { adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃' }] },
      adrRows: [{ term: '발열', timeNote: 'BT 36.7~38.0℃' }],
    });
    const alteredScalar = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 7.1' }],
    });
    const unitMismatch = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1 g/dL',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb ▶ 8.3 mg/dL' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3 g/dL' }],
    });
    const addedCmp = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: '빈혈', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb <8.3' }],
    });
    const wrongSpanScalar = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1\nHb 8.3',
      spans: [
        { spanId: 'S1', rawExcerpt: 'Hb 12.1' },
        { spanId: 'S2', rawExcerpt: 'Hb 8.3' },
      ],
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3', evidenceSpans: [{ spanId: 'S1' }] }],
    });
    const confirmedSpanId = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      spans: [{ spanId: 'S1', rawExcerpt: 'Hb 12.1' }],
      confirmed: { adrRows: [{ term: '두통', timeNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3', evidenceSpans: [{ spanId: 'confirmed' }] }],
    });

    expect(errorsOf(alteredRange)).toHaveLength(1);
    expect(errorsOf(alteredScalar)).toHaveLength(1);
    expect(errorsOf(unitMismatch)).toHaveLength(1);
    expect(errorsOf(addedCmp)).toHaveLength(1);
    expect(errorsOf(wrongSpanScalar)).toHaveLength(1);
    expect(errorsOf(confirmedSpanId)).toHaveLength(1);
  });

  it('isolates separate fields while preserving multi-line evidence inside a single field', () => {
    const crossFieldLeak = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: 'Hb 감소', grade: '3' }] },
      adrRows: [{ term: 'Hb 감소', timeNote: 'Hb 3 g/dL' }],
    });
    expect(crossFieldLeak.ok).toBe(false);
    expect(errorsOf(crossFieldLeak)).toHaveLength(1);

    const sameFieldMultiline = verifyNumericFormulationGuard({
      rawText: 'Hb 12.1',
      confirmed: { adrRows: [{ term: 'Hb 감소', timeNote: 'Hb\n8.3' }] },
      adrRows: [{ term: 'Hb 감소', timeNote: 'Hb 8.3' }],
    });
    expect(sameFieldMultiline.ok).toBe(true);
    expect(sameFieldMultiline.violations.map((v) => v.severity)).toEqual(['warning']);
  });
});
