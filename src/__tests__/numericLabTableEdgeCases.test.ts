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
    expect(verifyNumericFormulationGuard({ rawText: mrnOnlyTab, opinion: 'ANC 8000' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const mrnOnlyPipe = '| 검사명 | MRN | 20261201 |\n| --- | --- | --- |\n| ANC | - | 8000 |';
    expect(verifyNumericFormulationGuard({ rawText: mrnOnlyPipe, opinion: 'ANC 8000' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const mixedPipeHeader = '| 등록번호 | 20261201 | 2026-12-05 |\n| --- | --- | --- |\n| ANC | 1500 | 420 |';
    expect(v3Errors({ rawText: mixedPipeHeader, opinion: 'ANC 420' })).toEqual([]);
    expect(v3Errors({ rawText: mixedPipeHeader, opinion: 'ANC 1500' }).length).toBeGreaterThan(0);

    const verticalIdAnalyte = 'MRN\tANC\tWBC\n20261201\t1500\t8000';
    expect(extractAnalyteEntries(verticalIdAnalyte, true).get('ANC') ?? []).toEqual([]);
    expect(verifyNumericFormulationGuard({ rawText: verticalIdAnalyte, opinion: 'ANC 1500' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const verticalIdLong = 'MRN\t검사명\t단위\t값\n20261201\tANC\t/µL\t1500';
    expect(extractAnalyteEntries(verticalIdLong, true).get('ANC') ?? []).toEqual([]);
    expect(verifyNumericFormulationGuard({ rawText: verticalIdLong, opinion: 'ANC 1500/µL' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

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

describe('맞는 검사값과 혈압을 틀렸다고 막지 않는다', () => {
  const LAB = '입원경과 (2026-12-04)\n\n검사명\t참고치\t12-03\t12-04\nWBC\t4.0~10.0 10^3/uL\t8.2\t13.5\nHb\t12.0~16.0 g/dL\t12.1\t7.9\nCreatinine\t0.5~1.2 mg/dL\t0.85\t2.31';
  const VITAL = '임상관찰기록 (작성일 : 2026-12-04)\n\t활력징후\n시간\tSBP(mmHg)\tDBP(mmHg)\tHR(PR)(회/min)\tRR(회/min)\tBT(℃)\tSpO2(%)\n13:27\t72\t41\t128\t28\t36.6\t87\n13:40\t101\t58\t112\t24\t36.5\t95';

  test.each([['탭', LAB], ['파이프', LAB.replace(/\t/g, ' | ')], ['여러 빈칸', LAB.replace(/\t/g, '   ')]])('머리글 날짜를 월-일로 적은 검사표(%s)에서 정상범위를 환자 값으로 읽지 않는다', (_label, rawText) => {
    for (const opinion of ['Hb 12.1 g/dL에서 7.9 g/dL로 감소하였다.', 'WBC 13.5로 상승하였다.', 'Cr 2.31 mg/dL이었다.', 'Hb 7.9, Cr 0.85였다.']) expect(v3Errors({ rawText, opinion }), opinion).toEqual([]);
    for (const opinion of ['Hb 12.0 g/dL이었다.', 'Hb 7.1 g/dL로 감소하였다.', 'Cr 0.5 mg/dL이었다.', 'WBC 4.0이었다.']) expect(v3Errors({ rawText, opinion }).length, opinion).toBeGreaterThan(0);
  });

  test('값이 있는 줄의 12-16은 날짜가 아니라 정상범위다', () => {
    const rawText = '검사명\t결과\t참고치\nHb\t7.9\t12-16\nPLT\t322\t150-400';
    expect(v3Errors({ rawText, opinion: 'Hb 7.9 g/dL였다.' })).toEqual(v3Errors({ rawText: rawText.replace('12-16', '12~16'), opinion: 'Hb 7.9 g/dL였다.' }));
    expect(v3Errors({ rawText, opinion: 'Hb 9.9 g/dL였다.' }).length).toBeGreaterThan(0);
  });

  test('활력징후 표의 값은 제 칸의 이름으로만, 혈압은 같은 줄끼리만 근거가 된다', () => {
    for (const rawText of [VITAL, VITAL.replace('SBP(mmHg)', '수축기').replace('DBP(mmHg)', '이완기')]) {
      for (const opinion of ['BP 72/41로 저하되었다.', '혈압 101/58 mmHg로 회복되었다.']) expect(v3Errors({ rawText, opinion }), opinion).toEqual([]);
      for (const opinion of ['HR 128회/분, RR 28회/분이었다.', 'BT 36.6℃, SpO2 87%였다.', '맥박 112, 산소포화도 95%로 회복되었다.']) expect(v3Errors({ rawText, opinion }), opinion).toEqual([]);
      for (const opinion of ['HR 41회/분이었다.', 'RR 36회/분이었다.', 'BT 38.6℃였다.', 'SpO2 72%였다.']) expect(v3Errors({ rawText, opinion }).length, opinion).toBeGreaterThan(0);
      for (const opinion of ['BP 72/58로 저하되었다.', 'BP 41/72로 저하되었다.', 'BP 128/72였다.', 'BP 90/60이었다.']) expect(v3Errors({ rawText, opinion }).length, opinion).toBeGreaterThan(0);
    }
  });

  test('비대상 검사 본문 행의 MM-DD 모양 참고치를 날짜 머리글로 오인하지 않는다', () => {
    for (const rawText of [
      '검사명\t결과\t참고치\nUrine RBC\tNegative\t01-05\nHb\t7.9\t12.0~16.0\nAST\t120\t<40',
      '검사명\t결과\t참고치\nUrine RBC\t01-05\t03-05\nHb\t7.9\t12.0~16.0\nAST\t120\t<40',
      'Urine RBC\tNegative\t01-05\nHb\t7.9\t12.0~16.0\nAST\t120\t<40',
    ]) {
      expect(v3Errors({ rawText, opinion: 'Hb 7.9 g/dL, AST 120 U/L였다.' })).toEqual([]);
      expect(v3Errors({ rawText, opinion: 'Hb 12.0 g/dL이었다.' }).length).toBeGreaterThan(0);
      expect(v3Errors({ rawText, opinion: 'AST 40 U/L 미만이었다.' }).length).toBeGreaterThan(0);
    }
    const singleDateHeader = '분류\t기준\t12-04\nHb\t12.0~16.0\t7.9';
    expect(v3Errors({ rawText: singleDateHeader, opinion: 'Hb 7.9 g/dL였다.' })).toEqual([]);
    expect(v3Errors({ rawText: singleDateHeader, opinion: 'Hb 12.0 g/dL이었다.' }).length).toBeGreaterThan(0);
  });

  test('활력징후 표는 비활력징후 열·빈 줄 없는 후속 검사표로 새지 않고 1자리 RR·이상치 표기·합쳐진 BP를 읽는다', () => {
    const ecg = '시간\tPR interval\tRR interval\n09:00\t160\t800';
    expect(verifyNumericFormulationGuard({ rawText: ecg, opinion: 'HR 160회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);
    expect(verifyNumericFormulationGuard({ rawText: ecg, opinion: 'RR 800회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const ecgParen = '시간\tPR(ms)\tRR(ms)\n09:00\t160\t800';
    expect(verifyNumericFormulationGuard({ rawText: ecgParen, opinion: 'HR 160회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);
    expect(verifyNumericFormulationGuard({ rawText: ecgParen, opinion: 'RR 800회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const withRefRow = '시간\tSBP\tDBP\tHR\n정상범위\t120\t80\t100\n09:00\t72\t41\t128';
    expect(v3Errors({ rawText: withRefRow, opinion: 'BP 72/41, HR 128회/분이었다.' })).toEqual([]);
    expect(v3Errors({ rawText: withRefRow, opinion: 'BP 120/80이었다.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: withRefRow, opinion: 'HR 100회/분이었다.' }).length).toBeGreaterThan(0);

    const fahrenheit = '시간\tBT(°F)\tHR\n09:00\t100.4\t120';
    expect(v3Errors({ rawText: fahrenheit, opinion: 'BT 100.4℃였다.' }).length).toBeGreaterThan(0);
    const celsius = '시간\tBT(℃)\tHR\n09:00\t36.6\t120';
    expect(v3Errors({ rawText: celsius, opinion: 'BT 36.6℃였다.' })).toEqual([]);

    const nonVital = '시간\tPRN\t호흡기내과\n09:00\t120\t24';
    expect(verifyNumericFormulationGuard({ rawText: nonVital, opinion: 'HR 120회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);
    expect(verifyNumericFormulationGuard({ rawText: nonVital, opinion: 'RR 24회/분이었다.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);

    const glued = [
      '시간\tSBP\tDBP\tHR\tRR',
      '13:27\t72\t41\t128\t8',
      '검사명\t참고치\t12-03\t12-04',
      'PLT\t150~400\t180\t95',
    ].join('\n');
    expect(v3Errors({ rawText: glued, opinion: 'BP 72/41, RR 8회/분이었다.' })).toEqual([]);
    expect(v3Errors({ rawText: glued, opinion: 'HR 95회/분이었다.' }).length).toBeGreaterThan(0);
    expect(v3Errors({ rawText: glued, opinion: 'BP 150/180이었다.' }).length).toBeGreaterThan(0);

    const flaggedPipe = [
      '| 시간 | BP | HR | RR | BT | SpO2 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 13:27 | 72/41(L) | 128▲ | 9 | 36.6℃ | 87% |',
    ].join('\n');
    expect(v3Errors({ rawText: flaggedPipe, opinion: 'BP 72/41, HR 128회/분, RR 9회/분, BT 36.6℃, SpO2 87%였다.' })).toEqual([]);
  });
});

test.each(['회/min', '회/분', '/min', 'bpm'])('활력징후 머리글의 분당 횟수(%s)를 단위로 남겨 다른 단위의 의견을 막는다', (unit) => {
  const rawText = `시간\tHR(PR)(${unit})\tRR(${unit})\n09:00\t120\t28`;
  for (const opinion of ['HR 120회/분, RR 28회/분이었다.', 'HR 120 bpm이었다.', 'HR 120, RR 28이었다.']) expect(v3Errors({ rawText, opinion }), opinion).toEqual([]);
  for (const opinion of ['HR 120 mg/dL였다.', 'RR 28%였다.', 'HR 121 bpm이었다.']) expect(v3Errors({ rawText, opinion }).length, opinion).toBeGreaterThan(0);
});
