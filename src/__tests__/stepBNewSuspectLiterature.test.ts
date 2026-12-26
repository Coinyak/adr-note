import { act } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase, LiteratureItem, SuspectRow } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { mergeLiteratureItems, resolveStepBLiteraturePlan } from '../workspace/ai/reviewLiterature';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import type { AdrJsonRetryResult } from '../workspace/usePhiGate';
import { baseLlmConfig, makeCase, setup } from './support/useAiWorkflowHarness';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

const missingFacts: ClinicalFactsPayload = {
  temporalOk: null,
  temporalState: 'missing_supplementable',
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
};

const makeSuspect = (drug: string, over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug,
  kpicQuery: '',
  dose: '1',
  doseNote: '',
  freq: '1',
  interval: '1',
  startDate: '2026-11-01',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '모름',
  lot: '',
  ...over,
});

const litA: LiteratureItem = {
  drug: '합성약 A 10mg',
  role: '1순위 · 테스트',
  status: '실시간 확인됨 ✓',
  quote: 'Synthetic evidence A PMID 11111111',
  sourceLabel: '식약처 공식',
  url: 'https://example.test/a',
};

const litB: LiteratureItem = {
  drug: '합성약 B 50mg',
  role: '2순위 · 테스트',
  status: '실시간 확인됨 ✓',
  quote: 'Synthetic evidence B PMID 22222222',
  sourceLabel: 'PubMed',
  url: 'https://example.test/b',
};

function makeLongEmrWithDrugs(marker = '') {
  const padding = '합성 경과 관찰 기록. 특이 소견 없음. '.repeat(360);
  return `2026-11-01 합성약 A 10mg과 합성약 B 50mg 투여 시작. 2026-11-02 발진이 발생하였다. 중단 후 호전되었다. ${marker}\n${padding}`;
}

function makeDecomposedExtractReply(raw: string, caseId: string, suspectDrugs: string[]) {
  const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
  const span = doc.spans[0];
  const quote = span.rawExcerpt.trim().slice(0, 12);
  return {
    doc,
    reply: {
      adrRows: [
        {
          term: '발진',
          startDate: '2026-11-02',
          endDate: '',
          outcome: '회복중',
          sae: '비중대',
          action: '',
          evidenceSpans: [{ spanId: span.spanId, quote }],
        },
      ],
      suspectRows: suspectDrugs.map((drug) => ({
        ...makeSuspect(drug),
        evidenceSpans: [{ spanId: span.spanId, quote }],
      })),
      concomRows: [],
      pairEvals: suspectDrugs.map((drug) => ({ term: '발진', drug })),
      clinicalReasoning: { onset: '합성 추론', limitations: '합성 제한' },
      questions: [],
    },
  };
}

describe('Step B — newly discovered suspect drug literature lookup', () => {
  test('fetches only missing newly extracted suspect drug, merges into evidence/Step C, and passes V6', async () => {
    const raw = '합성약 A 10mg과 합성약 B 50mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_new_drug', ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidence = vi.fn(async (_rows: unknown, _excludeKeys?: ReadonlySet<string>) => [litB]);
    const opinionPrompts: string[] = [];

    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_new_drug',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence,
      callAi: async (prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(reply);
        opinionPrompts.push(prompt);
        return JSON.stringify({
          opinion: '합성약 A(PMID 11111111) 및 합성약 B(PMID 22222222) 문헌 근거를 확인했습니다.',
          causality: { who: 'Possible (가능함)' },
        });
      },
    });

    expect(fetchEvidence).toHaveBeenCalledTimes(1);
    const excludeKeys = fetchEvidence.mock.calls[0]?.[1];
    expect(excludeKeys?.has('합성약 a 10mg::')).toBe(true);
    expect(excludeKeys?.has('합성약 b 50mg::')).toBe(false);
    expect(output.evidence).toEqual([litA, litB]);
    expect(opinionPrompts[0]).toContain('Synthetic evidence A PMID 11111111');
    expect(opinionPrompts[0]).toContain('Synthetic evidence B PMID 22222222');
    expect(output.violations.some((item) => item.code === 'V6' && item.severity === 'error')).toBe(false);
  });

  test('skips fetchEvidence when all Step A suspect drugs are already covered by evidence or queriedKeys', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_covered', ['합성약 A 10mg']);
    const fetchEvidenceA = vi.fn(async () => [litB]);

    const outA = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_covered',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence: fetchEvidenceA,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 A 검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidenceA).not.toHaveBeenCalled();
    expect(outA.evidence).toEqual([litA]);

    const fetchEvidenceB = vi.fn(async () => [litA]);
    const outB = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_queried_only',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      fetchEvidence: fetchEvidenceB,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 A 검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidenceB).not.toHaveBeenCalled();
    expect(outB.evidence).toEqual([]);
  });

  test('fetches only unqueried drug when queriedLiteratureKeys covers the first drug with empty evidence', async () => {
    const raw = '2026-11-01 합성약 A 10mg과 합성약 B 50mg 투여 후 2026-11-02 발진이 발생하였다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_partial_queried', ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidence = vi.fn(async (_rows: unknown, _excludeKeys?: ReadonlySet<string>) => [litB]);

    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_partial_queried',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      fetchEvidence,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 B 근거를 확인했습니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidence).toHaveBeenCalledTimes(1);
    const excludeKeys = fetchEvidence.mock.calls[0]?.[1];
    expect(excludeKeys?.has('합성약 a 10mg::')).toBe(true);
    expect(excludeKeys?.has('합성약 b 50mg::')).toBe(false);
    expect(output.evidence).toEqual([litB]);
  });

  test('resolveStepBLiteraturePlan handles generic, non-prefix stem guard, combo secondary ingredient, and kpicQuery', () => {
    const genericPlan = resolveStepBLiteraturePlan(
      [makeSuspect('반코마이신 1g')],
      [{ ...litA, drug: 'vancomycin (OpenFDA)' }],
    );
    expect(genericPlan.missingKeys).toEqual([]);

    const prefixGuardPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 A')],
      [{ ...litA, drug: '합성약 AB' }],
    );
    expect(prefixGuardPlan.missingKeys).toEqual(['합성약 a::']);

    const comboPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성복합정 (tramadol/acetaminophen)')],
      [{ ...litA, drug: '트라마돌 (OpenFDA)' }],
    );
    expect(comboPlan.excludeKeys.has('합성복합정::tramadol')).toBe(true);
    expect(comboPlan.missingKeys).toEqual(['합성복합정::acetaminophen']);

    const kpicPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 X', { kpicQuery: '합성성분 Y' })],
      [{ ...litA, drug: '합성성분 Y' }],
    );
    expect(kpicPlan.missingKeys).toEqual([]);
  });

  test('respects skipLiterature, fetch errors, and deduplicates merged literature', async () => {
    const raw = '2026-11-01 합성약 A 10mg과 합성약 B 50mg 투여 후 2026-11-02 발진이 발생하였다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_guards', ['합성약 A 10mg', '합성약 B 50mg']);

    const skippedFetch = vi.fn(async () => [litB]);
    const skippedOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      skipLiterature: true,
      fetchEvidence: skippedFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(skippedFetch).not.toHaveBeenCalled();
    expect(skippedOut.evidence).toEqual([litA]);

    const failingFetch = vi.fn(async () => {
      throw new Error('문헌 서버 오류');
    });
    const failedOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards_err',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Conditional (평가곤란)' },
      evidence: [litA],
      fetchEvidence: failingFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Conditional (평가곤란)' },
      }),
    });
    expect(failingFetch).toHaveBeenCalledTimes(1);
    expect(failedOut.violations).toEqual([]);
    expect(failedOut.ok).toBe(true);
    expect(failedOut.evidence).toEqual([litA]);

    const dupFetch = vi.fn(async () => [litA, litB]);
    const dupOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards_dup',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence: dupFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(dupOut.evidence).toEqual([litA, litB]);
    expect(mergeLiteratureItems([litA], [litA, litB])).toEqual([litA, litB]);
  });

  test('useReviewWorkflow Path A fetches new suspect drug in Step B with zero duplicate post-fetch', async () => {
    const raw = makeLongEmrWithDrugs('PATH_A');
    const initialCase = makeCase({
      id: 'case_wf_step_b_path_a',
      rawEmr: raw,
      detail: raw,
      suspectRows: [makeSuspect('합성약 A 10mg')],
      adrRows: [],
      evidence: [],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, initialCase.id, ['합성약 A 10mg', '합성약 B 50mg']);
    const opinionPrompts: string[] = [];
    let latestSaved: AdrCase = initialCase;
    let reqId = 0;

    const fetchEvidenceForCase = vi.fn(async (target: AdrCase, _s?: AbortSignal, _p?: unknown, excludeKeys?: Set<string>) => {
      reqId += 1;
      if (excludeKeys && excludeKeys.size > 0) {
        return {
          items: [litB],
          caseId: target.id,
          requestId: reqId,
          queriedKeys: ['합성약 b 50mg::'],
          failedTargets: [],
        };
      }
      return {
        items: [litA],
        caseId: target.id,
        requestId: reqId,
        queriedKeys: ['합성약 a 10mg::'],
        failedTargets: [],
      };
    });

    const { result } = setup({
      curCase: initialCase,
      getCaseById: () => latestSaved,
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
        latestSaved = updater(latestSaved);
      }),
      fetchEvidenceForCase,
      isLatestEvidenceRequest: () => true,
      sendChatRequest: vi.fn(async (opts) => {
        const label = opts.actionLabel ?? '';
        if (label.includes('map')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (label.includes('extract') || label.includes('repair')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        opinionPrompts.push(opts.userPrompt);
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              opinion: '합성약 A 및 합성약 B 근거를 반영한 검토의견입니다.',
              causality: { who: 'Possible (가능함)' },
            }),
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }),
    });

    await act(async () => {
      await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(fetchEvidenceForCase.mock.calls.map((c) => [c[0].suspectRows.map((r) => r.drug), c[3] ? [...c[3]] : null])).toEqual([
      [['합성약 A 10mg'], null],
      [['합성약 A 10mg', '합성약 B 50mg'], ['합성약 a 10mg::']],
    ]);
    expect(fetchEvidenceForCase.mock.calls[1]?.[3]?.has('합성약 a 10mg::')).toBe(true);
    expect(opinionPrompts[0]).toContain('Synthetic evidence B PMID 22222222');
    expect(latestSaved.evidence).toEqual([litA, litB]);
  });

  test('useReviewWorkflow Path B (empty suspectRows) fetches once in Step B with zero duplicate post-fetch', async () => {
    const raw = makeLongEmrWithDrugs('PATH_B');
    const initialCase = makeCase({
      id: 'case_wf_step_b_path_b',
      rawEmr: raw,
      detail: raw,
      suspectRows: [],
      adrRows: [],
      evidence: [],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, initialCase.id, ['합성약 A 10mg']);
    let latestSaved: AdrCase = initialCase;
    let reqId = 0;

    const fetchEvidenceForCase = vi.fn(async (target: AdrCase, _s?: AbortSignal, _p?: unknown, _ex?: Set<string>) => {
      reqId += 1;
      return {
        items: [litA],
        caseId: target.id,
        requestId: reqId,
        queriedKeys: ['합성약 a 10mg::'],
        failedTargets: [],
      };
    });

    const { result } = setup({
      curCase: initialCase,
      getCaseById: () => latestSaved,
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
        latestSaved = updater(latestSaved);
      }),
      fetchEvidenceForCase,
      isLatestEvidenceRequest: () => true,
      sendChatRequest: vi.fn(async (opts) => {
        const label = opts.actionLabel ?? '';
        if (label.includes('map')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (label.includes('extract') || label.includes('repair')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              opinion: '합성약 A 문헌을 반영한 검토의견입니다.',
              causality: { who: 'Possible (가능함)' },
            }),
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }),
    });

    await act(async () => {
      await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(fetchEvidenceForCase.mock.calls.map((c) => [c[0].suspectRows.map((r) => r.drug), c[3] ? [...c[3]] : null])).toEqual([
      [['합성약 A 10mg'], null],
    ]);
    expect(latestSaved.evidence).toEqual([litA]);
  });

  test('invalidated Step B fetch does not pollute queriedTargetKeys so post-review fetch recovers', async () => {
    const raw = makeLongEmrWithDrugs('INVALIDATED');
    const initialCase = makeCase({
      id: 'case_wf_step_b_invalidated',
      rawEmr: raw,
      detail: raw,
      suspectRows: [],
      adrRows: [],
      evidence: [],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, initialCase.id, ['합성약 A 10mg']);
    let latestSaved: AdrCase = initialCase;
    let callCount = 0;

    const fetchEvidenceForCase = vi.fn(async (target: AdrCase, _s?: AbortSignal, _p?: unknown, _ex?: Set<string>) => {
      callCount += 1;
      return {
        items: [litA],
        caseId: target.id,
        requestId: callCount,
        queriedKeys: ['합성약 a 10mg::'],
        failedTargets: [],
      };
    });

    const { result } = setup({
      curCase: initialCase,
      getCaseById: () => latestSaved,
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
        latestSaved = updater(latestSaved);
      }),
      fetchEvidenceForCase,
      isLatestEvidenceRequest: (res: { requestId: number }) => res.requestId === 2,
      sendChatRequest: vi.fn(async (opts) => {
        const label = opts.actionLabel ?? '';
        if (label.includes('map')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (label.includes('extract') || label.includes('repair')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              opinion: '검토의견입니다.',
              causality: { who: 'Possible (가능함)' },
            }),
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }),
    });

    await act(async () => {
      await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(fetchEvidenceForCase.mock.calls.map((c) => [c[0].suspectRows.map((r) => r.drug), c[3] ? [...c[3]] : null])).toEqual([
      [['합성약 A 10mg'], null],
      [['합성약 A 10mg'], null],
    ]);
    expect(latestSaved.evidence).toEqual([litA]);
  });

  test('callReviewAi forwards queriedLiteratureKeys and returns Step B literatureFetch', async () => {
    const raw = makeLongEmrWithDrugs('DIRECT_CALL');
    const working = makeCase({
      id: 'case_call_review_ai_step_b',
      rawEmr: raw,
      detail: raw,
      suspectRows: [makeSuspect('합성약 A 10mg')],
      adrRows: [],
      evidence: [litA],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, working.id, ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidenceForCase = vi.fn(async (target: AdrCase, _s?: AbortSignal, _p?: unknown, _ex?: Set<string>) => ({
      items: [litB],
      caseId: target.id,
      requestId: 9,
      queriedKeys: ['합성약 b 50mg::'],
      failedTargets: [],
    }));

    const res = await callReviewAi({
      working,
      userPrompt: '리뷰',
      reportConfig: DEFAULT_REPORT_CONFIG,
      writingSettings: DEFAULT_WRITING_SETTINGS,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [litA],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      confirmedAnswers: [],
      llmConfig: baseLlmConfig,
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: vi.fn(async () => ({ live: { ok: false, offlinePreview: true }, parsed: null } as unknown as AdrJsonRetryResult)),
      sendChatRequest: vi.fn(async (opts) => {
        const label = opts.actionLabel ?? '';
        if (label.includes('map')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (label.includes('extract') || label.includes('repair')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        return {
          ok: true as const,
          data: {
            reply: JSON.stringify({
              opinion: '합성약 A·B 검토의견입니다.',
              causality: { who: 'Possible (가능함)' },
            }),
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }),
      fetchEvidenceForCase,
    });

    expect(fetchEvidenceForCase.mock.calls.map((c) => [c[0].suspectRows.map((r) => r.drug), c[3] ? [...c[3]] : null])).toEqual([
      [['합성약 A 10mg', '합성약 B 50mg'], ['합성약 a 10mg::']],
    ]);
    expect(fetchEvidenceForCase.mock.calls[0]?.[3]?.has('합성약 a 10mg::')).toBe(true);
    expect(res.literatureFetch?.requestId).toBe(9);
    expect(res.literatureFetch?.items).toEqual([litB]);
  });
});
