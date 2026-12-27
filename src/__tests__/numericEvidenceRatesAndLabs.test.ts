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
    // BUN/Cr/eGFR에서 앞 두 항목에 eGFR 전용 단위를 붙이지 않는다
    expect(analyteValues('BUN/Cr/eGFR 18/1.2/72 mL/min')).toEqual({
      BUN: ['18'],
      Cr: ['1.2'],
      eGFR: ['72ml/min'],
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
      if (!/ratio|비율/i.test(text)) {
        expect(pairedAnalyteRangesIn(text).length, text).toBeGreaterThan(0);
      } else {
        expect(pairedAnalyteRangesIn(text), text).toEqual([]);
      }
    }
    // 억제된 슬래시 묶음의 IU가 용량으로 오인되어 근거가 되지 않도록 확인
    expect(dosageViolations('AST/ALT 30/40/50 IU, 합성약 A 20mg 투여.', '합성약 A 50 IU 투여.', ['합성약 A'])).toEqual(['error:50iu']);
    // 한글/영문 미상 단일값·조사 결합·인접 정상 검사 보존
    expect(analyteValues('X/ALT 15, Cr 1.1 mg/dL')).toEqual({ Cr: ['1.1mg/dl'] });
    expect(analyteValues('미상/ALT 15 IU, Cr 1.2 mg/dL')).toEqual({ Cr: ['1.2mg/dl'] });
    expect(dosageViolations('미상/ALT 15 IU, 합성약 A 20mg 투여.', '합성약 A 15 IU 투여.', ['합성약 A'])).toEqual(['error:15iu']);
    expect(analyteValues('발진/CRP 12 mg/L, Cr 1.3 mg/dL')).toEqual({ Cr: ['1.3mg/dl'] });
    expect(analyteValues('AST/ALT는 15/20')).toEqual({ AST: ['15'], ALT: ['20'] });
    expect(analyteValues('AST/ALT 15/20 ratio, Cr 1.4 mg/dL')).toEqual({ AST: ['15'], ALT: ['20'], Cr: ['1.4mg/dl'] });
    // 단일 복합 혈압(BP) 보존 및 주변 묶음 검증 유지
    expect(analyteValues('저혈압/BP 80/50')).toEqual({ BP: ['80/50'] });
    expect(analyteValues('BP 80/50')).toEqual({ BP: ['80/50'] });
    expect(analyteValues('BP/HR 120/80/75')).toEqual({});
    // 순수 숫자 라벨 금지 및 미완결 슬래시 차단(단위 /µL 구별)
    expect(analyteValues('BP 120/80/HR 72')).toEqual({ BP: ['120/80'], HR: ['72'] });
    expect(analyteValues('05/01/Cr 1.4 mg/dL')).toEqual({ Cr: ['1.4mg/dl'] });
    expect(analyteValues('AST/ALT 16/25/미상')).toEqual({ AST: ['16'], ALT: ['25'] });
    expect(analyteValues('WBC/PLT 5000/150000/µL')).toEqual({ WBC: ['5000/ul'], PLT: ['150000/ul'] });
    // 복합제 약물 표기는 검사 단위/단독 IU·U로 끝나지 않으므로 용량 검증 유지
    expect(dosageViolations('합성약 CR/ZZ 10/5 mg/mL 투여.', '합성약 CR/ZZ 99/99 mg/mL 투여.', ['합성약 CR/ZZ'])).toEqual(['error:99/99mg']);
    expect(analyteValues('합성약 CR/ZZ 10/5 mg/mL 투여.')).toEqual({});
    expect(dosageViolations('합성약 CR/ZZ 30/50mg 복용.', '합성약 CR/ZZ 99/99mg 복용.', ['합성약 CR/ZZ'])).toEqual(['error:99/99mg']);
    expect(analyteValues('합성약 CR/ZZ 30/50mg 복용.')).toEqual({});
    expect(dosageViolations('합성약 ZZ/CR 30/50mg 복용.', '합성약 ZZ/CR 99/99mg 복용.', ['합성약 ZZ/CR'])).toEqual(['error:99/99mg']);
    expect(analyteValues('합성약 ZZ/CR 30/50mg 복용.')).toEqual({});
    expect(analyteValues('AST/미상/ALT 9/8/7 mg, 합성약 A 50mg 투여.')).toEqual({});
    expect(dosageViolations('AST/미상/ALT 9/8/7 mg, 합성약 A 50mg 투여.', '합성약 A 50mg 투여.', ['합성약 A'])).toEqual([]);
    // 읽지 못한 묶음 안에 같은 숫자가 있으면 warning, 거기에도 없으면 error
    const unreadSrc = 'AST/ALT 30/40/50 U/L';
    const unreadHit = verifyNumericFormulationGuard({ rawText: unreadSrc, detail: 'AST 30 U/L 확인.' }).violations;
    expect(unreadHit.map((v) => `${v.severity}:${v.details?.analyte}`)).toEqual(['warning:AST']);
    const unreadMiss = verifyNumericFormulationGuard({ rawText: unreadSrc, detail: 'AST 99 U/L 확인.' }).violations;
    expect(unreadMiss.map((v) => `${v.severity}:${v.details?.analyte}`)).toEqual(['error:AST']);
    // 무관 본문 변형에도 동일 판정
    expect(verifyNumericFormulationGuard({ rawText: `병동 기록상 ${unreadSrc}, 안정적임.`, detail: 'AST 30 U/L 확인.' }).violations
      .map((v) => `${v.severity}:${v.details?.analyte}`)).toEqual(['warning:AST']);
    expect(verifyNumericFormulationGuard({ rawText: `병동 기록상 ${unreadSrc}, 안정적임.`, detail: 'AST 99 U/L 확인.' }).violations
      .map((v) => `${v.severity}:${v.details?.analyte}`)).toEqual(['error:AST']);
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
      '생리식염수 120 mL/min 주입.',
    ]) {
      const found = dosageViolations(source, bad, ['생리식염수']);
      expect(found.length, bad).toBe(1);
      expect(found[0], bad).toMatch(/^error:/);
    }
    // 한쪽에만 시간 분모가 있으면 모순이 아니다
    expect(dosageViolations(source, '생리식염수 120 mL 주입.', ['생리식염수'])).toEqual([]);

    // 무관 문구 변형
    expect(dosageViolations(`병실 안정 중 ${source}`, '모니터링 유지하며 생리식염수 2 mL/min 주입.', ['생리식염수'])).toEqual([]);
    expect(dosageViolations(`병실 안정 중 ${source}`, '모니터링 유지하며 생리식염수 240 mL/hr 주입.', ['생리식염수'])).toEqual(['error:240ml/hr']);

    // U/hr, U/min(슬래시 붙임 포함) 검증 및 U/L 제외 유지
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 1 U/min 주입.', ['인슐린'])).toEqual([]);
    expect(dosageViolations('인슐린 60U/hr 지속 주입.', '인슐린 60 IU/시간 주입.', ['인슐린'])).toEqual([]);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 120 U/hr 주입.', ['인슐린'])).toEqual(['error:120iu/hr']);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 2 U/min 주입.', ['인슐린'])).toEqual(['error:120iu/hr']);
    expect(dosageViolations('인슐린 60 U/hr 지속 주입.', '인슐린 60 U 주입.', ['인슐린'])).toEqual([]);
    expect(dosageViolations('AST 10 U/L, ALT 20U/L.', '합성약 A 10 U 투여.', ['합성약 A'])).toEqual(['error:10iu']);
    expect(dosageViolations('생리식염수 120 mL/hr 주입.', '생리식염수 120.0001 mL/hr 주입.', ['생리식염수'])).toEqual(['error:120.0001ml/hr']);

    // 일반 용량 및 배수 경고 규칙은 유지된다
    expect(dosageViolations('합성약 A 40mg/day 복용.', '합성약 A 40mg/day 복용.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations('합성약 A 40mg/day 복용.', '합성약 A 40mg 복용.', ['합성약 A'])).toEqual([]);
    expect(dosageViolations('합성약 A 650mg 2정 복용.', '합성약 A 1300mg 복용.', ['합성약 A'])).toEqual(['warning:1300mg']);
    expect(dosageViolations('생리식염수 100 mL 투여.', '생리식염수 100 mL/hr 투여.', ['생리식염수'])).toEqual([]);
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
    // 이전 main 저장값(단위 없는 검사값, 시간 분모 없는 속도 용량) 재검사
    expect(fieldContainsNumericViolation('체온 38.9도', { reason: 'contradiction', analyte: 'BT', value: '38.9' })).toBe(true);
    expect(fieldContainsNumericViolation('체온 38.9도', { reason: 'contradiction', analyte: 'BT', value: '<38.9' })).toBe(false);
    expect(fieldContainsNumericViolation('체온 38.9', { reason: 'contradiction', analyte: 'BT', value: '38.9°c' })).toBe(false);
    expect(fieldContainsNumericViolation('10 mg/hr', { reason: 'dosage', value: '10mg' })).toBe(true);
    expect(fieldContainsNumericViolation('100 mg/hr', { reason: 'dosage', value: '10mg' })).toBe(false);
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
    expect(anc).toMatchObject({ value: '1 200', readings: ['1200', '1'], comparator: '<', unit: '/ul' });
    expect(prose.slice(anc.start, anc.end)).toBe('ANC < 1 200/µL');
    expect(ck).toMatchObject({ value: '1 500', readings: ['1500', '1'], comparator: '>', unit: '' });
    expect(prose.slice(ck.start, ck.end)).toBe('CK 1 500을 초과');
    expect(v3Errors(prose, 'CK > 1,500 확인.')).toEqual([]);
    expect(v3Errors(prose, 'CK > 1 확인.')).toEqual([]);
    expect(v3Errors(prose, 'CK > 1,600 확인.').map((v) => v.details?.analyte)).toEqual(['CK']);

    const table = '항목\t2026-05-01\nANC\t< 1 200\nWBC\t1 234';
    expect(analyteValues(table, true)).toEqual({ ANC: ['<1200'], WBC: ['1234'] });
    expect(v3Errors(table, 'ANC < 1,200/µL, WBC 1234 확인.')).toEqual([]);
    expect(v3Errors(table, 'ANC < 1 300/µL 확인.')).toHaveLength(1);

    // 산문 공백 천단위는 합친 값과 첫 묶음을 후보로 함께 남기고, 날짜·4자리·선행 0은 합치지 않는다
    expect(extractAnalyteEntries('ANC 1 200 50', true).get('ANC')?.[0]).toMatchObject({ value: '1 200', readings: ['1200', '1'] });
    expect(analyteValues('ANC 30 1 200', true)).toEqual({ ANC: ['30'] });
    expect(analyteValues('AST 10 2026-07-08', true)).toEqual({ AST: ['10'] });
    expect(analyteValues('ANC 1 2345', true)).toEqual({ ANC: ['1'] });
    expect(extractAnalyteEntries('AST 30 500mg', true).get('AST')?.[0]).toMatchObject({ value: '30 500', readings: ['30500', '30'] });
    expect(analyteValues('AST 30 1000 mg', true)).toEqual({ AST: ['30'] });
    expect(analyteValues('Hb 13.8 20260501', true)).toEqual({ Hb: ['13.8'] });
    // 소수부 보존, 선행 0 비병합, 용량 무간섭
    const decText = 'CK 1 200.5 U/L 확인.';
    expect(extractAnalyteEntries(decText, true).get('CK')?.[0]).toMatchObject({ value: '1 200.5', readings: ['1200.5', '1'], unit: 'u/l' });
    expect(extractAnalyteEntries('AST 30 120kg', true).get('AST')?.[0]).toMatchObject({ value: '30 120', readings: ['30120', '30'] });
    expect(analyteValues('AST 0 500 U/L', true)).toEqual({ AST: ['0'] });
    expect(dosageViolations('AST 30 500mg 복용.', '합성약 A 500mg 복용.', ['합성약 A'])).toEqual([]);
    // 이름과 값 사이 줄바꿈 유지
    expect(analyteValues('Hb\n13.8', true)).toEqual({ Hb: ['13.8'] });
    // 무관 본문 변형에도 후보 판정 유지
    expect(v3Errors('경과 양호함. CK 1 500을 초과.', 'CK > 1,500 확인.')).toEqual([]);
    expect(v3Errors('경과 양호함. CK 1 500을 초과.', 'CK > 1,600 확인.').map((v) => v.details?.analyte)).toEqual(['CK']);

    // 스팬 오프셋 매핑 유지
    const spanText = '외래 방문. ANC는 1 200/µL로 확인됨.';
    const bySpan = buildSourceSpanEntries(spanText, [{ spanId: 'S1', rawExcerpt: spanText }]);
    expect(bySpan.get('S1')?.get('ANC')?.[0]).toMatchObject({ value: '1 200', readings: ['1200', '1'], unit: '/ul' });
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
    // 숫자에 붙은 '배'는 뒷말과 독립적으로 제외하고 공백 독립 '배'만 제외, 'Cr 1.8 배출'은 보존
    expect(analyteValues('ALT 2배였다', true)).toEqual({});
    expect(analyteValues('ALT 2배가량 상승', false)).toEqual({});
    expect(analyteValues('ALT 2배이상 상승', true)).toEqual({});
    expect(analyteValues('ALT 2 배 상승', true)).toEqual({});
    expect(analyteValues('Cr 1.8 배출 확인', true)).toEqual({ Cr: ['1.8'] });
  });
});

describe('제형과 수식어 경계 공유 (약명 내부 음절 오인 방지 및 실제 충돌 유지)', () => {
  test('약명 내부의 서방/세미/주니어 음절을 제형으로 오인하지 않고 진짜 충돌은 유지한다', () => {
    for (const drug of ['세미플록사신 500mg', '아세미딘 10mg', '서방민 20mg', '가서방정신 10mg', '주니어졸 10mg', '포르테민 10mg']) {
      const baseName = drug.replace(/\s+\d+mg$/, '');
      expect(formulationMentionsIn(drug, [baseName]).size, drug).toBe(0);
      expect(formulationClaimsIn(drug, [baseName]), drug).toEqual([]);
      expect(canonicalModifiers(drug), drug).toEqual([]);
    }
    // 앞에 한글 2자 이상인 이름은 원문 언급에서 지우지 않는다(근거 쪽은 넓게 봄)
    expect(formulationClaimsIn('가상서방정신 10mg', ['가상서방정신'])).toEqual([]);
    expect(canonicalModifiers('가상서방정신 10mg')).toEqual([]);
    // 원문이 영문명이고 의견이 아세미딘 10mg이어도 세미를 제형 주장으로 보지 않는다
    expect(formulationClaimsIn('아세미딘 10mg', ['acetaminophen'])).toEqual([]);
    expect(deriveKnownDrugs([{ drug: '세미플록사신 500mg' }])).toEqual(['세미플록사신']);
    expect(drugIdentityKey('세미플록사신 500mg')).toBe('세미플록사신');

    // 약 이름 문자열의 수식어 인식
    expect(canonicalModifiers('합성약 A 서방정')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 세미정')).toEqual(['semi']);
    expect(canonicalModifiers('합성약 A 서방캡슐')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 이알650mg')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 이알')).toEqual(['er']);
    expect(canonicalModifiers('합성약 A 세미정신')).toEqual([]);
    expect(canonicalModifiers('합성약 A 서방캡슐약')).toEqual([]);
    // 의견에서 확인된 약 이름 바로 뒤의 수식어는 뒷말과 관계없이 주장으로 본다
    expect(formulationClaimsIn('합성약 A 세미정을 복용.', ['합성약 A']).length).toBe(1);
    expect(formulationClaimsIn('합성약 A 서방캡슐을 복용.', ['합성약 A']).length).toBe(1);
    expect(formulationClaimsIn('합성약 A 이알650mg 복용.', ['합성약 A']).length).toBe(1);
    expect(formulationClaimsIn('합성약 A 이알로 변경.', ['합성약 A']).length).toBe(1);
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

  test('의미 불변성: 검사명 순열·수치 변화·무관 구절·구분자·단위 교체', () => {
    const permutations: Array<[string, Record<string, string[]>]> = [
      ['AST/ALT/ALP 11/22/33 U/L', { AST: ['11u/l'], ALT: ['22u/l'], ALP: ['33u/l'] }],
      ['ALP/AST/ALT 33/11/22 U/L', { ALP: ['33u/l'], AST: ['11u/l'], ALT: ['22u/l'] }],
      ['ALT / BUN / Cr = 44 / 19 / 1.3 mg/dL', { ALT: ['44mg/dl'], BUN: ['19mg/dl'], Cr: ['1.3mg/dl'] }],
    ];
    for (const [text, expected] of permutations) {
      expect(analyteValues(text, true), text).toEqual(expected);
      expect(analyteValues(`외래 경과 중 ${text}, 특이 불편 없음.`, true), text).toEqual(expected);
    }
    for (const sep of ['\t', ' | ', '   ']) {
      const row = `항목${sep}2026-05-01\nBUN${sep}21\neGFR${sep}48`;
      expect(analyteValues(row, true), JSON.stringify(sep)).toEqual({ BUN: ['21'], eGFR: ['48'] });
    }
    for (const [unit, expected] of [['mL/min', 'ml/min'], ['mL / min', 'ml/min'], ['mL/분', 'ml/min'], ['mL/min/1.73m²', 'ml/min/1.73m2'], ['mL/min/1.73 m2', 'ml/min/1.73m2'], ['mL/min/1.73㎡', 'ml/min/1.73m2']] as const) {
      expect(analyteValues(`eGFR 53 ${unit}`, true).eGFR, unit).toEqual([`53${expected}`]);
    }
    for (const [rateA, rateB] of [['60 mL/h', '1 mL/min'], ['60 mL/hr', '1 mL/분'], ['120 U/hr', '2 U/min'], ['1 g/h', '1000 mg/시간']]) {
      expect(dosageViolations(`합성약 A ${rateA} 주입.`, `합성약 A ${rateB} 주입.`, ['합성약 A']), `${rateA}=${rateB}`).toEqual([]);
    }
  });
});

describe('자동 리뷰 지적 4건 회귀', () => {
  test('1. Cr/eGFR 1.2/58 mL/min/1.73m2: 맞는 의견은 위반 없음, Cr 2.2는 error', () => {
    const source = 'Cr/eGFR 1.2/58 mL/min/1.73m2';
    expect(v3Errors(source, 'Cr 1.2 mg/dL, eGFR 58')).toEqual([]);
    expect(v3Errors(source, 'Cr 2.2 mg/dL').map((v) => v.details?.analyte)).toEqual(['Cr']);
    expect(v3Errors(`외래 기록상 ${source}, 불편 없음.`, 'Cr 1.2 mg/dL, eGFR 58')).toEqual([]);
    expect(v3Errors(`외래 기록상 ${source}, 불편 없음.`, 'Cr 2.2 mg/dL').map((v) => v.details?.analyte)).toEqual(['Cr']);
  });

  test('2. 접두어가 붙은 슬래시 묶음도 순서대로 연결하고 값을 바꾸면 error', () => {
    const cases: Array<{ source: string; expected: Record<string, string[]>; swapped: string }> = [
      { source: '검사상AST/ALT 120/130', expected: { AST: ['120'], ALT: ['130'] }, swapped: 'AST 130, ALT 120' },
      { source: 's-AST/ALT 120/130', expected: { AST: ['120'], ALT: ['130'] }, swapped: 'AST 130, ALT 120' },
      { source: 'S-Cr/BUN 1.2/20', expected: { Cr: ['1.2'], BUN: ['20'] }, swapped: 'Cr 20, BUN 1.2' },
    ];
    for (const { source, expected, swapped } of cases) {
      expect(analyteValues(source), source).toEqual(expected);
      expect(v3Errors(source, swapped).length, `${source} vs ${swapped}`).toBeGreaterThanOrEqual(1);
      expect(v3Errors(`특이 증상 없었으며 ${source} 확인됨.`, swapped).length, `${source} wrapped`).toBeGreaterThanOrEqual(1);
    }
  });

  test('3. 한쪽에만 속도 표기가 있어도 통과하고 다른 속도는 error', () => {
    expect(dosageViolations('NS 시간당 60 mL 주입', 'NS 60 mL/h 주입', ['NS'])).toEqual([]);
    expect(dosageViolations('NS 60 mL/h 주입', 'NS 시간당 60 mL 주입', ['NS'])).toEqual([]);
    expect(dosageViolations('NS 60 mL/h 주입', 'NS 60 mL per hour 주입', ['NS'])).toEqual([]);
    expect(dosageViolations('NS 60 mL per hour 주입', 'NS 60 mL/h 주입', ['NS'])).toEqual([]);
    expect(dosageViolations('NS 60 mL/h 주입', 'NS 120 mL/h 주입', ['NS'])).toEqual(['error:120ml/hr']);
    expect(dosageViolations('NS 120 mL/h 주입', 'NS 60 mL/h 주입', ['NS'])).toEqual(['error:60ml/hr']);
  });

  test('4. 원문 타이레놀 서방형 650mg 투여 → 의견 서방정 통과, 일반 타이레놀이면 error', () => {
    expect(v3Errors('타이레놀 서방형 650mg 투여', '타이레놀 서방정 650mg 투여', ['타이레놀'])).toEqual([]);
    expect(v3Errors('경과 관찰 중 타이레놀 서방형 650mg 투여함.', '타이레놀 서방정 650mg 투여', ['타이레놀'])).toEqual([]);
    expect(v3Errors('타이레놀 650mg 투여', '타이레놀 서방정 650mg 투여', ['타이레놀']).map((v) => v.details?.reason)).toEqual(['formulation']);
  });
});

describe('추가 결함 4건 회귀', () => {
  test('1. 묶음 안의 공백 천 단위 값은 뒤가 /이거나 단위면 확정한다', () => {
    const source = 'WBC/PLT 5 000/150 000/µL';
    expect(analyteValues(source)).toEqual({ WBC: ['5000/ul'], PLT: ['150000/ul'] });
    expect(v3Errors(source, 'WBC 5000, PLT 150000')).toEqual([]);
    expect(v3Errors(source, 'WBC 6000').map((v) => v.details?.analyte)).toEqual(['WBC']);
    // 마지막 값 뒤에 단위가 없으면 첫 값만 확정하고 마지막 값은 후보를 남긴다
    const unitless = extractAnalyteEntries('AST/ALT 1 200/1 300', true);
    expect(unitless.get('AST')?.[0]).toMatchObject({ value: '1200' });
    expect(unitless.get('ALT')?.[0]).toMatchObject({ value: '1 300', readings: ['1300', '1'] });
  });

  test('2. 단위 없는 슬래시 검사 묶음은 용량으로 읽지 않는다', () => {
    expect(dosageViolations('AST/ALT = 45/61, ALP 130', 'AST/ALT/ALP 45/61/130')).toEqual([]);
    expect(dosageViolations('AST/ALT = 45/61, ALP 130', 'AST/LDH/ALT 45/61/130')).toEqual([]);
    expect(pairedAnalyteRangesIn('AST/ALT/ALP 45/61/130')).toHaveLength(1);
    expect(pairedAnalyteRangesIn('AST/LDH/ALT 45/61/130')).toHaveLength(1);
    expect(dosageViolations('합성약 CR/ZZ 10/5 mg 투여.', '합성약 CR/ZZ 99/99 mg 투여.', ['합성약 CR/ZZ'])).toEqual(['error:99/99mg']);
    expect(dosageViolations('합성약 CR/ZZ 10/5 mg/mL 투여.', '합성약 CR/ZZ 99/99 mg/mL 투여.', ['합성약 CR/ZZ'])).toEqual(['error:99/99mg']);
  });

  test('3. 같은 canonical의 한영 제형 번역을 인정하되 원문 영문은 주장만 근거로 쓴다', () => {
    expect(v3Errors('Tylenol ER 650mg PO', '타이레놀 이알 650mg', ['Tylenol', '타이레놀'])).toEqual([]);
    expect(v3Errors('Tylenol ER 650mg PO', '타이레놀 서방정 650mg', ['Tylenol', '타이레놀'])).toEqual([]);
    expect(v3Errors('Synth Forte 10mg', '합성 포르테 10mg', ['Synth', '합성'])).toEqual([]);
    expect(v3Errors('타이레놀이알서방정 650mg', 'Tylenol ER 650mg', ['타이레놀이알서방정', 'Tylenol'])).toEqual([]);
    // 영문끼리 다른 표기는 여전히 error
    expect(v3Errors('Alpha SR 10mg', 'Alpha XR 10mg', ['Alpha']).map((v) => v.details?.reason)).toEqual(['formulation']);
    // 원문의 비제형 영문 토큰(Cr 검사, ER 내원)은 한글 제형 근거가 되지 않는다
    expect(v3Errors('Tylenol 650mg, Cr 1.2 mg/dL', '타이레놀 서방정 650mg', ['Tylenol', '타이레놀']).map((v) => v.details?.reason)).toEqual(['formulation']);
    expect(v3Errors('ER 내원, Tylenol 650mg', '타이레놀 서방정 650mg', ['Tylenol', '타이레놀']).map((v) => v.details?.reason)).toEqual(['formulation']);
  });

  test('4. 숫자에 붙은 x 뒤 공백+글자도 상대 단위로 제외하고 떨어진 x는 보존한다', () => {
    expect(analyteValues('AST 5x ULN 상승', true)).toEqual({});
    expect(v3Errors('AST 120', 'AST 5x ULN 상승')).toEqual([]);
    expect(analyteValues('SpO2 98 x O2', true)).toEqual({ SpO2: ['98'] });
    expect(analyteValues('WBC 2x10^3/µL', true)).toEqual({ WBC: ['2'] });
  });
});

describe('CodeRabbit 리뷰 결함 회귀', () => {
  test('1. 값 없는 긴 빗금 이름열(1만 개)에서 제곱 시간 없이 끝난다', () => {
    const start = Date.now();
    expect(analyteValues(Array(10000).fill('AST').join('/'))).toEqual({});
    expect(Date.now() - start).toBeLessThan(1000);
  });

  test('2. 읽지 못한 숫자의 단위가 의견과 모두 있고 다르면 error', () => {
    expect(v3Errors('Hb 12.1 → 8.3 g/dL', 'Hb 8.3 mg/dL').map((v) => v.details?.analyte)).toEqual(['Hb']);
    expect(v3Errors('Hb 12.1 → 8.3 g/dL', 'Hb 8.3 g/dL')).toEqual([]);
    expect(v3Errors('Hb 12.1 → 8.3 g/dL', 'Hb 8.3')).toEqual([]);
  });

  test('3. 값이 아닌 숫자(9시·2차·3회)는 제외하고 조사로 끝난 값은 유지', () => {
    expect(v3Errors('Hb 12.1, 9시 채혈 예정', 'Hb 9 g/dL').map((v) => v.details?.analyte)).toEqual(['Hb']);
    expect(v3Errors('Hb 12.1, 2차 검사', 'Hb 2 g/dL').map((v) => v.details?.analyte)).toEqual(['Hb']);
    expect(v3Errors('Hb 12.1, 3회 측정', 'Hb 3 g/dL').map((v) => v.details?.analyte)).toEqual(['Hb']);
    expect(v3Errors('Hb 12.1에서 8.3으로 감소', 'Hb 8.3 g/dL')).toEqual([]);
    expect(v3Errors('CRP 0.5였다가 12.4까지 상승', 'CRP 12.4 mg/L')).toEqual([]);
  });

  test('4. acceptedDoseRangesIn은 확인된 약 이름과 농도표 사실 구간을 포함한다', () => {
    expect(verifyNumericFormulationGuard({ rawText: '합성약A 10 U', detail: '합성약A 10 mg', knownDrugs: ['합성약A'] })
      .violations.filter((v) => v.severity === 'error')).toHaveLength(1);
    expect(verifyNumericFormulationGuard({ rawText: '합성약A\t10\tH\tmcg/mL', detail: '합성약A 10 mg', knownDrugs: ['합성약A'] })
      .violations.filter((v) => v.severity === 'error')).toHaveLength(1);
  });

  test('5. 서로 다른 약과 표기의 용량 판정은 환산값이 같아도 합치지 않는다', () => {
    const res = verifyNumericFormulationGuard({
      rawText: '합성약A 3 mg/min. 합성약B ▶ 60 미상단위.',
      detail: '합성약A 1 mg/min. 합성약B 60 mg/hr',
      knownDrugs: ['합성약A', '합성약B'],
    }).violations.filter((v) => v.details?.reason === 'dosage');
    expect(res.map((v) => v.severity).sort()).toEqual(['error', 'warning']);
  });

  test('6. 인용 없는 표 행의 읽지 못한 숫자·범위 조회에서 confirmed는 제외한다', () => {
    const resUnread = verifyNumericFormulationGuard({
      rawText: '합성약A 500mg 투여. Hb 12.1',
      confirmed: { suspectRows: [{ drug: '합성약A', doseNote: 'Hb ▶ 8.3' }] },
      adrRows: [{ term: '빈혈', timeNote: 'Hb 8.3' }],
    });
    expect(resUnread.violations.filter((v) => v.severity === 'error' && v.details?.analyte === 'Hb')).toHaveLength(1);
    const resRange = verifyNumericFormulationGuard({
      rawText: '합성약A 500mg 투여. BT 36.7℃',
      confirmed: { suspectRows: [{ drug: '합성약A', doseNote: 'BT 37.2℃' }] },
      adrRows: [{ term: '발열', timeNote: 'BT 36.7~37.2℃' }],
    });
    expect(resRange.violations.filter((v) => v.severity === 'error' && v.details?.analyte === 'BT')).toHaveLength(1);
    // 검토의견·상세내용은 confirmed 포함 유지
    expect(verifyNumericFormulationGuard({
      rawText: '합성약A 500mg 투여. BT 36.7℃',
      confirmed: { suspectRows: [{ drug: '합성약A', doseNote: 'BT 37.2℃' }] },
      detail: 'BT 36.7~37.2℃',
    }).violations.filter((v) => v.severity === 'error')).toEqual([]);
  });

  test('7. 긴 수식어가 경계에 실패하면 같은 시작 위치의 짧은 수식어를 시도한다', () => {
    expect(canonicalModifiers('합성약서방정제')).toEqual(['er']);
    expect(canonicalModifiers('가상서방정신')).toEqual([]);
  });

  test('8. 혈압 이름 뒤 세 칸 날짜를 건너뛰되 빗금 묶음과 두 칸 혈압은 유지한다', () => {
    expect(v3Errors('BP 26/01/21 120/80 mmHg', 'BP 120/80')).toEqual([]);
    expect(analyteValues('AST/ALT/ALP 10/20/30')).toEqual({ AST: ['10'], ALT: ['20'], ALP: ['30'] });
    expect(analyteValues('BP 12/21')).toEqual({ BP: ['12/21'] });
  });
});
