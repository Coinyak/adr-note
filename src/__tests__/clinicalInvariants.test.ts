import { describe, expect, it } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  assessAiCausalityUpgrade,
  buildDeterministicTemporalFacts,
  checkDosageInvariants,
  checkRecoveryContradiction,
  checkUnanchoredSymptoms,
  checkUnverifiedClinicalClaims,
  extractDosageTokens,
} from '../utils/clinicalInvariants';
import {
  findCompoundStrengths,
  findDuplicateDosages,
  hasImprovementPhrase,
  hasUnknownRecoveryPhrase,
} from '../utils/clinicalInvariantRules.mjs';
import { buildReportSystemPrompt } from '../utils/chatPrompt';

describe('clinicalInvariants P0 guardrails', () => {
  it('detects compound strength distortion (Case 3) and duplicate dosage tokens (Case 1)', () => {
    const source =
      '2026-05-01 Amoprel 1.67/16.67/4.17mg 1회 복용 후 두통 발생';
    const distorted = checkDosageInvariants(
      source,
      'Amoprel 5/50/12.5mg 복용 후 두통이 발생했습니다.',
    );
    expect(distorted.violations.length).toBeGreaterThan(0);
    expect(distorted.violations[0]).toContain('5/50/12.5mg');

    const preserved = checkDosageInvariants(
      source,
      'Amoprel 1.67/16.67/4.17mg 복용 후 두통이 발생했습니다.',
    );
    expect(preserved.violations).toHaveLength(0);

    const duplicated = checkDosageInvariants(
      'Crestor 10mg tab 복용',
      'Crestor 10mg tab (rosuvastatin) 10mg 복용 후 소화불량이 발생했습니다.',
    );
    expect(duplicated.warnings.length).toBeGreaterThan(0);
    expect(duplicated.warnings[0]).toContain('10mg');

    expect(extractDosageTokens('Amoprel 1.67/16.67/4.17mg, Crestor 10 mg')).toEqual([
      '1.67/16.67/4.17mg',
      '10mg',
    ]);
  });

  it('detects unanchored symptoms added beyond source text and ADR rows (Case 1)', () => {
    const source = 'Crestor 10mg 복용 후 소화불량 및 속쓰림이 발생하였다.';
    const bad = checkUnanchoredSymptoms(
      source,
      'Crestor 10mg 복용 후 복통과 소화불량, 속쓰림이 발생하였다.',
      ['소화불량', '속쓰림'],
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain('복통');

    const good = checkUnanchoredSymptoms(
      source,
      'Crestor 10mg 복용 후 소화불량 및 속쓰림이 발생하였다.',
      ['소화불량', '속쓰림'],
    );
    expect(good).toHaveLength(0);
  });

  it('detects recovery contradiction (Case 9) and Probable when dechallenge is null', () => {
    const contradicted = checkRecoveryContradiction(
      '중단 후 CK 150으로 감소하였으나 회복 여부를 확인할 수 없어 Probable로 평가합니다.',
    );
    expect(contradicted.length).toBeGreaterThan(0);

    const unknownProbable = checkRecoveryContradiction(
      '중단 후 호전 여부는 미상이나 Probable로 평가합니다.',
      null,
    );
    expect(unknownProbable.length).toBeGreaterThan(0);

    const consistent = checkRecoveryContradiction(
      '중단 후 CK 150으로 감소해 호전이 확인되어 Probable로 평가합니다.',
      true,
    );
    expect(consistent).toHaveLength(0);
  });

  it('computes deterministic temporal facts and injects them into review prompt', () => {
    const curCase = {
      ...createBlankCase(),
      detail: 'Amoprel 1회 복용 후 두통 발생',
      suspectRows: [
        {
          drug: 'Amoprel 1.67/16.67/4.17mg',
          kpicQuery: '아모프렐',
          dose: '1',
          doseNote: '',
          freq: '1',
          interval: '1',
          startDate: '2026-05-01',
          endDate: '2026-05-01',
          indication: '고혈압',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
        {
          drug: 'Crestor 10mg',
          kpicQuery: '크레스토',
          dose: '10mg',
          doseNote: '',
          freq: '1',
          interval: '1',
          startDate: '2026-04-28',
          endDate: '',
          indication: '고지혈증',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        },
      ],
      adrRows: [
        {
          term: '두통',
          meddra: 'Headache',
          startDate: '2026-05-01',
          endDate: '',
          timeNote: '',
          outcome: '모름',
          sae: '비중대',
          action: '',
        },
      ],
    };

    const facts = buildDeterministicTemporalFacts(curCase);
    expect(facts).toHaveLength(2);
    expect(facts[0]).toContain('투약 당일 발현, 0일');
    expect(facts[1]).toContain('투약 후 발현, +3일');

    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase,
    });
    expect(prompt).not.toContain('[사전 계산된 시간관계 — 임의 역전 금지]');
    expect(prompt).not.toContain('이 값과 반대로 서술하지 말 것');
    expect(prompt).toContain('두통');
  });

  it('does not treat dates, blood pressure, or VAS ratios as compound strengths', () => {
    const cores = (text: string) => findCompoundStrengths(text).map((item) => item.core);
    expect(cores('2026/05/01 내원, 2026/05/02 발현')).toEqual([]);
    expect(cores('10/17 내원 후 10/18 퇴원')).toEqual([]);
    expect(cores('BP 120/80 mmHg, VAS 4/10')).toEqual([]);
    expect(cores('Amoprel 5/50/12.5mg 복용')).toEqual(['5/50/12.5']);
    expect(cores('Twynsta 40/5mg 복용')).toEqual(['40/5']);
    expect(cores('Amoprel 1.67/16.67/4.17 복용')).toEqual(['1.67/16.67/4.17']);

    const dateOnly = checkDosageInvariants(
      '2026-05-01 내원, BP 120/80, 복통 발생',
      '2026/05/01 내원, BP 130/90, 복통 발생',
    );
    expect(dateOnly.violations).toHaveLength(0);
  });

  it('recognizes unit-suffixed three-part strengths that resemble date tuples', () => {
    const cores = (text: string) => findCompoundStrengths(text).map((item) => item.core);
    expect(cores('합성복합정 5/10/25mg 복용')).toEqual(['5/10/25']);
    expect(cores('합성복합정 5/10/25 mg 복용')).toEqual(['5/10/25']);
    expect(cores('합성복합정 5/10/25μg 복용')).toEqual(['5/10/25']);
    expect(cores('25/05/01 내원')).toEqual([]);
    expect(cores('2026/05/01 내원')).toEqual([]);
    expect(cores('2026/05/01mg 내원')).toEqual([]);

    const preserved = checkDosageInvariants(
      '합성복합정 5/10/25mg 복용 후 두통 발생',
      '합성복합정 5/10/25mg 복용 후 두통이 발생했습니다.',
    );
    expect(preserved.violations).toHaveLength(0);

    const distorted = checkDosageInvariants(
      '합성복합정 5/10/25mg 복용 후 두통 발생',
      '합성복합정 5/10/12.5mg 복용 후 두통이 발생했습니다.',
    );
    expect(distorted.violations.length).toBeGreaterThan(0);
    expect(distorted.violations.some((violation) => violation.includes('5/10/12.5'))).toBe(true);
  });

  it('distinguishes dose-unit changes and drug-to-strength swaps', () => {
    const unitChanged = checkDosageInvariants('합성약A 40/5mg 복용', '합성약A 40/5g 복용');
    expect(unitChanged.violations.some((violation) => violation.includes('40/5g'))).toBe(true);

    const omittedUnit = checkDosageInvariants(
      '합성약A 1.67/16.67/4.17mg 복용',
      '합성약A 1.67/16.67/4.17 복용',
    );
    expect(omittedUnit.violations).toHaveLength(0);

    const swapped = checkDosageInvariants(
      '합성약A 40/5mg, 합성약B 80/10mg 복용',
      '합성약A 80/10mg, 합성약B 40/5mg 복용',
    );
    expect(swapped.violations).toHaveLength(2);
    expect(swapped.violations.join(' ')).toContain('80/10mg');
    expect(swapped.violations.join(' ')).toContain('40/5mg');
  });

  it('ignores the same dose repeated for a different drug', () => {
    expect(findDuplicateDosages('합성약A 10mg, 합성약B 10mg 복용 후 두통')).toHaveLength(0);
    expect(
      findDuplicateDosages('Twynsta 40/5mg (telmisartan/amlodipine) 40/5mg 복용'),
    ).toHaveLength(1);
    expect(findDuplicateDosages('합성약A 10mg, 10mg 복용 후 두통')).toHaveLength(1);
  });

  it('does not treat negated improvement or unknown-recovery wording as contradictions', () => {
    expect(hasImprovementPhrase('CK는 정상화되지 않았으며 회복 여부 미상')).toBe(false);
    expect(hasImprovementPhrase('CK가 정상화되었습니다')).toBe(true);
    expect(hasImprovementPhrase('중단 후 호전이 확인되었습니다')).toBe(true);
    expect(hasImprovementPhrase('호전 여부는 확인할 수 없다')).toBe(false);
    expect(
      checkRecoveryContradiction('CK가 감소해 호전이 확인되었으나 회복 여부 미상으로 Possible로 평가합니다.'),
    ).toHaveLength(1);
    expect(
      checkRecoveryContradiction('CK는 정상화되지 않았으며 회복 여부 미상으로 Possible로 평가합니다.'),
    ).toHaveLength(0);
    expect(hasUnknownRecoveryPhrase('회복 여부는 확인되지 않았습니다')).toBe(true);
    expect(hasUnknownRecoveryPhrase('회복이 확인되었습니다')).toBe(false);
  });

  it('compares recovery cues by adverse-event subject', () => {
    expect(
      checkRecoveryContradiction(
        '발진은 호전되었으나 두통의 회복 여부 미상으로 Possible로 평가합니다.',
        true,
      ),
    ).toHaveLength(0);
    expect(
      checkRecoveryContradiction(
        '발진은 호전되었으나 회복 여부 미상으로 Possible로 평가합니다.',
        true,
      ),
    ).toHaveLength(1);
  });

  it('does not use a negated symptom in the source as an anchor', () => {
    const negated = checkUnanchoredSymptoms(
      '복통은 없었고 소화불량이 발생하였다.',
      '복통과 소화불량이 발생하였다.',
      ['소화불량'],
    );
    expect(negated).toHaveLength(1);
    expect(negated[0]).toContain('복통');

    const negatedSynonym = checkUnanchoredSymptoms(
      '가려움이 없었고 두드러기가 발생하였다.',
      '소양감과 두드러기가 발생하였다.',
      ['두드러기'],
    );
    expect(negatedSynonym).toHaveLength(1);
    expect(negatedSynonym[0]).toContain('소양감');

    const notOccurred = checkUnanchoredSymptoms(
      '복통은 발생하지 않았고 소화불량이 발생하였다.',
      '복통과 소화불량이 발생하였다.',
      ['소화불량'],
    );
    expect(notOccurred).toHaveLength(1);
    expect(notOccurred[0]).toContain('복통');
  });

  it('does not flag dose reduction as recovery improvement', () => {
    const doseReduction = checkRecoveryContradiction(
      '용량을 감소하였으나 회복 여부를 확인할 수 없어 Possible로 평가합니다.',
    );
    expect(doseReduction).toHaveLength(0);

    const symptomDecrease = checkRecoveryContradiction(
      '증상이 감소하였으나 회복 여부를 확인할 수 없어',
    );
    expect(symptomDecrease.length).toBeGreaterThan(0);

    const numericDecrease = checkRecoveryContradiction(
      'CK가 150으로 감소하였으나 회복 여부 미상',
    );
    expect(numericDecrease.length).toBeGreaterThan(0);
  });

  it('ignores negated symptoms, non-clinical 구역, and standard synonym substitutions', () => {
    expect(
      checkUnanchoredSymptoms(
        'Crestor 복용 후 소화불량이 발생하였다.',
        '복통은 없었으며 소화불량이 있었습니다.',
      ),
    ).toHaveLength(0);

    expect(
      checkUnanchoredSymptoms('병동에서 관찰하였다.', '병동 구역이 넓었습니다.'),
    ).toHaveLength(0);

    expect(
      checkUnanchoredSymptoms('가려움이 발생하였다.', '소양감이 발생하였습니다.'),
    ).toHaveLength(0);

    expect(
      checkUnanchoredSymptoms('오심이 발생하였다.', '구역이 발생하였습니다.'),
    ).toHaveLength(0);

    expect(
      checkUnanchoredSymptoms('복통이 발생하였다.', '구역감이 발생하였습니다.'),
    ).toHaveLength(1);
  });

  it('detects adjacent compound strength duplicates and warns on omission', () => {
    const duplicated = checkDosageInvariants(
      'Twynsta 40/5mg 복용',
      'Twynsta 40/5mg (telmisartan/amlodipine) 40/5mg을 복용하였습니다.',
    );
    expect(duplicated.violations).toHaveLength(0);
    expect(duplicated.warnings.some((warning) => warning.includes('40/5mg'))).toBe(true);

    const omitted = checkDosageInvariants(
      'Amoprel 1.67/16.67/4.17mg 복용',
      'Amoprel 복용 후 두통이 발생하였습니다.',
    );
    expect(omitted.violations).toHaveLength(0);
    expect(omitted.warnings.some((warning) => warning.includes('생략'))).toBe(true);
  });

  it('accepts qualifying Probable wording when dechallenge improvement is unknown', () => {
    expect(
      checkRecoveryContradiction(
        '중단 후 호전 여부는 미상이며 Probable보다는 Possible로 평가합니다.',
        null,
      ),
    ).toHaveLength(0);
    expect(
      checkRecoveryContradiction(
        '중단 후 호전 여부는 미상이나 Probable로 단정하기 어렵습니다.',
        null,
      ),
    ).toHaveLength(0);
    expect(
      checkRecoveryContradiction(
        '중단 후 호전 여부는 미상이나 Probable로 평가합니다.',
        null,
      ).length,
    ).toBeGreaterThan(0);
  });

  it('deduplicates every deterministic temporal fact without a cap', () => {
    const adrRows = Array.from({ length: 10 }, (_, index) => ({
      term: `합성 증상 ${index}`,
      meddra: '',
      startDate: '2026-05-01',
      endDate: '',
      timeNote: '',
      outcome: '모름',
      sae: '비중대',
      action: '',
    }));
    const suspectRow = {
      drug: 'Amoprel 1.67/16.67/4.17mg',
      kpicQuery: '아모프렐',
      dose: '1',
      doseNote: '',
      freq: '1',
      interval: '1',
      startDate: '2026-05-01',
      endDate: '2026-05-01',
      indication: '고혈압',
      meddraCode: '',
      action: '투여중지',
      rechallenge: '재투여하지 않음',
      lot: '',
    };
    const curCase = {
      ...createBlankCase(),
      adrRows,
      suspectRows: [suspectRow, suspectRow, suspectRow, suspectRow],
    };
    const facts = buildDeterministicTemporalFacts(curCase);
    expect(new Set(facts).size).toBe(facts.length);
    expect(facts.length).toBe(10);
  });

  it('keeps AI Probable when a criterion is only unknown and blocks it when a confirmed fact contradicts it', () => {
    const unknownRecovery = assessAiCausalityUpgrade(
      'Possible (가능함)',
      'Probable (상당히 확실함)',
      { temporalOk: true, dechallengeImproved: null, concomCanExplain: null, nonDrugExplain: false },
    );
    expect(unknownRecovery.blocked).toBe(false);
    expect(unknownRecovery.message).toContain('중단 후 호전 여부 미상');

    const concomitantCause = assessAiCausalityUpgrade(
      'Possible (가능함)',
      'Certain (확실함)',
      {
        temporalOk: true,
        dechallengeImproved: true,
        concomCanExplain: true,
        nonDrugExplain: false,
        rechallengeRecurred: true,
      },
    );
    expect(concomitantCause.blocked).toBe(true);
    expect(concomitantCause.message).toContain('병용약으로 설명 가능');

    const clearProbable = assessAiCausalityUpgrade(
      'Probable (상당히 확실함)',
      'Probable (상당히 확실함)',
      { temporalOk: true, dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false },
    );
    expect(clearProbable.blocked).toBe(false);

    const clearCertain = assessAiCausalityUpgrade(
      'Probable (상당히 확실함)',
      'Certain (확실함)',
      {
        temporalOk: true,
        dechallengeImproved: true,
        concomCanExplain: false,
        nonDrugExplain: false,
        rechallengeRecurred: true,
      },
    );
    expect(clearCertain.blocked).toBe(false);

    for (const rechallenge of [null, false, undefined] as const) {
      const unconfirmedCertain = assessAiCausalityUpgrade(
        'Probable (상당히 확실함)',
        'Certain (확실함)',
        { temporalOk: true, dechallengeImproved: true, concomCanExplain: false, nonDrugExplain: false, rechallengeRecurred: rechallenge },
      );
      expect(unconfirmedCertain.blocked).toBe(true);
      expect(unconfirmedCertain.message).toContain('재투여 양성 또는 결정적 특이검사 미확인');
    }
  });

  it('flags recovery and lab claims that the source does not support', () => {
    const unsupportedRecovery = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 발진 발생. 경과 기록 없음.',
      '합성약 A 중단 후 호전되어 Probable로 평가합니다.',
      null,
    );
    expect(unsupportedRecovery.some((warning) => warning.includes('호전/회복'))).toBe(true);

    const confirmedRecovery = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 발진 발생. 중단 후 발진 호전.',
      '합성약 A 중단 후 호전되어 Probable로 평가합니다.',
      true,
    );
    expect(confirmedRecovery).toEqual([]);

    const uncertainWording = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 발진 발생. 경과 기록 없음.',
      '합성약 A 중단 후 호전 여부는 미상이며 Possible로 평가합니다.',
      null,
    );
    expect(uncertainWording).toEqual([]);

    const hallucinatedLab = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 발진 발생.',
      '중단 후 CK 150으로 감소하여 호전이 확인되었습니다.',
      true,
    );
    expect(hallucinatedLab.some((warning) => warning.includes('CK 150'))).toBe(true);

    const recordedLab = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 발진 발생. CK 150 확인.',
      'CK 150으로 확인되었습니다.',
      true,
    );
    expect(recordedLab).toEqual([]);

    const hallucinatedKoreanLab = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 부종 발생.',
      '중단 시 크레아티닌 1.8로 상승하였으나 경과는 확인 중입니다.',
      null,
    );
    expect(hallucinatedKoreanLab.some((warning) => warning.includes('크레아티닌 1.8'))).toBe(true);

    const synonymLab = checkUnverifiedClinicalClaims(
      '합성약 A 투여 후 Cr 1.8, SCr 1.8 확인.',
      '크레아티닌 1.8 및 creatinine 1.8 소견이 관찰되었습니다.',
      true,
    );
    expect(synonymLab).toEqual([]);
  });
});
