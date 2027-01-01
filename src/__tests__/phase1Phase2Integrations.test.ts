import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { applyA4WritingDraft } from '../utils/a4Writing';
import { buildCheckpointSnapshot, restoreCheckpointWithRaw } from '../workspace/emrSourceBridge';
import { runProofreading } from '../workspace/proofreadingRun';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { assembleChatPrompt } from '../workspace/ai/chatPromptAssembly';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { excludeSpan } from './support/excludeSpan';

describe('Phase 0A/1 integration guards', () => {
  test('applyA4WritingDraft preserves directly pasted EMR in rawEmr before replacing detail', () => {
    const c = createBlankCase();
    c.detail = '직접 붙여넣은 합성 EMR 원문: 합성약 A 10mg 투여 후 발진.';
    c.rawEmr = '';
    const next = applyA4WritingDraft(c, '합성 요약 초안');
    expect(next.detail).toBe('합성 요약 초안');
    expect(next.originalDetail).toBe('합성 요약 초안');
    expect(next.rawEmr).toContain('직접 붙여넣은 합성 EMR 원문');
  });

  test('checkpoint snapshot omits rawEmr when emrSourceId exists and restore keeps current raw source', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'case_ckpt',
      rawEmr: 'X'.repeat(100_000),
      emrSourceId: 'emr_source_1',
    };
    const snapshot = buildCheckpointSnapshot(c);
    expect(snapshot.rawEmr).toBe('');
    expect(snapshot.emrSourceId).toBe('emr_source_1');
    const restored = restoreCheckpointWithRaw({ ...c, rawEmr: '현재 원문' }, snapshot);
    expect(restored.rawEmr).toBe('현재 원문');
    const withoutSource = buildCheckpointSnapshot({ ...c, emrSourceId: undefined });
    expect(withoutSource.rawEmr).toHaveLength(100_000);
  });

  test('default proofreading user prompt does not resend the body already in the system prompt', async () => {
    const source = createBlankCase();
    source.detail = 'PROOFREAD_UNIQUE_DETAIL_MARKER 합성 본문이며 처방 대조가 필요하다.';
    const requests: Array<{ userPrompt: string; systemPrompt: string }> = [];
    const call = vi.fn(async (request: { userPrompt: string; systemPrompt: string }) => {
      requests.push(request);
      return {
        live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: 'test', phiMasked: false } },
        parsed: { ok: true as const, data: { revisedDetail: '정리된 합성 본문' }, warnings: [], cleanReply: '' },
      };
    });
    await runProofreading({
      snapshot: source,
      dictionary: [],
      systemPrompt: 'system context with detail',
      signal: new AbortController().signal,
    }, call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(requests[0].userPrompt).not.toContain('PROOFREAD_UNIQUE_DETAIL_MARKER');
    expect(requests[0].userPrompt).toContain('revisedDetail');
  });

  test('reconcileOpinionCausality maps multi-pair sentences and applies only on evaluator choice', () => {
    const summary = {
      ...createBlankCase().evalSummary,
      who: 'Possible (가능함)',
      kor: '4점 (Possible)',
      naranjo: '4점 (Possible)',
      pairEvals: [
        {
          id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
          kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G1', sae: '비중대', outcome: '',
        },
        {
          id: 'p2', term: '두통', drug: '합성약 B', who: 'Certain (확실함)',
          kor: '13점 (Certain)', naranjo: '9점 (Definite)', ctcae: 'G1', sae: '비중대', outcome: '',
        },
      ],
    };
    const opinion = '합성약 A 발진은 WHO-UMC Certain으로 판단한다. 합성약 B 두통은 WHO-UMC Certain으로 판단한다.';
    const warnOnly = reconcileOpinionCausality(opinion, summary);
    expect(warnOnly.opinion).toBe(opinion);
    expect(warnOnly.conflicts).toHaveLength(1);
    expect(warnOnly.conflicts[0]).toMatchObject({ drug: '합성약 A', field: 'who', found: 'Certain', expected: 'Possible (가능함)', applied: false });
    expect(warnOnly.warnings.join(' ')).toContain('합성약 A');
    const applied = reconcileOpinionCausality(opinion, summary, { apply: true });
    expect(applied.conflicts[0].applied).toBe(true);
    expect(applied.opinion).toContain('합성약 A 발진은 WHO-UMC Possible으로 판단한다');
    expect(applied.opinion).toContain('합성약 B 두통은 WHO-UMC Certain으로 판단한다');
  });

  test('chat assembly dynamically re-pulls folded spans from a long EMR index', async () => {
    let raw = '';
    while (raw.length < 9_500) raw += '외래경과 작성과: 내과 (2026-12-01)\nBP 120/80\n\n';
    raw += 'ROS: CHAT_REPULL_FOLDED_MARKER 발진 없음\n';
    const c = { ...createBlankCase(), id: 'case_chat_repull', isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const indexed = indexEmrLocal(raw, c.id, { primaryDept: '내과', referenceDate: '2026-12-16' });
    const doc = excludeSpan(indexed, indexed.spans.find((span) => span.rawExcerpt.includes('CHAT_REPULL_FOLDED_MARKER'))!.spanId);
    saveEmrIndexLocal(doc);
    const pending = assembleChatPrompt({
      text: 'CHAT_REPULL_FOLDED_MARKER 내용 설명해줘',
      intent: 'question',
      readOnlyRequest: true,
      caseContextQuestion: true,
      effectiveScope: 'ask',
      reportConfig: DEFAULT_REPORT_CONFIG,
      policy: 'clinical',
      caseReportRules: [],
      targetCaseSnap: c,
      currentMessages: [],
      medicalTerms: { medical: false },
      userRefs: [],
      pathBCases: [],
      fetchLiteratureSafe: async () => [],
      signal: new AbortController().signal,
      llmConfig: { provider: 'auto', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      hasImages: false,
      contextPrompt: '',
      shouldContinue: () => true,
    });
    const result = pending instanceof Promise ? await pending : pending;
    expect(result).not.toBeNull();
    expect(result!.systemPrompt).toContain('[온디맨드 원문 재조회');
    expect(result!.systemPrompt).toContain('CHAT_REPULL_FOLDED_MARKER');
    expect(result!.systemPrompt).toContain('접힘');
  });
});


describe('Phase 2 production review wiring', () => {
  test('long review EMR runs decomposed pipeline stages with caseId and preserves span evidence', async () => {
    const caseId = 'case_decomposed_review';
    let raw = '';
    while (raw.length < 13_000) raw += '2026-12-01 외래경과: 합성약 A 10mg 투여 후 발진 호전. 활력징후 안정.\n';
    const doc = indexEmrLocal(raw, caseId, { primaryDept: '내과', referenceDate: '2026-12-16' });
    const annotationBySpan = new Map(doc.annotations.map((item) => [item.spanId, item]));
    const safeSpan = doc.spans.find((span) => {
      const tag = annotationBySpan.get(span.spanId);
      return tag?.polarity === 'affirmed' && tag.temporality === 'current';
    }) ?? doc.spans[0];
    const calls: Array<{ stage: string; caseId?: string }> = [];
    const sendChatRequest = vi.fn(async (opts: { caseId?: string; userPrompt: string }) => {
      const stage = opts.userPrompt.includes('사건의 시각을 찾는 정리자')
        ? 'map'
        : opts.userPrompt.includes('임상약물감시 추출기')
          ? 'extract'
          : opts.userPrompt.includes('검토의견 합성기')
            ? 'opinion'
            : 'other';
      calls.push({ stage, caseId: opts.caseId });
      const reply = stage === 'map'
        ? JSON.stringify({ summary: '합성약 A 투여 후 발진 경과', suspectedSignals: ['발진'] })
        : stage === 'extract'
          ? JSON.stringify({
              adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId: safeSpan.spanId }] }],
              suspectRows: [{ drug: '합성약 A', dose: '10mg', startDate: '', endDate: '', action: '알 수 없음', rechallenge: '모름', evidenceSpans: [{ spanId: safeSpan.spanId }] }],
              concomRows: [],
              clinicalReasoning: { onset: '', dechallenge: '', alternatives: '', limitations: '' },
              questions: [],
            })
          : JSON.stringify({ opinion: '발진은 합성약 A와 관련 가능하며 원문 근거를 확인했습니다.' });
      return { ok: true as const, data: { reply, providerUsed: 'test-provider', modelUsed: 'test-model', phiMasked: true } };
    });
    const legacy = vi.fn(async () => ({
      live: { ok: false as const, offlinePreview: false as const, error: 'legacy should not run' },
      parsed: null,
    }));
    const working: AdrCase = { ...createBlankCase(), id: caseId, isBlank: false, rawEmr: raw, detail: '합성 본문' };
    const result = await callReviewAi({
      working,
      userPrompt: '현재 보고서를 리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: {
        provider: 'openAiApi', model: 'test-model', ollamaLocalUrl: '', ollamaCloudUrl: '',
        customBaseUrl: '', maskPhiForCloud: true,
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacy,
      sendChatRequest,
    });
    expect(legacy).not.toHaveBeenCalled();
    expect(calls.some((item) => item.stage === 'map')).toBe(true);
    expect(calls.some((item) => item.stage === 'extract')).toBe(true);
    expect(calls.some((item) => item.stage === 'opinion')).toBe(true);
    expect(calls.every((item) => item.caseId === caseId)).toBe(true);
    expect(result.live.ok).toBe(true);
    expect(result.parsed?.ok).toBe(true);
    if (result.parsed?.ok) {
      expect(result.parsed.data.opinion).toContain('합성약 A');
      expect(result.parsed.data.adrRows?.[0]?.term).toBe('발진');
      expect(result.parsed.data.adrRows?.[0]?.evidenceSpans?.[0]?.spanId).toBe(safeSpan.spanId);
    }
  });

  test('decomposed review falls back to legacy single call when pipeline transport is offline', async () => {
    const working: AdrCase = {
      ...createBlankCase(),
      id: 'case_review_fallback',
      rawEmr: '2026-12-01 합성약 A 투여 후 발진.\n'.repeat(400),
      detail: '합성 본문',
    };
    const legacy = vi.fn(async () => ({
      live: { ok: true as const, data: { reply: 'ok', providerUsed: 'legacy', phiMasked: false } },
      parsed: { ok: true as const, data: { opinion: '기존 단일 경로 검토의견' }, warnings: [], cleanReply: '' },
    }));
    const sendChatRequest = vi.fn(async () => ({ ok: false as const, offlinePreview: true as const }));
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
      llmConfig: { provider: 'openAiApi', model: 'test-model', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: vi.fn(),
      onAttempt: vi.fn(),
      callAiWithAdrJsonRetry: legacy,
      sendChatRequest,
    });
    expect(sendChatRequest).toHaveBeenCalled();
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(result.parsed?.ok).toBe(true);
  });
});
