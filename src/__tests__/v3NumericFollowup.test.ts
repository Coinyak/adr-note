import { describe, expect, test } from 'vitest';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { findCompoundStrengths, findSingleDosages } from '../utils/clinicalInvariantRules.mjs';

const v3Errors = (input: Parameters<typeof verifyNumericFormulationGuard>[0]) =>
  verifyNumericFormulationGuard(input).violations.filter((item) => item.code === 'V3' && item.severity === 'error');

describe('PR A1: 분수 바이알/제형은 농도·비율 단위에 곱하지 않는다', () => {
  test('Vancomycin 10 mg/mL 0.5 vial에서 농도 절반(5 mg/mL)을 근거로 인정하지 않는다', () => {
    const rawText = 'Vancomycin 10 mg/mL 0.5 vial\nOtherMed 5 mg/mL';
    const knownDrugs = ['Vancomycin', 'OtherMed'];

    const bad = v3Errors({ rawText, opinion: 'Vancomycin 5 mg/mL 투여함.', knownDrugs });
    expect(bad.some((item) => item.details?.reason === 'dosage')).toBe(true);

    expect(v3Errors({ rawText, opinion: 'Vancomycin 10 mg/mL 투여함.', knownDrugs })).toEqual([]);
    expect(v3Errors({ rawText, opinion: 'OtherMed 5 mg/mL 투여함.', knownDrugs })).toEqual([]);
  });

  test('변형 사례(항생제X 20 mg/mL 0.5 vial)에서도 농도 절반(10 mg/mL)을 차단한다', () => {
    const rawText = '항생제X 20 mg/mL 0.5 vial\n다른약 10 mg/mL';
    const knownDrugs = ['항생제X', '다른약'];

    expect(
      v3Errors({ rawText, opinion: '항생제X 10 mg/mL 투여함.', knownDrugs })
        .some((item) => item.details?.reason === 'dosage'),
    ).toBe(true);
    expect(v3Errors({ rawText, opinion: '항생제X 20 mg/mL 투여함.', knownDrugs })).toEqual([]);
  });

  test('절대 투여량 단위의 분수 바이알·정제 파생(1g 0.5 vial, 100mg 1/2T)은 계속 통과한다', () => {
    expect(v3Errors({
      rawText: 'Vancomycin 1g IV 0.5 vial',
      opinion: 'Vancomycin 0.5g 투여함.',
      knownDrugs: ['Vancomycin'],
    })).toEqual([]);
    expect(v3Errors({
      rawText: '합성약 A 100mg PO 1/2T',
      opinion: '합성약 A 50mg 투여함.',
      knownDrugs: ['합성약 A'],
    })).toEqual([]);
  });
});

describe('PR A2: 쌍별 검사값 구간은 용량 파서에서 제외하고 독립 U 투여량을 구분한다', () => {
  test('AST/ALT 30/31 IU 및 ALT/AST 16/27 IU가 Insulin 용량 근거로 섞이지 않는다', () => {
    const raw1 = 'AST/ALT 30/31 IU\nInsulin 10단위';
    // 30단위는 10단위×3 계산 안내(warning)로 남고 AST 값으로 직접 통과되지 않으며, 31·61단위는 error로 차단된다.
    const thirty = verifyNumericFormulationGuard({
      rawText: raw1,
      opinion: 'Insulin 30단위 투여함.',
      knownDrugs: ['Insulin'],
    }).violations.filter((item) => item.code === 'V3' && item.details?.reason === 'dosage');
    expect(thirty).toHaveLength(1);
    expect(thirty[0].severity).toBe('warning');
    expect(thirty[0].message).toContain('10단위 × 3');

    for (const badDose of ['31단위', '61단위']) {
      expect(
        v3Errors({ rawText: raw1, opinion: `Insulin ${badDose} 투여함.`, knownDrugs: ['Insulin'] })
          .some((item) => item.details?.reason === 'dosage'),
        badDose,
      ).toBe(true);
    }
    expect(v3Errors({ rawText: raw1, opinion: 'Insulin 10단위 투여함.', knownDrugs: ['Insulin'] })).toEqual([]);

    const raw2 = 'ALT/AST 16/27 IU\nInsulin 10단위';
    expect(
      v3Errors({ rawText: raw2, opinion: 'Insulin 43단위 투여함.', knownDrugs: ['Insulin'] })
        .some((item) => item.details?.reason === 'dosage'),
    ).toBe(true);
  });

  test('AST/ALT 개별 원문을 쌍별 U/L로 요약해도 dosage 오류가 나지 않는다', () => {
    expect(v3Errors({
      rawText: 'AST 30 U/L, ALT 31 U/L',
      opinion: 'AST/ALT 30/31 U/L 확인됨.',
    })).toEqual([]);
    expect(v3Errors({
      rawText: 'AST 16 U/L, ALT 27 U/L',
      opinion: 'AST/ALT 16/27 U/L 확인됨.',
    })).toEqual([]);
    expect(findCompoundStrengths('AST/ALT 30/31 U/L')).toEqual([]);
  });

  test('Insulin 10단위 대비 25 U / 25단위는 차단하고 10 U는 통과하며 복합제 용량은 유지한다', () => {
    const rawText = 'Insulin 10단위 투여.';
    expect(v3Errors({ rawText, opinion: 'Insulin 25 U 투여.', knownDrugs: ['Insulin'] })
      .some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(v3Errors({ rawText, opinion: 'Insulin 25단위 투여.', knownDrugs: ['Insulin'] })
      .some((item) => item.details?.reason === 'dosage')).toBe(true);
    expect(v3Errors({ rawText, opinion: 'Insulin 10 U 투여.', knownDrugs: ['Insulin'] })).toEqual([]);

    // 검사값으로 파싱된 라벨 직후의 단독 IU/U 및 투약 문맥 없는 독립 U는 용량으로 파싱되지 않는다.
    expect(v3Errors({
      rawText: 'AST 35 IU, ALT 42 U, 코드 25 U\n합성약 B 10mg',
      opinion: '합성약 B 10mg 투여함. 참고 코드 99 U 확인.',
      knownDrugs: ['합성약 B'],
    })).toEqual([]);

    // 복합제 용량 계산과 제형 약어 CR은 유지된다.
    expect(v3Errors({
      rawText: '항생제C 500/125mg 투여.',
      opinion: '항생제C 625mg 투여.',
      knownDrugs: ['항생제C'],
    })).toEqual([]);
    expect(findSingleDosages('합성약 CR 100mg').map((item) => item.token)).toEqual(['100mg']);
  });
});

describe('PR A3: 병변 크기 cm와 환자 신장 cm를 직접 연결 맥락으로 구분한다', () => {
  test('신장과 병변이 한 줄에 같이 적혀도 병변 길이를 신장으로 인정하지 않는다', () => {
    const cases: Array<[string, string, string]> = [
      ['신장 165cm, 피부 병변 35cm', '35cm', '165cm'],
      ['신장 170cm, 병변 42cm', '42cm', '170cm'],
      ['신장 170cm 병변 42cm', '42cm', '170cm'],
      ['병변 42cm, 신장 170cm', '42cm', '170cm'],
    ];
    for (const [rawText, badHeight, goodHeight] of cases) {
      expect(
        v3Errors({ rawText, detail: `환자 신장 ${badHeight}로 기재됨.` })
          .some((item) => item.details?.reason === 'measure'),
        `${rawText} -> bad ${badHeight}`,
      ).toBe(true);
      expect(
        v3Errors({ rawText, detail: `환자 신장 ${goodHeight}로 확인됨.` }),
        `${rawText} -> good ${goodHeight}`,
      ).toEqual([]);

      const grounding = buildPatientMeasureGrounding(rawText);
      const patientBad: Record<string, unknown> = { height: badHeight };
      const checkedBad = validatePatientNumericFields(patientBad, grounding, rawText);
      expect(checkedBad.cleared, `${rawText} patient bad cleared`).toBe(false);
      expect(checkedBad.warnings.length, `${rawText} patient bad warnings`).toBeGreaterThan(0);
      expect(patientBad.height, `${rawText} patient bad kept`).toBe(badHeight);
      const patientGood: Record<string, unknown> = { height: goodHeight };
      const checkedGood = validatePatientNumericFields(patientGood, grounding, rawText);
      expect(checkedGood.cleared, `${rawText} patient good`).toBe(false);
      expect(checkedGood.warnings, `${rawText} patient good warnings`).toEqual([]);
    }

    expect(v3Errors({
      rawText: '체중 65kg / 170cm',
      detail: '환자 신장 170cm 확인됨.',
    })).toEqual([]);
  });
});
