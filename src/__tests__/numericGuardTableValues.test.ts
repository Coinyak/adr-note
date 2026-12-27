import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LlmConfig, StructuredProposal } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { guardProposalNumeric } from '../workspace/proposalNumericGuard';
import { applyParsedReview } from '../workspace/reviewResult';

const llmConfig: LlmConfig = {
  provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
  maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

function caseWith(rawEmr: string, drugs: string[] = ['합성약 A']): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_table_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    dateSort: '2026-12-21',
    rawEmr,
    detail: rawEmr,
    suspectRows: drugs.map((drug) => ({
      drug, kpicQuery: drug, dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '합성 적응증', meddraCode: '',
      action: '투여중지', rechallenge: '모름', lot: '',
    })),
    adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
  };
}

async function runPath(working: AdrCase, data: Record<string, unknown>) {
  const reply = '```adr-update\n' + JSON.stringify(data) + '\n```';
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
  return { result, applied };
}

/** 평가자가 표에 적었지만 원문에는 없는 값. AI가 같은 값을 돌려주면 바꾼 것이 아니다. */
const SOURCE = '합성약 A 투여 후 발진.';
const cited = { evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 투여 후 발진' }] };

function caseWithTable(rawEmr = SOURCE): AdrCase {
  const working = caseWith(rawEmr);
  working.suspectRows = [{ ...working.suspectRows[0], doseNote: '50mg', startDate: '2026-12-01' }];
  working.adrRows = [{ ...working.adrRows[0], timeNote: 'ANC 420/µL', startDate: '2026-12-03' }];
  return working;
}

describe('평가자가 표에 적은 값은 원문에 없어도 리뷰가 지우지 않는다', () => {
  test.each([['근거 인용 없이', {}], ['다른 문장을 인용해', cited]])('AI가 %s 같은 값을 돌려주면 그대로 두고 확인도 요구하지 않는다', async (_label, evidence) => {
    const working = caseWithTable();
    const { applied } = await runPath(working, {
      suspectRows: [{ ...working.suspectRows[0], ...evidence }],
      adrRows: [{ ...working.adrRows[0], ...evidence }],
      opinion: '합성약 A 50mg 투여 후 발진. ANC 420/µL.',
    });
    expect(applied.working.suspectRows[0]).toMatchObject({ doseNote: '50mg', startDate: '2026-12-01' });
    expect(applied.working.adrRows[0]).toMatchObject({ timeNote: 'ANC 420/µL', startDate: '2026-12-03' });
    expect(applied.working.opinion).toContain('50mg');
    expect(applied.confirmProposals).toEqual([]);
  });

  test('AI가 그 값을 바꾸면 기존 값으로 되돌리고 확인 카드를 남긴다', async () => {
    const working = caseWithTable();
    const { applied } = await runPath(working, {
      suspectRows: [{ ...working.suspectRows[0], ...cited, doseNote: '80mg' }],
      opinion: '합성약 A 80mg 투여 후 발진.',
    });
    expect(applied.working.suspectRows[0].doseNote).toBe('50mg');
    expect(applied.working.opinion).toContain('80mg');
    expect(applied.confirmProposals.map((item) => item.kind)).toEqual(['suspect']);
  });

  test('두 약의 용량을 서로 바꾸거나 다른 약의 표 용량을 의견에 쓰면 되돌린다', async () => {
    const working = caseWith('합성약 A와 합성약 B 복용 후 발진.', ['합성약 A', '합성약 B (경구)']);
    working.suspectRows = working.suspectRows.map((row, index) => ({ ...row, doseNote: ['50mg', '20mg'][index] }));
    const { applied } = await runPath(working, {
      suspectRows: working.suspectRows.map((row, index) => ({ ...row, doseNote: ['20mg', '50mg'][index] })),
      opinion: '합성약 A 20mg 투여 후 발진.',
    });
    expect(applied.working.suspectRows.map((row) => row.doseNote)).toEqual(['50mg', '20mg']);
    expect(applied.confirmProposals.map((item) => item.kind)).toEqual(['suspect']);
  });

  test('AI가 여러 값이 적힌 칸의 일부만 바꾸거나 두 회차 중 하나만 바꿔도 비우지 않고 되돌린다', async () => {
    const partly = caseWithTable();
    partly.suspectRows = [{ ...partly.suspectRows[0], doseNote: '24mg → 16mg' }];
    const one = await runPath(partly, { suspectRows: [{ ...partly.suspectRows[0], ...cited, doseNote: '70mg → 16mg' }] });
    expect(one.applied.working.suspectRows[0].doseNote).toBe('24mg → 16mg');

    const rounds = caseWithTable();
    rounds.suspectRows = [rounds.suspectRows[0], { ...rounds.suspectRows[0], doseNote: '25mg', startDate: '2026-12-05' }];
    const two = await runPath(rounds, { suspectRows: rounds.suspectRows.map((row, index) => ({ ...row, ...cited, doseNote: ['80mg', '25mg'][index] })) });
    expect(two.applied.working.suspectRows.map((row) => row.doseNote)).toEqual(['50mg', '25mg']);
  });

  test('한 칸에 용량이 둘이어도 모두 그 행의 약에만 속한다', async () => {
    const working = caseWith('합성약 A와 합성약 B 복용 후 발진.', ['합성약 A', '합성약 B']);
    working.suspectRows = working.suspectRows.map((row, index) => ({ ...row, doseNote: ['25mg → 50mg', '40mg'][index] }));
    const kept = await runPath(working, { opinion: '합성약 A 50mg으로 증량 후 발진. 합성약 B 40mg 병용.' });
    expect(kept.applied.confirmProposals).toEqual([]);
    const wrong = await runPath(working, { opinion: '합성약 B 50mg 복용 후 발진.' });
    expect(wrong.applied.confirmProposals).toEqual([]);
    expect(wrong.result.verification?.violations.some((item) => item.code === 'V3' && item.severity === 'error')).toBe(true);
  });

  test('계산값은 빈칸에만 넣고 평가자가 적은 용량을 바꾸지 않는다', async () => {
    const working = caseWith('합성약 A 50mg 1일 2회 투여 후 발진.');
    const rows = (doseNote: string) => [{ ...working.suspectRows[0], doseNote }];
    const filled = await runPath(working, { suspectRows: rows('100mg') });
    expect(filled.applied.working.suspectRows[0].doseNote).toBe('100mg');
    expect(filled.applied.confirmProposals).toEqual([]);

    const changed = await runPath({ ...working, suspectRows: rows('50mg') }, { suspectRows: rows('100mg') });
    expect(changed.applied.working.suspectRows[0].doseNote).toBe('50mg');
    expect(changed.applied.confirmProposals.map((item) => item.kind)).toEqual(['suspect']);
  });

  test('같은 약이 두 회차로 적혀 있어도 각 행의 값을 지키고 순서가 바뀌어도 찾는다', async () => {
    const working = caseWithTable();
    const [first] = working.suspectRows;
    working.suspectRows = [first, { ...first, doseNote: '25mg', startDate: '2026-12-05' }];
    const { applied } = await runPath(working, { suspectRows: [...working.suspectRows].reverse().map((row) => ({ ...row, ...cited })) });
    expect(applied.working.suspectRows.map((row) => [row.startDate, row.doseNote])).toEqual([['2026-12-05', '25mg'], ['2026-12-01', '50mg']]);
  });

  test('AI가 약 이름에 함량을 붙여 적어도 표의 값을 지우지 않는다', async () => {
    const working = caseWithTable();
    const { applied } = await runPath(working, { suspectRows: [{ ...working.suspectRows[0], ...cited, drug: '합성약 A 50mg' }] });
    expect(applied.working.suspectRows[0]).toMatchObject({ doseNote: '50mg', startDate: '2026-12-01' });
  });

  test('AI가 약을 병용약 표로 옮겨도 표에 적은 용량을 지우지 않는다', async () => {
    const working = caseWithTable();
    const { applied } = await runPath(working, { suspectRows: [{ drug: '합성약 B' }], concomRows: [{ ...working.suspectRows[0], ...cited }] });
    expect(applied.working.concomRows[0]).toMatchObject({ drug: '합성약 A', doseNote: '50mg', startDate: '2026-12-01' });
  });

  test('확인 카드에서 적용할 때도 표의 값을 근거로 인정한다', () => {
    const working = caseWithTable();
    const proposal = (opinion: string) => ({ id: 'p1', kind: 'opinion', label: '의견', summary: '', payload: { opinion }, applied: false }) as StructuredProposal;
    expect(guardProposalNumeric(working, proposal('합성약 A 50mg 투여 후 발진.')).blocked).toBe(false);
    expect(guardProposalNumeric(working, proposal('합성약 A 80mg 투여 후 발진.')).blocked).toBe(true);
  });
});
