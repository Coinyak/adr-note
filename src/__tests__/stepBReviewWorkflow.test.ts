import { act } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase, LiteratureItem, SuspectRow } from '../types/adr';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import type { AdrJsonRetryResult, PreparedChatSession } from '../workspace/usePhiGate';
import { baseLlmConfig, makeCase, setup } from './support/useAiWorkflowHarness';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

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

describe('Step B — review workflow and callReviewAi literature wiring', () => {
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

  test('S2: callReviewAi carries Step B fetched evidence into single-prompt fallback and returns literatureFetch', async () => {
    const raw = makeLongEmrWithDrugs('FALLBACK_CARRY');
    const working = makeCase({
      id: 'case_call_review_ai_fallback_carry',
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
      requestId: 12,
      queriedKeys: ['합성약 b 50mg::'],
      failedTargets: [],
    }));
    const sessionCalls: string[] = [];
    const session: PreparedChatSession = {
      send: vi.fn(async (opts) => {
        sessionCalls.push(opts.systemPrompt);
        if (opts.userPrompt.includes('검토의견 합성기')) {
          return { ok: false as const, offlinePreview: true as const };
        }
        if (opts.userPrompt.includes('추론 원칙')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (opts.userPrompt.includes('사건표') && !opts.systemPrompt.includes('adr-update')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        return {
          ok: true as const,
          data: {
            reply: '```adr-update\n{"opinion":"단일 폴백 검토의견입니다."}\n```',
            providerUsed: 'stub',
            modelUsed: 'm',
            phiMasked: false,
          },
        };
      }),
    };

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
      prepareChatSession: vi.fn(async () => session),
      sendChatRequest: vi.fn(),
      fetchEvidenceForCase,
    });

    expect(fetchEvidenceForCase).toHaveBeenCalledTimes(1);
    expect(sessionCalls[sessionCalls.length - 1]).toContain('Synthetic evidence B PMID 22222222');
    expect(res.literatureFetch?.items).toEqual([litB]);
  });

  test('S2b: callReviewAi preserves Step A rows and Step B literature when Step C opinion call errors', async () => {
    const raw = makeLongEmrWithDrugs('OPINION_ERR_CARRY');
    const working = makeCase({
      id: 'case_call_review_ai_opinion_err',
      rawEmr: raw,
      detail: raw,
      suspectRows: [makeSuspect('합성약 A 10mg')],
      adrRows: [],
      evidence: [litA],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, working.id, ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidenceForCase = vi.fn(async (target: AdrCase) => ({
      items: [litB],
      caseId: target.id,
      requestId: 13,
      queriedKeys: ['합성약 b 50mg::'],
      failedTargets: [],
    }));
    const userPrompts: string[] = [];
    const systemPrompts: string[] = [];
    const session: PreparedChatSession = {
      send: vi.fn(async (opts) => {
        userPrompts.push(opts.userPrompt);
        systemPrompts.push(opts.systemPrompt);
        if (opts.userPrompt.includes('검토의견 합성기')) {
          return { ok: false as const, offlinePreview: false, error: '분해 의견 호출 오류' };
        }
        if (opts.userPrompt.includes('추론 원칙')) {
          return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        if (opts.userPrompt.includes('사건표') && !opts.systemPrompt.includes('adr-update')) {
          return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        }
        return {
          ok: true as const,
          data: { reply: '```adr-update\n{"opinion":"단일 폴백 검토의견입니다."}\n```', providerUsed: 'stub', modelUsed: 'm', phiMasked: false },
        };
      }),
    };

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
      prepareChatSession: vi.fn(async () => session),
      sendChatRequest: vi.fn(),
      fetchEvidenceForCase,
    });

    expect(fetchEvidenceForCase).toHaveBeenCalledTimes(1);
    expect(userPrompts.some((p) => p.includes('검토의견 합성기') && p.includes('Synthetic evidence B PMID 22222222'))).toBe(true);
    expect(systemPrompts.some((p) => p.includes('adr-update'))).toBe(false);
    expect(res.opinionError).toContain('분해 의견 호출 오류');
    expect(res.verification?.opinionMissing).toBe(true);
    expect(res.literatureFetch?.items).toEqual([litB]);
    expect(res.parsed?.ok && res.parsed.data.suspectRows?.length).toBeGreaterThan(0);
  });

  test('preserves completed Step B evidence when user aborts remaining literature during Step C', async () => {
    const raw = makeLongEmrWithDrugs('ABORT_DURING_C');
    const initialCase = makeCase({
      id: 'case_wf_abort_after_step_b', rawEmr: raw, detail: raw,
      suspectRows: [makeSuspect('합성약 A 10mg')], adrRows: [], evidence: [],
    });
    const { reply: extractReply } = makeDecomposedExtractReply(raw, initialCase.id, ['합성약 A 10mg', '합성약 B 50mg']);
    let latestSaved: AdrCase = initialCase;
    let reqId = 0;
    const fetchEvidenceForCase = vi.fn(async (target: AdrCase, _s?: AbortSignal, _p?: unknown, ex?: Set<string>) => {
      reqId += 1;
      const isB = Boolean(ex && ex.size > 0);
      return {
        items: [isB ? litB : litA], caseId: target.id, requestId: reqId,
        queriedKeys: [isB ? '합성약 b 50mg::' : '합성약 a 10mg::'], failedTargets: [],
      };
    });
    let workflowRef: ReturnType<typeof setup>['result'] | undefined;
    const { result } = setup({
      curCase: initialCase,
      getCaseById: () => latestSaved,
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => { latestSaved = updater(latestSaved); }),
      fetchEvidenceForCase,
      isLatestEvidenceRequest: () => true,
      sendChatRequest: vi.fn(async (opts) => {
        const label = opts.actionLabel ?? '';
        if (label.includes('map')) return { ok: true as const, data: { reply: '{"events":[]}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        if (label.includes('extract') || label.includes('repair')) return { ok: true as const, data: { reply: JSON.stringify(extractReply), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        // 리뷰가 끝난 뒤의 근거 문장 요청에는 채팅을 보내지 않는다. 보내면 그 채팅이 다시 이 함수를 부른다.
        if (label.includes('문장 찾기')) return { ok: true as const, data: { reply: '{}', providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
        await workflowRef?.current.handleSendChat('잠깐, 문헌은 빼줘', []);
        return { ok: true as const, data: { reply: JSON.stringify({ opinion: 'A·B 근거 의견.', causality: { who: 'Possible (가능함)' } }), providerUsed: 'stub', modelUsed: 'm', phiMasked: false } };
      }),
    });
    workflowRef = result;
    await act(async () => { await result.current.runReview({ userPrompt: '리뷰' }); });
    expect(fetchEvidenceForCase).toHaveBeenCalledTimes(2);
    expect(latestSaved.evidence).toEqual([litA, litB]);
  });
});
