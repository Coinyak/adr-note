import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildSourceSpanEntries, extractAnalyteEntries, formatAnalyteEntry } from '../domain/verification/numericEvidence';

const read = (text: string, analyte: string, isSource = false) =>
  (extractAnalyteEntries(text, isSource).get(analyte) ?? []).map(formatAnalyteEntry);

const SOURCE = [
  '검사명\t참고치\t2026-01-21\t2026-01-24',
  'Hb\t12.0~16.0 g/dL\t13.8\t13.5',
  'AST\t0~40 U/L\t47\t38',
  'ALT\t0~40 U/L\t52\t41',
].join('\n');
const v3 = (opinion: string, rawText = SOURCE) =>
  verifyNumericFormulationGuard({ rawText, opinion }).violations.filter((item) => item.code === 'V3' && item.details?.analyte);

describe('검사 이름과 값 사이에 적힌 날짜', () => {
  test.each([
    ['Hb는 01-21 13.8 g/dL', 'Hb', '13.8g/dl'],
    ['Hb는 2026-01-21 13.8 g/dL', 'Hb', '13.8g/dl'],
    ['AST는 01-21 47 U/L', 'AST', '47u/l'],
    ['AST는 2026-01-21 47 U/L', 'AST', '47u/l'],
    ['AST는 1/21 47 U/L', 'AST', '47u/l'],
    ['AST 2026.01.21 47 U/L', 'AST', '47u/l'],
    ['AST 20260121 47 U/L', 'AST', '47u/l'],
    ['AST: 26-01-21 47 U/L', 'AST', '47u/l'],
    ['AST는 1월 21일 47 U/L', 'AST', '47u/l'],
    ['AST는 2026년 1월 21일에 47 U/L', 'AST', '47u/l'],
    ['AST는 01-21에는 47 U/L', 'AST', '47u/l'],
    ['AST는 01-21 09:30 47 U/L', 'AST', '47u/l'],
    ['AST 01-21: 47 U/L', 'AST', '47u/l'],
    ['AST는 12-21 47 U/L', 'AST', '47u/l'],
    ['PLT는 01-21 150,000/µL', 'PLT', '150000/ul'],
    ['PLT는 01-21 <50,000/µL', 'PLT', '<50000/ul'],
    ['체온은 01-21 38.6도', 'BT', '38.6°c'],
    ['크레아티닌이 2026-01-21 1.8 mg/dL', 'Cr', '1.8mg/dl'],
    ['SpO2는 01-21 01-22 92%', 'SpO2', '92%'],
  ])('%s: 날짜를 건너뛰고 뒤의 값을 읽는다', (text, analyte, expected) => {
    if (analyte !== 'BT') expect(read(text, analyte)).toEqual([expected]);
    else expect(read(text, analyte)[0]).toMatch(/^38\.6/);
    // 원문도 같은 경로로 읽는다.
    if (analyte !== 'BT') expect(read(text, analyte, true)).toEqual([expected]);
  });

  test('쌍으로 적은 검사값과 혈압도 날짜 뒤의 값을 읽는다', () => {
    expect(read('AST/ALT 2026-01-21 47/52 U/L', 'AST')).toEqual(['47u/l']);
    expect(read('AST/ALT 2026-01-21 47/52 U/L', 'ALT')).toEqual(['52u/l']);
    expect(read('BP 01-21 120/80 mmHg', 'BP')).toEqual(['120/80']);
  });

  test('날짜 뒤의 맞는 값은 통과하고 틀린 값은 계속 잡는다', () => {
    for (const day of ['01-21', '2026-01-21', '1/21', '1월 21일', '2026년 1월 21일에']) {
      expect(v3(`Hb는 ${day} 13.8 g/dL로 유지되었다.`), day).toEqual([]);
      expect(v3(`AST는 ${day} 47 U/L로 상승하였다.`), day).toEqual([]);
      expect(v3(`Hb는 ${day} 8.3 g/dL로 감소하였다.`).map((item) => [item.severity, item.details?.value]), day).toEqual([['error', '8.3g/dl']]);
      expect(v3(`AST는 ${day} 470 U/L로 상승하였다.`).map((item) => [item.severity, item.details?.value]), day).toEqual([['error', '470u/l']]);
      // 참고치 상한과 다른 검사의 값도 환자의 값으로 인정하지 않는다.
      expect(v3(`AST는 ${day} 40 U/L였다.`).length, day).toBe(1);
      expect(v3(`AST는 ${day} 52 U/L였다.`).length, day).toBe(1);
    }
  });

  test('시각의 초를 검사값이나 원문 근거로 읽지 않는다', () => {
    for (const time of ['09:30', '09:30:15', '09:30:15.250', '9:30:15']) {
      const source = `AST 2026-01-21 ${time} 47 U/L`;
      expect(read(source, 'AST'), time).toEqual(['47u/l']);
      expect(read(source, 'AST', true), time).toEqual(['47u/l']);
      expect(v3('AST는 47 U/L였다.', source), time).toEqual([]);
      expect(v3('AST는 15 U/L였다.', source).map((item) => item.severity), time).toEqual(['error']);
      expect(v3(`AST는 2026-01-21 ${time} 15 U/L였다.`, source).map((item) => item.severity), time).toEqual(['error']);
    }
  });

  test('날짜 뒤의 숫자가 값이 아니면 검사값이나 원문 근거로 읽지 않는다', () => {
    for (const text of ['AST는 01-21 9시 47 U/L', 'AST는 01-21 2차 검사에서 47 U/L', 'AST 2026-01-21 3회 측정', 'AST 2026-01-21, 09:30 47 U/L', 'AST 2026-01-21 10^3']) {
      expect(read(text, 'AST'), text).toEqual([]);
      expect(read(text, 'AST', true), text).toEqual([]);
    }
    // 범위일 수 있는 표기는 뒤에 값이 없으면 전처럼 읽는다.
    expect(read('Hb 10-11 2회 수혈', 'Hb')).toEqual(['10']);
    expect(read('WBC 11-13 10^3/µL', 'WBC')).toEqual(['11']);
  });

  test.each(['47로 상승', '47이었다', '47였다', '47에서 감소', '47까지 상승', '47, 이후 감소', '47.', '47→38', '47 ALT 52', '47', '47 U/L', '47U/L', '47 (상승)', '47~52'])('날짜 뒤의 값 다음에 %s처럼 이어져도 값을 읽는다', (tail) => {
    expect((extractAnalyteEntries(`AST는 01-21 ${tail}`).get('AST') ?? []).map((entry) => entry.value)).toEqual(['47']);
  });

  test('비교 표현과 배수 표기가 붙은 값도 날짜가 없는 글과 똑같이 읽는다', () => {
    for (const [label, value, analyte] of [['WBC는', '5.2x10^3/µL', 'WBC'], ['WBC는', '5.2 ×10³/µL', 'WBC'], ['WBC는', '5.2K/µL', 'WBC'], ['PLT는', '50,000/µL 미만', 'PLT'], ['CRP는', '10초과', 'CRP'], ['체온은', '38.6℃', 'BT'], ['SpO2는', '92%', 'SpO2'], ['HR은', '105회/분', 'HR'], ['HR은', '105 bpm', 'HR']]) {
      expect(read(`${label} 01-21 ${value}`, analyte), value).toEqual(read(`${label} ${value}`, analyte));
      expect(read(`${label} ${value}`, analyte), value).toHaveLength(1);
    }
  });

  test('날짜만 있고 값이 없으면 날짜를 검사값으로 읽지 않는다', () => {
    for (const text of ['Hb는 2026-01-21 정상이었다.', 'Hb는 01-21 정상이었다.', 'Hb는 1/21 확인하였다.', 'Hb는 1월 21일에 정상이었다.', 'Hb는 2026-01-21 3일 뒤 재검하였다.', 'Hb 2026-01-21']) {
      expect(read(text, 'Hb'), text).toEqual([]);
      expect(v3(text), text).toEqual([]);
    }
  });

  test('날짜가 없는 기존 입력과 날짜처럼 보이는 범위·값은 그대로 읽는다', () => {
    expect(read('Hb는 13.8 g/dL', 'Hb')).toEqual(['13.8g/dl']);
    expect(read('Hb 13.8 g/dL (01-21)', 'Hb')).toEqual(['13.8g/dl']);
    expect(read('01-21 Hb 13.8 g/dL, 01-24 Hb 13.5 g/dL', 'Hb')).toEqual(['13.8g/dl', '13.5g/dl']);
    expect(read('Hb 12-16 g/dL', 'Hb')).toEqual(['12']);
    expect(read('Hb 8-9로 감소', 'Hb')).toEqual(['8']);
    expect(read('Hb 8-9 2주 유지', 'Hb')).toEqual(['8']);
    expect(read('AST 10/20 U/L', 'AST')).toEqual(['10']);
    expect(read('AST/ALT 10/20 U/L', 'AST')).toEqual(['10u/l']);
    expect(read('AST/ALT 10/20 11/21', 'ALT')).toEqual(['20']);
    expect(read('BP 110/70 120/80', 'BP')).toEqual(['110/70']);
    expect(read('BP 12/21', 'BP')).toEqual(['12/21']);
    expect(read('PLT 20260', 'PLT')).toEqual(['20260']);
    expect(read('ANC 420/µL', 'ANC')).toEqual(['420/ul']);
  });

  test('쌍으로 적은 검사 이름은 빗금 뒤 공백 길이와 관계없이 값을 날짜로 보지 않는다', () => {
    for (const gap of ['', ' ', '   ', ' '.repeat(12)]) {
      expect(read(`AST /${gap}ALT 10/20`, 'AST'), `공백 ${gap.length}`).toEqual(['10']);
      expect(read(`AST /${gap}ALT 10/20`, 'ALT'), `공백 ${gap.length}`).toEqual(['20']);
      expect(read(`AST /${gap}ALT 2026-01-21 10/20 U/L`, 'ALT'), `공백 ${gap.length}`).toEqual(['20u/l']);
    }
  });

  test('날짜 뒤에 단위가 붙은 숫자는 둘째 날짜로 보지 않고, 날짜가 없는 글과 똑같이 읽는다', () => {
    for (const [value, analyte] of [['10/20 U/L', 'AST'], ['10-12 U/L', 'AST'], ['12-16 g/dL', 'Hb']]) {
      for (const day of ['2026-01-21', '01-21', '1월 21일']) expect(read(`${analyte} ${day} ${value}`, analyte), `${day} ${value}`).toEqual(read(`${analyte} ${value}`, analyte));
    }
    expect(read('AST 2026-01-21 01-22 47 U/L', 'AST')).toEqual(['47u/l']);
  });

  test('날짜와 값 사이의 공백이 길어도 값을 검증한다', () => {
    for (const count of [1, 31, 32, 33, 200]) {
      const text = `Hb는 2026-01-21${' '.repeat(count)}8.3 g/dL였다.`;
      expect(read(text, 'Hb'), `공백 ${count}`).toEqual(['8.3g/dl']);
      expect(v3(text).map((item) => item.severity), `공백 ${count}`).toEqual(['error']);
    }
  });

  test('검사 이름과 다른 줄에 있는 날짜 뒤의 값은 그 이름의 근거로 읽지 않는다', () => {
    const spans = [{ spanId: 'S1', rawExcerpt: '추적 검사 Hb\n' }, { spanId: 'S2', rawExcerpt: '2026-01-21 13.8 g/dL' }];
    const entries = buildSourceSpanEntries(spans.map((span) => span.rawExcerpt).join(''), spans);
    expect(entries.get('S1')?.get('Hb') ?? []).toEqual([]);
    expect(read('Hb\n2026-01-21 13.8 g/dL', 'Hb', true)).toEqual([]);
    // 같은 줄이면 그 스팬의 근거다.
    const same = [{ spanId: 'S1', rawExcerpt: 'Hb 2026-01-21 13.8 g/dL\n' }, { spanId: 'S2', rawExcerpt: '이후 외래' }];
    expect(buildSourceSpanEntries(same.map((span) => span.rawExcerpt).join(''), same).get('S1')?.get('Hb')?.map(formatAnalyteEntry)).toEqual(['13.8g/dl']);
  });

  test('값의 위치는 원래 글의 위치 그대로다', () => {
    const text = '검사에서 AST는 2026-01-21 47 U/L로 상승하였다.';
    const [entry] = extractAnalyteEntries(text).get('AST') ?? [];
    expect(text.slice(entry.start, entry.end)).toBe('AST는 2026-01-21 47 U/L');
    expect(entry.raw).toBe('AST는 2026-01-21 47 U/L');
  });
});
