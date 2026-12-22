import { act } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG, SAMPLE_CASES } from '../data/seedCases';
import { classifySlotValues } from '../domain/governance/ruleConflicts';
import { buildPatientMeasureGrounding, validatePatientNumericFields } from '../domain/verification/numericEvidence';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import type { AdrCase, ReportConfig } from '../types/adr';
import { validateStyleOnlyRewrite } from '../utils/opinionStyle';
import { analyzeRuleApplicationPlan, evaluateRuleCompliance } from '../utils/ruleApplication';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { finalizeEvaluationMetadata } from '../workspace/evaluationHistory';
import type { AdrJsonRetryResult } from '../workspace/usePhiGate';
import { makeCase, setup } from './support/useAiWorkflowHarness';

const withRule = (text: string): ReportConfig => ({ ...DEFAULT_REPORT_CONFIG, customRules: [{ id: 'r', text, enabled: true }] });
const judge = (rule: string, opinion: string, aiOpinion = true) => {
  const reportConfig = withRule(rule);
  const done = finalizeEvaluationMetadata({ ...createBlankCase(), id: 'c1', isBlank: false, opinion, detail: '본문', reviewedAt: '2026-12-21T00:00:00.000Z' }, {
    reportConfig, caseRules: [], policy: 'clinical', provider: 'p', model: 'm', aiOpinion,
  });
  return evaluateRuleCompliance(analyzeRuleApplicationPlan({ reportConfig, policy: 'clinical', requestScope: 'review' }), done).find((item) => item.text === rule);
};

describe('규칙 준수는 규칙이 가리킨 대상만 판정한다', () => {
  test('상세내용만 가리킨 문체·분량 규칙을 검토의견으로 판정하지 않는다', () => {
    for (const rule of ['상세내용은 존댓말로 쓴다.', '상세내용은 1문장 이내로 쓴다.', '상세내용은 영어로 쓴다.']) {
      expect(judge(rule, '발진이 발생하였다. 이후 호전되었다.')?.compliance, rule).toBe('unverifiable');
    }
    // 대상을 적지 않은 절은 앞 절의 대상을 이어받는다.
    for (const rule of ['상세내용은 존댓말로 쓰고 1문장 이내로 쓴다.', '상세내용은 목록으로, 1문장 이내로 쓴다.', '상세내용은 영어로 쓴다. 1문장 이내로 쓴다.']) {
      expect(judge(rule, '발진이 발생하였다. 이후 호전되었다.')?.compliance, rule).toBe('unverifiable');
    }
    expect(judge('상세내용은 시간순으로, 검토의견은 존댓말로 쓰고 1문장 이내로 쓴다.', '발진이 발생했습니다. 이후 호전되었습니다.')?.compliance).toBe('violated');
    expect(judge('1문장 이내로 쓴다.', '발진이 발생하였다. 이후 호전되었다.')?.compliance).toBe('violated');
    expect(judge('상세내용은 존댓말로 쓴다. 검토의견은 간결체로 쓴다.', '발진이 발생했습니다.')?.compliance).toBe('violated');
    expect(judge('검토의견은 존댓말로 쓴다.', '발진이 발생하였다.')?.compliance).toBe('violated');
  });

  test('마침표 없는 마지막 문장도 세고, 확인할 수 없는 줄 수 제한은 준수로 확정하지 않는다', () => {
    expect(judge('검토의견은 1문장 이내로 쓴다.', '발진이 발생했다. 약물 중단 후 호전됨')?.compliance).toBe('violated');
    expect(judge('검토의견은 1문장 이내로 쓴다.', 'Cr 1.8 확인됨 (근거: S1).')?.compliance).toBe('compliant');
    expect(judge('검토의견은 2문장 이내, 1줄 이내.', '발진이 발생했다.\n중단 후 호전되었다.')?.compliance).toBe('unverifiable');
  });

  test('이번 실행에서 AI가 검토의견을 쓰지 않았으면 모델 준수로 판정하지 않는다', () => {
    expect(judge('검토의견은 존댓말로 쓴다.', '발진이 발생했습니다.', false)?.compliance).toBe('unverifiable');
    expect(judge('검토의견은 존댓말로 쓴다.', '발진이 발생했습니다.')?.compliance).toBe('compliant');
  });

  test('리뷰 실행 이력에 AI가 검토의견을 썼는지 남긴다', async () => {
    const reviewWith = async (data: { opinion?: string }) => {
      let latest: AdrCase = makeCase({ opinion: '발진이 발생했습니다.' });
      const { id } = latest;
      const { result } = setup({
        curCase: latest,
        getCaseById: () => latest,
        updateCaseById: vi.fn((_id: string, update: (prev: AdrCase) => AdrCase) => { latest = update(latest); }),
        callAiWithAdrJsonRetry: vi.fn(async () => ({
          live: { ok: true, data: { reply: '합성 답변', providerUsed: 'stub', phiMasked: false } },
          parsed: { ok: true, cleanReply: '합성 답변', data, warnings: [] },
        } as unknown as AdrJsonRetryResult)),
        fetchEvidenceForCase: vi.fn(async () => ({ items: [], caseId: id, requestId: 1, queriedKeys: [], failedTargets: [] })),
      });
      await act(async () => { await result.current.runReview({ userPrompt: '리뷰' }); });
      return latest.evaluationHistory?.[latest.evaluationHistory.length - 1];
    };
    expect(await reviewWith({})).toMatchObject({ opinion: '발진이 발생했습니다.', aiOpinion: false });
    expect((await reviewWith({ opinion: '발진이 새로 발생했습니다.' }))?.aiOpinion).toBeUndefined();
  });
});

test('한 대상에 금지한 서식을 다른 대상의 서식으로 채우지 않는다', () => {
  expect(classifySlotValues('상세내용은 목록을 쓰지 않는다. 검토의견은 목록으로 작성한다.')).toMatchObject({ opinionStructure: 'list' });
  expect(classifySlotValues('상세내용은 목록을 쓰지 않는다. 검토의견은 목록으로 작성한다.').detailStructure).toBeUndefined();
  expect(classifySlotValues('상세내용과 검토의견은 목록으로 작성한다.')).toMatchObject({ detailStructure: 'list', opinionStructure: 'list' });
});

test('채팅 전용 규칙을 설정 화면에서도 보고서 규칙과 충돌시키지 않는다', () => {
  const plan = analyzeRuleApplicationPlan({ policy: 'clinical', reportConfig: { ...DEFAULT_REPORT_CONFIG, customRules: [
    { id: 'polite', text: '검토의견은 존댓말로 쓴다.', enabled: true },
    { id: 'chat', text: '채팅 답변은 반말로만 쓴다.', enabled: true },
  ] } });
  expect(plan.conflicts).toEqual([]);
  expect(plan.applied.map((rule) => rule.text)).toContain('검토의견은 존댓말로 쓴다.');
  expect(plan.notApplied.find((rule) => rule.text === '채팅 답변은 반말로만 쓴다.')?.reason).toContain('채팅 답변 전용');
});

test('출처 표기가 붙은 어미도 충족으로 보고 경고하지 않는다', () => {
  const ending = (after: string) => validateStyleOnlyRewrite({ beforeCase: createBlankCase(), beforeOpinion: '발진이 확인됨 (근거: S1).', afterOpinion: after, ruleText: "마지막 문장은 '확인되었습니다.'로 끝낸다." })
    .warnings.filter((warning) => warning.includes('끝나지 않았습니다'));
  expect(ending('발진이 확인되었습니다 (근거: S1).')).toEqual([]);
  expect(ending('발진이 확인되었습니다.')).toEqual([]);
  expect(ending('발진이 확인됨.')).toHaveLength(1);
});

test('짧게 쓰지 말라는 규칙으로 로컬 의견을 줄이지 않는다', () => {
  const write = (rule?: string) => buildLocalProseOpinion(SAMPLE_CASES[0], rule ? withRule(rule) : DEFAULT_REPORT_CONFIG);
  for (const rule of ['검토의견을 짧게 쓰지 마세요.', '검토의견을 2문장으로 줄이지 마세요.', '검토의견을 2문장으로 제한하지 않는다.', '핵심만 쓰지 말고 근거도 적는다.', '검토의견은 12문장 이내로 쓴다.']) {
    expect(write(rule), rule).toBe(write());
  }
  for (const rule of ['검토의견을 짧게 쓴다.', '검토의견은 2문장으로 쓴다.', '검토의견은 2문장을 넘기지 마세요.', '핵심만 적는다.']) {
    expect(write(rule).length, rule).toBeLessThan(write().length);
  }
  expect(classifySlotValues('검토의견을 짧게 쓰지 마세요.').length).toBeUndefined();
  expect(classifySlotValues('검토의견을 간결하게, 목록 없이 작성한다.').length).toBe('max');
});

describe('체중·신장 대조', () => {
  test('참고 기준으로 적은 체중은 환자 값으로 보지 않는다', () => {
    const ok = (opinion: string) => verifyNumericFormulationGuard({ rawText: '발진 발생.', opinion }).ok;
    expect(ok('체중 50kg은 참고 기준이다.')).toBe(true);
    expect(ok('환자 체중 50kg으로 확인됨.')).toBe(false);
  });

  test('괄호 주석의 숫자 때문에 근거 있는 값을 지우지 않는다', () => {
    const source = '입원 1일째 체중 70kg 확인.';
    const kept = (weight: string) => {
      const patient: Record<string, unknown> = { weight };
      validatePatientNumericFields(patient, buildPatientMeasureGrounding(source), source);
      return patient.weight;
    };
    expect(kept('70kg (입원 1일째)')).toBe('70kg (입원 1일째)');
    for (const weight of ['70~80kg', '70kg (이전 80kg)', '80kg (입원 1일째)']) expect(kept(weight), weight).toBeUndefined();
  });
});
