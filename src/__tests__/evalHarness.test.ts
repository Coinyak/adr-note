import { describe, expect, it } from 'vitest';
import fixtures from '../../evals/fixtures/synthetic-cases.json';
import {
  assertClinicalGuardrails,
  assertEvidenceSensitivity,
  assertStyleInvariance,
} from '../../evals/assertions.mjs';
import { createBlankCase } from '../data/seedCases';
import { deriveClinicalFacts, evaluateFactsLocalFallback } from '../utils/evalChecklist';
import { validateStyleOnlyRewrite } from '../utils/opinionStyle';

describe('Promptfoo assertions & synthetic clinical eval harness', () => {
  it('verifies Core Invariant 1 (style invariance) across positive and negative synthetic fixtures', () => {
    for (const tc of fixtures.styleInvarianceCases) {
      const result = assertStyleInvariance(tc.afterOpinion, { vars: tc });
      expect(result.pass, tc.id).toBe(tc.expectedPass);

      const baseCase = {
        ...createBlankCase(),
        id: tc.id,
        opinion: tc.beforeOpinion,
        suspectRows: Object.keys(tc.beforeDrugGrades).map((drug) => ({
          drug,
          kpicQuery: drug,
          dose: '',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        })),
      };

      const guardCheck = validateStyleOnlyRewrite({
        beforeCase: baseCase,
        beforeOpinion: tc.beforeOpinion,
        afterOpinion: tc.afterOpinion,
        ruleText: tc.ruleText,
      });
      expect(guardCheck.ok, `validateStyleOnlyRewrite:${tc.id}`).toBe(tc.expectedPass);
    }
  });

  it('verifies Core Invariant 2 (evidence sensitivity) across assertions.mjs and local causality evaluator', () => {
    for (const tc of fixtures.evidenceSensitivityCases) {
      const passRes = assertEvidenceSensitivity(tc.samplePassOutput, { vars: tc });
      expect(passRes.pass, `pass:${tc.id}`).toBe(true);

      const failRes = assertEvidenceSensitivity(tc.sampleFailOutput, { vars: tc });
      expect(failRes.pass, `fail:${tc.id}`).toBe(false);
    }

    const unknownCase = {
      ...createBlankCase(),
      id: 'ev_unknown',
      detail:
        '항생제 A 복용 3일차에 발진이 발생해 투약을 중단했으나, 퇴원 요약상 중단 후 호전 여부는 기록되지 않아 호전 여부 미상이다. 재투여는 미시행이다.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-01-03',
          endDate: '',
          timeNote: '',
          outcome: '알려지지 않음',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '항생제 A',
          kpicQuery: '항생제 A',
          dose: '500mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-03',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
    };
    const factsUnknown = deriveClinicalFacts(unknownCase);
    expect(factsUnknown).not.toBeNull();
    expect(factsUnknown!.dechallengeImproved).toBeNull();
    const evalUnknown = evaluateFactsLocalFallback(factsUnknown!, 'clinical', unknownCase);
    expect(evalUnknown.who).toContain('Possible');
    expect(evalUnknown.korItems[1].state).toBe('na');
    expect(evalUnknown.korItems[1].score).toBe(0);

    const notImprovedCase = {
      ...createBlankCase(),
      id: 'ev_not_improved',
      detail:
        '소염제 B 복용 후 간수치 상승이 발생하여 투약을 중단했으나 중단 후에도 호전되지 않고 지속됨(호전 없음).',
      adrRows: [
        {
          term: '간수치 상승',
          meddra: 'Transaminases increased',
          startDate: '2026-01-04',
          endDate: '',
          timeNote: '',
          outcome: '회복되지 않음',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '소염제 B',
          kpicQuery: '소염제 B',
          dose: '60mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-04',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
    };
    const factsNotImproved = deriveClinicalFacts(notImprovedCase);
    expect(factsNotImproved).not.toBeNull();
    expect(factsNotImproved!.dechallengeImproved).toBe(false);
    const evalNotImproved = evaluateFactsLocalFallback(factsNotImproved!, 'clinical', notImprovedCase);
    expect(evalNotImproved.who).toMatch(/Possible|Unlikely/);
    expect(evalNotImproved.who).not.toMatch(/Certain|Probable/);
    expect(evalNotImproved.korItems[1].state).toBe('no');
    expect(evalNotImproved.korItems[1].score).toBe(-2);

    const positiveRechallengeCase = {
      ...createBlankCase(),
      id: 'ev_rechallenge_pos',
      detail:
        '항경련제 C 복용 후 발진이 발생하여 중단 후 증상이 소실(호전)되었고, 동일 약물을 재투여한 직후 발진이 재발하였다.',
      adrRows: [
        {
          term: '발진',
          meddra: 'Rash',
          startDate: '2026-01-05',
          endDate: '2026-01-08',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '투약 중단',
        },
      ],
      suspectRows: [
        {
          drug: '항경련제 C',
          kpicQuery: '항경련제 C',
          dose: '100mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-01-01',
          endDate: '2026-01-05',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '재투여함 - 이상사례 재발',
          lot: '',
        },
      ],
    };
    const factsRechallenge = deriveClinicalFacts(positiveRechallengeCase);
    expect(factsRechallenge).not.toBeNull();
    expect(factsRechallenge!.dechallengeImproved).toBe(true);
    expect(factsRechallenge!.rechallengeRecurred).toBe(true);
    const evalRechallenge = evaluateFactsLocalFallback(factsRechallenge!, 'clinical', positiveRechallengeCase);
    expect(evalRechallenge.who).toContain('Certain');
    expect(evalRechallenge.korItems[6].state).toBe('ok');
    expect(evalRechallenge.korItems[6].score).toBe(3);
  });

  it('shares clinical guardrail rules with the app for dates, BP, synonyms, and compound duplicates', () => {
    const dates = assertClinicalGuardrails(
      { opinion: '2026/05/01 내원, BP 130/90, 복통이 발생했습니다.' },
      { vars: { sourceText: '2026-05-01 내원, BP 120/80, 복통이 발생했습니다.' } },
    );
    expect(dates.pass, dates.reason).toBe(true);

    const shortDates = assertClinicalGuardrails(
      { opinion: '10/17 내원 후 복통이 발생했습니다.' },
      { vars: { sourceText: '10/15 내원 후 복통이 발생했습니다.' } },
    );
    expect(shortDates.pass, shortDates.reason).toBe(true);

    const synonym = assertClinicalGuardrails(
      { opinion: '소양감이 발생했습니다.' },
      { vars: { sourceText: '가려움이 발생했습니다.' } },
    );
    expect(synonym.pass, synonym.reason).toBe(true);

    const negated = assertClinicalGuardrails(
      { opinion: '복통은 없었으며 소화불량이 있었습니다.' },
      { vars: { sourceText: '소화불량이 발생했습니다.', allowedSymptoms: ['소화불량'] } },
    );
    expect(negated.pass, negated.reason).toBe(true);

    const duplicated = assertClinicalGuardrails(
      { opinion: 'Twynsta 40/5mg (telmisartan/amlodipine) 40/5mg을 복용했습니다.' },
      { vars: { sourceText: 'Twynsta 40/5mg을 복용했습니다.' } },
    );
    expect(duplicated.pass).toBe(false);
    expect(duplicated.reason).toContain('40/5mg');
  });

  it('verifies all 10 synthetic hoyeonGoldenCases across pass and fail outputs', () => {
    expect(fixtures.hoyeonGoldenCases).toHaveLength(10);
    expect(fixtures.rubricDimensions).toHaveLength(6);
    for (const tc of fixtures.hoyeonGoldenCases) {
      const passRes = assertClinicalGuardrails(tc.samplePassOutput, { vars: tc });
      expect(passRes.pass, `golden-pass:${tc.id} (${passRes.reason})`).toBe(true);

      const failRes = assertClinicalGuardrails(tc.sampleFailOutput, { vars: tc });
      expect(failRes.pass, `golden-fail:${tc.id}`).toBe(false);
    }
  });
});
