import { describe, expect, test } from 'vitest';
import { extractAnalyteEntries } from '../domain/verification/numericAnalytes';
import { normalizeAnalyteUnit, normalizeComparator, normalizeNumberToken } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { unitFromCell, type LabTableDeps } from '../domain/verification/numericLabTableCells';
import { BASE_LAB_UNIT_SRC } from '../domain/verification/numericUnits';

const v3Errors = (rawText: string, opinion: string) =>
  verifyNumericFormulationGuard({ rawText, opinion }).violations.filter((item) => item.code === 'V3' && item.severity === 'error');

const minimalDeps: LabTableDeps = {
  specs: [],
  unitTokenSource: BASE_LAB_UNIT_SRC,
  allExtraUnits: [],
  allScalarCellRe: /.^/,
  isFormulationAbbr: () => false,
  compoundCellRe: /.^/,
  normalizeNumberToken,
  normalizeComparator,
  normalizeAnalyteUnit,
};

const unitOf = (text: string, analyte: string, isSource: boolean) => {
  const entry = extractAnalyteEntries(text, isSource).get(analyte)?.[0];
  return entry ? (isSource ? entry.unit : (entry.rangeBounds ? (entry.rangeUnit ?? '') : entry.unit)) : null;
};

describe('표의 바로 다음 칸 단위 판독 (unitFromCell)', () => {
  test('unitFromCell은 한 칸 내부 공백 슬래시는 인정하고 탭으로 나뉜 단위는 분리한다', () => {
    expect(unitFromCell('g / dL', minimalDeps)).toBe('g/dl');
    expect(unitFromCell('(g / dL)', minimalDeps)).toBe('g/dl');
    expect(unitFromCell('g\t/\tdL', minimalDeps)).toBe('');
    expect(unitFromCell('g/dL 안내', minimalDeps)).toBe('');
  });

  test('직접값은 바로 다음 칸 전체가 명시적 단위일 때만 표와 출력에서 동일하게 읽는다', () => {
    const accepted: Array<[string, string, string]> = [
      ['검사\t결과\t단위\nHb\t8.3\tg/dL', 'Hb', 'g/dl'],
      ['Hb\t8.3\t(g/dL)', 'Hb', 'g/dl'],
      ['Hb\t8.3\t  g / dL  \t정상', 'Hb', 'g/dl'],
      ['Hb\t8.3 \tg/dL', 'Hb', 'g/dl'],
      ['Hb\t8.3 이하\tg/dL', 'Hb', 'g/dl'],
      ['BT\t38.6\t도', 'BT', '°c'],
    ];
    for (const [text, analyte, expected] of accepted) {
      expect(unitOf(text, analyte, true)).toBe(expected);
      expect(unitOf(text, analyte, false)).toBe(expected);
    }

    expect(extractAnalyteEntries('Hb\t8.3 이하\tg/dL', true).get('Hb')?.[0]?.comparator).toBe('<=');
    expect(extractAnalyteEntries('Hb\t8.3 이하\tg/dL', false).get('Hb')?.[0]?.comparator).toBe('<=');

    const rejected: Array<[string, string]> = [
      ['Hb 8.3\t\tg/dL', 'Hb'],
      ['Hb\t8.3\t \tg/dL', 'Hb'],
      ['Hb 8.3\tg/dL 안내', 'Hb'],
      ['Hb\t8.3\t(g/dL) 안내', 'Hb'],
      ['Hb\t8.3\t이하\tg/dL', 'Hb'],
      ['Hb\t8.3\tg\t/\tdL', 'Hb'],
      ['Hb\t8.3\t\ng/dL', 'Hb'],
      ['Hb\t8.3\n\tg/dL', 'Hb'],
      ['Hb\t8.3\r\n\tg/dL', 'Hb'],
      ['Hb\t8.3\t도', 'Hb'],
    ];
    for (const [text, analyte] of rejected) {
      expect(unitOf(text, analyte, true)).toBe('');
      expect(unitOf(text, analyte, false)).toBe('');
    }
  });

  test('범위값도 바로 다음 칸 전체가 명시적 단위일 때만 표와 출력에서 동일하게 읽는다', () => {
    const accepted = [
      '검사\t결과\t단위\nHb\t8.3~9.1\tg/dL',
      'Hb\t8.3~9.1\tg / dL',
      'Hb\t8.3~9.1\t  (g / dL)  \t정상',
    ];
    for (const text of accepted) {
      expect(unitOf(text, 'Hb', true)).toBe('g/dl');
      expect(unitOf(text, 'Hb', false)).toBe('g/dl');
    }

    const rejected = [
      'Hb\t8.3~9.1\t\tg/dL',
      'Hb\t8.3~9.1\tg/dL 안내',
      'Hb\t8.3~9.1\tg\t/\tdL',
      'Hb\t8.3~9.1\t\ng/dL',
      'Hb\t8.3~9.1\n\tg/dL',
    ];
    for (const text of rejected) {
      expect(unitOf(text, 'Hb', true)).toBe('');
      expect(unitOf(text, 'Hb', false)).toBe('');
    }
  });

  test('줄바꿈이나 같은 줄의 다음 항목 단위를 침범하지 않는다', () => {
    const nextLine = 'Hb\t8.3\t\nALT\t25\tU/L';
    expect(unitOf(nextLine, 'Hb', true)).toBe('');
    expect(unitOf(nextLine, 'Hb', false)).toBe('');
    expect(extractAnalyteEntries(nextLine, true).get('ALT')?.[0]).toMatchObject({ value: '25', unit: 'u/l' });

    const sameLine = 'Hb\t8.3\tg/dL\tALT\t25\tU/L';
    const sameLineSrc = extractAnalyteEntries(sameLine, true);
    expect(sameLineSrc.get('Hb')?.[0]).toMatchObject({ value: '8.3', unit: 'g/dl' });
    expect(sameLineSrc.get('ALT')?.[0]).toMatchObject({ value: '25', unit: 'u/l' });

    const noUnitBeforeNext = 'Hb\t8.3\tALT\t25\tU/L';
    expect(unitOf(noUnitBeforeNext, 'Hb', true)).toBe('');
    expect(extractAnalyteEntries(noUnitBeforeNext, true).get('ALT')?.[0]).toMatchObject({ value: '25', unit: 'u/l' });
  });

  test('표 단위 모순만 차단하고 빈 칸이나 비순수 셀 뒤 단위로 오탐하지 않는다', () => {
    const table = '검사\t결과\t단위\nHb\t8.3\tg/dL';
    expect(v3Errors(table, 'Hb 8.3 mg/dL').length).toBeGreaterThan(0);
    expect(v3Errors(table, 'Hb 8.3 g/dL')).toEqual([]);
    expect(v3Errors(table, 'Hb\t8.3\tg/dL')).toEqual([]);

    expect(v3Errors('Hb 8.3\t\tg/dL', 'Hb 8.3 mg/dL')).toEqual([]);
    expect(v3Errors('Hb 8.3\tg/dL 안내', 'Hb 8.3 mg/dL')).toEqual([]);
    expect(v3Errors('Hb 8.3 mg/dL', 'Hb 8.3\t\tg/dL')).toEqual([]);
    expect(v3Errors('Hb 8.3 mg/dL', 'Hb 8.3\tg/dL 안내')).toEqual([]);

    const rangeTable = '검사\t결과\t단위\nHb\t8.3~9.1\tg/dL';
    expect(v3Errors(rangeTable, 'Hb 8.3~9.1 mg/dL').length).toBeGreaterThan(0);
    expect(v3Errors(rangeTable, 'Hb 8.3~9.1 g/dL')).toEqual([]);
    expect(v3Errors(rangeTable, 'Hb\t8.3~9.1\tg/dL')).toEqual([]);
  });
});
