import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const errorsOf = (rawText: string, opinion: string) =>
  verifyNumericFormulationGuard({ rawText, opinion }).violations.filter((v) => v.severity === 'error');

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
  test('숫자에 붙여 써도 띄어 쓴 것과 똑같이 막지 않고, 없는 숫자는 막는다 (무작위 단위 90개)', () => {
    const rng = mulberry32(20261228);
    const letters = 'bcfjnpqrvwyz';
    const word = (length: number) => Array.from({ length }, () => letters[Math.floor(rng() * letters.length)]).join('');
    for (let i = 0; i < 90; i += 1) {
      const unit = [word(2 + Math.floor(rng() * 3)), `${word(2)}/${word(2)}`, `/${word(3)}`][i % 3];
      for (const written of [`12.4${unit}`, `12.4 ${unit}`]) {
        expect(errorsOf(`CRP 0.5 → ${written}`, 'CRP 12.4'), written).toEqual([]);
        expect(errorsOf(`CRP 0.5 → ${written}`, `CRP ${written}`), written).toEqual([]);
        expect(errorsOf(`CRP 0.5 → ${written}`, 'CRP 21.4'), written).toHaveLength(1);
      }
    }
  });

  test('용량으로 읽은 숫자, 횟수·시각, 10의 거듭제곱의 지수는 검사값이 아니다', () => {
    expect(errorsOf('Hb 12.1, 가상제 5mg 투여', 'Hb 5 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 9시 채혈 예정', 'Hb 9 g/dL')).toHaveLength(1);
    expect(errorsOf('Hb 12.1, 3회 측정', 'Hb 3 g/dL')).toHaveLength(1);
    expect(errorsOf('WBC 3.1 → 5.2x10^9/L', 'WBC 5.2')).toEqual([]);
    expect(errorsOf('WBC 3.1 → 5.2x10^9/L', 'WBC 9')).toHaveLength(1);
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
