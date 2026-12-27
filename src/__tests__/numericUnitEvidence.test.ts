import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import {
  ALL_UNIT_TAIL_RE,
  analyteAcceptsUnit,
  buildSourceSpanEntries,
  extractAnalyteEntries,
  formatAnalyteEntry,
} from '../domain/verification/numericAnalytes';
import { compileUnitToken, normalizeAnalyteUnit } from '../domain/verification/numericEvidence';

const read = (text: string, analyte: string, isSource = false) =>
  (extractAnalyteEntries(text, isSource).get(analyte) ?? []).map(formatAnalyteEntry);

const checkOpinion = (rawText: string, opinion: string) => {
  const result = verifyNumericFormulationGuard({ rawText, opinion });
  return {
    ok: result.ok,
    needsTargetedRepair: result.needsTargetedRepair,
    items: result.violations.filter((item) => item.code === 'V3' && item.details?.analyte),
  };
};

describe('공용 검사 단위(g / dL, mg/L) 정규화와 일관성', () => {
  test('미판독 화살표 경과의 g / dL과 mg/L은 같은 단위로 대조하고 다른 단위는 error로 차단한다', () => {
    const hbSource = 'Hb 12.1 → 8.3 g / dL';
    const hbWrongUnit = checkOpinion(hbSource, 'Hb 8.3 mg/dL');
    expect(hbWrongUnit.ok).toBe(false);
    expect(hbWrongUnit.needsTargetedRepair).toBe(true);
    expect(hbWrongUnit.items.map((item) => [item.severity, item.details?.reason, item.details?.value])).toEqual([
      ['error', 'contradiction', '8.3mg/dl'],
    ]);

    for (const sameOpinion of ['Hb 8.3 g/dL', 'Hb 8.3 g / dL', 'Hb 8.3']) {
      const res = checkOpinion(hbSource, sameOpinion);
      expect(res.ok, sameOpinion).toBe(true);
      expect(res.needsTargetedRepair, sameOpinion).toBe(false);
      expect(res.items.map((item) => item.severity), sameOpinion).toEqual(['warning']);
    }
    expect(checkOpinion(hbSource, 'Hb 9.1 g/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(hbSource, 'Hb 12.1 g/dL').items).toEqual([]);

    const crpSource = 'CRP 0.5 → 12.4mg/L';
    for (const sameOpinion of ['CRP 12.4mg/L', 'CRP 12.4 mg / L']) {
      const res = checkOpinion(crpSource, sameOpinion);
      expect(res.ok, sameOpinion).toBe(true);
      expect(res.needsTargetedRepair, sameOpinion).toBe(false);
      expect(res.items.map((item) => item.severity), sameOpinion).toEqual(['warning']);
    }
    expect(checkOpinion(crpSource, 'CRP 12.4mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(crpSource, 'CRP 15.0mg/L').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(crpSource, 'CRP 0.5 mg/L').items).toEqual([]);
  });

  test('스팬 기반 검증에서도 동일한 단위 판정을 유지한다', () => {
    const hbText = 'Hb 12.1 → 8.3 g / dL';
    const hbSpans = [{ spanId: 's1', rawExcerpt: hbText }];
    expect(buildSourceSpanEntries(hbText, hbSpans).get('s1')?.get('Hb')?.map(formatAnalyteEntry)).toEqual(['12.1']);
    expect(verifyNumericFormulationGuard({ rawText: hbText, spans: hbSpans, opinion: 'Hb 8.3 mg/dL' }).ok).toBe(false);
    expect(verifyNumericFormulationGuard({ rawText: hbText, spans: hbSpans, opinion: 'Hb 8.3 g/dL' }).ok).toBe(true);

    const crpText = 'CRP 0.5 → 12.4mg/L';
    const crpSpans = [{ spanId: 's1', rawExcerpt: crpText }];
    expect(verifyNumericFormulationGuard({ rawText: crpText, spans: crpSpans, opinion: 'CRP 12.4mg/L' }).ok).toBe(true);
    expect(verifyNumericFormulationGuard({ rawText: crpText, spans: crpSpans, opinion: 'CRP 12.4mg/dL' }).ok).toBe(false);
  });

  test('직접값·날짜 뒤 값·범위·쌍별 검사값에서 g / dL과 mg/L을 일관되게 읽는다', () => {
    expect(read('Hb 8.3 g / dL', 'Hb')).toEqual(['8.3g/dl']);
    expect(read('Hb 8.3 g / dL', 'Hb', true)).toEqual(['8.3g/dl']);
    expect(read('CRP 12.4mg/L', 'CRP')).toEqual(['12.4mg/l']);
    expect(read('CRP 12.4 mg / L', 'CRP', true)).toEqual(['12.4mg/l']);
    expect(read('CRP는 01-21 12.4mg/L', 'CRP', true)).toEqual(['12.4mg/l']);
    expect(read('Hb는 2026-01-21 8.3 g / dL', 'Hb', true)).toEqual(['8.3g/dl']);
    expect(read('CRP 0.5~12.4 mg / L', 'CRP', true)).toEqual(['0.5~12.4mg/l']);
    expect(read('AST/ALT 30/31 U / L', 'AST', true)).toEqual(['30u/l']);
    expect(read('AST/ALT 30/31 U / L', 'ALT', true)).toEqual(['31u/l']);

    expect(checkOpinion('Hb 8.3 g / dL', 'Hb 8.3 g/dL').items).toEqual([]);
    expect(checkOpinion('Hb 8.3 g / dL', 'Hb 8.3 mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion('CRP 12.4 mg/L', 'CRP 12.4 mg / L').items).toEqual([]);
    expect(checkOpinion('CRP 12.4 mg/L', 'CRP 12.4 mg/dL').items.map((item) => item.severity)).toEqual(['error']);
  });

  test('탭·파이프 표와 참고범위 표에서도 g / dL과 mg/L을 읽고 다른 단위는 차단한다', () => {
    const tabTable = [
      '검사명\t단위\t2026-01-21',
      'Hb\tg / dL\t8.3',
      'CRP\tmg / L\t12.4',
    ].join('\n');
    expect(checkOpinion(tabTable, 'Hb 8.3 g/dL, CRP 12.4mg/L').items).toEqual([]);
    expect(checkOpinion(tabTable, 'Hb 8.3 mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(tabTable, 'CRP 12.4 mg/dL').items.map((item) => item.severity)).toEqual(['error']);

    const pipeTable = [
      '| 검사명 | 단위 | 2026-01-21 |',
      '| --- | --- | --- |',
      '| Hb | g / dL | 8.3 |',
      '| CRP | mg/L | 12.4 |',
    ].join('\n');
    expect(checkOpinion(pipeTable, 'Hb 8.3 g / dL, CRP 12.4 mg / L').items).toEqual([]);
    expect(checkOpinion(pipeTable, 'Hb 8.3 mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(pipeTable, 'CRP 12.4 mg/dL').items.map((item) => item.severity)).toEqual(['error']);

    const rangeTable = [
      '검사명\t참고치\t결과',
      'CRP\t0~5 mg/L\t12.4 mg / L',
    ].join('\n');
    expect(checkOpinion(rangeTable, 'CRP 12.4mg/L').items).toEqual([]);
    expect(checkOpinion(rangeTable, 'CRP 12.4mg/dL').items.map((item) => item.severity)).toEqual(['error']);

    const flaggedRangeTable = [
      '검사명\t참고치\t결과',
      'CRP\t0~5 mg / L\t12.4 mg / L (H)',
      'AST\t0~40 U / L\t52 U / L H',
      'ALT\t0~40 U / L\t31 U / L L',
      'WBC\t4~10\t3.2 L',
      'Hb\t12~16\t17.1 H',
      'GGT\t0~60 U / L\t88 U / L (H)*',
      'ALP\t0~120 U / L\t140 U / L ***',
      'CK\t0~200 U / L\t250 U / L H*',
    ].join('\n');
    expect(checkOpinion(flaggedRangeTable, 'CRP 12.4mg/L, AST 52U/L, ALT 31U/L, WBC 3.2, Hb 17.1, GGT 88U/L, ALP 140U/L, CK 250U/L').items).toEqual([]);
    expect(checkOpinion(flaggedRangeTable, 'CRP 12.4mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    expect(checkOpinion(flaggedRangeTable, 'AST 52mg/dL').items.map((item) => item.severity)).toEqual(['error']);
  });

  test('단위는 줄을 넘거나 두 칸에 나뉘지 않으며, 표의 다음 칸에 온전히 적힌 단위는 읽는다', () => {
    for (const [text, analyte, expected] of [
      ['Hb 12.1\ng/dL', 'Hb', '12.1'],
      ['Hb 12.1\r\ng/dL', 'Hb', '12.1'],
      ['Hb 12.1\tg/dL', 'Hb', '12.1g/dl'],
      ['Hb 12.1 g\n/ dL', 'Hb', '12.1'],
      ['Hb 12.1 g/\ndL', 'Hb', '12.1'],
      ['Hb 12.1 g\t/\tdL', 'Hb', '12.1'],
      ['CRP 12.4\nmg/L', 'CRP', '12.4'],
      ['CRP 12.4\tmg/L', 'CRP', '12.4mg/l'],
      ['CRP 12.4 mg\n/L', 'CRP', '12.4'],
      ['CRP 12.4 mg/\tL', 'CRP', '12.4'],
    ] as const) {
      expect(read(text, analyte), JSON.stringify(text)).toEqual([expected]);
      expect(read(text, analyte, true), JSON.stringify(text)).toEqual([expected]);
    }

    expect(ALL_UNIT_TAIL_RE.test('\ng/dL')).toBe(false);
    expect(ALL_UNIT_TAIL_RE.test('\tg/dL')).toBe(false);
    expect(ALL_UNIT_TAIL_RE.test('\nmg/L')).toBe(false);
    expect(ALL_UNIT_TAIL_RE.test('\tmg/L')).toBe(false);
    expect(analyteAcceptsUnit('Hb', 'g\n/dL')).toBe(false);
    expect(analyteAcceptsUnit('Hb', 'g\t/dL')).toBe(false);
    expect(analyteAcceptsUnit('eGFR', 'mL/min/1.73\tm2')).toBe(false);
    expect(new RegExp(`^${compileUnitToken('mL/min/1.73m2')}$`, 'i').test('mL/min/1.73\nm²')).toBe(false);
  });

  test('단위가 없거나 시각·회차인 숫자는 검사값 근거로 인정하지 않는다', () => {
    expect(analyteAcceptsUnit('Hb', '')).toBe(false);
    expect(analyteAcceptsUnit('CRP', '')).toBe(false);
    expect(analyteAcceptsUnit('Hb', '회')).toBe(false);
    expect(analyteAcceptsUnit('CRP', '시')).toBe(false);
    expect(read('CRP 09:30 2회', 'CRP', true)).toEqual([]);

    const crpWithClockAndCount = 'CRP 0.5 → 12.4mg/L (09:30, 2회 측정)';
    for (const bad of ['CRP 30 mg/L', 'CRP 9 mg/L', 'CRP 2 mg/L']) {
      expect(checkOpinion(crpWithClockAndCount, bad).items.map((item) => item.severity), bad).toEqual(['error']);
    }

    const hbWithClockAndCount = 'Hb 12.1 → 8.3 g / dL, 14:20 3차 확인';
    for (const bad of ['Hb 20 g/dL', 'Hb 3 g/dL']) {
      expect(checkOpinion(hbWithClockAndCount, bad).items.map((item) => item.severity), bad).toEqual(['error']);
    }
    expect(checkOpinion('Hb 12.1 (09:30)', 'Hb 30').items.map((item) => item.severity)).toEqual(['error']);
  });

  test('기존 허용 단위와 정규화 결과를 보존한다', () => {
    const cases: ReadonlyArray<[string, string]> = [
      ['/µL', '/ul'],
      ['/uL', '/ul'],
      ['/μL', '/ul'],
      ['/mm3', '/ul'],
      ['/mm³', '/ul'],
      ['/ mm³', '/ul'],
      ['U/L', 'u/l'],
      ['IU/L', 'u/l'],
      ['IU / L', 'u/l'],
      ['µg/L', 'mcg/l'],
      ['ug/L', 'mcg/l'],
      ['µg / L', 'mcg/l'],
      ['mg / dL', 'mg/dl'],
      ['g / dL', 'g/dl'],
      ['mg / L', 'mg/l'],
      ['ng / mL', 'ng/ml'],
      ['mEq / L', 'meq/l'],
      ['mmol / L', 'mmol/l'],
      ['µmol / L', 'umol/l'],
      ['umol / L', 'umol/l'],
      ['mmHg', 'mmhg'],
      ['bpm', 'bpm'],
      ['%', '%'],
      ['℃', '°c'],
      ['°C', '°c'],
      ['도', '°c'],
      ['mL / min', 'ml/min'],
      ['mL / 분', 'ml/min'],
      ['mL / min / 1.73 m²', 'ml/min/1.73m2'],
      ['mL/min/1.73㎡', 'ml/min/1.73m2'],
    ];
    for (const [raw, expected] of cases) {
      expect(normalizeAnalyteUnit(raw), raw).toBe(expected);
    }

    expect(checkOpinion('ANC 1,500 / mm³', 'ANC 1,500/µL').items).toEqual([]);
    expect(checkOpinion('AST 45 IU / L', 'AST 45 U/L').items).toEqual([]);
    expect(checkOpinion('eGFR 58 mL / min / 1.73 m²', 'eGFR 58 mL/min/1.73m2').items).toEqual([]);
  });

  test('무관한 합성 문구를 바꾸거나 원문에 해당 검사가 없을 때도 판정이 유지된다', () => {
    const wrappers: ReadonlyArray<[string, string]> = [
      ['', ''],
      ['합성 상담 메모: 휴식 후 관찰하였다.\n', '\n수면은 양호하였다.'],
      ['가상 기록상 식사는 보통이었다.\n', '\n다른 이상 호소는 없었다.'],
    ];
    for (const [prefix, suffix] of wrappers) {
      expect(checkOpinion(`${prefix}Hb 12.1 → 8.3 g / dL${suffix}`, 'Hb 8.3 mg/dL').items.map((item) => item.severity)).toEqual(['error']);
      expect(checkOpinion(`${prefix}Hb 12.1 → 8.3 g / dL${suffix}`, 'Hb 8.3 g/dL').items.map((item) => item.severity)).toEqual(['warning']);
      expect(checkOpinion(`${prefix}CRP 0.5 → 12.4mg/L${suffix}`, 'CRP 12.4mg/L').items.map((item) => item.severity)).toEqual(['warning']);
      expect(checkOpinion(`${prefix}CRP 0.5 → 12.4mg/L${suffix}`, 'CRP 12.4mg/dL').items.map((item) => item.severity)).toEqual(['error']);
    }

    const missing = checkOpinion('체온 37.1℃ 유지 중', 'CRP 12.4mg/L');
    expect(missing.ok).toBe(true);
    expect(missing.items.map((item) => [item.severity, item.details?.reason])).toEqual([['warning', 'missing_evidence']]);
  });
});
