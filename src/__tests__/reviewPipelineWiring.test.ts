import { act, renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import * as tauriAi from '../services/tauri/ai';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LiteratureItem, LlmConfig } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { evaluateFactsLocalFallback } from '../domain/evalChecklist';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { useReviewVerification } from '../workspace/ai/useReviewVerification';
import { usePhiGate } from '../workspace/usePhiGate';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

const cloudConfig: LlmConfig = {
  provider: 'openAiApi', model: '', ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com', customBaseUrl: '', maskPhiForCloud: true,
  confirmPhiBeforeSend: true, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};

const missingFacts: ClinicalFactsPayload = {
  temporalOk: null, temporalState: 'missing_supplementable', dechallengeImproved: null,
  priorExposureAdr: null, concomCanExplain: null, nonDrugExplain: null, labelStatus: 'unknown',
  rechallengeRecurred: null, specificTestPositive: null, placeboRecurred: null,
  toxicLevelDetected: null, doseDependent: null, objectiveEvidence: false, delayedAfterStop: false,
  firstDoseIrr: false, ctcaeGrade: 0, saeHospitalization: false, saeMedicallyImportant: false,
};

function simpleRowsWithSpan(raw: string, caseId: string, outcome = '') {
  const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
  const span = doc.spans[0];
  const quote = span.rawExcerpt.trim().slice(0, 8);
  const rows = {
    adrRows: [{ term: '발진', startDate: '', endDate: '', outcome, sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
    suspectRows: [{ drug: '합성약 A 10mg', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
    concomRows: [],
    clinicalReasoning: { onset: '합성 추론', limitations: '발현일 미상' },
    questions: [{ question: '합성 확인 질문', reason: '근거 확인' }],
  };
  return { doc, rows };
}

describe('C3/C4/C5 — review pipeline wiring, single PHI approval, V1~V6', () => {
  test('prepareChatSession obtains approval once and re-prompts only for a new external provider', async () => {
    let capturedGate: ((attempt: unknown) => Promise<{ proceed: boolean }>) | undefined;
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe').mockImplementation(async (params) => {
      capturedGate = params.authorizeAttempt as typeof capturedGate;
      const auth = params.authorizeAttempt
        ? await params.authorizeAttempt({
            provider: params.config.provider, model: params.config.model || '', external: true,
            reason: 'initial', systemPrompt: params.systemPrompt, userPrompt: params.userPrompt,
            imagesBase64: params.imagesBase64, reasoningEffort: '',
          })
        : { proceed: true };
      if (!auth.proceed) return { ok: false, offlinePreview: false, error: '취소', phiCancelled: true };
      return { ok: true, data: { reply: 'ok', providerUsed: params.config.provider, phiMasked: true } };
    });
    try {
      const { result } = renderHook(() => usePhiGate({ llmConfig: cloudConfig, providerStatuses: [] }));
      let sessionPromise!: ReturnType<typeof result.current.prepareChatSession>;
      act(() => {
        sessionPromise = result.current.prepareChatSession({
          actionLabel: 'AI 리뷰', caseId: 'case_session', systemPrompt: '합성 원문',
          userPrompt: '합성 요청', patientNames: ['홍가명'], structuredMaskTerms: [], imagesBase64: [],
          injectStreamReviewBrief: false,
        });
      });
      expect(result.current.pendingPhiConfirm).not.toBeNull();
      let session: Awaited<typeof sessionPromise> = null;
      await act(async () => {
        result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['합성어'] });
        session = await sessionPromise;
      });
      expect(session).not.toBeNull();
      await act(async () => {
        await session!.send({ systemPrompt: 'S1', userPrompt: 'P1', injectStreamReviewBrief: false });
        await session!.send({ systemPrompt: 'S2', userPrompt: 'P2', injectStreamReviewBrief: false });
      });
      expect(result.current.pendingPhiConfirm).toBeNull();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls.every((call) => call[0].extraMaskTerms?.includes('합성어'))).toBe(true);

      // 다른 외부 프로바이더로 전환되면 기존 게이트가 새 수신처를 다시 확인한다.
      let gatePromise!: Promise<{ proceed: boolean }>;
      act(() => {
        gatePromise = capturedGate!({
          provider: 'anthropicApi', model: 'claude-synthetic', external: true, reason: 'fallback',
          systemPrompt: '전환 프롬프트', userPrompt: '전환 요청', imagesBase64: [], reasoningEffort: '',
        });
      });
      expect(result.current.pendingPhiConfirm?.providerLabel).toContain('claude-synthetic');
      // 이 승인은 뒤 단계에도 쓰이므로 지금 단계의 프롬프트가 아니라 세션이 보낼 전체 내용을 보여 준다.
      expect(result.current.pendingPhiConfirm?.text).toBe('합성 요청\n\n합성 원문');
      await act(async () => {
        result.current.resolvePhiConfirmation({ proceed: true, extraMaskTerms: ['추가어'] });
        await expect(gatePromise).resolves.toMatchObject({ proceed: true });
      });
    } finally {
      send.mockRestore();
    }
  });

  test('decomposed review calls prepareChatSession once and routes every stage through its gate', async () => {
    const caseId = 'case_session_pipeline';
    let raw = '';
    while (raw.length < 13_000) raw += '2026-12-01 외래경과: 합성약 A 10mg 투여 후 발진 호전. 활력징후 안정.\n';
    const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
    saveEmrIndexLocal(doc);
    const safe = doc.spans[0];
    const calls: string[] = [];
    const sessionSend = vi.fn(async (stage: { userPrompt: string; systemPrompt: string }) => {
      const isMap = stage.userPrompt.includes('사건의 시각을 찾는 정리자');
      const isExtract = stage.userPrompt.includes('임상약물감시 추출기');
      const isOpinion = stage.userPrompt.includes('검토의견 합성기');
      calls.push(isMap ? 'map' : isExtract ? 'extract' : isOpinion ? 'opinion' : 'other');
      const reply = isMap
        ? JSON.stringify({ summary: '합성 요약', suspectedSignals: ['발진'] })
        : isExtract
          ? JSON.stringify({
              adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId: safe.spanId }] }],
              suspectRows: [{ drug: '합성약 A', dose: '10mg', startDate: '', endDate: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: safe.spanId }] }],
              concomRows: [], clinicalReasoning: {}, questions: [{ question: '합성 추출 질문' }],
            })
          : JSON.stringify({ opinion: '발진은 원문 근거를 확인했습니다.' });
      return { ok: true as const, data: { reply, providerUsed: 'test', modelUsed: 'm', phiMasked: true } };
    });
    const prepare = vi.fn(async (_opts: Record<string, unknown>) => ({ send: sessionSend }));
    const sendChatRequest = vi.fn();
    const working: AdrCase = { ...createBlankCase(), id: caseId, isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const result = await callReviewAi({
      working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
      userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [],
      llmConfig: cloudConfig, providerStatuses: [], signal: new AbortController().signal,
      reportProgress: vi.fn(), onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: vi.fn(),
      sendChatRequest,
      prepareChatSession: prepare as never,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    const prepareOptions = (prepare.mock.calls as unknown as Array<[{
      actionLabel: string; caseId: string; systemPrompt: string;
    }]>)[0][0];
    expect(prepareOptions).toMatchObject({ actionLabel: 'AI 리뷰', caseId });
    expect(prepareOptions.systemPrompt).toContain('합성약 A 10mg');
    expect(sendChatRequest).not.toHaveBeenCalled();
    expect(calls).toContain('map');
    expect(calls).toContain('extract');
    expect(calls).toContain('opinion');
    expect(sessionSend.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(result.live.ok).toBe(true);
    expect(result.parsed?.ok).toBe(true);
    expect(result.verification).toMatchObject({ caseId, source: 'decomposed' });
    expect(result.verification?.questions.some((item) => item.question === '합성 추출 질문')).toBe(true);
  });

  test('Step C causality.who is parsed from raw JSON and produces a V5 comparison card', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, rows } = simpleRowsWithSpan(raw, 'case_v5_card');
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: 'case_v5_card', reportConfig: DEFAULT_REPORT_CONFIG, doc,
      facts: missingFacts,
      ruleEval: { who: 'Conditional (평가곤란)', kor: '0점', naranjo: '0점', ctcae: '미평가' },
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        return JSON.stringify({ opinion: '발진은 Possible로 판단합니다.', causality: { who: 'Possible (가능함)' } });
      },
    });
    expect(output.opinion).toBe('발진은 Possible로 판단합니다.');
    expect(output.comparisonCards).toHaveLength(1);
    expect(output.comparisonCards[0]).toMatchObject({
      llmGrade: 'Possible (가능함)', ruleGrade: 'Conditional (평가곤란)', actionable: 'choose',
    });
    expect(output.comparisonCards[0].missingCriteria).toContain('시간적 선후관계');
    expect(output.violations.some((item) => item.code === 'V5' && item.severity === 'error')).toBe(false);
    expect(output.repairCalls).toBe(0);
  });

  test('Step C runs at most one targeted repair for fatal V4~V6 violations', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, rows } = simpleRowsWithSpan(raw, 'case_v4_repair', '회복중');
    const prompts: string[] = [];
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: 'case_v4_repair', reportConfig: DEFAULT_REPORT_CONFIG, doc,
      facts: missingFacts,
      ruleEval: { who: 'Conditional (평가곤란)' },
      callAi: async (prompt, meta) => {
        prompts.push(`${meta.stage}:${prompt}`);
        if (meta.stage === 'extract') return JSON.stringify(rows);
        if (meta.stage === 'repair') {
          return JSON.stringify({ opinion: '발진은 회복중으로 판단합니다.', causality: { who: 'Possible (가능함)' } });
        }
        return JSON.stringify({ opinion: '[중대한 이상사례] 발진은 회복중으로 판단합니다.', causality: { who: 'Possible (가능함)' } });
      },
    });
    expect(prompts.some((item) => item.startsWith('repair:') && item.includes('C 단계'))).toBe(true);
    expect(output.repairCalls).toBe(1);
    expect(output.opinion).toBe('발진은 회복중으로 판단합니다.');
    expect(output.violations.filter((item) => item.code === 'V4' && item.severity === 'error')).toHaveLength(0);
  });

  test.each([
    ['다른 사람의 사망', '배우자 사망 후 발생한 발진으로 판단합니다.', '사망'],
    ['표와 다른 회복 결과', '발진은 회복됨으로 판단합니다.', '회복됨'],
    ['미회복 표현', '발진은 미회복 상태로 판단합니다.', '미회복'],
  ])('회복 결과 대조는 AI를 다시 부르지 않고 의견을 둔 채 안내만 남긴다: %s', async (_name, opinion, found) => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, rows } = simpleRowsWithSpan(raw, `case_v4_notice_${found}`, '회복중');
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: `case_v4_notice_${found}`, reportConfig: DEFAULT_REPORT_CONFIG, doc,
      facts: missingFacts,
      ruleEval: { who: 'Conditional (평가곤란)' },
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? rows : { opinion, causality: { who: 'Possible (가능함)' } }),
    });
    expect(output.repairCalls).toBe(0);
    expect(output.opinion).toBe(opinion);
    expect(output.violations.filter((item) => item.code === 'V4')).toEqual([expect.objectContaining({
      severity: 'warning', message: `검토의견의 '발진' 문장에 '${found}' 표현이 있고, 표의 결과는 '회복중'입니다. 같은 내용인지 확인하세요.`,
    })]);
  });

  test('Step B supplies extracted rows to fetchEvidence/evaluateRules and feeds Step C and V6', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, rows } = simpleRowsWithSpan(raw, 'case_step_b');
    const literature: LiteratureItem[] = [{
      drug: '합성약 A', role: '1순위 · 테스트', status: '실시간 확인됨 ✓',
      quote: 'Synthetic study PMID 12345678', sourceLabel: '식약처 공식', url: 'https://example.test/label',
    }];
    const fetchEvidence = vi.fn(async (_rows: unknown) => literature);
    const evaluateRules = vi.fn(async (_rows: unknown) => ({
      who: 'Conditional (평가곤란)', kor: '0점', naranjo: '0점', ctcae: '미평가', dataSufficiency: 'partial_temporal_gap',
    }));
    const opinionPrompts: string[] = [];
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: 'case_step_b', reportConfig: DEFAULT_REPORT_CONFIG, doc,
      facts: missingFacts,
      evidence: [],
      fetchEvidence,
      evaluateRules,
      callAi: async (prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(rows);
        opinionPrompts.push(prompt);
        return JSON.stringify({
          opinion: '발진은 중단 후 호전되었으며 PMID 12345678 근거와 일치합니다.',
          causality: { who: 'Conditional (평가곤란)' },
        });
      },
    });
    expect(fetchEvidence).toHaveBeenCalledTimes(1);
    const fetchedRows = (fetchEvidence.mock.calls as unknown as Array<[{ suspectRows: Array<{ drug: string }> }]>)[0][0];
    expect(fetchedRows.suspectRows[0].drug).toBe('합성약 A 10mg');
    expect(evaluateRules).toHaveBeenCalledTimes(1);
    expect(output.ruleEval?.who).toBe('Conditional (평가곤란)');
    expect(output.evidence).toEqual(literature);
    expect(opinionPrompts[0]).toContain('Synthetic study PMID 12345678');
    expect(output.violations.some((item) => item.code === 'V6' && item.severity === 'error')).toBe(false);
  });

  test('single (legacy) review runs V1~V6, keeps denied rows with a notice, and returns repull hits', async () => {
    const raw = 'ROS: 발진 없음\n';
    const reply = '```adr-update\n' + JSON.stringify({
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '',
        sae: '비중대', action: '', evidenceSpans: [{ spanId: 'S0001', quote: '발진 없음' }],
      }],
      suspectRows: [], concomRows: [], opinion: '발진은 Possible로 판단합니다.',
    }) + '\n```';
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    const working: AdrCase = { ...createBlankCase(), id: 'case_single_verify', isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const result = await callReviewAi({
      working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
      userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [],
      llmConfig: cloudConfig, providerStatuses: [], signal: new AbortController().signal,
      reportProgress: vi.fn(), onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: async () => ({
        live: { ok: true, data: { reply, providerUsed: 'test', phiMasked: false } },
        parsed,
      }),
    });
    expect(result.verification).toMatchObject({ caseId: 'case_single_verify', source: 'single' });
    expect(result.verification?.blockedRowKeys).toEqual([]);
    expect(result.verification?.violations.find((item) => item.code === 'V1')).toMatchObject({ severity: 'warning', message: '원문을 확인해 주세요. 발생 여부: 발진.' });
    expect(result.verification?.repullHits.some((hit) => hit.span.spanId === 'S0001' && hit.pool === 'active')).toBe(true);
    expect(result.parsed?.ok).toBe(true);
    if (result.parsed?.ok) expect(result.parsed.data.adrRows?.map((row) => row.term)).toEqual(['발진']);
  });

  test('M6 mixed multi-pair causes conflicts, selection apply syncs opinion, Conditional label is unified', () => {
    const base = createBlankCase();
    const working: AdrCase = {
      ...base,
      id: 'case_mixed_pairs',
      opinion: '합성약 A는 WHO-UMC Certain으로 판단한다. 합성약 B는 WHO-UMC Certain으로 판단한다.',
      evalSummary: {
        ...base.evalSummary,
        who: 'Possible (가능함)',
        kor: '4점 (Possible)',
        naranjo: '4점 (Possible)',
        pairEvals: [
          { id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '' },
          { id: 'p2', term: '두통', drug: '합성약 B', who: 'Certain (확실함)', kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '' },
        ],
      },
    };
    const warnings = new Set<string>();
    const guard = applyReviewCausalityGuardrails(working, [], warnings);
    expect(guard.conflicts).toHaveLength(1);
    expect(guard.conflicts[0]).toMatchObject({
      drug: '합성약 A', field: 'who', found: 'Certain', expected: 'Possible (가능함)', applied: false,
    });
    expect(guard.working.opinion).toBe(working.opinion);
    expect(warnings.size).toBeGreaterThan(0);

    const updateCaseById = vi.fn();
    const { result } = renderHook(() => useReviewVerification({
      getCaseById: () => working,
      updateCaseById,
      showToast: vi.fn(),
    }));
    act(() => {
      result.current.setReviewVerification({
        caseId: working.id, source: 'single', violations: [], comparisonCards: [], questions: [],
        repullHits: [], blockedRowKeys: [], causalityConflicts: guard.conflicts,
      });
    });
    act(() => { result.current.applyReviewCausalityFix(working.id); });
    expect(updateCaseById).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    const next = updater(working);
    expect(next.opinion).toContain('합성약 A는 WHO-UMC Possible으로 판단한다');
    expect(next.opinion).toContain('합성약 B는 WHO-UMC Certain으로 판단한다');

    const conditional = reconcileOpinionCausality(
      '평가 결과 WHO-UMC Conditional (조건부)로 본다.',
      { ...base.evalSummary, who: 'Conditional (평가곤란)', pairEvals: [] },
    );
    expect(conditional.opinion).toContain('WHO-UMC Conditional (평가곤란)');
  });

  test('evaluateRules honors policy and locked items in local fallback path', () => {
    const base = createBlankCase();
    const locked = { korItems: [{ label: '1. 시간적 선후관계', state: 'ok' as const, score: 2, note: '수동 잠금', locked: true }], naranjoItems: [] };
    const clinical = evaluateFactsLocalFallback(missingFacts, 'clinical', base, locked);
    const strict = evaluateFactsLocalFallback(missingFacts, 'strict', base, locked);
    expect(clinical.korItems[0]).toMatchObject({ score: 2, locked: true, note: '수동 잠금' });
    expect(strict.emrBox).toContain('보수적 규제 기준');
    expect(strict.emrBox).not.toBe(clinical.emrBox);
    expect(DEFAULT_WRITING_SETTINGS.format).toBe('timeline');
  });
});
