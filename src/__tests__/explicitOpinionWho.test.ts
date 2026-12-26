import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { extractExplicitOpinionWhoKey } from '../domain/opinionGradeContext';
import { verifyTier1GuidelineAudit } from '../domain/verification/guidelineAudit';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, PairEval } from '../types/adr';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { applyEvalSummaryPatch } from '../workspace/whoChoice';

const baseFacts = (over: Partial<ClinicalFactsPayload> = {}): ClinicalFactsPayload => ({
  temporalOk: true,
  temporalState: 'plausible_dated',
  dechallengeImproved: true,
  priorExposureAdr: null,
  concomCanExplain: false,
  nonDrugExplain: false,
  labelStatus: 'labeled',
  rechallengeRecurred: null,
  specificTestPositive: null,
  placeboRecurred: null,
  toxicLevelDetected: null,
  doseDependent: null,
  objectiveEvidence: true,
  delayedAfterStop: false,
  firstDoseIrr: false,
  ctcaeGrade: 0,
  saeHospitalization: false,
  saeMedicallyImportant: false,
  ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'case_explicit_who',
  isBlank: false,
  rawEmr: '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생.',
  detail: '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생.',
  suspectRows: [{
    drug: '합성약 A 10mg', kpicQuery: '', dose: '10mg', doseNote: '', freq: '1', interval: '1',
    startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
  }],
  adrRows: [{
    term: '발진', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '',
    outcome: '회복됨', sae: '비중대', action: '',
  }],
  ...over,
});

describe('extractExplicitOpinionWhoKey: 명시적 WHO-UMC 등급 추출', () => {
  test('다른 척도의 영문·한글 등급과 혼동하지 않는다', () => {
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain. Naranjo Possible.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain, Naranjo Possible.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain, 재투여 양성으로 확인.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain / Naranjo Possible.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain(확실함), Naranjo Possible.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('Naranjo Possible. WHO-UMC Certain.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain으로 평가합니다. Naranjo Possible.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC Possible로 평가합니다. Naranjo Certain.')).toBe('Possible');
    expect(extractExplicitOpinionWhoKey('Naranjo 인과성 등급은 Possible.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('Naranjo 인과성 등급은 Certain.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('한국형 인과성 등급은 Possible.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('한국형 인과성 등급은 Certain.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('K-ADR 인과성 등급: Certain')).toBeNull();
    expect(extractExplicitOpinionWhoKey('CTCAE 등급은 Possible하지 않고 2등급이다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('나란조 척도상 Certain으로 산출되었다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('Naranjo 9점(Definite), 한국형 12점(Certain)으로 산출됨.')).toBeNull();
  });

  test('따옴표·괄호·한영 병기·다양한 조사 표기를 인식한다', () => {
    expect(extractExplicitOpinionWhoKey("WHO-UMC 'Certain'으로 평가합니다.")).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC "Probable"로 평가한다.')).toBe('Probable');
    expect(extractExplicitOpinionWhoKey('WHO-UMC ‘Unlikely’로 판단함.')).toBe('Unlikely');
    expect(extractExplicitOpinionWhoKey('WHO-UMC “Conditional/Unclassified”로 분류됨.')).toBe('Conditional');
    expect(extractExplicitOpinionWhoKey('WHO UMC 기준: Unassessable (평가불가)')).toBe('Unassessable');
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준 확실함(Certain)으로 평가한다.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준상 상당히 확실함으로 판단한다.')).toBe('Probable');
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준 가능함으로 평가한다.')).toBe('Possible');
    expect(extractExplicitOpinionWhoKey('WHO-UMC 가능성 적음으로 판단됨.')).toBe('Unlikely');
    expect(extractExplicitOpinionWhoKey('인과성 등급은 Certain으로 평가합니다.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('종합하면 WHO-UMC 기준 Certain으로 판단합니다.')).toBe('Certain');
    expect(extractExplicitOpinionWhoKey('인과성 등급: Probable (상당히 확실함)')).toBe('Probable');
  });

  test('부정·대조·가정·불확실한 표현은 보수적으로 null을 반환한다', () => {
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain이 아니라 Possible로 평가했다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain이 아닌 Possible로 평가했다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain은 아닙니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain이 아님.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain으로 판단할 수 없다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain 근거가 부족해 Possible로 평가함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain으로 평가하지 않았다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain보다는 Probable로 평가합니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain은 아니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준 Certain으로 보기 어렵다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준 Certain 대신 Unlikely로 판단했다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC: not Certain, rather Possible.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC: Possible rather than Certain.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC: Certain is ruled out.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준 Certain은 배제하고 Probable로 평가함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('재투여 양성이면 WHO-UMC Certain으로 평가된다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('재투여 양성이면, WHO-UMC Certain으로 평가된다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('만약 재투여 시 재발한다면 WHO-UMC Certain으로 평가한다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain으로 평가되나 추가 확인이 필요하다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain일 가능성이 있다.')).toBeNull();
  });

  test('모호한 비교·다중 등급·WHO 명칭 생략·일반 서술은 null을 반환한다', () => {
    expect(extractExplicitOpinionWhoKey('WHO-UMC Possible 또는 Certain으로 고려된다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain 및 Possible로 각각 평가된다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain, Possible 중 판단 유보.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain, 가능함 중 판단 유보.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain, Possible 중 판단 유보, Naranjo Possible.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 확실함(Possible)으로 평가함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC Certain(가능함)으로 평가함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 확실함(Possible), Naranjo Possible.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('Possible로 평가합니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('Certain으로 평가합니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('인과관계는 상당히 확실함(Probable)으로 평가합니다.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준을 참고하였으며, 추적 관찰이 가능함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('WHO-UMC 기준에 따라 검토하였고 임상적 호전이 가능함.')).toBeNull();
    expect(extractExplicitOpinionWhoKey('')).toBeNull();
  });
});

describe('V5 guidelineAudit & KAERS Blocking 3 통합 검증', () => {
  test('guidelineAudit는 다른 척도의 인과성 등급·부정·가정 표현을 WHO Certain으로 오인하지 않는다', () => {
    for (const opinion of [
      'Naranjo 인과성 등급은 Certain.',
      '한국형 인과성 등급은 Certain.',
      'WHO-UMC Certain이 아니라 Possible로 평가했다.',
      'WHO-UMC Certain이 아닌 Possible로 평가했다.',
      'WHO-UMC Certain은 아닙니다.',
      'WHO-UMC Certain이 아님.',
      'WHO-UMC Certain으로 판단할 수 없다.',
      'WHO-UMC Certain 근거가 부족해 Possible로 평가함.',
      'WHO-UMC Certain으로 평가하지 않았다.',
      'WHO-UMC Certain, Possible 중 판단 유보.',
      'WHO-UMC 확실함(Possible)으로 평가함.',
      '재투여 양성이면 WHO-UMC Certain으로 평가된다.',
    ]) {
      expect(verifyTier1GuidelineAudit({
        facts: baseFacts(),
        opinion,
      }).violations, opinion).toHaveLength(0);
    }
    expect(verifyTier1GuidelineAudit({
      facts: baseFacts(),
      opinion: "WHO-UMC 'Certain'으로 평가합니다.",
    }).violations.some((v) => v.code === 'V5' && v.severity === 'error')).toBe(true);
    expect(verifyTier1GuidelineAudit({
      facts: baseFacts(),
      opinion: 'WHO-UMC Certain. Naranjo Possible.',
    }).violations.some((v) => v.code === 'V5' && v.severity === 'error')).toBe(true);
    expect(verifyTier1GuidelineAudit({
      facts: baseFacts(),
      aiWho: 'Certain (확실함)',
      opinion: 'WHO-UMC Certain이 아닙니다.',
    }).violations.some((v) => v.code === 'V5' && v.severity === 'error')).toBe(true);
  });

  test('수동 WHO Possible 잠금 시 Naranjo 등급이 함께 있어도 WHO 모순 경고를 유지한다', () => {
    const pair: PairEval = {
      id: 'p1', term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)',
      kor: '3점 (Possible)', naranjo: '2점 (Possible)', ctcae: '', sae: '비중대', outcome: '회복됨',
    };
    const base = makeCase({ evalSummary: { ...createBlankCase().evalSummary, who: 'Possible (가능함)', pairEvals: [pair] } });
    const manualPossible = applyEvalSummaryPatch(base, { who: 'Possible (가능함)' });

    expect(kaersCopyWarnings({
      ...manualPossible,
      opinion: 'WHO-UMC Certain으로 평가합니다. Naranjo Possible.',
    })).toContain('V5 치명 검증 오류가 남아 있습니다');

    expect(kaersCopyWarnings({
      ...manualPossible,
      opinion: 'Naranjo Possible. WHO-UMC Certain으로 평가합니다.',
    })).toContain('V5 치명 검증 오류가 남아 있습니다');

    for (const safeOpinion of [
      'WHO-UMC Possible로 평가합니다. Naranjo Certain.',
      'WHO-UMC Certain이 아니라 Possible로 평가했습니다.',
      'WHO-UMC Certain이 아닌 Possible로 평가했다.',
      'WHO-UMC Certain은 아닙니다.',
      'WHO-UMC Certain이 아님.',
      'WHO-UMC Certain으로 판단할 수 없다.',
      'WHO-UMC Certain 근거가 부족해 Possible로 평가함.',
      'WHO-UMC Certain으로 평가하지 않았다.',
      'Naranjo 인과성 등급은 Certain입니다.',
      'Possible로 평가합니다.',
    ]) {
      expect(kaersCopyWarnings({
        ...manualPossible,
        opinion: safeOpinion,
      }), safeOpinion).not.toContain('V5 치명 검증 오류가 남아 있습니다');
    }

    // 의견이 보수적으로 null 처리돼도 구조화 평가 등급(evalSummary.who) 모순은 계속 차단된다.
    const unlockedCertain = makeCase({
      evalSummary: { ...createBlankCase().evalSummary, who: 'Certain (확실함)', pairEvals: [{ ...pair, who: 'Certain (확실함)' }] },
      opinion: 'WHO-UMC Certain이 아닙니다.',
    });
    expect(kaersCopyWarnings(unlockedCertain)).toContain('V5 치명 검증 오류가 남아 있습니다');

    const manualCertain = applyEvalSummaryPatch(base, { who: 'Certain (확실함)' });
    expect(kaersCopyWarnings({
      ...manualCertain,
      opinion: 'WHO-UMC Certain으로 평가합니다. Naranjo Possible.',
    })).not.toContain('V5 치명 검증 오류가 남아 있습니다');
    expect(kaersCopyWarnings({
      ...manualCertain,
      opinion: "WHO-UMC 'Certain'으로 평가합니다. Naranjo Possible.",
    })).not.toContain('V5 치명 검증 오류가 남아 있습니다');
  });
});
