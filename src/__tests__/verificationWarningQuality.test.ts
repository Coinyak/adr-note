import { describe, expect, test } from 'vitest';
import { verifyLiteratureCitationAudit } from '../domain/verification/citationAudit';
import { buildDoseGrounding, isDirectlySupportedByRowQuote, validateDoseAgainstRowQuotes } from '../domain/verification/numericDosing';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { quarantineStructuredRows } from '../domain/verification/numericQuarantine';

describe('V3 미귀속 용량 중복 제거 및 안내 문구 정확성', () => {
  test.each([
    ['동일 표기 반복', '합성약 A 투여. 초회 50mg 투여 후 50mg 유지.', '50mg'],
    ['g/mg 단위 환산 반복', '합성약 A 투여. 초회 50mg 투여 후 0.05g 유지.', '50mg'],
    ['농도 단위 환산 반복', '합성약 A 점적. 초기 1mg/mL, 이후 1000mcg/mL 유지.', '1mg/mL'],
    ['주입 속도 환산 반복', '합성약 A 주입. 초기 5mg/min, 유지 300mg/hr.', '300mg/hr'],
    ['복합제 동일 용량 반복', '합성약 A 투여. 초회 500/125mg, 유지 500/125 mg.', '500/125mg'],
    ['동일 용량 + 분수 파생량', '합성약 A 투여. 50mg 1/2 vial 투여.', '50mg'],
  ])('타 약 없이 같은 용량이 반복되면(%s) 미귀속 경고를 만들지 않는다', (_label, rawText, doseNote) => {
    const result = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote } as never],
      opinion: `합성약 A ${doseNote}을 투여하였다.`,
      knownDrugs: ['합성약 A'],
    });
    expect(result.violations.filter((v) => v.details?.reason === 'dosage')).toEqual([]);
  });

  test.each([
    ['서로 다른 단일 용량', '합성약 A 투여. 초회 25mg 투여 후 50mg으로 증량.', '50mg'],
    ['단일 용량과 주입 속도 혼재', '합성약 A 투여. 50mg 준비. 50mg/hr 주입.', '50mg'],
    ['복합제 먼저, 단일제 나중', '합성약 A 투여. 500/125mg 처방. 500mg 언급.', '500mg'],
    ['단일제 먼저, 복합제 나중', '합성약 A 투여. 500mg 언급. 500/125mg 처방.', '500mg'],
  ])('타 약 없이 구별되는 여러 미귀속 용량이 있으면(%s) 경고는 유지하되 다른 약물로 단정하지 않는다', (_label, rawText, doseNote) => {
    const result = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote } as never],
      knownDrugs: ['합성약 A'],
    });
    const ambiguous = result.violations.filter((v) => v.details?.dosageKind === 'ambiguous_attribution');
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0].severity).toBe('warning');
    expect(ambiguous[0].message).not.toContain('다른 약물');
    expect(ambiguous[0].message).toMatch(/어떤 용량|구별되는 용량/);

    const cleaned = quarantineStructuredRows(
      { suspectRows: [{ drug: '합성약 A', doseNote }] },
      result.violations,
      { suspectRows: [{ drug: '합성약 A', doseNote: '25mg' }] },
    );
    expect(cleaned.rows.suspectRows[0].doseNote).toBe(doseNote);
    expect(cleaned.quarantined).toEqual([]);
  });

  test('실제 다른 약물이 함께 있으면 같은 용량이 반복되어도 다른 약물 혼동 경고를 유지한다', () => {
    const rawText = '합성약 A 투여. 합성약 B 투여. 50mg 투여 후 50mg 유지.';
    const result = verifyNumericFormulationGuard({
      rawText,
      suspectRows: [{ drug: '합성약 A', doseNote: '50mg' } as never],
      knownDrugs: ['합성약 A', '합성약 B'],
    });
    const ambiguous = result.violations.filter((v) => v.details?.dosageKind === 'ambiguous_attribution');
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0].severity).toBe('warning');
    expect(ambiguous[0].message).toContain('다른 약물');
  });

  test('단일 약물 동일 용량이 반복된 인용과 다른 용량 인용을 구분한다', () => {
    const repeatText = '합성약 A 투여. 초회 50mg 투여 후 0.05g 유지.';
    const repeatGrounding = buildDoseGrounding(repeatText, ['합성약 A']);
    const [singleFact] = buildDoseGrounding('50mg', ['합성약 A']).facts;
    expect(
      isDirectlySupportedByRowQuote(singleFact, ['초회 50mg 투여 후 0.05g 유지.'], repeatGrounding, {
        knownDrugs: ['합성약 A'],
        rowDrug: '합성약 A',
      }),
    ).toBe(true);

    const distinctText = '합성약 A 투여. 초회 25mg 투여. 이후 50mg 유지.';
    const distinctGrounding = buildDoseGrounding(distinctText, ['합성약 A']);
    expect(
      isDirectlySupportedByRowQuote(singleFact, ['초회 25mg 투여. 이후 50mg 유지.'], distinctGrounding, {
        knownDrugs: ['합성약 A'],
        rowDrug: '합성약 A',
      }),
    ).toBe(false);

    const quoteFindings = validateDoseAgainstRowQuotes('50mg', ['초회 25mg 투여.'], distinctGrounding, {
      knownDrugs: ['합성약 A'],
      rowDrug: '합성약 A',
    });
    expect(quoteFindings).toHaveLength(1);
    expect(quoteFindings[0].ambiguousAttribution).toBe(true);
    expect(quoteFindings[0].ambiguityReason).toBe('multiple_doses');
  });

  test('동일성 미확정 별칭, 타 약 교차 귀속 오류, 제형 불일치 오류는 계속 보존된다', () => {
    const uncertain = verifyNumericFormulationGuard({
      rawText: 'acetaminophen 500mg 투여.',
      suspectRows: [{ drug: '타이레놀', doseNote: '500mg' } as never],
      knownDrugs: ['타이레놀'],
    });
    expect(uncertain.violations.some((v) => v.severity === 'warning' && v.details?.dosageKind === 'ambiguous_attribution')).toBe(true);

    const crossDrug = verifyNumericFormulationGuard({
      rawText: 'Alpha 50mg 투여. Beta 80mg 투여.',
      suspectRows: [{ drug: 'Alpha', doseNote: '80mg' } as never],
      knownDrugs: ['Alpha', 'Beta'],
    });
    expect(crossDrug.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '80mg')).toBe(true);

    const erMismatch = verifyNumericFormulationGuard({
      rawText: 'Alpha ER 50mg 투여. Alpha 25mg 투여.',
      suspectRows: [{ drug: 'Alpha ER', doseNote: '25mg' } as never],
      knownDrugs: ['Alpha ER', 'Alpha'],
    });
    expect(erMismatch.violations.some((v) => v.code === 'V3' && v.severity === 'error' && v.details?.value === '25mg')).toBe(true);
  });
});

describe('V6 문헌 조회 불가/확인 불가 문구와 긍정된 허가 주장 구분', () => {
  const otherDrugEvidence = [
    { status: 'ok', drug: 'OtherDrug', quote: 'OtherDrug label mentions headache.' },
  ];
  const targetDrugEvidenceNoAdr = [
    { status: 'ok', drug: '합성약 A', quote: '합성약 A label mentions nausea only.' },
  ];

  test.each([
    '합성약 A의 허가사항은 조회 불가입니다.',
    '합성약 A의 허가사항이 조회되지 않았습니다.',
    '합성약 A의 허가사항을 조회하지 못했습니다.',
    '합성약 A의 허가사항은 미조회 상태입니다.',
    '합성약 A의 허가사항이 조회되지 않아 발진이 기재되어 있는지는 알 수 없습니다.',
    '합성약 A의 허가사항이 조회 불가하여 발진 기재되었는지 알 수 없습니다.',
  ])('선조회 문헌이 있을 때 단순 조회 불가 문구(%s)는 긍정된 허가 주장으로 오인하지 않는다', (opinion) => {
    const resOther = verifyLiteratureCitationAudit({
      opinion,
      suspectRows: [{ drug: '합성약 A' }],
      adrRows: [{ term: '발진' }],
      evidence: otherDrugEvidence,
    });
    expect(resOther.violations).toEqual([]);

    const resNoAdr = verifyLiteratureCitationAudit({
      opinion,
      suspectRows: [{ drug: '합성약 A' }],
      adrRows: [{ term: '발진' }],
      evidence: targetDrugEvidenceNoAdr,
    });
    expect(resNoAdr.violations).toEqual([]);
  });

  test.each([
    '합성약 A의 허가사항에 발진이 기재되어 있으며, 국내 용량은 조회 불가입니다.',
    '합성약 A의 허가사항에 발진 기재됨, 추가 자료는 조회 불가입니다.',
    '추가 자료는 조회 불가이나 합성약 A의 허가사항에 발진이 포함됩니다.',
    '합성약 A의 허가사항에 발진이 등재되어 있고 추가 자료는 조회 불가입니다.',
    '허가사항은 조회 불가이나 합성약 A의 허가사항에 발진이 수록되어 있습니다.',
    '합성약 A 발진은 허가사항에 기재된 이상반응이나 원문은 조회하지 못함.',
    '합성약 A 발진은 허가사항에 반영되어 있으나 원문 조회 불가.',
    '합성약 A 발진은 허가사항 기재 이상반응임(원문 미조회).',
    '합성약 A의 허가사항에 발진이 기재되어 있습니다.',
  ])('긍정된 허가 주장이 포함된 문장(%s)은 조회 불가 문구가 섞여 있어도 계속 검증한다', (opinion) => {
    const res = verifyLiteratureCitationAudit({
      opinion,
      suspectRows: [{ drug: '합성약 A' }],
      adrRows: [{ term: '발진' }],
      evidence: targetDrugEvidenceNoAdr,
    });
    expect(res.violations.some((v) => v.code === 'V6' && v.details?.reason === 'license_adr_unconfirmed')).toBe(true);
  });

  test('조회된 공식 문헌이 전혀 없을 때는 긍정·부정 허가 주장 모두 계속 경고한다', () => {
    for (const opinion of [
      '합성약 A의 허가사항에 발진이 기재되어 있습니다.',
      '합성약 A의 허가사항에 발진이 기재되어 있지 않습니다.',
    ]) {
      const res = verifyLiteratureCitationAudit({
        opinion,
        suspectRows: [{ drug: '합성약 A' }],
        adrRows: [{ term: '발진' }],
        evidence: [],
      });
      expect(res.violations.some((v) => v.code === 'V6')).toBe(true);
    }
  });
});
