import { describe, expect, it } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildUnreadNumericIndex } from '../domain/verification/numericUnread';

const checkOpinion = (sourceText: string, opinion: string) =>
  verifyNumericFormulationGuard({ sourceText, opinion });

const checkDetail = (sourceText: string, detail: string) =>
  verifyNumericFormulationGuard({ sourceText, detail });

describe('numeric range evidence validation', () => {
  it('blocks ranges whose trailing boundary is a non-lab attached suffix (회, 시)', () => {
    for (const source of ['Hb 12.1, 2~3회 측정', 'Hb 12.1, 9~10시 측정']) {
      const bounds = source.includes('2~3') ? '2~3' : '9~10';
      const result = checkOpinion(source, `Hb ${bounds} g/dL`);
      expect(result.ok, source).toBe(false);
      expect(result.violations.some((v) => v.code === 'V3' && v.severity === 'error'), source).toBe(true);
    }

    expect(checkOpinion('Hb 12.1, 2~3회 측정', 'Hb 3 g/dL').ok).toBe(false);
    expect(checkOpinion('Hb 12.1, 2~3회 측정', 'Hb 2 g/dL').ok).toBe(false);
    expect(checkOpinion('Hb 12.1, 2~3회 측정', 'Hb 2~12.1 g/dL').ok).toBe(false);
  });

  it('rejects directly labeled ranges with invalid trailing boundaries in source', () => {
    for (const [source, range] of [
      ['Hb 2~3회 측정', '2~3'],
      ['Hb 9~10시 측정', '9~10'],
      ['Hb 12.1-3회 측정', '12.1~3'],
      ['Hb 2~3배 상승', '2~3'],
    ] as const) {
      expect(checkDetail(source, `Hb ${range} g/dL`).ok, source).toBe(false);
      const opinion = checkOpinion(source, `Hb ${range} g/dL`);
      expect(opinion.violations.some((v) => v.code === 'V3'), source).toBe(true);
    }
  });

  it('rejects ranges when either endpoint is excluded by interval or relative context', () => {
    const cases: Array<[string, string]> = [
      ['Hb 12.1, 2~3일 후 재검', '2~3'],
      ['Hb 12.1, 2~3배 상승', '2~3'],
      ['Hb 12.1, 2~3 배 상승', '2~3'],
    ];

    for (const [source, range] of cases) {
      const result = checkOpinion(source, `Hb ${range} g/dL`);
      expect(result.ok, source).toBe(false);
      expect(result.violations.some((v) => v.code === 'V3' && v.severity === 'error'), source).toBe(true);
    }
  });

  it('flags a range that the source seems to give as a reference range, without blocking it', () => {
    for (const source of [
      'Hb 12.1, 참고 12~16 g/dL',
      'Hb 12.1, 12~16 참고범위',
      'Hb 12.1, 12~16은 정상 범위',
      'Hb 8.1. 참고범위 Hb 12~16 g/dL',
      'Hb 8.1 (참고범위 12~16)',
      'Hb 8.1 (참고범위 12~16 g/dL)',
    ]) {
      const { ok, violations } = checkOpinion(source, 'Hb 12~16 g/dL');
      expect(ok, source).toBe(true);
      expect(violations.map((v) => [v.severity, v.message.includes('참고범위로 적힌 숫자')]), source).toEqual([['warning', true]]);
      // 참고범위에도 없는 숫자는 계속 막는다.
      expect(checkOpinion(source, 'Hb 11~16 g/dL').ok, source).toBe(false);
      expect(checkOpinion(source, 'Hb 16 g/dL').ok, source).toBe(false);
    }
    // 표의 참고치 칸은 낱말이 아니라 열로 읽으므로 막는다.
    expect(checkOpinion('검사\t결과\t참고치\nHb\t8.3\t12.0~16.0\nAST\t45\t10~40', 'Hb 12.0~16.0 g/dL').ok).toBe(false);
  });

  it('does not block observed ranges described with words such as 기준 or 범위, nor text copied from the source', () => {
    for (const [source, opinion] of [
      ['HR 88. 심박수 90~110으로 기준보다 높음', 'HR 90~110'],
      ['HR 88. 심박수 90~110 기준치 초과', 'HR 90~110'],
      ['BT 36.5℃. 체온 범위 36.7~37.2℃', 'BT 36.7~37.2℃'],
      ['AST 30. AST 45~90 및 CTCAE 1등급', 'AST 45~90'],
      ['Hb 8.3 g/dL. Hb 12.0~16.0 정상범위', 'Hb 8.3 g/dL이며 Hb 12.0~16.0 정상범위'],
    ]) {
      expect(checkOpinion(source, opinion).ok, source).toBe(true);
      expect(checkOpinion(source, source).violations, source).toEqual([]);
      expect(verifyNumericFormulationGuard({ sourceText: source, adrRows: [{ term: '반응', timeNote: source }] }).ok, source).toBe(true);
    }
  });

  it('does not treat multi-part hyphenated sequences or cross-line bullets as valid ranges', () => {
    expect(checkOpinion('Hb 12.1, 12-14-16 코드', 'Hb 12~14 g/dL').ok).toBe(false);
    expect(checkOpinion('Hb 12.1\n- 14.0 메모', 'Hb 12.1~14.0 g/dL').ok).toBe(false);
  });

  it('keeps valid lab ranges and combinations of standalone values', () => {
    const validCases: Array<[string, string]> = [
      ['Hb 12~14 g/dL', 'Hb 12~14 g/dL'],
      ['Hb 12.1, 13.0~14.0 g/dL', 'Hb 13.0~14.0 g/dL'],
      ['Hb 12.1, 13.0~14.0', 'Hb 13.0~14.0 g/dL'],
      ['Hb 12.1, 13.0~14.0, AST 40 U/L', 'Hb 13.0~14.0 g/dL'],
      ['Hb 12.1, Hb 14.0', 'Hb 12.1~14.0 g/dL'],
      ['Hb 12.1, 14.0 g/dL', 'Hb 12.1~14.0 g/dL'],
      ['Hb\n12.0~14.0', 'Hb 12.0~14.0 g/dL'],
      ['WBC 3,000~5,000/uL', 'WBC 3,000~5,000/uL'],
      ['Hb 8.1. 참고범위 Hb 12~16 g/dL', 'Hb 8.1 g/dL'],
      ['Hb 8.1 (참고범위 12~16)', 'Hb 8.1 g/dL'],
    ];

    for (const [source, opinion] of validCases) {
      const result = checkOpinion(source, opinion);
      expect(result.ok, `${source} -> ${opinion}`).toBe(true);
      expect(result.violations, `${source} -> ${opinion}`).toHaveLength(0);
    }
  });

  it('keeps verdicts stable when unrelated narrative context changes', () => {
    const padBefore = '외래 방문, 복통 호소함. 보호자 동행.';
    const padAfter = '다음 외래 예정이며 일반 상태 양호함.';

    expect(checkOpinion(`${padBefore} Hb 12.1, 2~3회 측정 ${padAfter}`, 'Hb 2~3 g/dL').ok).toBe(false);
    expect(checkOpinion(`${padBefore} Hb 12.1, 9~10시 측정 ${padAfter}`, 'Hb 9~10 g/dL').ok).toBe(false);
    expect(checkOpinion(`${padBefore} Hb 12.1, 13.0~14.0 g/dL ${padAfter}`, 'Hb 13.0~14.0 g/dL').ok).toBe(true);
  });

  it('reports consistent bounds from buildUnreadNumericIndex', () => {
    const invalid = buildUnreadNumericIndex('Hb 12.1, 2~3회 측정, 9~10시 측정');
    expect(invalid.hasAnalyteRangeBound('Hb', '12.1')).toBe(true);
    expect(invalid.hasAnalyteRangeBound('Hb', '2')).toBe(false);
    expect(invalid.hasAnalyteRangeBound('Hb', '3')).toBe(false);
    expect(invalid.hasAnalyteRangeBound('Hb', '9')).toBe(false);
    expect(invalid.hasAnalyteRangeBound('Hb', '10')).toBe(false);

    const valid = buildUnreadNumericIndex('Hb 12.1, 13.0~14.0 g/dL');
    expect(valid.hasAnalyteRangeBound('Hb', '12.1')).toBe(true);
    expect(valid.hasAnalyteRangeBound('Hb', '13')).toBe(true);
    expect(valid.hasAnalyteRangeBound('Hb', '14')).toBe(true);

    const reference = buildUnreadNumericIndex('Hb 8.1. 참고범위 Hb 12~16 g/dL');
    expect(reference.hasAnalyteRangeBound('Hb', '8.1')).toBe(true);
    expect(reference.hasAnalyteRangeBound('Hb', '12')).toBe(false);
    expect(reference.hasAnalyteRangeBound('Hb', '16')).toBe(false);
  });

  it('suppresses reference columns in copied lab table rows while still catching changed values', () => {
    const hbRow = 'Hb\t12.0~16.0 g/dL\t13.0';
    expect(checkDetail(hbRow, hbRow).ok).toBe(true);
    expect(checkDetail(hbRow, 'Hb\t12.0~16.0 g/dL\t15.0').ok).toBe(false);
    expect(checkDetail(hbRow, 'Hb 12.0~16.0 g/dL').ok).toBe(false);

    const wbcRow = 'WBC\t4.0~10.0\t10^3/uL\t14.6';
    expect(checkDetail(wbcRow, wbcRow).ok).toBe(true);
    expect(checkDetail(wbcRow, 'WBC\t4.0~10.0\t10^3/uL\t18.2').ok).toBe(false);
  });

  it('ignores non-value trailing ranges in output and deduplicates consecutive mention runs', () => {
    expect(checkOpinion('Hb 12.1', 'Hb 2~3회 측정').ok).toBe(true);
    expect(checkOpinion('Hb 12.1, 2~3회 측정', 'Hb 2~3 g/dL').ok).toBe(false);

    const shared = buildUnreadNumericIndex('AST AST ALT 측정 40~50 U/L');
    expect(shared.hasAnalyteRangeBound('AST', '40')).toBe(true);
    expect(shared.hasAnalyteRangeBound('AST', '50')).toBe(true);
    expect(shared.hasAnalyteRangeBound('ALT', '40')).toBe(true);
    expect(shared.hasAnalyteRangeBound('ALT', '50')).toBe(true);
  });

  it('excludes digits embedded inside analyte names from consecutive mention groups', () => {
    const source = 'SpO2 95%\nHR SpO2 ▶ 98%';
    const fake = checkOpinion(source, 'SpO2 2%');
    expect(fake.ok).toBe(false);
    expect(fake.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);

    const real = checkOpinion(source, 'SpO2 98%');
    expect(real.ok).toBe(true);
    expect(real.violations.some((v) => v.severity === 'warning')).toBe(true);

    const index = buildUnreadNumericIndex(source);
    expect(index.hasAnalyteNumber('SpO2', ['2'], '%')).toBe(false);
    expect(index.hasAnalyteNumber('SpO2', ['98'], '%')).toBe(true);
    expect(index.hasAnalyteNumber('HR', ['2'], '')).toBe(false);
  });
});
