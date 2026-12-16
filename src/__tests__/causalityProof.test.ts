import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import {
  computeDataSufficiency,
  computeWhoGrade,
  effectiveTemporalOk,
  resolveTemporalState,
} from '../domain/causalityRules';
import { evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';

function baseFacts(over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload {
  return {
    temporalOk: null,
    temporalState: undefined,
    dechallengeImproved: null,
    priorExposureAdr: null,
    concomCanExplain: null,
    nonDrugExplain: null,
    labelStatus: 'unknown',
    rechallengeRecurred: null,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: false,
    delayedAfterStop: false,
    firstDoseIrr: false,
    ctcaeGrade: 0,
    saeHospitalization: false,
    saeMedicallyImportant: false,
    ...over,
  };
}

const datedProbable = (): ClinicalFactsPayload => baseFacts({
  temporalOk: true,
  temporalState: 'plausible_dated',
  dechallengeImproved: true,
  concomCanExplain: false,
  nonDrugExplain: false,
});

interface GoldenVector {
  name: string;
  facts: ClinicalFactsPayload;
  expected: {
    whoGrade: string;
    korScore: number;
    korGrade: string;
    korItem1Score: number;
    korItem1State: string;
    naranjoScore: number;
    naranjoGrade: string;
    naranjoItem2Score: number;
    naranjoItem2State: string;
    temporalState: string;
    dataSufficiency: string;
    ctcaeSummary: string;
    emrLabelAdvice: string;
  };
}

const goldenVectors: GoldenVector[] = JSON.parse(
  readFileSync('src/__tests__/fixtures/causality-golden-vectors.json', 'utf8'),
);

describe('K1 — 인과성 상태 정규화와 전수 불변식', () => {
  test('Rust↔TS 대표 골든 벡터가 WHO-UMC·한국형·Naranjo·CTCAE·충분도에서 일치한다', () => {
    expect(goldenVectors.length).toBeGreaterThanOrEqual(20);
    for (const vector of goldenVectors) {
      const evaluated = evaluateFactsLocalFallback(vector.facts, 'clinical');
      const expected = vector.expected;
      expect(evaluated.who, vector.name).toBe(expected.whoGrade);
      expect(evaluated.kor, vector.name).toBe(`${expected.korScore}점 (${expected.korGrade})`);
      expect(evaluated.korItems[0].score, vector.name).toBe(expected.korItem1Score);
      expect(evaluated.korItems[0].state, vector.name).toBe(expected.korItem1State);
      expect(evaluated.naranjo, vector.name).toBe(`${expected.naranjoScore}점 (${expected.naranjoGrade})`);
      expect(evaluated.naranjoItems[1].score, vector.name).toBe(expected.naranjoItem2Score);
      expect(evaluated.naranjoItems[1].state, vector.name).toBe(expected.naranjoItem2State);
      expect(evaluated.temporalState, vector.name).toBe(expected.temporalState);
      expect(evaluated.dataSufficiency, vector.name).toBe(expected.dataSufficiency);
      expect(evaluated.ctcae, vector.name).toBe(expected.ctcaeSummary);
      expect(evaluated.emrBox, vector.name).toBe(expected.emrLabelAdvice);
    }
  });

  test('공식 규칙이 계산한 등급은 모든 골든 벡터에서 V5 Tier 1 불변식을 위반하지 않는다', () => {
    for (const vector of goldenVectors) {
      const ruleWho = computeWhoGrade(vector.facts);
      const audit = verifyTier1GuidelineAudit({ facts: vector.facts, ruleWho, aiWho: ruleWho });
      expect(audit.violations, vector.name).toEqual([]);
    }
  });

  test('temporalOk가 null이어도 상태 힌트가 dated/contradictory이면 충분도·WHO·한국형 1번·Naranjo 2번이 일치한다', () => {
    const dated = baseFacts({
      temporalOk: null,
      temporalState: 'plausible_dated',
      dechallengeImproved: true,
      concomCanExplain: false,
      nonDrugExplain: false,
    });
    expect(effectiveTemporalOk(dated)).toBe(true);
    expect(resolveTemporalState(dated)).toBe('plausible_dated');
    expect(computeWhoGrade(dated)).toBe('Probable (상당히 확실함)');
    expect(computeDataSufficiency(dated)).toBe('sufficient');
    const datedEval = evaluateFactsLocalFallback(dated, 'clinical');
    expect(datedEval.korItems[0]).toMatchObject({ score: 3, state: 'ok' });
    expect(datedEval.naranjoItems[1]).toMatchObject({ score: 2, state: 'ok' });
    expect(datedEval.who).toBe('Probable (상당히 확실함)');
    expect(datedEval.dataSufficiency).toBe('sufficient');

    const contradictory = baseFacts({
      temporalOk: null,
      temporalState: 'contradictory',
      dechallengeImproved: false,
      labelStatus: 'labeled',
    });
    expect(effectiveTemporalOk(contradictory)).toBe(false);
    expect(resolveTemporalState(contradictory)).toBe('contradictory');
    expect(computeWhoGrade(contradictory)).toBe('Unlikely (가능성 적음)');
    expect(computeDataSufficiency(contradictory)).toBe('sufficient');
    const contraEval = evaluateFactsLocalFallback(contradictory, 'clinical');
    expect(contraEval.korItems[0]).toMatchObject({ score: -3, state: 'no' });
    expect(contraEval.naranjoItems[1]).toMatchObject({ score: -1, state: 'no' });
    expect(contraEval.who).toBe('Unlikely (가능성 적음)');
    expect(contraEval.dataSufficiency).toBe('sufficient');
  });

  test('명시적 temporalOk가 힌트보다 우선하며 모순된 조합도 정규화된다', () => {
    const explicitTrue = datedProbable();
    explicitTrue.temporalState = 'contradictory';
    expect(resolveTemporalState(explicitTrue)).toBe('plausible_dated');
    expect(computeWhoGrade(explicitTrue)).toBe('Probable (상당히 확실함)');
    const trueEval = evaluateFactsLocalFallback(explicitTrue, 'clinical');
    expect(trueEval.korItems[0].score).toBe(3);
    expect(trueEval.naranjoItems[1].score).toBe(2);

    const explicitFalse = baseFacts({
      temporalOk: false,
      temporalState: 'plausible_dated',
      dechallengeImproved: true,
      labelStatus: 'labeled',
    });
    expect(resolveTemporalState(explicitFalse)).toBe('contradictory');
    expect(computeWhoGrade(explicitFalse)).toBe('Unlikely (가능성 적음)');
    expect(computeDataSufficiency(explicitFalse)).toBe('sufficient');
    const falseEval = evaluateFactsLocalFallback(explicitFalse, 'clinical');
    expect(falseEval.korItems[0].score).toBe(-3);
    expect(falseEval.naranjoItems[1].score).toBe(-1);
  });

  test('상태 힌트가 누락·보완 공백이면 Conditional/Unassessable과 자료 부족을 유지한다', () => {
    const missing = baseFacts({ temporalState: 'missing_unverifiable' });
    expect(computeWhoGrade(missing)).toBe('Unassessable (평가불가)');
    expect(computeDataSufficiency(missing)).toBe('insufficient');
    const missingEval = evaluateFactsLocalFallback(missing, 'clinical');
    expect(missingEval.korItems[0]).toMatchObject({ score: 0, state: 'na' });
    expect(missingEval.naranjoItems[1]).toMatchObject({ score: 0, state: 'na' });

    for (const state of ['missing_supplementable', 'plausible_window_only'] as const) {
      const gap = baseFacts({ temporalState: state });
      expect(computeWhoGrade(gap)).toBe('Conditional (평가곤란)');
      expect(computeDataSufficiency(gap)).toBe('partial_temporal_gap');
      const gapEval = evaluateFactsLocalFallback(gap, 'clinical');
      expect(gapEval.korItems[0].score).toBe(0);
      expect(gapEval.naranjoItems[1].score).toBe(0);
    }
  });
});

describe('K1 — V5 Tier 1 불변식 보강', () => {
  test('재투여 재발이 확인되지 않았는데 AI가 Certain을 반환하면 치명 위반으로 차단한다', () => {
    const facts = datedProbable();
    const audit = verifyTier1GuidelineAudit({
      facts,
      ruleWho: 'Probable (상당히 확실함)',
      aiWho: 'Certain (확실함)',
    });
    expect(audit.ok).toBe(false);
    expect(audit.violations.some((item) =>
      item.code === 'V5' && item.severity === 'error'
      && item.message.includes('Certain') && item.message.includes('재투여'),
    )).toBe(true);
    expect(audit.cards).toHaveLength(1);
  });

  test('재투여 재발이 확인된 Certain과 Probable은 통과한다', () => {
    const facts = { ...datedProbable(), rechallengeRecurred: true };
    const certain = verifyTier1GuidelineAudit({
      facts,
      ruleWho: 'Certain (확실함)',
      aiWho: 'Certain (확실함)',
    });
    expect(certain.violations).toEqual([]);
    const probable = verifyTier1GuidelineAudit({
      facts: datedProbable(),
      ruleWho: 'Probable (상당히 확실함)',
      aiWho: 'Probable (상당히 확실함)',
    });
    expect(probable.violations).toEqual([]);
  });

  test('Unassessable·Conditional·시간 역전 불변식을 AI 등급에 적용한다', () => {
    const unverifiable = baseFacts({ temporalState: 'missing_unverifiable' });
    const unverifiableAudit = verifyTier1GuidelineAudit({
      facts: unverifiable,
      ruleWho: computeWhoGrade(unverifiable),
      aiWho: 'Unlikely (가능성 적음)',
    });
    expect(unverifiableAudit.violations.some((item) => item.message.includes('Unassessable'))).toBe(true);
    expect(verifyTier1GuidelineAudit({
      facts: unverifiable,
      ruleWho: computeWhoGrade(unverifiable),
      aiWho: 'Unassessable (평가불가)',
    }).violations).toEqual([]);

    const conditional = baseFacts({ temporalOk: null, temporalState: 'missing_supplementable' });
    const possibleAudit = verifyTier1GuidelineAudit({
      facts: conditional,
      ruleWho: 'Conditional (평가곤란)',
      aiWho: 'Possible (가능함)',
    });
    expect(possibleAudit.violations.some((item) => item.severity === 'error')).toBe(false);
    expect(possibleAudit.cards).toHaveLength(1);
    expect(possibleAudit.warnings.some((item) => item.includes('다릅니다'))).toBe(true);
    expect(verifyTier1GuidelineAudit({
      facts: conditional,
      ruleWho: 'Conditional (평가곤란)',
      aiWho: 'Conditional (평가곤란)',
    }).violations).toEqual([]);

    const contradictory = baseFacts({ temporalOk: null, temporalState: 'contradictory' });
    const contradictionAudit = verifyTier1GuidelineAudit({
      facts: contradictory,
      ruleWho: 'Unlikely (가능성 적음)',
      aiWho: 'Conditional (평가곤란)',
    });
    expect(contradictionAudit.violations.some((item) => item.severity === 'error' && item.message.includes('시간 역전'))).toBe(true);
    expect(verifyTier1GuidelineAudit({
      facts: contradictory,
      ruleWho: 'Unlikely (가능성 적음)',
      aiWho: 'Unlikely (가능성 적음)',
    }).violations).toEqual([]);
  });

  test('모든 상태 조합에서 공식 등급과 AI 등급이 같으면 V5가 통과하고 Certain은 재투여를 요구한다', () => {
    const grades = [
      'Certain (확실함)',
      'Probable (상당히 확실함)',
      'Possible (가능함)',
      'Unlikely (가능성 적음)',
      'Conditional (평가곤란)',
      'Unassessable (평가불가)',
    ];
    const temporalVariants: Array<Partial<ClinicalFactsPayload>> = [
      { temporalOk: null, temporalState: 'missing_unverifiable' },
      { temporalOk: null, temporalState: 'missing_supplementable' },
      { temporalOk: null, temporalState: 'plausible_window_only' },
      { temporalOk: null, temporalState: 'plausible_dated' },
      { temporalOk: null, temporalState: 'plausible_narrative' },
      { temporalOk: null, temporalState: 'contradictory' },
      { temporalOk: true, temporalState: 'plausible_dated' },
      { temporalOk: false, temporalState: 'contradictory' },
    ];
    for (const temporal of temporalVariants) {
      for (const dechallengeImproved of [null, true, false]) {
        for (const rechallengeRecurred of [null, true, false]) {
          const facts = baseFacts({
            ...temporal,
            dechallengeImproved,
            concomCanExplain: false,
            nonDrugExplain: false,
            rechallengeRecurred,
          });
          const official = computeWhoGrade(facts);
          const selfAudit = verifyTier1GuidelineAudit({ facts, ruleWho: official, aiWho: official });
          expect(selfAudit.violations, `${JSON.stringify(facts)}`).toEqual([]);
          if (rechallengeRecurred !== true) {
            const certainAudit = verifyTier1GuidelineAudit({ facts, ruleWho: official, aiWho: 'Certain (확실함)' });
            expect(certainAudit.violations.some((item) => item.message.includes('재투여')), `${JSON.stringify(facts)}`).toBe(true);
          }
        }
      }
    }
    expect(grades).toHaveLength(6);
  });
});
