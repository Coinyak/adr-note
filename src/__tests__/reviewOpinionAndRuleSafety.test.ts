import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { applyReviewResponse } from '../workspace/reviewResult';
import {
  applyReviewCausalityGuardrails,
  applyReviewOpinionFallback,
  KEPT_EXISTING_OPINION_NOTICE,
  MISSING_AI_OPINION_NOTICE,
} from '../workspace/ai/reviewCausalityGuard';
import type { AdrCase, ReportConfig } from '../types/adr';

afterEach(() => {
  vi.restoreAllMocks();
});

const baseConfig: ReportConfig = {
  ...DEFAULT_REPORT_CONFIG,
  evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
  opinionParts: {
    clinical: true,
    concomDiff: true,
    literature: true,
    causality: true,
    severity: true,
    rechallenge: true,
  },
  ending: 'concise',
  customRules: [],
  evaluationProfiles: [],
};

function makeSyntheticCase(overrides: Partial<AdrCase> = {}): AdrCase {
  const base = createBlankCase();
  return {
    ...base,
    id: 'synthetic_opinion_rule_case',
    isBlank: false,
    detail: '',
    rawEmr: '',
    opinion: '',
    suspectRows: [],
    adrRows: [],
    concomRows: [],
    evalSummary: {
      ...base.evalSummary,
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '3점 (Possible)',
      ctcae: 'CTCAE 미평가 · 비중대',
      emrBox: '',
    },
    ...overrides,
  };
}

describe('검토의견 누락 시 로컬 문장 자동 대체 금지 (applyReviewOpinionFallback)', () => {
  const fallbackArgs = {
    reportConfig: baseConfig,
    caseRules: [] as string[],
    policy: 'clinical' as const,
  };

  test('성공한 새 AI 응답이 검토의견을 누락하면 공란을 유지하고 안내 경고를 추가한다', () => {
    const warnings = new Set<string>();
    const target = makeSyntheticCase({
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '2026-11-02', indication: '합성 적응증', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '합성 발진', meddra: '', startDate: '2026-11-02', endDate: '2026-11-03',
        timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
      }],
    });

    const out = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: target,
      newAiReview: true,
      aiOpinionError: '',
      guardrailWarnings: warnings,
    });

    expect(out.working.opinion).toBe('');
    expect(out.changed).toBe(false);
    expect(warnings.size).toBe(1);
    expect(Array.from(warnings)[0]).toContain('검토의견');
  });

  test('skipAi·오프라인·실패·형식 오류(newAiReview=false)에서는 기존 규칙 검토의견을 생성한다', () => {
    const warnings = new Set<string>();
    const target = makeSyntheticCase({
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '2026-11-02', indication: '합성 적응증', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '합성 발진', meddra: '', startDate: '2026-11-02', endDate: '2026-11-03',
        timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
      }],
    });

    const out = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: target,
      newAiReview: false,
      aiOpinionError: '',
      guardrailWarnings: warnings,
    });

    expect(out.working.opinion).toContain('합성약 A');
    expect(out.working.opinion).toContain('합성 발진');
    expect(out.working.showOpinion).toBe(true);
    expect(out.changed).toBe(true);
    expect(warnings.size).toBe(0);
  });

  test('긴 기록 Step C opinionError 또는 수동 작성 잠금 또는 기존 의견이 있으면 건드리지 않는다', () => {
    const target = makeSyntheticCase({
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '2026-11-02', indication: '합성 적응증', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '합성 발진', meddra: '', startDate: '2026-11-02', endDate: '2026-11-03',
        timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
      }],
    });

    const w1 = new Set<string>();
    const stepC = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: target,
      newAiReview: true,
      aiOpinionError: 'AI 답에 검토의견이 없습니다.',
      guardrailWarnings: w1,
    });
    expect(stepC.working.opinion).toBe('');
    expect(stepC.changed).toBe(false);
    expect(w1.size).toBe(0);

    const w2 = new Set<string>();
    const manualLocked = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: { ...target, customOpinionEdited: true },
      newAiReview: true,
      aiOpinionError: '',
      guardrailWarnings: w2,
    });
    expect(manualLocked.working.opinion).toBe('');
    expect(manualLocked.changed).toBe(false);
    expect(w2.size).toBe(0);

    const w3 = new Set<string>();
    const existingOpinion = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: { ...target, opinion: '기존 작성 의견' },
      newAiReview: true,
      aiOpinionError: '',
      guardrailWarnings: w3,
    });
    expect(existingOpinion.working.opinion).toBe('기존 작성 의견');
    expect(existingOpinion.changed).toBe(false);
    expect(w3.size).toBe(0);
  });

  test('newAiReview=false라도 who가 미평가면 로컬 문장을 만들지 않는다', () => {
    const warnings = new Set<string>();
    const out = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: makeSyntheticCase({
        evalSummary: { ...createBlankCase().evalSummary, who: '미평가' },
      }),
      newAiReview: false,
      aiOpinionError: '',
      guardrailWarnings: warnings,
    });
    expect(out.working.opinion).toBe('');
    expect(out.changed).toBe(false);
    expect(warnings.size).toBe(0);
  });

  test('새 AI 응답이 의견을 누락하면 기존 수동·자동 의견을 모두 삭제하거나 reconcile로 덮어쓰지 않고 유지 안내만 남긴다', () => {
    const base = makeSyntheticCase({
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '2026-11-02', indication: '합성 적응증', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '합성 발진', meddra: '', startDate: '2026-11-02', endDate: '2026-11-03',
        timeNote: '', outcome: '회복됨', sae: '중대(입원)', action: '',
      }],
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Probable (상당히 확실함)',
        kor: '7점 (Probable)',
        naranjo: '6점 (Probable)',
      },
    });
    const parsed = parseAdrUpdateResponse('```adr-update\n{"causality":{"who":"Probable (상당히 확실함)"}}\n```');
    if (!parsed.ok) throw new Error('failed to parse synthetic adr-update');

    for (const customOpinionEdited of [false, true]) {
      const existingText = 'WHO-UMC Possible로 작성한 기존 의견이며 비중대 사례로 기재함.';
      const withOpinion = { ...base, opinion: existingText, customOpinionEdited };
      const applied = applyReviewResponse(withOpinion, parsed);

      expect(applied.hasIncomingOpinion).toBe(false);
      // reconcileOpinionSeverity로 기존 의견이 임의 변경되지 않아야 한다.
      expect(applied.working.opinion).toBe(existingText);

      const warnings = new Set<string>();
      const guarded = applyReviewCausalityGuardrails(applied.working, [], warnings, {
        preserveOpinion: !applied.hasIncomingOpinion,
      });
      // reconcileOpinionCausality로 기존 의견이 임의 변경되지 않아야 한다.
      expect(guarded.working.opinion).toBe(existingText);
      expect(guarded.conflicts).toHaveLength(0);

      const out = applyReviewOpinionFallback({
        ...fallbackArgs,
        working: guarded.working,
        newAiReview: true,
        opinionMissing: !applied.hasIncomingOpinion,
        aiOpinionError: '',
        guardrailWarnings: warnings,
      });
      expect(out.working.opinion).toBe(existingText);
      expect(out.changed).toBe(false);
      expect(warnings.has(KEPT_EXISTING_OPINION_NOTICE)).toBe(true);
      expect(warnings.has(MISSING_AI_OPINION_NOTICE)).toBe(false);
    }

    // 빈칸일 때는 기존 의견 유지 안내 없이 누락 안내만 1회 남긴다.
    const emptyWarnings = new Set<string>();
    const emptyOut = applyReviewOpinionFallback({
      ...fallbackArgs,
      working: base,
      newAiReview: true,
      opinionMissing: true,
      aiOpinionError: '',
      guardrailWarnings: emptyWarnings,
    });
    expect(emptyOut.working.opinion).toBe('');
    expect(Array.from(emptyWarnings)).toEqual([MISSING_AI_OPINION_NOTICE]);
  });
});

describe('ruleEngine.buildLocalProseOpinion 안전성 및 다단어 WHO 등급 표기', () => {
  test('이상반응 근거 사건이 없으면 발생이나 시간적 선후관계를 단정하지 않는다', () => {
    const noAdr = makeSyntheticCase({
      detail: '외래 추적 중 호전됨',
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '',
        action: '투여중지', rechallenge: '모름', lot: '',
      }],
      adrRows: [],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '미평가' },
    });
    const text = buildLocalProseOpinion(noAdr, baseConfig);
    expect(text).not.toContain('증상이 발현');
    expect(text).not.toContain('시간적 선후관계가 타당');
    expect(text).not.toContain('시간적 선후관계가 확인됨');
  });

  test('의심약이 없고 이상반응만 있을 때 의심의약품 투여를 단정하지 않는다', () => {
    const noSuspect = makeSyntheticCase({
      suspectRows: [],
      suspectedDrug: '',
      adrRows: [{
        term: '합성 두통', meddra: '', startDate: '2026-11-02', endDate: '',
        timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
      }],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Conditional (평가곤란)', kor: '미평가', naranjo: '미평가', ctcae: '미평가' },
    });
    const text = buildLocalProseOpinion(noSuspect, baseConfig);
    expect(text).not.toContain('의심의약품 투여 후');
    expect(text).not.toContain('시간적 선후관계가 확인됨');
    expect(text).not.toContain('시간적 선후관계가 타당');
  });

  test('사건과 약물이 모두 없고 미평가면 빈 문자열을 반환한다', () => {
    const empty = makeSyntheticCase({
      evalSummary: { ...createBlankCase().evalSummary, who: '미평가', kor: '미평가', naranjo: '미평가', ctcae: '미평가', emrBox: '' },
    });
    expect(buildLocalProseOpinion(empty, baseConfig)).toBe('');
  });

  test('Conditional·Unlikely·미평가이고 호전 근거가 없으면 시간적 선후관계가 확인됨을 단정하지 않는다', () => {
    const pairBase = {
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
        startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '',
        action: '알 수 없음', rechallenge: '모름', lot: '',
      }],
      adrRows: [{
        term: '합성 발진', meddra: '', startDate: '', endDate: '',
        timeNote: '', outcome: '', sae: '비중대', action: '',
      }],
    };
    for (const who of ['Conditional (평가곤란)', 'Unlikely (가능성 적음)', '미평가']) {
      const text = buildLocalProseOpinion(
        makeSyntheticCase({
          ...pairBase,
          evalSummary: { ...createBlankCase().evalSummary, who, kor: '미평가', naranjo: '미평가', ctcae: '미평가' },
        }),
        baseConfig,
      );
      expect(text, who).not.toContain('시간적 선후관계가 확인됨');
      expect(text, who).not.toContain('투여 후');
      expect(text, who).not.toContain('시간적 선후관계가 타당하지');
    }
  });

  test('회복됨·회복중이나 WHO 등급만으로 투여 후 발생 또는 시간적 타당함을 단정하지 않는다', () => {
    for (const who of ['Certain (확실함)', 'Probable (상당히 확실함)', 'Possible (가능함)', 'Conditional (평가곤란)', 'Unlikely (가능성 적음)', 'Unassessable (평가불가)', '미평가']) {
      const target = makeSyntheticCase({
        detail: '외래에서 호전됨 기록 있음',
        suspectRows: [{
          drug: '합성약 A', kpicQuery: '합성약 A', dose: '10mg', doseNote: '', freq: '1', interval: '1',
          startDate: '', endDate: '', indication: '', meddraCode: '',
          action: '투여중지', rechallenge: '모름', lot: '',
        }],
        adrRows: [{
          term: '합성 발진', meddra: '', startDate: '', endDate: '',
          timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
        }],
        evalSummary: { ...createBlankCase().evalSummary, who, kor: '미평가', naranjo: '미평가', ctcae: '미평가' },
      });
      const text = buildLocalProseOpinion(target, baseConfig);
      expect(text, who).toContain('합성약 A');
      expect(text, who).toContain('합성 발진');
      expect(text, who).not.toContain('투여 후');
      expect(text, who).not.toContain('시간적 선후관계가 타당');
      expect(text, who).not.toContain('시간적 선후관계가 확인됨');
      expect(text, who).not.toContain('시간적 선후관계가 타당하지');
    }
  });

  test('공용 WHO 파서로 다단어 등급이 공백에서 절단되지 않는다', () => {
    const cases: Array<{ who: string; expected: string }> = [
      { who: '상당히 확실함 (Probable)', expected: "WHO-UMC 'Probable'" },
      { who: '가능성 적음 (Unlikely)', expected: "WHO-UMC 'Unlikely'" },
      { who: 'Conditional / Unclassified', expected: "WHO-UMC 'Conditional'" },
      { who: 'WHO-UMC Possible', expected: "WHO-UMC 'Possible'" },
      { who: '판단 보류 (추가 확인)', expected: "WHO-UMC '판단 보류 (추가 확인)'" },
    ];
    for (const { who, expected } of cases) {
      const text = buildLocalProseOpinion(
        makeSyntheticCase({
          evalSummary: { ...createBlankCase().evalSummary, who, kor: '미평가', naranjo: '미평가', ctcae: '미평가' },
        }),
        baseConfig,
      );
      expect(text, who).toContain(expected);
    }
  });
});
