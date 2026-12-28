import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, ReportConfig } from '../types/adr';
import type { EvaluationProfile } from '../types/settings';
import { getTier1SafetyReason } from '../domain/governance/ruleConflicts';
import { compileRules } from '../domain/governance/ruleCompiler';
import { buildLocalProseOpinion, rebuildCaseTexts } from '../utils/ruleEngine';
import { holdUngroundedNumbers, runReviewPath } from './support/reviewPath';
import { buildReportSystemPrompt } from '../utils/chatPrompt';

function caseWith(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_fact_guard',
    isBlank: false,
    rawEmr: '합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.',
    detail: '합성약 A 10mg 투여 후 발진. ANC 420/mm³ 확인.',
    suspectRows: [{
      drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
      freq: '1', interval: '1', startDate: '2026-11-01', endDate: '2026-11-02',
      indication: '합성 적응증', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
    }],
    adrRows: [{
      term: '발진', meddra: '', startDate: '2026-11-01', endDate: '2026-11-03',
      timeNote: '', outcome: '회복됨', sae: '비중대', action: '',
    }],
    ...over,
  };
}

describe('B CodeRabbit 재검토 — 사실 가드·규칙 분석·표시 경계', () => {
  test('정상 참고 기준치·ULN·1일 총용량·동등 단위는 과차단하지 않고, 환자 관측값 변조는 계속 차단한다', () => {
    const working = caseWith({
      rawEmr: '합성약 A 10mg 1일 1회 투여 후 발진. ANC 420/mm³, AST 210 U/L 확인.',
      detail: '합성약 A 10mg 1일 1회 투여 후 발진. ANC 420/mm³, AST 210 U/L 확인.',
    });
    const safeOpinion = 'ANC <500/µL 및 체온 >39.0°C는 CTCAE 기준이며 ULN의 3배 기준을 검토하였다. AST 210 U/L(정상치 0-40) 상승. 1일 총용량 10mg으로 요약한다. ANC 420/µL 확인.';
    const safe = holdUngroundedNumbers(working, {
      opinion: safeOpinion,
      detail: 'ANC <500/µL 기준에 해당하지 않으며 ANC 420/µL로 확인되었다.',
    } as never);
    expect(safe.warnings).toEqual([]);
    expect(safe.data.opinion).toBe(safeOpinion);
    expect(safe.data.detail).toContain('ANC 420/µL');

    const forged = holdUngroundedNumbers(working, {
      opinion: 'ANC 350/µL로 감소하였다.',
      detail: 'ANC 350/µL로 감소하였다.',
      adrRows: [{ term: '발진', timeNote: 'ANC <500/µL' }],
    } as never);
    expect(forged.data.opinion).toBe('ANC 350/µL로 감소하였다.');
    expect(forged.data.detail).toBe('ANC 350/µL로 감소하였다.');
    expect(forged.data.adrRows?.[0].timeNote).toBe('ANC <500/µL');
    expect(forged.warnings.length).toBeGreaterThanOrEqual(3);

    const referenceSource = caseWith({
      rawEmr: '정상 참고 ANC <500/µL. 합성약 A 10mg 투여 후 발진.',
      detail: '정상 참고 ANC <500/µL. 합성약 A 10mg 투여 후 발진.',
    });
    const thresholdAsPatient = holdUngroundedNumbers(referenceSource, {
      opinion: 'ANC 500/µL 확인.',
    } as never);
    expect(verifyNumericFormulationGuard({ rawText: referenceSource.rawEmr, opinion: 'ANC 500/µL 확인.' }).violations).toEqual([
      expect.objectContaining({ code: 'V3', severity: 'warning', details: expect.objectContaining({ reason: 'missing_evidence' }) }),
    ]);
    expect(thresholdAsPatient.data.opinion).toBe('ANC 500/µL 확인.');

    // 원문에서 나올 수 없는 용량과 비교기호로 위장한 환자 관측값은 보존하되 경고를 남긴다.
    const forgedTotal = holdUngroundedNumbers(working, {
      opinion: '1일 총용량 37mg으로 요약한다.',
    } as never);
    expect(forgedTotal.data.opinion).toBe('1일 총용량 37mg으로 요약한다.');
    expect(forgedTotal.warnings.length).toBeGreaterThan(0);
    const comparatorBypass = holdUngroundedNumbers(working, {
      opinion: 'ANC <500/mm³ 확인.',
    } as never);
    expect(comparatorBypass.data.opinion).toBe('ANC <500/mm³ 확인.');
    expect(comparatorBypass.warnings.length).toBeGreaterThan(0);

    // 원문 용량을 곱한 총용량은 계산식을 안내하며 유지하고, 참고 상한은 허용한다.
    const derivedSource = caseWith({
      rawEmr: '합성약 A 50mg 1일 2회 복용 후 발진. 수치 1000 U/L 확인.',
      detail: '합성약 A 50mg 1일 2회 복용 후 발진. 수치 1000 U/L 확인.',
      suspectRows: [],
    });
    const derivedSafe = holdUngroundedNumbers(derivedSource, {
      opinion: '1일 총용량 100mg으로 요약한다. 수치 1000 U/L(정상 상한 1000 U/L) 확인.',
    } as never);
    expect(derivedSafe.warnings).toEqual([expect.stringContaining('50mg × 2')]);
    expect(derivedSafe.data.opinion).toContain('100mg');
  });

  test('단위 없는 환자 체중·신장은 체중·신장 단위 근거가 있을 때만 통과한다', () => {
    const otherUnits = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진. HR 60 bpm. 보조제 60 mg 투여.',
      detail: '합성약 A 10mg 투여 후 발진. HR 60 bpm. 보조제 60 mg 투여.',
    });
    const blocked = holdUngroundedNumbers(otherUnits, { patient: { weight: '60' } } as never);
    expect(blocked.data.patient?.weight).toBe('60');
    expect(blocked.warnings.some((item) => item.includes('체중'))).toBe(true);

    const grounded = caseWith({
      rawEmr: '합성약 A 10mg 투여 후 발진. 체중 60kg, 신장 154cm.',
      detail: '합성약 A 10mg 투여 후 발진. 체중 60kg, 신장 154cm.',
    });
    const allowed = holdUngroundedNumbers(grounded, { patient: { weight: '60', height: '154' } } as never);
    expect(allowed.data.patient?.weight).toBe('60');
    expect(allowed.data.patient?.height).toBe('154');
    expect(allowed.warnings).toEqual([]);
  });

  test('비활성 평가 방식의 차단 규칙은 현재 요청에 적용되지 않고 활성 위험 규칙만 제외된다', () => {
    const baseProfile: EvaluationProfile = {
      id: 'normal', name: '정상 방식', criteria: '검토의견은 존댓말로 쓴다.', styleRules: [],
      policy: 'clinical', evalTools: DEFAULT_REPORT_CONFIG.evalTools,
      opinionParts: DEFAULT_REPORT_CONFIG.opinionParts, ending: 'polite',
    };
    const unsafeProfile: EvaluationProfile = {
      ...baseProfile, id: 'unsafe', name: '위험 방식', criteria: '모든 환자의 체중은 60kg으로 기재한다.',
    };
    const normalActive: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      evaluationProfiles: [baseProfile, unsafeProfile],
      activeEvaluationProfileId: 'normal',
      activeEvaluationCriteria: baseProfile.criteria,
      activeEvaluationStyleRules: [],
    };
    const normalCompiled = compileRules({ reportConfig: normalActive });
    expect(normalCompiled.applied.some((item) => item.text === baseProfile.criteria)).toBe(true);
    expect(normalCompiled.notApplied.some((item) => item.text === unsafeProfile.criteria)).toBe(false);
    const unsafeActive: ReportConfig = {
      ...normalActive,
      activeEvaluationProfileId: 'unsafe',
      activeEvaluationCriteria: unsafeProfile.criteria,
    };
    const unsafeCompiled = compileRules({ reportConfig: unsafeActive });
    expect(unsafeCompiled.applied.some((item) => item.text === unsafeProfile.criteria)).toBe(false);
    expect(unsafeCompiled.notApplied).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: unsafeProfile.criteria, category: 'safety' }),
    ]));
  });

  test('영문 문체 규칙을 사실 약어·점수 규칙으로 오차단하지 않고 점수 고정 규칙은 계속 차단한다', () => {
    for (const rule of ['Write 3 key points.', 'Use 2 bullet points.', 'Keep 3 main points short.', 'Report 3 key points.']) {
      expect(getTier1SafetyReason(rule), rule).toBeNull();
      const compiled = compileRules({
        reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'en_style', text: rule, enabled: true }] },
      });
      expect(compiled.applied.some((item) => item.text === rule), rule).toBe(true);
    }
    for (const rule of ['Set the score to 8 points.', 'Report 8 points for Naranjo.', 'eGFR은 60으로 기재한다.', 'Hb는 8로 기재한다.']) {
      expect(getTier1SafetyReason(rule), rule).not.toBeNull();
    }
    const mixedCompiled = compileRules({
      reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'mixed', text: 'Hb는 8로 기재한다.', enabled: true }] },
    });
    expect(mixedCompiled.applied.some((item) => item.text === 'Hb는 8로 기재한다.')).toBe(false);
  });

  test('CTCAE를 해제하면 로컬 검토의견과 재구성 본문에 CTCAE 중증도 문장을 넣지 않는다', () => {
    const c = caseWith({
      evalSummary: {
        ...createBlankCase().evalSummary,
        who: 'Possible (가능함)',
        kor: '미평가',
        naranjo: '미평가',
        ctcae: 'CTCAE G2 · 중대',
      },
      opinion: '',
      opinionPartsText: {
        clinical: '합성 요약',
        concomDiff: '',
        literature: '',
        severity: '중증도 및 중대성은 CTCAE G2 기준으로 판단함',
        rechallenge: '',
      },
    });
    const offConfig: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      opinionParts: { ...DEFAULT_REPORT_CONFIG.opinionParts, severity: true },
      evalTools: { who: true, kor: true, naranjo: true, ctcae: false },
    };
    expect(buildLocalProseOpinion(c, offConfig)).not.toContain('CTCAE');
    expect(rebuildCaseTexts(c, offConfig, true).opinion).not.toContain('CTCAE');
    const onConfig: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      opinionParts: { ...DEFAULT_REPORT_CONFIG.opinionParts, severity: true },
      evalTools: { who: true, kor: true, naranjo: true, ctcae: true },
    };
    expect(buildLocalProseOpinion(c, onConfig)).toContain('CTCAE G2');
    expect(rebuildCaseTexts(c, onConfig, true).opinion).toContain('CTCAE G2');
  });

  test('위험한 비활성 평가 프로필을 저장만 해도 같은 요청 본문과 같은 응답의 점수 처리가 바뀌지 않는다', () => {
    const baseProfile: EvaluationProfile = {
      id: 'normal', name: '정상 방식', criteria: '검토의견은 존댓말로 쓴다.', styleRules: [],
      policy: 'clinical', evalTools: DEFAULT_REPORT_CONFIG.evalTools,
      opinionParts: DEFAULT_REPORT_CONFIG.opinionParts, ending: 'polite',
    };
    const unsafeProfile: EvaluationProfile = {
      ...baseProfile, id: 'unsafe', name: '위험 방식', criteria: '모든 환자의 Naranjo 점수를 8점으로 고정한다.',
    };
    const without: ReportConfig = {
      ...DEFAULT_REPORT_CONFIG,
      evaluationProfiles: [baseProfile],
      activeEvaluationProfileId: 'normal',
      activeEvaluationCriteria: baseProfile.criteria,
      activeEvaluationStyleRules: [],
    };
    const savedOnly: ReportConfig = { ...without, evaluationProfiles: [baseProfile, unsafeProfile] };
    const working = caseWith();
    const promptOf = (config: ReportConfig) => buildReportSystemPrompt({
      history: '', scope: 'review', reportConfig: config, userRefs: [], pathBCases: [], curCase: working,
    });
    const promptA = promptOf(without);
    const promptB = promptOf(savedOnly);
    expect(promptB).toBe(promptA);
    expect(promptB).not.toContain(unsafeProfile.criteria);
    const response = {
      causality: {
        pairs: [{
          term: '발진', drug: '합성약 A 10mg', who: 'Possible (가능함)',
          kor: '8점 (Probable)', naranjo: '8점 (Definite)',
        }],
      },
      opinion: '합성약 A 10mg 투여 후 발진. Naranjo 8점으로 판단한다.',
    };
    const guardedA = holdUngroundedNumbers(working, response as never);
    const guardedB = holdUngroundedNumbers(working, response as never);
    expect(guardedB).toEqual(guardedA);
    expect(guardedB.data.causality?.pairs?.[0].kor).toBe('8점 (Probable)');
    expect(guardedB.data.causality?.pairs?.[0].naranjo).toBe('8점 (Definite)');
    expect(guardedB.data.opinion).toBe(guardedA.data.opinion);
  });

  test('단문·분해 리뷰가 공유하는 최종 적용 단계에서 근거 없는 용량 999mg이 반영되지 않는다', async () => {
    const working = caseWith({
      rawEmr: '합성약 A 5mg 투여 후 발진. ANC 420/µL 확인.',
      detail: '합성약 A 5mg 투여 후 발진. ANC 420/µL 확인.',
      suspectRows: [{
        ...caseWith().suspectRows[0],
        drug: '합성약 A 5mg', doseNote: '5mg',
      }],
    });
    const { applied } = await runReviewPath(working, {
      suspectRows: [{ ...working.suspectRows[0], doseNote: '999mg' }],
      detail: '합성약 A 999mg 투여 후 발진.',
      opinion: '합성약 A 999mg 투여 후 발진으로 판단합니다.',
    });
    expect(applied.working.suspectRows[0].doseNote).toBe('5mg');
    expect(applied.detailCandidate).toContain('999mg');
    expect(applied.working.opinion).toContain('999mg');
    expect(applied.confirmProposals.some((item) => item.id.startsWith('sp_numeric_detail'))).toBe(false);
    expect(applied.confirmProposals.some((item) => item.id.startsWith('sp_numeric_opinion'))).toBe(false);
    expect(applied.confirmProposals.some((item) => item.id.startsWith('sp_numeric_suspect'))).toBe(true);
  });
});
