import { describe, expect, test } from 'vitest';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from '../domain/verification/numericGuard';

const altCase = {
  rawText: '2026-12-01 합성약 A 투여. 환자 ALT 45 U/L 확인.',
  externalEvidenceTexts: externalEvidenceTextsFrom(
    [{ quote: '문헌 보고: ALT 300 U/L 이상 사례 보고 있음.' }],
    [{ summary: '요약 미입력' }],
  ),
};

describe('PR C-2: V3 외부 문헌 수치와 환자 수치 분리', () => {
  test('외부 자료에 근거한 문헌 인용 절의 수치와 환자 수치를 함께 서술한 정상 의견은 통과한다', () => {
    const res = verifyNumericFormulationGuard({
      ...altCase,
      opinion: '문헌에 ALT 300 U/L 이상 사례가 보고되어 있으나 본 환자의 확인된 ALT는 45 U/L임.',
    });
    expect(res.violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('역방향: 환자 수치로 오기재하거나 문헌 키워드가 있어도 환자 주어 절이면 계속 error로 차단한다', () => {
    for (const opinion of [
      '본 환자의 ALT는 300 U/L임.',
      '문헌을 참고했을 때 본 환자의 ALT는 300 U/L였다.',
      '논문에는 ALT 45 U/L가 기재됐으나 환자의 ALT는 300 U/L임.',
    ]) {
      const res = verifyNumericFormulationGuard({ ...altCase, opinion });
      expect(
        res.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.reason === 'contradiction'),
        opinion,
      ).toBe(true);
    }
  });

  test('역방향: 외부 문헌과 동일한 수치라도 입원·검사 보고 등 비외부 귀속 절이면 error로 차단한다', () => {
    const exactExternalCase = {
      rawText: '2026-12-01 합성약 A 투여. 환자 ALT 45 U/L 확인.',
      externalEvidenceTexts: ['문헌 보고: ALT 300 U/L 사례 보고 있음.'],
    };
    for (const opinion of [
      '입원 시 ALT 300 U/L로 보고됨.',
      '검사 결과 ALT 300 U/L로 보고되어 투약을 중단함.',
      '문헌에 간독성이 보고되었고, 입원 시 ALT 300 U/L로 보고됨.',
      '문헌에 발진이 기재됨, 환자 ALT 300 U/L로 보고됨.',
      '문헌에 발진이 기재됨, ALT 300 U/L로 보고됨.',
      '문헌에서 ALT 300. 입원 시 ALT 300 U/L로 보고됨.',
      '문헌에서 ALT 300 U/L로 보고됨.입원 시 ALT 300 U/L로 보고됨.',
      '해당 증례에서 ALT 300 U/L가 확인됨.',
    ]) {
      const res = verifyNumericFormulationGuard({ ...exactExternalCase, opinion });
      expect(
        res.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.reason === 'contradiction'),
        opinion,
      ).toBe(true);
    }

    for (const okOpinion of [
      '문헌에 ALT 300 U/L 사례가 보고되어 있으나 본 환자의 ALT는 45 U/L임.',
      '본 환자는 ALT 45 U/L, 문헌에서 ALT 300 U/L로 보고됨.',
      '문헌에 따르면, ALT 300 U/L 사례가 보고됨.',
    ]) {
      expect(
        verifyNumericFormulationGuard({ ...exactExternalCase, opinion: okOpinion }).violations.filter((v) => v.code === 'V3'),
        okOpinion,
      ).toEqual([]);
    }

    const multiAnalytes = verifyNumericFormulationGuard({
      rawText: '환자 WBC 5,000/µL, SCr 1.1 mg/dL, ALT 45 U/L, AST 40 U/L 확인.',
      externalEvidenceTexts: ['문헌 보고: WBC 3,200/µL, SCr 4.2 mg/dL, ALT 300 U/L, AST 250 U/L 사례 있음.'],
      opinion: '문헌에서 WBC 3,200/µL, SCr 4.2 mg/dL, ALT 300 U/L, AST 250 U/L가 보고됨. 본 환자는 SCr 1.1 mg/dL, ALT 45 U/L임.',
    });
    expect(multiAnalytes.violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('역방향: 외부 자료에 없는 수치는 문헌 인용 표현이 있어도 예외로 통과하지 않는다', () => {
    const res = verifyNumericFormulationGuard({
      ...altCase,
      opinion: '문헌에 ALT 999 U/L 이상 사례가 보고되어 있으나 본 환자의 확인된 ALT는 45 U/L임.',
    });
    expect(res.violations.some((v) => v.code === 'V3' && v.severity === 'error' && String(v.details?.value ?? '').includes('999u/l'))).toBe(true);
  });

  test('변형 사례: SCr·ANC 등 다른 검사값에서도 외부 근거 유무와 주어 절을 정확히 구분한다', () => {
    const scrInput = {
      rawText: '환자 SCr 1.1 mg/dL, ANC 900/µL.',
      externalEvidenceTexts: ['약물 자료: SCr 4.2 mg/dL 상승 및 ANC 150/µL 감소 증례보고.'],
    };
    expect(verifyNumericFormulationGuard({
      ...scrInput,
      opinion: '증례보고에 SCr 4.2 mg/dL 상승 사례가 있으나 본 환자의 SCr 1.1 mg/dL임.',
    }).violations.filter((v) => v.code === 'V3')).toEqual([]);

    expect(verifyNumericFormulationGuard({
      ...scrInput,
      opinion: '증례보고를 볼 때 본 환자의 SCr 4.2 mg/dL 상승임.',
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);

    expect(verifyNumericFormulationGuard({
      ...scrInput,
      opinion: '허가사항에 ANC 150/µL 사례가 있으나 환자의 ANC 900/µL임.',
    }).violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('externalEvidenceTextsFrom은 빈 요약 및 요약 미입력 placeholder를 제외한다', () => {
    expect(externalEvidenceTextsFrom(
      [{ quote: '  ' }, { quote: '공식 문헌 ALT 300 U/L' }],
      [{ summary: '요약 미입력' }, { summary: '미입력' }, { summary: '사용자 자료 SCr 2.0 mg/dL' }],
    )).toEqual(['공식 문헌 ALT 300 U/L', '사용자 자료 SCr 2.0 mg/dL']);
  });
});
