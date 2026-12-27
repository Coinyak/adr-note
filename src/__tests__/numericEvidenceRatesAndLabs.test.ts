import { describe, expect, test } from 'vitest';
import {
  buildAnalyteMap,
  buildSourceSpanEntries,
  extractAnalyteEntries,
  pairedAnalyteRangesIn,
} from '../domain/verification/numericAnalytes';
import {
  deriveKnownDrugs,
  formulationClaimsIn,
  formulationMentionsIn,
  hasConflictingDosageForm,
  normalizeNumberToken,
} from '../domain/verification/numericEvidence';
import { canonicalModifiers, drugIdentityKey } from '../domain/verification/drugIdentity';
import { fieldContainsNumericViolation, verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const analyteValues = (text: string, isSource = true) =>
  Object.fromEntries(
    [...extractAnalyteEntries(text, isSource).entries()].map(([key, list]) => [
      key,
      list.map((entry) => `${entry.comparator}${entry.value}${entry.unit}`),
    ]),
  );

const dosageViolations = (rawText: string, opinion: string, knownDrugs: string[] = []) =>
  verifyNumericFormulationGuard({ rawText, opinion, knownDrugs }).violations
    .filter((item) => item.details?.reason === 'dosage')
    .map((item) => `${item.severity}:${item.details?.value}`);

const v3Errors = (rawText: string, opinion: string, knownDrugs: string[] = []) =>
  verifyNumericFormulationGuard({ rawText, opinion, knownDrugs }).violations
    .filter((item) => item.severity === 'error');

describe('BUN 및 eGFR 추출과 단위 없는 표 비교', () => {
  test('BUN/eGFR 표기와 한글 별칭을 추출하고 단위 없는 표와 비교한다', () => {
    const table = '항목\t2026-05-01\nBUN\t18\neGFR\t45';
    expect(analyteValues(table, true)).toEqual({ BUN: ['18'], eGFR: ['45'] });

    expect(v3Errors(table, 'BUN 18 mg/dL, eGFR 45 mL/min으로 확인되었다.')).toEqual([]);
    expect(v3Errors(table, 'BUN 18 mg/dL, eGFR 45 mL/min/1.73m²였다.')).toEqual([]);
    expect(v3Errors('혈액요소질소 20 mg/dL, 사구체여과율 62 mL/min/1.73㎡.', 'BUN 20 mg/dL, eGFR 62 mL/min/1.73m2.')).toEqual([]);
    // GFR 단독은 eGFR로 확장하지 않고, 면적 보정 단위가 둘 다 명시되면 구별한다
    expect(analyteValues('GFR 55 mL/min', true)).toEqual({});
    expect(v3Errors('eGFR 45 mL/min', 'eGFR 45 mL/min/1.73m²').map((v) => v.details?.analyte)).toEqual(['eGFR']);

    // 숫자만 바꾼 반례
    expect(v3Errors(table, 'BUN 28 mg/dL 확인.').map((v) => v.details?.analyte)).toEqual(['BUN']);
    expect(v3Errors(table, 'eGFR 55 mL/min 확인.').map((v) => v.details?.analyte)).toEqual(['eGFR']);

    // 무관 문구 변형에서도 판정 동일
    for (const wrapper of ['참고로 경과 관찰 중 ', '외래 방문 시 별도 불편 없었고 ']) {
      expect(v3Errors(table, `${wrapper}eGFR 45 mL/min이었다.`)).toEqual([]);
      expect(v3Errors(table, `${wrapper}eGFR 55 mL/min이었다.`).map((v) => v.details?.analyte)).toEqual(['eGFR']);
    }
  });

  test('eGFR mL/min은 해당 검사 범위만 용량에서 제외하고 주변 약 용량은 보존한다', () => {
    const source = 'eGFR 45 mL/min 확인 후 생리식염수 100 mL 투여함.';
    expect(dosageViolations(source, 'eGFR 45 mL/min, 생리식염수 100 mL 투여하였다.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(source, '합성약 A 45 mL 투여하였다.', ['합성약 A', '생리식염수'])).toEqual(['error:45ml']);
    expect(dosageViolations(source, '생리식염수 200 mL 투여하였다.', ['생리식염수'])).toEqual(['warning:200ml']);
    expect(v3Errors(source, 'eGFR 45 mL/min 확인.')).toEqual([]);
    expect(v3Errors(source, 'eGFR 46 mL/min 확인.').map((v) => v.details?.analyte)).toEqual(['eGFR']);
    // 슬래시 양쪽 공백이 있는 eGFR 표기도 용량/속도에서 제외한다
    const spacedSource = 'eGFR 30 mL / min 확인 후 생리식염수 100 mL 투여함.';
    expect(dosageViolations(spacedSource, 'eGFR 30 mL / min, 생리식염수 100 mL 투여.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(spacedSource, '합성약 A 30 mL/min 투여.', ['합성약 A', '생리식염수'])).toEqual(['error:1800ml/hr']);
    expect(dosageViolations(spacedSource, '합성약 A 1800 mL/hr 투여.', ['합성약 A', '생리식염수'])).toEqual(['error:1800ml/hr']);
    expect(analyteValues(spacedSource, true).eGFR).toEqual(['30ml/min']);
  });
});

describe('슬래시 묶음 검사 추출 및 부분 억제', () => {
  test('전체가 알려진 이름이고 값 개수가 일치할 때만 순서대로 매핑한다', () => {
    expect(analyteValues('AST/ALT/ALP 30/40/80 U/L')).toEqual({
      AST: ['30u/l'],
      ALT: ['40u/l'],
      ALP: ['80u/l'],
    });
    expect(analyteValues('BUN/Cr/eGFR 18/1.1/72')).toEqual({
      BUN: ['18'],
      Cr: ['1.1'],
      eGFR: ['72'],
    });
    // 기존 2항목 쌍, BP, 날짜 보존
    expect(analyteValues('BP 120/80, AST/ALT 30/31 IU, 2026-04-21 Hb 13.8 g/dL')).toEqual({
      BP: ['120/80'],
      AST: ['30'],
      ALT: ['31'],
      Hb: ['13.8g/dl'],
    });
    expect(v3Errors('AST/ALT/ALP 30/40/80 U/L', 'AST 30 U/L, ALT 40 U/L, ALP 80 U/L.')).toEqual([]);
    expect(v3Errors('AST/ALT/ALP 30/40/80 U/L', 'AST 40 U/L.')).toHaveLength(1);
  });

  test('미상 이름·부족·초과·ratio는 해당 범위만 재해석을 막고 주변 검사·용량을 보존한다', () => {
    const cases: Array<{ text: string; expected: Record<string, string[]>; doseOk: string }> = [
      { text: 'FOO/ALT 10/40 U/L, Cr 1.1 mg/dL, 합성약 A 50mg 투여.', expected: { Cr: ['1.1mg/dl'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'AST/LDH/ALT 30/250/40 U/L, WBC 5000 /uL, 합성약 A 50mg 투여.', expected: { WBC: ['5000/ul'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'AST/ALT/ALP 30/40 U/L, Cr 1.2 mg/dL, 합성약 A 50mg 투여.', expected: { Cr: ['1.2mg/dl'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'AST/ALT 30/40/50 U/L, Cr 1.3 mg/dL, 합성약 A 50mg 투여.', expected: { Cr: ['1.3mg/dl'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'BUN/Cr ratio 18, Cr 1.4 mg/dL, 합성약 A 50mg 투여.', expected: { Cr: ['1.4mg/dl'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'BUN/Cr 비율 16.5, eGFR 52 mL/min, 합성약 A 50mg 투여.', expected: { eGFR: ['52ml/min'] }, doseOk: '합성약 A 50mg 투여.' },
      { text: 'AST/ALT 30/40/50 IU, 합성약 A 50mg 투여.', expected: {}, doseOk: '합성약 A 50mg 투여.' },
    ];
    for (const { text, expected, doseOk } of cases) {
      expect(analyteValues(text), text).toEqual(expected);
      expect(dosageViolations(text, doseOk, ['합성약 A']), text).toEqual([]);
      expect(pairedAnalyteRangesIn(text).length, text).toBeGreaterThan(0);
    }
    // 억제된 슬래시 묶음의 IU가 용량으로 오인되어 근거가 되지 않도록 확인
    expect(dosageViolations('AST/ALT 30/40/50 IU, 합성약 A 20mg 투여.', '합성약 A 50 IU 투여.', ['합성약 A'])).toEqual(['error:50iu']);
    // 한글/영문 미상 단일값·조사 결합·후행 ratio·인접 정상 검사 보존
    expect(analyteValues('X/ALT 15, Cr 1.1 mg/dL')).toEqual({ Cr: ['1.1mg/dl'] });
    expect(analyteValues('미상/ALT 15 IU, Cr 1.2 mg/dL')).toEqual({ Cr: ['1.2mg/dl'] });
    expect(dosageViolations('미상/ALT 15 IU, 합성약 A 20mg 투여.', '합성약 A 15 IU 투여.', ['합성약 A'])).toEqual(['error:15iu']);
    expect(analyteValues('발진/CRP 12 mg/L, Cr 1.3 mg/dL')).toEqual({ Cr: ['1.3mg/dl'] });
    expect(analyteValues('AST/ALT는 15/20')).toEqual({ AST: ['15'], ALT: ['20'] });
    expect(analyteValues('AST/ALT 15/20 ratio, Cr 1.4 mg/dL')).toEqual({ Cr: ['1.4mg/dl'] });
    // 단일 복합 혈압(BP) 보존 및 주변 묶음 검증 유지
    expect(analyteValues('저혈압/BP 80/50')).toEqual({ BP: ['80/50'] });
    expect(analyteValues('BP 80/50')).toEqual({ BP: ['80/50'] });
    expect(analyteValues('BP/HR 120/80/75')).toEqual({});
    // 복합제 약물 표기(제형 약어 CR) 오억제 방지 및 일반 미상 검사 묶음+mg 차단
    expect(dosageViolations('합성약 CR/ZZ 30/50mg 복용.', '합성약 CR/ZZ 99/99mg 복용.', ['합성약 CR/ZZ'])).toEqual(['error:99/99mg']);
    expect(analyteValues('합성약 CR/ZZ 30/50mg 복용.')).toEqual({});
    expect(dosageViolations('합성약 ZZ/CR 30/50mg 복용.', '합성약 ZZ/CR 99/99mg 복용.', ['합성약 ZZ/CR'])).toEqual(['error:99/99mg']);
    expect(analyteValues('합성약 ZZ/CR 30/50mg 복용.')).toEqual({});
    expect(analyteValues('AST/미상/ALT 9/8/7 mg, 합성약 A 50mg 투여.')).toEqual({});
    expect(dosageViolations('AST/미상/ALT 9/8/7 mg, 합성약 A 50mg 투여.', '합성약 A 50mg 투여.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations('AST/미상/ALT 9/8/7 mg, 합성약 A 50mg 투여.', '합성약 A 7mg 투여.', ['합성약 A'])).toEqual(['error:7mg']);
    expect(dosageViolations('AST/FOO 30/50mg, 합성약 A 50mg 투여.', '합성약 A 50/30mg 투여.', ['합성약 A'])).toEqual(['error:50/30mg']);
  });
});

describe('실제 주입속도 시간분모 보존 및 환산 비교', () => {
  test('같은 속도의 환산은 인정하고 다른 속도나 시간분모 누락·추가는 배수 경고 없이 차단한다', () => {
    const source = '생리식염수 120 mL/hr 주입, 합성약 A 1 g/hr 점적, 합성약 B 500 mcg/min 지속 주입.';
    // 동등 환산 인정
    expect(dosageViolations(source, '생리식염수 2 mL/min 주입.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(source, '생리식염수 120 mL/시간으로 주입.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(source, '합성약 A 1000 mg/h 점적.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations(source, '합성약 B 30 mg/hr 지속 주입.', ['합성약 B'])).toEqual([]);
    expect(dosageViolations('합성약 B 0.5 mg/분 주입.', '합성약 B 30 mg/hr 주입.', ['합성약 B'])).toEqual([]);

    // 다른 속도는 2배/0.5배여도 경고(계산값)가 아니라 error로 차단한다
    for (const bad of [
      '생리식염수 240 mL/hr 주입.',
      '생리식염수 60 mL/hr 주입.',
      '생리식염수 121 mL/hr 주입.',
      '생리식염수 3 mL/min 주입.',
      '생리식염수 120 mL 주입.',
      '생리식염수 120 mL/min 주입.',
    ]) {
      const found = dosageViolations(source, bad, ['생리식염수']);
      expect(found.length, bad).toBe(1);
      expect(found[0], bad).toMatch(/^error:/);
    }

    // 무관 문구 변형
    expect(dosageViolations(`병실 안정 중 ${source}`, '모니터링 유지하며 생리식염수 2 mL/min 주입.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(`병실 안정 중 ${source}`, '모니터링 유지하며 생리식염수 240 mL/hr 주입.', ['생리식염수'])).toEqual(['error:240ml/hr']);

    // U/hr, U/min(슬래시 붙임 포함) 검증 및 U/L 제외 유지
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 1 U/min 주입.', ['인슐린'])).toEqual([]);
    expect(dosageViolations('인슐린 60U/hr 지속 주입.', '인슐린 60 IU/시간 주입.', ['인슐린'])).toEqual([]);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 120 U/hr 주입.', ['인슐린'])).toEqual(['error:120iu/hr']);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 2 U/min 주입.', ['인슐린'])).toEqual(['error:120iu/hr']);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 60 U 주입.', ['인슐린'])).toEqual(['error:60iu']);
    expect(dosageViolations('AST 10 U/L, ALT 20U/L.', '합성약 A 10 U 투여.', ['합성약 A'])).toEqual(['error:10iu']);
    expect(dosageViolations('생리식염수 120 mL/hr 주입.', '생리식염수 120.0001 mL/hr 주입.', ['생리식염수'])).toEqual(['error:120.0001ml/hr']);

    // 일반 용량 및 배수 경고 규칙은 유지된다
    expect(dosageViolations('합성약 A 40mg/day 복용.', '합성약 A 40mg/day 복용.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations('합성약 A 40mg/day 복용.', '합성약 A 40mg 복용.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations('합성약 A 650mg 2정 복용.', '합성약 A 1300mg 복용.', ['합성약 A'])).toEqual(['warning:1300mg']);
    expect(dosageViolations('생리식염수 100 mL 투여.', '생리식염수 100 mL/hr 투여.', ['생리식염수'])).toEqual(['error:100ml/hr']);
  });

  test('fieldContainsNumericViolation이 환산 표기된 위반 주입속도 토큰을 동일하게 감지한다', () => {
    expect(fieldContainsNumericViolation('생리식염수 240 mL/h 주입', { reason: 'dosage', value: '240ml/hr' })).toBe(true);
    expect(fieldContainsNumericViolation('생리식염수 240 mL/시간 주입', { reason: 'dosage', value: '240ml/hr' })).toBe(true);
    expect(fieldContainsNumericViolation('생리식염수 240 mL 주입', { reason: 'dosage', value: '240ml/hr' })).toBe(false);
    expect(fieldContainsNumericViolation('생리식염수 120 mL/h 주입', { reason: 'dosage', value: '240ml/hr' })).toBe(false);
    // eGFR·억제된 슬래시 묶음 제외, 단독 U·주입속도·복합제 유지
    expect(fieldContainsNumericViolation('eGFR 42 mL/min', { reason: 'dosage', value: '2520ml/hr' })).toBe(false);
    expect(fieldContainsNumericViolation('eGFR 42 mL / min', { reason: 'dosage', value: '2520ml/hr' })).toBe(false);
    expect(fieldContainsNumericViolation('미상/ALT 15 IU', { reason: 'dosage', value: '15iu' })).toBe(false);
    expect(fieldContainsNumericViolation('AST/ALT 30/40/50 IU', { reason: 'dosage', value: '50iu' })).toBe(false);
    expect(fieldContainsNumericViolation('인슐린 2 U/min 주입', { reason: 'dosage', value: '120iu/hr' })).toBe(true);
    expect(fieldContainsNumericViolation('인슐린 10 U', { reason: 'dosage', value: '10iu' })).toBe(true);
    expect(fieldContainsNumericViolation('합성약 CR/ZZ 30/50mg', { reason: 'dosage', value: '30/50mg' })).toBe(true);
    expect(fieldContainsNumericViolation('AST 10 U/L', { reason: 'dosage', value: '10iu' })).toBe(false);
  });
});

describe('공백 천단위 파싱과 부등호·조사·원문 위치 유지', () => {
  test('단일 셀과 명확한 산문에서 공백 천단위를 읽고 원문 위치를 유지한다', () => {
    expect(normalizeNumberToken('1 200')).toBe('1200');
    expect(normalizeNumberToken('12 345 678')).toBe('12345678');

    const prose = '초기 기록상 ANC < 1 200/µL이었고, CK 1 500을 초과하였다.';
    const map = extractAnalyteEntries(prose, true);
    const anc = map.get('ANC')![0];
    const ck = map.get('CK')![0];
    expect(anc).toMatchObject({ value: '1200', comparator: '<', unit: '/ul' });
    expect(prose.slice(anc.start, anc.end)).toBe('ANC < 1 200/µL');
    expect(ck).toMatchObject({ value: '1500', comparator: '>', unit: '' });
    expect(prose.slice(ck.start, ck.end)).toBe('CK 1 500을 초과');

    const table = '항목\t2026-05-01\nANC\t< 1 200\nWBC\t1 234';
    expect(analyteValues(table, true)).toEqual({ ANC: ['<1200'], WBC: ['1234'] });
    expect(v3Errors(table, 'ANC < 1,200/µL, WBC 1234 확인.')).toEqual([]);
    expect(v3Errors(table, 'ANC < 1 300/µL 확인.')).toHaveLength(1);

    // 모호하게 나열된 단일 공백 숫자열 및 날짜·단위 경계는 병합하지 않는다
    expect(analyteValues('ANC 1 200 50', true)).toEqual({});
    expect(analyteValues('ANC 30 1 200', true)).toEqual({});
    expect(analyteValues('AST 10 2026-07-08', true)).toEqual({ AST: ['10'] });
    expect(analyteValues('ANC 1 2345', true)).toEqual({});
    expect(analyteValues('AST 30 500mg', true)).toEqual({ AST: ['30'] });
    expect(analyteValues('AST 30 1000 mg', true)).toEqual({ AST: ['30'] });
    expect(analyteValues('Hb 13.8 20260501', true)).toEqual({ Hb: ['13.8'] });
    expect(dosageViolations('AST 30 500mg 복용.', '합성약 A 500mg 복용.', ['합성약 A'])).toEqual([]);

    // 스팬 오프셋 매핑 유지
    const spanText = '외래 방문. ANC는 1 200/µL로 확인됨.';
    const bySpan = buildSourceSpanEntries(spanText, [{ spanId: 'S1', rawExcerpt: spanText }]);
    expect(bySpan.get('S1')?.get('ANC')?.[0]).toMatchObject({ value: '1200', unit: '/ul' });
  });
});

describe('상대배수 제외 및 앞 실제 값 보존', () => {
  test('원문과 의견 양쪽에서 배수 표기를 절대측정값에서 제외하고 앞 실제 값은 보존한다', () => {
    const source = 'AST 120 U/L (정상의 3배), ALT 5×ULN 상승, Cr 1.8 mg/dL로 기저치의 1.5배 상승, CK 2-fold.';
    const srcMap = buildAnalyteMap(source);
    expect([...srcMap.entries()].map(([k, v]) => [k, v.map((e) => `${e.value}${e.unit}`)])).toEqual([
      ['AST', ['120u/l']],
      ['Cr', ['1.8mg/dl']],
    ]);

    expect(v3Errors(source, 'AST 120 U/L로 정상의 3배, Cr 1.8 mg/dL로 기저치 대비 1.5배 상승하였다.')).toEqual([]);
    // 배수 표기가 근거가 되어 절대값 3 U/L·5 U/L를 통과시키지 않아야 한다 (의견은 missing_evidence 경고, 상세내용은 error)
    const missingAst = verifyNumericFormulationGuard({ rawText: 'AST 3배 상승, Cr 1.5배 상승.', opinion: 'AST 3 U/L 확인.' }).violations;
    expect(missingAst.map((v) => `${v.severity}:${v.details?.reason}:${v.details?.analyte}`)).toEqual(['warning:missing_evidence:AST']);
    expect(verifyNumericFormulationGuard({ rawText: 'AST 3배 상승, Cr 1.5배 상승.', detail: 'AST 3 U/L 확인.' }).violations
      .map((v) => `${v.severity}:${v.details?.reason}:${v.details?.analyte}`)).toEqual(['error:missing_evidence:AST']);
    const missingAlt = verifyNumericFormulationGuard({ rawText: 'AST 120 U/L, ALT 5배 상승.', opinion: 'ALT 5 U/L 확인.' }).violations;
    expect(missingAlt.map((v) => `${v.severity}:${v.details?.reason}:${v.details?.analyte}`)).toEqual(['warning:missing_evidence:ALT']);
    // 의견 쪽 배수도 절대값 모순으로 오탐하지 않는다
    expect(v3Errors('AST 120 U/L.', 'AST 120 U/L (정상 상한 3배), ALT 2-fold 상승 가능.')).toEqual([]);
    expect(v3Errors('AST 120 U/L.', 'AST 140 U/L (정상 상한 3배).').map((v) => v.details?.analyte)).toEqual(['AST']);
    // 한글 ×정상상한 제외 및 WBC 배수 과학적 표기 보존
    expect(analyteValues('ALT 5×정상상한 상승, WBC 2×10^3/µL', true)).toEqual({ WBC: ['2'] });
    expect(analyteValues('ALT 5×정상상한 상승', false)).toEqual({});
    expect(analyteValues('Cr 1.8 배출 확인', true)).toEqual({ Cr: ['1.8'] });
  });
});

describe('제형과 수식어 경계 공유 (약명 내부 음절 오인 방지 및 실제 충돌 유지)', () => {
  test('약명 내부의 서방/세미/주니어 음절을 제형으로 오인하지 않고 진짜 충돌은 유지한다', () => {
    for (const drug of ['세미플록사신 500mg', '아세미딘 10mg', '서방민 20mg', '가서방정신 10mg', '가상서방정신 10mg', '주니어졸 10mg', '포르테민 10mg']) {
      expect(formulationMentionsIn(drug).size, drug).toBe(0);
      expect(formulationClaimsIn(drug, [drug.replace(/\s+\d+mg$/, '')]), drug).toEqual([]);
      expect(canonicalModifiers(drug), drug).toEqual([]);
    }
    expect(deriveKnownDrugs([{ drug: '세미플록사신 500mg' }])).toEqual(['세미플록사신']);
    expect(drugIdentityKey('세미플록사신 500mg')).toBe('세미플록사신');

    // 실제 제형 표기 및 조사 결합은 양쪽에서 동일하게 인식하고 충돌을 잡는다
    expect(canonicalModifiers('합성약 A 서방정을 복용')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 이알650mg')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 이알로 변경')).toEqual(['er']);
    expect(formulationClaimsIn('합성약 A 이알650mg 복용.', ['합성약 A']).length).toBe(1);
    expect(formulationClaimsIn('합성약 A 서방정을 복용하였다.', ['합성약 A']).length).toBe(1);
    expect(formulationClaimsIn('합성약 A 세미정 5mg 복용.', ['합성약 A']).length).toBe(1);
    expect(v3Errors('합성약 A 20mg 복용.', '합성약 A 서방정을 복용하였다.', ['합성약 A'])).toHaveLength(1);
    expect(v3Errors('세미플록사신 500mg 복용.', '세미플록사신 500mg 복용.', ['세미플록사신'])).toEqual([]);
    // 다른 약 이름 속 '세미'가 합성약 A의 제형 근거가 되지 않는다
    expect(v3Errors('세미플록사신 500mg 복용. 합성약 A 10mg 복용.', '합성약 A 세미정 10mg 복용.', ['세미플록사신', '합성약 A'])).toHaveLength(1);
    // 실제 제형(vial vs tab) 충돌 유지
    expect(hasConflictingDosageForm('합성약 A 10mg vial', '합성약 A 10mg tab')).toBe(true);
    expect(hasConflictingDosageForm('합성약 A 10mg vial', '합성약 A 10mg 바이알')).toBe(false);
  });
});
