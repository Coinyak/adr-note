import { describe, expect, it } from 'vitest';
import {
  ALL_UNIT_TAIL_RE,
  analyteAcceptsUnit,
  analyteEntriesMatch,
  extractAnalyteEntries,
  pairedAnalyteRangesIn,
} from '../domain/verification/numericAnalytes';
import { normalizeAnalyteUnit } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const firstEntry = (text: string, analyte: string, isSource = false) =>
  extractAnalyteEntries(text, isSource).get(analyte)?.[0];

describe('numeric compound lab units', () => {
  it.each([
    ['mg/L', 'mg/l'],
    ['g/L', 'g/l'],
    ['pg/mL', 'pg/ml'],
    ['ng/dL', 'ng/dl'],
    ['nmol/L', 'nmol/l'],
    ['pmol/L', 'pmol/l'],
    ['fmol/L', 'fmol/l'],
    ['fg/mL', 'fg/ml'],
    ['mcg/dL', 'mcg/dl'],
    ['µg/dL', 'ug/dl'],
    ['ug/L', 'mcg/l'],
    ['µg/L', 'mcg/l'],
    ['mcg/L', 'mcg/l'],
    ['mEq/L', 'meq/l'],
    ['mEq/dL', 'meq/dl'],
    ['mmol/L', 'mmol/l'],
    ['µmol/L', 'umol/l'],
    ['μmol/L', 'umol/l'],
    ['umol/L', 'umol/l'],
    ['U/L', 'u/l'],
    ['IU/L', 'u/l'],
    ['U/mL', 'u/ml'],
    ['IU/mL', 'iu/ml'],
    ['mIU/L', 'miu/l'],
    ['mIU/mL', 'miu/ml'],
    ['µIU/mL', 'uiu/ml'],
    ['kU/L', 'ku/l'],
    ['mOsm/L', 'mosm/l'],
    ['nkat/L', 'nkat/l'],
    ['µkat/L', 'ukat/l'],
    ['/µL', '/ul'],
    ['/uL', '/ul'],
    ['/μL', '/ul'],
    ['/mm3', '/ul'],
    ['/mm³', '/ul'],
  ])('accepts and preserves comparison key for %s -> %s', (rawUnit, expectedKey) => {
    expect(analyteAcceptsUnit('CRP', rawUnit)).toBe(true);
    expect(ALL_UNIT_TAIL_RE.exec(` ${rawUnit}`)?.[1]).toBe(rawUnit);
    const entry = firstEntry(`CRP 12.5 ${rawUnit}로 확인`, 'CRP');
    expect(entry?.value).toBe('12.5');
    expect(entry?.unit).toBe(expectedKey);
    expect(normalizeAnalyteUnit(rawUnit)).toBe(expectedKey);
  });

  it('normalizes horizontal whitespace around slash and rejects tabs or newlines', () => {
    for (const spaced of ['mg / L', 'mg/ L', 'mg /L', 'mg\u00A0/\u00A0L']) {
      expect(analyteAcceptsUnit('CRP', spaced)).toBe(true);
      const entry = firstEntry(`CRP 12.5 ${spaced}`, 'CRP');
      expect(entry?.unit).toBe('mg/l');
      expect(analyteEntriesMatch(entry!, firstEntry('CRP 12.5 mg/L', 'CRP', true)!)).toBe(true);
    }
    const spacedCount = firstEntry('WBC 4500 / mm³', 'WBC');
    expect(spacedCount?.unit).toBe('/ul');
    expect(analyteEntriesMatch(spacedCount!, firstEntry('WBC 4500/µL', 'WBC', true)!)).toBe(true);

    expect(firstEntry('CRP 12.5 mg\t/\tL', 'CRP')?.unit).toBe('');
    expect(firstEntry('CRP 12.5 mg\n/\nL', 'CRP')?.unit).toBe('');
    expect(analyteAcceptsUnit('CRP', 'mg\t/\tL')).toBe(false);
    expect(analyteAcceptsUnit('CRP', 'mg\n/\nL')).toBe(false);
  });

  it('blocks same-value different-unit contradictions without guessing unit conversions', () => {
    const pairs: Array<[string, string]> = [
      ['CRP 12 mg/L', 'CRP 12 mg/dL'],
      ['CRP 5 g/L', 'CRP 5000 mg/L'],
      ['CRP 5 g/L', 'CRP 5 mg/L'],
      ['CRP 120 pg/mL', 'CRP 120 ng/L'],
      ['CRP 120 pg/mL', 'CRP 0.12 ng/mL'],
      ['CRP 12 nmol/L', 'CRP 12 pmol/L'],
      ['CRP 10 mIU/L', 'CRP 10 mIU/mL'],
      ['CRP 4 mEq/L', 'CRP 4 mEq/dL'],
      ['Cr 1.2 mg/dL', 'Cr 1.2 µmol/L'],
    ];
    for (const [outText, srcText] of pairs) {
      const analyte = outText.startsWith('Cr ') ? 'Cr' : 'CRP';
      const out = firstEntry(outText, analyte)!;
      const src = firstEntry(srcText, analyte, true)!;
      expect(out.unit).toBeTruthy();
      expect(src.unit).toBeTruthy();
      expect(analyteEntriesMatch(out, src)).toBe(false);
    }
  });

  it('treats missing unit on one side as non-contradictory and keeps /ul thousand-fold rule', () => {
    expect(analyteEntriesMatch(
      firstEntry('CRP 12 mg/L', 'CRP')!,
      firstEntry('CRP 12', 'CRP', true)!,
    )).toBe(true);
    expect(analyteEntriesMatch(
      firstEntry('CRP 12', 'CRP')!,
      firstEntry('CRP 12 mg/L', 'CRP', true)!,
    )).toBe(true);
    expect(analyteEntriesMatch(
      firstEntry('WBC 5000 /µL', 'WBC')!,
      firstEntry('WBC 5', 'WBC', true)!,
    )).toBe(true);
    expect(analyteEntriesMatch(
      firstEntry('CRP 5 g/L', 'CRP')!,
      firstEntry('CRP 5000', 'CRP', true)!,
    )).toBe(false);
  });

  it.each([
    'and/or',
    'in/out',
    'w/o',
    'yes/no',
    'foo/bar',
    'per/L',
    'day/L',
    'mg/liter',
    'mol/liter',
    'mg/Lab',
    'mg/L2',
    '05/12',
    '12/21',
    '2026/05',
    'mL/min',
    'mL/h',
    'mg/h',
    'mg/hr',
    'mcg/min',
    'g/h',
    'U/h',
    'IU/h',
    'mg/kg',
    'mcg/kg',
    'g/kg',
    'U/kg',
    'IU/kg',
    'mL/kg',
    'mg/day',
    '회/분',
    'times/day',
    '3/day',
  ])('rejects non-lab fraction token %s as a general unit', (token) => {
    expect(analyteAcceptsUnit('Cr', token)).toBe(false);
    expect(analyteAcceptsUnit('CRP', token)).toBe(false);
    expect(firstEntry(`CRP 12.5 ${token}`, 'CRP')?.unit).toBe('');
  });

  it('preserves eGFR-only units and rejects them on other analytes', () => {
    for (const unit of ['mL/min/1.73m2', 'mL/min/1.73㎡', 'mL/min', 'mL/분']) {
      expect(analyteAcceptsUnit('eGFR', unit)).toBe(true);
      expect(analyteAcceptsUnit('Cr', unit)).toBe(false);
      expect(analyteAcceptsUnit('CRP', unit)).toBe(false);
    }
    const egfrPlain = firstEntry('eGFR 60 mL/min', 'eGFR', true)!;
    const egfrBsa = firstEntry('eGFR 60 mL/min/1.73m2', 'eGFR')!;
    const egfrBsaSym = firstEntry('eGFR 60 mL/min/1.73㎡', 'eGFR', true)!;
    expect(egfrPlain.unit).toBe('ml/min');
    expect(egfrBsa.unit).toBe('ml/min/1.73m2');
    expect(analyteEntriesMatch(egfrBsa, egfrPlain)).toBe(false);
    expect(analyteEntriesMatch(egfrBsa, egfrBsaSym)).toBe(true);
  });

  it('shares the same unit source across table, pure unit row, long row, label-date, and slash group', () => {
    const markdownTable = [
      '| 항목 | 2026-05-01 |',
      '| --- | --- |',
      '| CRP (mg / L) | 12.5 |',
      '| Hb | 8.5 g/L L |',
      '| PLT | 150 pg/mL H |',
    ].join('\n');
    const tableMap = extractAnalyteEntries(markdownTable, true);
    expect(tableMap.get('CRP')?.[0]).toMatchObject({ value: '12.5', unit: 'mg/l' });
    expect(tableMap.get('Hb')?.[0]).toMatchObject({ value: '8.5', unit: 'g/l' });
    expect(tableMap.get('PLT')?.[0]).toMatchObject({ value: '150', unit: 'pg/ml' });

    const unitRowTable = [
      '날짜\tCRP\tBUN',
      '\tpg / mL\tnmol/L',
      '2026-05-01\t15.2\t4.1',
    ].join('\n');
    const unitRowMap = extractAnalyteEntries(unitRowTable, true);
    expect(unitRowMap.get('CRP')?.[0]).toMatchObject({ value: '15.2', unit: 'pg/ml' });
    expect(unitRowMap.get('BUN')?.[0]).toMatchObject({ value: '4.1', unit: 'nmol/l' });

    const longRow = '2026-05-01\tCRP\t9.4\tmg / L';
    expect(firstEntry(longRow, 'CRP', true)).toMatchObject({ value: '9.4', unit: 'mg/l' });

    expect(firstEntry('CRP 05-01 12.5 mg/L', 'CRP', true)).toMatchObject({ value: '12.5', unit: 'mg/l' });

    const slashGroup = extractAnalyteEntries('CRP/BUN 12/20 mg / L', true);
    expect(slashGroup.get('CRP')?.[0]).toMatchObject({ value: '12', unit: 'mg/l' });
    expect(slashGroup.get('BUN')?.[0]).toMatchObject({ value: '20', unit: 'mg/l' });
  });

  it('keeps extracted entries and match decisions invariant to unrelated prose', () => {
    const baseSrc = 'CRP 12.5 mg/L';
    const noisySrc = '참고 문구: 2026/05/01 수액 100 mL/min 주입, 진통제 10 mg/h, 5 mg/kg, 2회/분, and/or 관찰. CRP 12.5 mg/L.';
    expect(firstEntry(noisySrc, 'CRP', true)).toMatchObject({
      value: firstEntry(baseSrc, 'CRP', true)?.value,
      unit: firstEntry(baseSrc, 'CRP', true)?.unit,
    });
    expect(analyteEntriesMatch(
      firstEntry('CRP 12.5 mg / L', 'CRP')!,
      firstEntry(noisySrc, 'CRP', true)!,
    )).toBe(true);
    expect(analyteEntriesMatch(
      firstEntry('CRP 12.5 mg/dL', 'CRP')!,
      firstEntry(noisySrc, 'CRP', true)!,
    )).toBe(false);
    expect(firstEntry('참고: mg/L 기준. CRP 12.5 상승.', 'CRP', true)?.unit).toBe('');
  });

  it('keeps dosage validation active for compound drug concentrations sharing lab unit grammar', () => {
    const dosageErrors = (rawText: string, opinion: string, knownDrugs: string[] = []) =>
      verifyNumericFormulationGuard({ rawText, opinion, knownDrugs }).violations
        .filter((v) => v.severity === 'error' && v.details?.reason === 'dosage')
        .map((v) => String(v.details?.value ?? ''));

    expect(dosageErrors('합성약 CR/ZZ 10/5 mg/mL 투여.', '합성약 CR/ZZ 99/99 mg/mL 투여.', ['합성약 CR/ZZ']))
      .toEqual(['99/99mg']);
    expect(dosageErrors('합성약 CR/ZZ 10/5 mcg/mL 투여.', '합성약 CR/ZZ 99/99 mcg/mL 투여.', ['합성약 CR/ZZ']))
      .toEqual(['99/99mcg']);
    expect(pairedAnalyteRangesIn('합성약 CR/ZZ 10/5 mg/mL 투여.')).toEqual([]);
    expect(extractAnalyteEntries('합성약 CR/ZZ 10/5 mg/mL 투여.').size).toBe(0);

    expect(extractAnalyteEntries('AST/ALT 30/40 U/L').get('AST')?.[0]?.unit).toBe('u/l');
    expect(pairedAnalyteRangesIn('AST/ALT 30/40 U/L')).toHaveLength(1);
    expect(pairedAnalyteRangesIn('AST/미상 30/40 U/L')).toHaveLength(1);
    expect(pairedAnalyteRangesIn('Cr/미상 30/40 mg/dL')).toHaveLength(1);
    expect(pairedAnalyteRangesIn('AST/LDH/ALT 45/61/130')).toHaveLength(1);
    expect(dosageErrors('미상/ALT 15 IU, 합성약 A 20mg 투여.', '합성약 A 15 IU 투여.', ['합성약 A']))
      .toEqual(['15iu']);
    expect(extractAnalyteEntries('발진/CRP 12 mg/L, Cr 1.3 mg/dL').get('Cr')?.[0]?.value).toBe('1.3');
  });
});
