import { describe, expect, test } from 'vitest';
import { isClockNumberSpan } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const check = (rawText: string, opinion: string) =>
  verifyNumericFormulationGuard({ rawText, opinion });

const errorsOf = (rawText: string, opinion: string) =>
  check(rawText, opinion).violations.filter((v) => v.severity === 'error');

const expectSingleWarning = (rawText: string, opinion: string, label?: string) => {
  const result = check(rawText, opinion);
  expect(result.violations, label).toHaveLength(1);
  expect(result.violations[0].severity, label).toBe('warning');
  expect(result.violations.some((v) => v.severity === 'error'), label).toBe(false);
};

const isClockToken = (text: string, token: string) => {
  const start = text.indexOf(token);
  return isClockNumberSpan(text, start, start + token.length);
};

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

describe('처음 보는 단위', () => {
  test('숫자에 붙여 써도 띄어 쓴 것과 똑같이 warning 1건만 남기고, 없는 숫자는 막는다 (무작위 단위 90개)', () => {
    const rng = mulberry32(20261228);
    const letters = 'bcfjnpqrvwyz';
    const word = (length: number) => Array.from({ length }, () => letters[Math.floor(rng() * letters.length)]).join('');
    for (let i = 0; i < 90; i += 1) {
      const unit = [word(2 + Math.floor(rng() * 3)), `${word(2)}/${word(2)}`, `/${word(3)}`][i % 3];
      for (const written of [`12.4${unit}`, `12.4 ${unit}`]) {
        expectSingleWarning(`CRP 0.5 → ${written}`, 'CRP 12.4', written);
        expectSingleWarning(`CRP 0.5 → ${written}`, `CRP ${written}`, written);
        expect(errorsOf(`CRP 0.5 → ${written}`, 'CRP 21.4'), written).toHaveLength(1);
      }
    }
    for (const written of ['12.4bcf', '12.4 bcf']) {
      expectSingleWarning(`CRP 0.5 → ${written}`, 'CRP 12.4', written);
    }
    expectSingleWarning('CRP 0.5 → 12.4bcf', 'CRP 12.4pqr', 'unregistered-mismatch');
  });

  test('알려진 단위의 정상 일치와 단위 모순은 기존처럼 구분한다', () => {
    expect(check('CRP 12.4 mg/L', 'CRP 12.4 mg/L').violations).toEqual([]);
    expect(errorsOf('CRP 12.4 mg/L', 'CRP 12.4 g/dL')).toHaveLength(1);
    expectSingleWarning('CRP 0.5 → 12.4 mg/L', 'CRP 12.4 mg/L');
    expect(errorsOf('CRP 0.5 → 12.4 mg/L', 'CRP 12.4 g/dL')).toHaveLength(1);
  });

  test('용량으로 읽은 숫자, 횟수·시각(12시간제 AM/PM 포함), 10의 거듭제곱의 지수는 검사값이 아니다', () => {
    expect(errorsOf('Hb 12.1, 가상제 5mg 투여', 'Hb 5 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9시 채혈 예정', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9am 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9 am 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9AM 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 09am 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9 a.m. 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 12 PM 채혈', 'Hb 12 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9am-11am 채혈', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9am-11am 채혈', 'Hb 11 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 3회 측정', 'Hb 3 g/dL')).toHaveLength(1);
    expect(errorsOf('WBC 3.1 → 5.2x10^9/L', 'WBC 5.2')).toEqual([]);
    expect(errorsOf('WBC 3.1 → 5.2x10^9/L', 'WBC 9')).toHaveLength(1);
  });

  test('am/pm으로 시작하는 영문 단위나 비표준 시각·단어 일부는 시각으로 제외하지 않는다', () => {
    expectSingleWarning('CRP 0.5 → 9amp', 'CRP 9');
    expectSingleWarning('CRP 0.5 → 9 amol', 'CRP 9');
    expectSingleWarning('CRP 0.5 → 9pmol/L', 'CRP 9');
    expectSingleWarning('CRP 0.5 → 9 am/L', 'CRP 9');
    expectSingleWarning('CRP 0.5 → 13am', 'CRP 13');
    expectSingleWarning('CRP 0.5 → 12.4am', 'CRP 12.4');

    expect(isClockToken('Hb 12.1, 9am 채혈', '9')).toBe(true);
    expect(isClockToken('Hb 12.1, 9am채혈', '9')).toBe(true);
    expect(isClockToken('Hb 12.1, 9am/3pm', '9')).toBe(true);
    expect(isClockToken('Hb 12.1, 08:30', '08')).toBe(true);
    expect(isClockToken('Hb 12.1, foo9am', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 1.9am', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 0am', '0')).toBe(false);
    expect(isClockToken('Hb 12.1, 13am', '13')).toBe(false);
    expect(isClockToken('Hb 12.1, 9\tam', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 9\nam', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 9amp', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 9 amol', '9')).toBe(false);
    expect(isClockToken('Hb 12.1, 9 am/L', '9')).toBe(false);
  });

  test('표에서 다음 칸에 적힌 단위도 읽어 다른 단위를 막는다', () => {
    for (const unit of ['g/dL', 'g / dL']) {
      const table = `검사\t결과\t단위\nHb\t8.3\t${unit}\nAST\t45\tU/L`;
      expect(errorsOf(table, 'Hb 8.3 g/dL, AST 45 U/L'), unit).toEqual([]);
      expect(errorsOf(table, 'Hb 8.3 mg/dL'), unit).toHaveLength(1);
    }
    expect(errorsOf('Hb 8.3\nU/L 단위 안내', 'Hb 8.3 g/dL')).toEqual([]);
  });
});
