import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LlmConfig } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';

const llmConfig: LlmConfig = {
  provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
  maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

type TableCombo = { existingDrug: boolean; existingAdr: boolean; responseTable: boolean };

const TABLE_COMBOS: Array<[string, TableCombo]> = [
  ['existing+response', { existingDrug: true, existingAdr: true, responseTable: true }],
  ['existing-only', { existingDrug: true, existingAdr: true, responseTable: false }],
  ['response-only', { existingDrug: false, existingAdr: false, responseTable: true }],
  ['none', { existingDrug: false, existingAdr: false, responseTable: false }],
];

function caseWith(rawEmr: string, combo: TableCombo, drug = '합성약 A'): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_n08_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    dateSort: '2026-12-21',
    rawEmr,
    detail: rawEmr,
    suspectRows: combo.existingDrug ? [{
      drug, kpicQuery: drug, dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '합성 적응증', meddraCode: '',
      action: '투여중지', rechallenge: '모름', lot: '',
    }] : [],
    adrRows: combo.existingAdr
      ? [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }]
      : [],
  };
}

async function runPath(working: AdrCase, replyData: Record<string, unknown>) {
  const reply = '```adr-update\n' + JSON.stringify(replyData) + '\n```';
  const parsed = parseAdrUpdateResponse(reply);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('parse');
  const mock = vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
    parsed,
  }));
  const result = await callReviewAi({
    working,
    userPrompt: '리뷰해 주세요.',
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig,
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    callAiWithAdrJsonRetry: mock as never,
  });
  expect(result.parsed?.ok).toBe(true);
  if (!result.parsed?.ok) throw new Error('verification');
  const applied = applyParsedReview({
    working,
    parsed: result.parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
  });
  const prepared = prepareReviewedCase(applied.working, applied.confirmProposals, '2026-12-21T00:00:00.000Z');
  return { applied, prepared, violations: result.verification?.violations ?? [] };
}

describe('N08 — 계산값 유지와 보류 후보 보존 (A 단독 결합 경로)', () => {
  const replyWith = (opinion: string, combo: TableCombo) => ({
    opinion, ...(combo.responseTable ? { suspectRows: [{ drug: '합성약 A' }], adrRows: [{ term: '발진' }] } : {}),
  });

  test.each(TABLE_COMBOS)('원문 용량을 곱한 총량은 표 조합과 무관하게 유지하고 계산식을 안내한다: %s', async (_label, combo) => {
    const { applied, violations } = await runPath(
      caseWith('합성약 A 50mg 1일 2회 투여 후 발진.', combo), replyWith('합성약 A 1일 총용량 100mg으로 요약한다.', combo));
    expect(applied.working.opinion).toContain('100mg');
    expect(applied.confirmProposals).toEqual([]);
    expect(violations.filter((item) => item.severity === 'warning').map((item) => item.message).join()).toContain('50mg × 2');
  });

  test.each(TABLE_COMBOS)('원문에서 나올 수 없는 용량은 표 조합과 무관하게 보류하고 후보를 보존한다: %s', async (_label, combo) => {
    const opinion = '합성약 A 1일 총용량 170mg으로 요약한다.';
    const { applied, prepared } = await runPath(caseWith('합성약 A 50mg 1일 2회 투여 후 발진.', combo), replyWith(opinion, combo));
    expect(applied.working.opinion).not.toContain('170mg');
    expect(applied.confirmProposals.length).toBe(1);
    expect(applied.confirmProposals[0].payload.opinion).toBe(opinion);
    expect(applied.confirmProposals[0].warning).toMatch(/원문과 다른 수치·날짜/);
    expect(prepared.pendingProposals?.some((proposal) => proposal.payload.opinion === opinion)).toBe(true);
  });

  test.each(TABLE_COMBOS)('조사 유무와 표 조합에 관계없이 근거 있는 정상 단일 총량을 유지한다: %s', async (_label, combo) => {
    for (const raw of [
      '오늘 합성약 A를 25mg 1일 1회 투여.',
      '오늘 합성약 A 25mg 1일 1회 투여.',
      '오늘 합성약 A를 25mg 하루 1회 투여.',
    ]) {
      const reply: Record<string, unknown> = { opinion: '오늘 합성약 A 총 25mg이다.' };
      if (combo.responseTable) {
        reply.suspectRows = [{ drug: '합성약 A' }];
        reply.adrRows = [{ term: '발진' }];
      }
      const { applied } = await runPath(caseWith(raw, combo), reply);
      expect(applied.working.opinion).toContain('25mg');
      expect(applied.confirmProposals).toEqual([]);
    }
  });
});
