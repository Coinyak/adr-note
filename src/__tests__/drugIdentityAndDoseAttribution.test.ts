import { describe, expect, test } from 'vitest';
import { buildDrugIdentityIndex } from '../domain/verification/drugIdentity';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';

describe('P0-3 한영·성분/상품명·제형·1-hop 용량 귀속 및 경고 분리', () => {
  test('1-hop 확인 별칭만 허용하고 추이 합병(계열명)·LLM 괄호·한쪽 ER/SEMI 충돌을 차단한다', () => {
    const id = buildDrugIdentityIndex({
      sourceText: '항생제(Cefazolin) 1g 투여. 항생제(Vancomycin) 1g 투여. 합성약 A(Compound A) 50mg 투여.',
      knownDrugs: ['Cefazolin', 'Vancomycin', '합성약 A', '크레스토', '로수젯', '울트라셋'],
      rowDrugs: ['가짜별칭약(GhostAlias)'],
    });
    expect(id.sameDrug('타이레놀', '아세트아미노펜')).toBe(true);
    expect(id.sameDrug('타이레놀', 'tylenol')).toBe(true);
    expect(id.sameDrug('타이레놀', 'paracetamol')).toBe(true);
    // drugQuery.ts에서 genericEn이 여러 행(단일·복합 미구분)에 걸친 성분은 자동 병합하지 않되 타 약 확정(different)으로도 오판하지 않는다.
    expect(id.sameDrug('타이레놀', 'acetaminophen')).toBe(false);
    expect(id.relationOf('타이레놀', 'acetaminophen')).toBe('uncertain');
    expect(id.relationOf('Vancomycin', '타이레놀')).toBe('different');
    expect(id.sameDrug('크레스토', '로수바스타틴')).toBe(true);
    expect(id.sameDrug('합성약 A', 'Compound A')).toBe(true);

    expect(id.sameDrug('Cefazolin', 'Vancomycin')).toBe(false);
    expect(id.sameDrug('가짜별칭약', 'GhostAlias')).toBe(false);
    expect(id.sameDrug('로수젯', '크레스토')).toBe(false);
    expect(id.sameDrug('로수젯', 'rosuvastatin')).toBe(false);
    expect(id.sameDrug('울트라셋', '트라마돌')).toBe(false);
    expect(id.sameDrug('울트라셋', '타이레놀')).toBe(false);
    expect(id.sameDrug('타이레놀', '타이레놀 ER')).toBe(false);
    expect(id.relationOf('타이레놀', '타이레놀 ER')).toBe('different');
    expect(id.sameDrug('Alpha', 'Alpha ER')).toBe(false);
    expect(id.relationOf('Alpha', 'Alpha ER')).toBe('different');
    expect(id.sameDrug('합성약 A ER', '합성약 A SEMI')).toBe(false);
  });

  test('원문 Alpha ER 50mg / Alpha 25mg 에서 Alpha ER에 25mg을 귀속하면 V3 오류로 차단한다', () => {
    const rawText = 'Alpha ER 50mg\nAlpha 25mg';
    const result = verifyNumericFormulationGuard({
      rawText,
      spans: [{ spanId: 'S0001', rawExcerpt: rawText }],
      confirmed: { suspectRows: [{ drug: 'Alpha' }, { drug: 'Alpha' }] },
      suspectRows: [{
        drug: 'Alpha ER',
        dose: '25mg',
        evidenceSpans: [{ spanId: 'S0001', quote: rawText }],
      }] as never,
    });
    expect(result.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '25mg')).toBe(true);

    const valid = verifyNumericFormulationGuard({
      rawText,
      spans: [{ spanId: 'S0001', rawExcerpt: rawText }],
      confirmed: { suspectRows: [{ drug: 'Alpha' }, { drug: 'Alpha' }] },
      suspectRows: [{
        drug: 'Alpha ER',
        dose: '50mg',
        evidenceSpans: [{ spanId: 'S0001', quote: rawText }],
      }] as never,
    });
    expect(valid.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);
  });

  test('원문 한글 상품명·원문 괄호 별칭·혼합 단위·정상 Vancomycin 농도는 통과하고 타 약 경계는 차단한다', () => {
    const rawText = '타이레놀 500mg 투여. 합성약 A(Compound A) 1mg/mL 점적.\nVancomycin trough\t10~20 ug/mL\t34.6\nOtherMed 500mg 투여.';
    const ok = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [
        { drug: '아세트아미노펜', doseNote: '0.5g' } as never,
        { drug: 'Compound A', doseNote: '1000mcg/mL' } as never,
        { drug: 'Vancomycin', doseNote: '34.6 ug/mL' } as never,
      ],
      opinion: 'tylenol 500mg, Compound A 1000mcg/mL, Vancomycin 34.6 ug/mL 확인.',
      knownDrugs: ['Vancomycin', 'OtherMed'],
    });
    expect(ok.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);

    const cross = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: 'Vancomycin', doseNote: '500mg' } as never],
      knownDrugs: ['타이레놀', 'Vancomycin', 'OtherMed'],
    });
    expect(cross.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '500mg')).toBe(true);
  });

  test('명백한 타 약 용량과 미기재 용량은 오류로 해당 칸만 보류한다', () => {
    const rawText = '타이레놀 500mg 투여. 크레스토 10mg 복용.';
    const result = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [
        { drug: '아세트아미노펜', doseNote: '10mg', startDate: '2026-11-01' } as never,
        { drug: '로수바스타틴', doseNote: '99mg', startDate: '2026-11-02' } as never,
      ],
      knownDrugs: ['아세트아미노펜', '로수바스타틴'],
    });
    const errors = result.violations.filter((v) => v.severity === 'error');
    expect(errors).toHaveLength(2);
    const cleaned = quarantineStructuredRows(
      {
        suspectRows: [
          { drug: '아세트아미노펜', doseNote: '10mg', startDate: '2026-11-01' },
          { drug: '로수바스타틴', doseNote: '99mg', startDate: '2026-11-02' },
        ],
      },
      result.violations,
    );
    expect(cleaned.rows.suspectRows[0]).toMatchObject({ drug: '아세트아미노펜', doseNote: '10mg', startDate: '2026-11-01' });
    expect(cleaned.rows.suspectRows[1]).toMatchObject({ drug: '로수바스타틴', doseNote: '99mg', startDate: '2026-11-02' });
  });

  test('인접 약명이 없는 미귀속 용량 경고는 계산값으로 오해되어 quarantine이 값을 비우거나 롤백하지 않는다', () => {
    const rawText = '합성약 A 50mg 투여. 합성약 B는 저녁 식후에 80mg으로 증량함.';
    const guard = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote: '80mg' } as never],
      knownDrugs: ['합성약 A', '합성약 B'],
    });
    const ambiguous = guard.violations.find((v) => v.details?.dosageKind === 'ambiguous_attribution');
    expect(ambiguous?.severity).toBe('warning');

    const cleaned = quarantineStructuredRows(
      { suspectRows: [{ drug: '합성약 A', doseNote: '80mg' }] },
      guard.violations,
      { suspectRows: [{ drug: '합성약 A', doseNote: '50mg' }] },
    );
    expect(cleaned.rows.suspectRows[0].doseNote).toBe('80mg');
    expect(cleaned.quarantined).toEqual([]);
  });

  test('계산 배수 경고는 dosageKind=calculated로 구분되어 기존 롤백 동작을 유지한다', () => {
    const rawText = '합성약 A 50mg 1일 2회 투여.';
    const guard = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote: '100mg' } as never],
      knownDrugs: ['합성약 A'],
    });
    const calc = guard.violations.find((v) => v.details?.reason === 'dosage');
    expect(calc?.severity).toBe('warning');
    expect(calc?.details?.dosageKind).toBe('calculated');

    const cleaned = quarantineStructuredRows(
      { suspectRows: [{ drug: '합성약 A', doseNote: '100mg' }] },
      guard.violations,
      { suspectRows: [{ drug: '합성약 A', doseNote: '50mg' }] },
    );
    expect(cleaned.rows.suspectRows[0].doseNote).toBe('50mg');
  });

  test('중복 genericEn 행(타이레놀↔acetaminophen)은 정상 용량을 V3 오류로 삭제하지 않고 확인 경고로 유지한다', () => {
    const rawText = 'acetaminophen 500mg 투여.';
    const guard = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '타이레놀', doseNote: '500mg' } as never],
      knownDrugs: ['타이레놀'],
    });
    expect(guard.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);
    expect(guard.violations.some((v) => v.severity === 'warning' && v.details?.dosageKind === 'ambiguous_attribution')).toBe(true);
    const cleaned = quarantineStructuredRows(
      { suspectRows: [{ drug: '타이레놀', doseNote: '500mg' }] },
      guard.violations,
    );
    expect(cleaned.rows.suspectRows[0].doseNote).toBe('500mg');
    expect(cleaned.quarantined).toEqual([]);
  });

  test('약물과 용량 사이에 투여경로어(정맥/경구/PO/IV)가 있어도 직접 귀속으로 인식해 불필요한 경고를 만들지 않는다', () => {
    const rawText = '합성약 A 정맥 500mg 투여. 합성약 B PO 25mg 복용.';
    const guard = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote: '500mg' } as never],
      concomRows: [{ drug: '합성약 B', doseNote: '25mg' } as never],
      knownDrugs: ['합성약 A', '합성약 B'],
    });
    expect(guard.violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('별도 상품명(로수젯 vs 크레스토) 용량 교차는 error, 상품↔성분(타이레놀 vs acetaminophen)은 경고 유지, Alpha-ER 양방향 error, 투여빈도어 직결 경고 없음', () => {
    const brandText = '로수젯 10/20mg\n크레스토 5mg';
    const crossBrand = verifyNumericFormulationGuard({
      rawText: brandText,
      suspectRows: [{ drug: '로수젯', doseNote: '5mg' } as never],
      knownDrugs: ['로수젯', '크레스토'],
    });
    expect(crossBrand.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '5mg')).toBe(true);

    const validCrestor = verifyNumericFormulationGuard({
      rawText: brandText,
      suspectRows: [{ drug: '크레스토', doseNote: '5mg' } as never],
      knownDrugs: ['로수젯', '크레스토'],
    });
    expect(validCrestor.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);

    const brandGeneric = verifyNumericFormulationGuard({
      rawText: '타이레놀 500mg\nacetaminophen 복용',
      suspectRows: [{ drug: 'acetaminophen', doseNote: '500mg' } as never],
      knownDrugs: ['타이레놀', 'acetaminophen'],
    });
    expect(brandGeneric.violations.filter((v) => v.code === 'V3' && v.severity === 'error')).toEqual([]);
    expect(brandGeneric.violations.some((v) => v.severity === 'warning' && v.details?.dosageKind === 'ambiguous_attribution')).toBe(true);

    const erText = 'Alpha-ER 50mg\nAlpha 25mg';
    const erWrong = verifyNumericFormulationGuard({
      rawText: erText,
      suspectRows: [{ drug: 'Alpha-ER', doseNote: '25mg' } as never],
      knownDrugs: ['Alpha-ER', 'Alpha'],
    });
    const plainWrong = verifyNumericFormulationGuard({
      rawText: erText,
      suspectRows: [{ drug: 'Alpha', doseNote: '50mg' } as never],
      knownDrugs: ['Alpha-ER', 'Alpha'],
    });
    expect(erWrong.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '25mg')).toBe(true);
    expect(plainWrong.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '50mg')).toBe(true);

    const freqGuard = verifyNumericFormulationGuard({
      rawText: 'Alpha 1일 1회 50mg\nBeta 25mg',
      suspectRows: [{ drug: 'Alpha', doseNote: '50mg' } as never],
      knownDrugs: ['Alpha', 'Beta'],
    });
    expect(freqGuard.violations.filter((v) => v.code === 'V3')).toEqual([]);
  });

  test('단독 별칭(한영·중복성분·단독 ER 생략)은 error 0으로 보존하고, 명확한 타약·10배·이종성분·ER 생성/교환은 error 차단한다', () => {
    const okCases: Array<[string, string, string, string[]]> = [
      ['가상론 20U IM', 'Fictolon', '20U', ['가상론']],
      ['글리아티린 400mg', 'Gliatilin', '400mg', ['글리아티린']],
      ['Airtal 100mg', 'aceclofenac', '100mg', ['Airtal']],
      ['타이레놀이알서방정 650mg', '타이레놀', '650mg', ['타이레놀이알서방정']],
      ['아세트펜 500mg', '아세트아미노펜', '500mg', ['아세트펜']],
      ['아세트펜 500mg', 'paracetamol', '500mg', ['아세트펜']],
      ['아모프렐 5mg', '암로디핀', '5mg', ['아모프렐']],
    ];
    for (const [rawText, drug, doseNote, knownDrugs] of okCases) {
      const guard = verifyNumericFormulationGuard({
        rawText,
        suspectRows: [{ drug, doseNote } as never],
        knownDrugs,
      });
      expect(guard.violations.filter((v) => v.code === 'V3' && v.severity === 'error'), `${rawText} → ${drug} ${doseNote}`).toEqual([]);
    }

    // 명확한 타약·10배·확정 다른 성분·없는 ER 생성은 error 차단 유지.
    const abText = 'Alpha 50mg\nBeta 500mg';
    expect(verifyNumericFormulationGuard({
      rawText: abText,
      suspectRows: [{ drug: 'Alpha', doseNote: '500mg' } as never],
      knownDrugs: ['Alpha', 'Beta'],
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(verifyNumericFormulationGuard({
      rawText: abText,
      suspectRows: [{ drug: 'Beta', doseNote: '50mg' } as never],
      knownDrugs: ['Alpha', 'Beta'],
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(verifyNumericFormulationGuard({
      rawText: '아스피린 100mg\n이부프로펜 200mg',
      suspectRows: [{ drug: '아스피린', doseNote: '200mg' } as never],
      knownDrugs: ['아스피린', '이부프로펜'],
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(verifyNumericFormulationGuard({
      rawText: '가상론 20U IM',
      suspectRows: [{ drug: '가상론', doseNote: '200U' } as never],
      knownDrugs: ['가상론'],
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
    expect(verifyNumericFormulationGuard({
      rawText: 'Alpha 25mg',
      suspectRows: [{ drug: 'Alpha ER', doseNote: '25mg' } as never],
      knownDrugs: ['Alpha'],
    }).violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
  });

  test('Ciprobay 400mg/200ml · Clexane 40mg/0.4ml 농도 분모 부피는 같은 스팬에 Beta 25mg이 있어도 경고를 만들지 않는다', () => {
    for (const [text, drug, doseNote] of [
      ['Ciprobay 400mg/200ml\nBeta 25mg', 'Ciprobay', '400mg/200ml'],
      ['Clexane 40mg/0.4ml\nBeta 25mg', 'Clexane', '40mg/0.4ml'],
    ] as const) {
      const guard = verifyNumericFormulationGuard({
        rawText: text,
        spans: [{ spanId: 'S0001', rawExcerpt: text }],
        suspectRows: [{ drug, doseNote, evidenceSpans: [{ spanId: 'S0001', quote: doseNote }] } as never],
        knownDrugs: [drug, 'Beta'],
      });
      expect(guard.violations.filter((v) => v.code === 'V3'), `${drug} ${doseNote}`).toEqual([]);
    }
    // 타약에 독립 주입량(200ml) 귀속 시에는 여전히 error/warning 차단.
    const crossVol = verifyNumericFormulationGuard({
      rawText: 'Ciprobay 400mg/200ml\nBeta 25mg',
      spans: [{ spanId: 'S0001', rawExcerpt: 'Ciprobay 400mg/200ml\nBeta 25mg' }],
      suspectRows: [{ drug: 'Beta', doseNote: '200ml', evidenceSpans: [{ spanId: 'S0001', quote: 'Ciprobay 400mg/200ml\nBeta 25mg' }] } as never],
      knownDrugs: ['Ciprobay', 'Beta'],
    });
    expect(crossVol.violations.some((v) => v.code === 'V3' && v.severity === 'error')).toBe(true);
  });
});
