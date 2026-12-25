import { describe, expect, test } from 'vitest';
import { dateMarkersIn, isWrittenDate } from '../domain/verification/numericDates';
import { extractAnalyteEntries } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const v3Errors = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter((item) => item.code === 'V3' && item.severity === 'error');

const v3DateWarnings = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter(
    (item) => item.code === 'V3' && (item.details?.reason === 'date' || item.details?.reason === 'interval'),
  );

describe('CodeRabbit PR #192 엣지 케이스 회귀 방지', () => {
  test('두 자리 연도 날짜 뒤 종결 마침표를 허용하되 이어지는 숫자는 거부한다', () => {
    const shortYear = '26.12.01. 시작. 3일 뒤 발진';
    const fullYear = '2026.12.01. 시작. 3일 뒤 발진';
    expect(dateMarkersIn(shortYear).map((m) => m.date)).toEqual(['2026-12-01']);
    expect(dateMarkersIn(fullYear).map((m) => m.date)).toEqual(['2026-12-01']);
    expect(v3DateWarnings({ rawText: shortYear, opinion: '2026-12-04 발진' })).toEqual([]);
    expect(v3DateWarnings({ rawText: shortYear, opinion: '2026-12-04 발진' }))
      .toEqual(v3DateWarnings({ rawText: fullYear, opinion: '2026-12-04 발진' }));
    expect(dateMarkersIn('버전 12.11.10.5 배포')).toEqual([]);
  });

  test('표 셀의 BT "도" 단위를 온도로 추출하고, 산문의 조사 "도"는 건드리지 않는다', () => {
    const btTable = '검사명\t2026-12-05\nBT\t38.6도';
    expect(v3Errors({ rawText: btTable, opinion: 'BT 38.6℃' })).toEqual([]);
    expect(v3Errors({ rawText: btTable, opinion: 'BT 38.6도' })).toEqual([]);
    expect(v3Errors({ rawText: btTable, opinion: 'BT 38.6' })).toEqual([]);
    expect(v3Errors({ rawText: btTable, opinion: 'BT 37.5℃' }).length).toBeGreaterThan(0);

    const flagged = '검사명\t참고치\t2026-12-05\nBT\t36.0-37.5\t38.6도 (H)';
    expect(v3Errors({ rawText: flagged, opinion: 'BT 38.6℃' })).toEqual([]);
    expect(v3Errors({ rawText: flagged, opinion: 'BT 36.0℃' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: flagged, opinion: 'BT 37.5℃' }).length).toBeGreaterThan(0);

    const prose = '2026-12-05 ANC 420도 확인됨';
    const ancEntries = extractAnalyteEntries(prose, true).get('ANC') ?? [];
    expect(ancEntries.some((entry) => entry.value === '420' && entry.unit === '')).toBe(true);
    expect(v3Errors({ rawText: prose, opinion: 'ANC 420/µL' })).toEqual([]);
  });

  test('긴 형식(Layout 3) 행에서 별도 하한·상한 숫자 셀을 관측 근거로 읽지 않는다', () => {
    const withBounds = [
      '날짜\t검사명\t단위\t결과\t하한\t상한',
      '2026-12-05\tANC\t/µL\t420\t1500\t8000',
    ].join('\n');
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 420/µL' })).toEqual([]);
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 1500/µL' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withBounds, opinion: 'ANC 8000/µL' }).length).toBeGreaterThan(0);

    const btBounds = '2026-12-05\tBT\t38.6℃\t36.0℃\t37.5℃';
    expect(v3Errors({ rawText: btBounds, opinion: 'BT 38.6℃' })).toEqual([]);
    expect(v3Errors({ rawText: btBounds, opinion: 'BT 36.0℃' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: btBounds, opinion: 'BT 37.5℃' }).length).toBeGreaterThan(0);
  });

  test('긴 형식 한 행에 여러 검사명이나 산문 셀이 섞여도 검사명별 연결을 보존하고 미해석 셀을 억제하지 않는다', () => {
    const multi = '2026-12-05\tAST\t240\tALT\t310';
    expect(v3Errors({ rawText: multi, opinion: 'AST 240, ALT 310' })).toEqual([]);
    expect(v3Errors({ rawText: multi, opinion: 'AST 310' }).length).toBeGreaterThan(0);

    const mixedProse = '2026-12-05\tAST\t240\tALT 310';
    expect(v3Errors({ rawText: mixedProse, opinion: 'AST 240, ALT 310' })).toEqual([]);

    const unknownTail = '2026-12-05\tAST\t240\tK\t5.2';
    expect(v3Errors({ rawText: unknownTail, opinion: 'AST 240' })).toEqual([]);
    expect(v3Errors({ rawText: unknownTail, opinion: 'AST 5.2' }).length).toBeGreaterThan(0);
  });

  test('연속된 표에서 새 머리글이 나오면 블록을 나누고 빈 셀 행·텍스트 행은 유지한다', () => {
    const backToBackDateHeaders = [
      '검사명\t참고치\t2026-12-01',
      'ANC\t1500-8000\t3900',
      '검사명\t2026-12-05\t상한',
      'ANC\t420\t8000',
    ].join('\n');
    expect(v3Errors({ rawText: backToBackDateHeaders, opinion: 'ANC 3900/µL, 420/µL' })).toEqual([]);
    expect(v3Errors({ rawText: backToBackDateHeaders, opinion: 'ANC 8000/µL' }).length).toBeGreaterThan(0);

    const backToBackAnalyteHeaders = [
      '날짜\tAST\tALT',
      '2026-12-01\t120\t180',
      '날짜\tWBC\tANC',
      '2026-12-05\t1800\t420',
    ].join('\n');
    expect(v3Errors({ rawText: backToBackAnalyteHeaders, opinion: 'AST 120, ALT 180, WBC 1800, ANC 420' })).toEqual([]);
    expect(v3Errors({ rawText: backToBackAnalyteHeaders, opinion: 'AST 1800' }).length).toBeGreaterThan(0);

    const blankRowWithUnit = [
      '검사명\t단위\t2026-12-01\t2026-12-05',
      'ANC\t/µL\t3900\t420',
      'WBC\t/µL\t\t',
      'PLT\t/µL\t150\t180',
    ].join('\n');
    expect(v3Errors({ rawText: blankRowWithUnit, opinion: 'ANC 420/µL, PLT 180/µL' })).toEqual([]);

    const longWithTextRow = [
      '2026-12-05\tANC\t/µL\t420',
      '2026-12-05\tUrine Culture\tNegative',
      '2026-12-06\tWBC\t/µL\t1800',
    ].join('\n');
    expect(v3Errors({ rawText: longWithTextRow, opinion: 'ANC 420/µL, WBC 1800/µL' })).toEqual([]);
  });

  test('다른 셀의 MRN·등록번호 문맥이 있는 8자리 숫자를 날짜 열로 읽지 않는다', () => {
    const mixedTabHeader = '등록번호\t20261201\t2026-12-05\nANC\t1500\t420';
    expect(v3Errors({ rawText: mixedTabHeader, opinion: 'ANC 420' })).toEqual([]);
    expect(v3Errors({ rawText: mixedTabHeader, opinion: 'ANC 1500' }).length).toBeGreaterThan(0);

    const mrnOnlyTab = '검사명\tMRN\t20261201\nANC\t-\t8000';
    expect(v3Errors({ rawText: mrnOnlyTab, opinion: 'ANC 8000' }).length).toBeGreaterThan(0);

    const mrnOnlyPipe = '| 검사명 | MRN | 20261201 |\n| --- | --- | --- |\n| ANC | - | 8000 |';
    expect(v3Errors({ rawText: mrnOnlyPipe, opinion: 'ANC 8000' }).length).toBeGreaterThan(0);

    const mixedPipeHeader = '| 등록번호 | 20261201 | 2026-12-05 |\n| --- | --- | --- |\n| ANC | 1500 | 420 |';
    expect(v3Errors({ rawText: mixedPipeHeader, opinion: 'ANC 420' })).toEqual([]);
    expect(v3Errors({ rawText: mixedPipeHeader, opinion: 'ANC 1500' }).length).toBeGreaterThan(0);

    const verticalIdAnalyte = 'MRN\tANC\tWBC\n20261201\t1500\t8000';
    expect(extractAnalyteEntries(verticalIdAnalyte, true).get('ANC') ?? []).toEqual([]);
    expect(v3Errors({ rawText: verticalIdAnalyte, opinion: 'ANC 1500' }).length).toBeGreaterThan(0);

    const verticalIdLong = 'MRN\t검사명\t단위\t값\n20261201\tANC\t/µL\t1500';
    expect(extractAnalyteEntries(verticalIdLong, true).get('ANC') ?? []).toEqual([]);
    expect(v3Errors({ rawText: verticalIdLong, opinion: 'ANC 1500/µL' }).length).toBeGreaterThan(0);

    for (const sample of ['검체번호: 20261201', '처방번호[20261201]', '약품코드: 20261201', 'PID: 20261201']) {
      expect(dateMarkersIn(sample)).toEqual([]);
    }
    expect(dateMarkersIn('A]\n# 20261201 발진').map((m) => m.date)).toEqual(['2026-12-01']);

    const explicitDateUnderMrn = 'MRN\tANC\n2026-12-05\t1500';
    expect(extractAnalyteEntries(explicitDateUnderMrn, true).get('ANC')?.map((e) => e.value)).toEqual(['1500']);
  });

  test('2자리 연도 세기 일치, 스키마 주도 BT 단위, 단일 패스 표 전환과 다중 공백 산문을 보존한다', () => {
    expect(isWrittenDate('2099-12-01', '99/12/01 시작')).toBe(false);
    expect(isWrittenDate('1999-12-01', '99/12/01 시작')).toBe(true);

    expect(v3Errors({ rawText: '검사명\t단위\t2026-12-05\nBT\t도\t38.6', opinion: 'BT 38.6℃' })).toEqual([]);
    expect(v3Errors({ rawText: '검사명\t2026-12-05\nBT (도)\t38.6', opinion: 'BT 38.6℃' })).toEqual([]);
    expect(extractAnalyteEntries('검사명\t2026-12-05\nANC\t420도', true).get('ANC') ?? []).toEqual([]);

    const mixedLayouts = [
      '검사명\t참고치\t2026-12-01',
      'ANC\t1500-8000\t3900',
      '날짜\tAST\tALT',
      '참고치\t0-40\t0-40',
      '2026-12-05\t240\t310',
    ].join('\n');
    expect(v3Errors({ rawText: mixedLayouts, opinion: 'ANC 3900/µL, AST 240, ALT 310' })).toEqual([]);
    expect(v3Errors({ rawText: mixedLayouts, opinion: 'ANC 8000/µL' }).length).toBeGreaterThan(0);

    const spaceTableWithProse = [
      '날짜         ANC    AST',
      '2026-12-05   420    310',
      '2026-12-05  발열 38.6도 확인됨.',
    ].join('\n');
    expect(v3Errors({ rawText: spaceTableWithProse, opinion: 'ANC 420, AST 310, BT 38.6℃' })).toEqual([]);
  });
});
