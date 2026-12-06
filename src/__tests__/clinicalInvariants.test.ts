import { describe, expect, it } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import {
  buildDeterministicTemporalFacts,
  checkDosageInvariants,
  checkRecoveryContradiction,
  checkUnanchoredSymptoms,
  extractDosageTokens,
} from '../utils/clinicalInvariants';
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
    expect(prompt).toContain('[사전 계산된 시간관계 — 임의 역전 금지]');
    expect(prompt).toContain('+3일');
  });
});
