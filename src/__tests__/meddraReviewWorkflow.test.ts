import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as tauriMeddra from '../services/tauri/meddra';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { AdrCase } from '../types/adr';
import type { AdrJsonRetryResult } from '../workspace/usePhiGate';
import { makeCase, setup } from './support/useAiWorkflowHarness';
import { DEFAULT_REPORT_CONFIG, createBlankCase } from '../data/seedCases';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import type { LlmConfig } from '../types/adr';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DB: MeddraSearchHit[] = [
  { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
  { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
  { code: '10003050', term: '위염', ptCode: '10003050', currency: 'Y', lang: 'ko' },
  { code: '10003050', term: 'Gastritis', ptCode: '10003050', currency: 'Y', lang: 'en' },
  { code: '10000004', term: '발진', ptCode: '10000004', currency: 'Y', lang: 'ko' },
  { code: '10000004', term: 'Rash', ptCode: '10000004', currency: 'Y', lang: 'en' },
];

function mockDb() {
  vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 3, enCount: 3, totalCount: 6 });
  vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
    const q = query.trim().toLowerCase();
    return DB.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  });
}

function reviewCase(): AdrCase {
  return makeCase({
    id: 'case_review_meddra_flow',
    title: '합성 리뷰 흐름',
    detail: [
      '과거력: 고혈압으로 치료 중.',
      '가상약 A는 고혈압 목적으로 투여.',
      '가족력: 위염.',
      'R/O 위염.',
      '발진 발생.',
    ].join('\n'),
    rawEmr: '',
    dx: '고혈압',
    suspectRows: [{
      drug: '가상약 A 10mg PO', kpicQuery: '가상약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '고혈압', meddraCode: '', action: '', rechallenge: '', lot: '',
    }],
    concomRows: [],
    adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' }],
    meddra: [],
  });
}

describe('review workflow MedDRA evidence persistence', () => {
  test('stores validated body/EMR terms on review commit and clears stale terms on re-review without them', async () => {
    mockDb();
    const initial = reviewCase();
    let latest = initial;
    const updateCaseById = vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
      latest = updater(latest);
    });
    const replyWithTerms = '```adr-update\n' + JSON.stringify({
      opinion: '합성 검토의견',
      meddraTerms: [
        { spanId: 'S0001', quote: '과거력: 고혈압으로 치료 중.', role: 'history', decision: 'lookup', queries: ['고혈압'] },
        { spanId: 'S0002', quote: '가상약 A는 고혈압 목적으로 투여.', role: 'indication', decision: 'lookup', targetDrug: '가상약 A', queries: ['고혈압 10003050'] },
        { spanId: 'S0003', quote: '가족력: 위염.', role: 'history', decision: 'exclude', queries: ['위염'] },
        { spanId: 'S0004', quote: 'R/O 위염.', role: 'diagnosis', decision: 'defer', queries: ['위염'] },
        { spanId: 'S0005', quote: '발진 발생.', role: 'adverse_reaction', decision: 'lookup', queries: ['발진'] },
      ],
    }) + '\n```';
    const callAiWithAdrJsonRetry = vi.fn(async (): Promise<AdrJsonRetryResult> => ({
      live: { ok: true, data: { reply: replyWithTerms, providerUsed: 'stub', phiMasked: false } } as AdrJsonRetryResult['live'],
      parsed: { ok: true, cleanReply: '합성 검토의견', data: { opinion: '합성 검토의견' }, warnings: [] },
    }));
    const { result } = setup({
      curCase: initial,
      getCaseById: (id) => (id === initial.id ? latest : undefined),
      updateCaseById,
      callAiWithAdrJsonRetry,
      fetchEvidenceForCase: vi.fn(async () => ({
        items: [], caseId: initial.id, requestId: 1, queriedKeys: [], failedTargets: [],
      })),
    });

    await act(async () => {
      await result.current.runReview({ userPrompt: '리뷰' });
    });

    expect(callAiWithAdrJsonRetry).toHaveBeenCalledTimes(1);
    const terms = latest.meddraReviewTerms ?? [];
    expect(terms.find((term) => term.role === 'history')).toMatchObject({
      original: '과거력: 고혈압으로 치료 중.',
      code: '10020772',
      koName: '고혈압',
      status: 'confirmed',
    });
    const indication = terms.find((term) => term.role === 'indication');
    expect(indication).toMatchObject({
      original: '가상약 A는 고혈압 목적으로 투여.',
      targetDrug: '가상약 A',
      code: '10020772',
      status: 'confirmed',
    });
    expect(indication?.queries).toEqual(['고혈압']);
    expect(terms.some((term) => term.original.includes('가족력'))).toBe(false);
    expect(terms.find((term) => term.original === 'R/O 위염.')).toMatchObject({
      decision: 'defer',
      status: 'needs-check',
      code: '10003050',
    });
    expect(terms.find((term) => term.role === 'adverse_reaction')).toMatchObject({
      original: '발진 발생.',
      code: '10000004',
      status: 'confirmed',
    });

    // 재리뷰 응답에 meddraTerms가 없으면 이전 추출 용어를 남기지 않는다.
    const replyWithoutTerms = '```adr-update\n' + JSON.stringify({ opinion: '재검토 의견' }) + '\n```';
    callAiWithAdrJsonRetry.mockResolvedValueOnce({
      live: { ok: true, data: { reply: replyWithoutTerms, providerUsed: 'stub', phiMasked: false } } as AdrJsonRetryResult['live'],
      parsed: { ok: true, cleanReply: '재검토 의견', data: { opinion: '재검토 의견' }, warnings: [] },
    });
    await act(async () => {
      await result.current.runReview({ userPrompt: '재리뷰' });
    });
    expect(latest.meddraReviewTerms).toBeUndefined();
  });
  test('long EMR decomposed review carries Step A meddraTerms with span evidence into extraction payload', async () => {
    mockDb();
    const caseId = 'case_long_meddra_pipe';
    let raw = '';
    while (raw.length < 13000) raw += '2026-12-01 외래경과: 과거력 고혈압으로 치료 중이며 합성약 A 투여 후 발진 호전. 활력징후 안정.\n';
    const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
    saveEmrIndexLocal(doc);
    const span = doc.spans[0];
    const quote = span.rawExcerpt.includes('과거력') ? '과거력 고혈압으로 치료 중' : span.rawExcerpt.trim().slice(0, 6);
    const extractReply = JSON.stringify({
      adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
      suspectRows: [{ drug: '합성약 A', dose: '10mg', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
      concomRows: [],
      meddraTerms: [{ spanId: span.spanId, quote, role: 'history', decision: 'lookup', queries: ['발진'] }],
      clinicalReasoning: {},
      questions: [],
    });
    const sessionSend = vi.fn(async (stage: { userPrompt: string }) => {
      const isMap = stage.userPrompt.includes('사건의 시각을 찾는 정리자');
      const isExtract = stage.userPrompt.includes('임상약물감시 추출기') || stage.userPrompt.includes('국소 수리기');
      const isOpinion = stage.userPrompt.includes('검토의견 합성기');
      const reply = isMap
        ? JSON.stringify({ summary: '합성 요약', suspectedSignals: ['발진'] })
        : isExtract
          ? extractReply
          : isOpinion
            ? JSON.stringify({ opinion: '발진은 원문 근거를 확인했습니다.' })
            : JSON.stringify({ fix: 'ok' });
      return { ok: true as const, data: { reply, providerUsed: 'test', modelUsed: 'm', phiMasked: true } };
    });
    const cfg: LlmConfig = {
      provider: 'openAiApi', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
      ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true,
      confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
    };
    const result = await callReviewAi({
      working: { ...createBlankCase(), id: caseId, isBlank: false, rawEmr: raw, detail: '합성 본문' },
      userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
      userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [],
      llmConfig: cfg, providerStatuses: [], signal: new AbortController().signal,
      reportProgress: vi.fn(), onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: vi.fn(),
      prepareChatSession: vi.fn(async () => ({ send: sessionSend })) as never,
    });
    expect(result.live.ok).toBe(true);
    expect(result.meddraExtraction?.rawTerms).toEqual([
      { spanId: span.spanId, quote, role: 'history', decision: 'lookup', queries: ['발진'] },
    ]);
    expect(result.meddraExtraction?.segments?.some((segment) => segment.id === span.spanId && segment.quote === span.rawExcerpt)).toBe(true);
  });
});
