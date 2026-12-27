import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { AdrCase } from '../types/adr';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';

const LONG_PAD = Array.from({ length: 220 }, (_, i) => `2026-0${(i % 9) + 1}-10 외래경과 작성과: 가정의학과\n특이 증상 없음. 정기 추적.`).join('\n\n');
const LONG_RAW = `${LONG_PAD}\n\n2026-11-01 합성약 A 50mg 투여.\n\n2026-11-03 발진 발생. 중단 후 회복됨.`;
const DOC = indexEmrLocal(LONG_RAW, 'case_opinion_fail', { referenceDate: '2026-12-01' });
const SPAN_A = DOC.spans.find((s) => s.rawExcerpt.includes('합성약 A 50mg'))!;
const SPAN_R = DOC.spans.find((s) => s.rawExcerpt.includes('발진 발생'))!;

const VALID_EXTRACT = JSON.stringify({
  adrRows: [{
    term: '발진', startDate: '2026-11-03', endDate: '', outcome: '회복됨', sae: '비중대', action: '',
    evidenceSpans: [{ spanId: SPAN_R.spanId, quote: '발진 발생' }],
  }],
  suspectRows: [{
    drug: '합성약 A', dose: '1', doseNote: '50mg', freq: '1', interval: '1',
    startDate: '2026-11-01', endDate: '2026-11-03', action: '투여중지', rechallenge: '재투여하지 않음',
    evidenceSpans: [{ spanId: SPAN_A.spanId, quote: '합성약 A 50mg 투여' }],
  }],
  concomRows: [],
  pairEvals: [{ term: '발진', drug: '합성약 A' }],
  questions: [],
});

function makeCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_opinion_fail',
    isBlank: false,
    rawEmr: LONG_RAW,
    detail: LONG_RAW,
    ...over,
  };
}

describe('P0-2 Step C 의견만 실패 시 검증된 표 보존', () => {
  test('의견 누락 시 전체 Step C 문맥(원문·참고자료·쌍·지시)을 유지한 채 1회 복구한다', async () => {
    expect(LONG_RAW.length).toBeGreaterThan(8_000);
    const opinionPrompts: string[] = [];
    const out = await runLongEmrPipeline({
      rawEmr: LONG_RAW,
      caseId: 'case_opinion_recover',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      reviewInstruction: '사용자 특별 지시 유지 확인',
      userRefs: [{ id: 'r1', name: '합성 참고문헌', role: 'label', summary: '발진 보고 있음' }],
      callAi: async (prompt, { stage }) => {
        if (stage === 'extract') return VALID_EXTRACT;
        opinionPrompts.push(prompt);
        if (opinionPrompts.length === 1) return '{}';
        return JSON.stringify({
          opinion: '합성약 A 50mg 투여 후 발진이 발생하여 중단 후 회복되었다.',
          causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] },
        });
      },
    });
    expect(opinionPrompts).toHaveLength(2);
    expect(opinionPrompts[1]).toContain('사용자 특별 지시 유지 확인');
    expect(opinionPrompts[1]).toContain('합성 참고문헌');
    expect(opinionPrompts[1]).toContain('발진 ↔ 합성약 A');
    expect(opinionPrompts[1]).toContain('[원문 전체]');
    expect(opinionPrompts[1]).not.toContain('"pairs":[]');
    expect(out.opinionMissing).toBeUndefined();
    expect(out.opinion).toContain('합성약 A 50mg');
    expect(out.rows.suspectRows[0].doseNote).toBe('50mg');
  });

  test('의견 복구도 실패하면 V5 오류 위장 없이 opinionMissing을 분리하고, 빈 수동 의견에는 V4/V5를 실행하지 않는다', async () => {
    const emptyExisting = await runLongEmrPipeline({
      rawEmr: LONG_RAW,
      caseId: 'case_opinion_missing_empty',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      existingOpinion: '',
      callAi: async (_prompt, { stage }) => (stage === 'extract' ? VALID_EXTRACT : '{}'),
    });
    expect(emptyExisting.ok).toBe(false);
    expect(emptyExisting.opinionMissing).toBe(true);
    expect(emptyExisting.opinionError).toBeTruthy();
    expect(emptyExisting.opinion).toBe('');
    expect(emptyExisting.aiWho).toBe('');
    expect(emptyExisting.aiPairs).toEqual([]);
    expect(emptyExisting.opinionCalls).toBe(2);
    expect(emptyExisting.rows.adrRows).toHaveLength(1);
    expect(emptyExisting.verification.some((r) => r.code === 'V4' || r.code === 'V5')).toBe(false);
    expect(emptyExisting.violations.some((v) => v.details?.reason === 'opinion_missing')).toBe(false);

    const withManual = await runLongEmrPipeline({
      rawEmr: LONG_RAW,
      caseId: 'case_opinion_missing_manual',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc: DOC,
      skipLiterature: true,
      enableChunkMap: false,
      existingOpinion: '발진이 회복되지 않음으로 기재된 기존 수동 의견.',
      callAi: async (_prompt, { stage }) => (stage === 'extract' ? VALID_EXTRACT : '{}'),
    });
    expect(withManual.opinionMissing).toBe(true);
    expect(withManual.verification.some((r) => r.code === 'V4')).toBe(true);
    expect(withManual.verification.some((r) => r.code === 'V5')).toBe(true);
  });

  test('callReviewAi: 의견만 실패해도 단일 프롬프트 대체 경로로 덮어쓰지 않고 검증 표와 기존 잠금을 보존한다', async () => {
    const stages: string[] = [];
    const send = vi.fn(async (req: { systemPrompt: string; userPrompt: string }) => {
      const combined = `${req.systemPrompt}\n${req.userPrompt}`;
      if (combined.includes('사건의 시각을 찾는')) {
        stages.push('map');
        return { ok: true as const, data: { reply: '{"timeline":[]}', providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      if (combined.includes('임상약물감시 추출기')) {
        stages.push('extract');
        return { ok: true as const, data: { reply: VALID_EXTRACT, providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      stages.push('opinion');
      return { ok: true as const, data: { reply: '{}', providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
    });
    const working = makeCase({
      opinion: '기존 수동 검토의견',
      customOpinionEdited: true,
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [{
          id: 'locked_1', term: '발진', drug: '합성약 A', who: 'Probable (상당히 확실함)',
          kor: '', naranjo: '', ctcae: '', sae: '비중대', outcome: '회복됨', whoLocked: true,
        }],
      },
    });
    const result = await callReviewAi({
      working,
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      skipLiterature: true,
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      prepareChatSession: async () => ({ send }),
      callAiWithAdrJsonRetry: vi.fn(async () => {
        stages.push('single_fallback');
        return { live: { ok: false as const, offlinePreview: false, error: 'should not run' }, parsed: null };
      }),
    } as unknown as ReviewAiCallOptions);

    expect(stages).not.toContain('single_fallback');
    expect(result.opinionError).toBeTruthy();
    expect(result.verification?.opinionMissing).toBe(true);
    expect(result.parsed?.ok).toBe(true);
    if (!result.parsed?.ok) return;
    expect(result.parsed.data.opinion).toBeUndefined();
    expect(result.parsed.data.causality).toBeUndefined();
    expect(result.parsed.data.suspectRows?.[0].drug).toBe('합성약 A');
    expect(result.parsed.data.adrRows?.[0].term).toBe('발진');
  });

  test('abort·phiCancelled·offline은 부분 표 보존 없이 중단/취소/대체 경로를 유지한다', async () => {
    const controller = new AbortController();
    const sendAbort = vi.fn(async (req: { userPrompt: string }) => {
      if (req.userPrompt.includes('검토의견 합성기')) {
        controller.abort();
        return { ok: false as const, offlinePreview: false, error: 'aborted' };
      }
      if (req.userPrompt.includes('사건의 시각을 찾는')) {
        return { ok: true as const, data: { reply: '{"timeline":[]}', providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      return { ok: true as const, data: { reply: VALID_EXTRACT, providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
    });
    const aborted = await callReviewAi({
      working: makeCase(),
      userPrompt: '리뷰',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      skipLiterature: true,
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
      providerStatuses: [],
      signal: controller.signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      prepareChatSession: async () => ({ send: sendAbort }),
      callAiWithAdrJsonRetry: vi.fn(),
    } as unknown as ReviewAiCallOptions);
    expect(aborted.live.ok).toBe(false);
    expect(aborted.parsed).toBeNull();
    expect(aborted.opinionError).toBeUndefined();

    const sendPhi = vi.fn(async (req: { userPrompt: string }) => {
      if (req.userPrompt.includes('검토의견 합성기')) {
        return { ok: false as const, offlinePreview: false, phiCancelled: true, error: 'cancelled' };
      }
      if (req.userPrompt.includes('사건의 시각을 찾는')) {
        return { ok: true as const, data: { reply: '{"timeline":[]}', providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      return { ok: true as const, data: { reply: VALID_EXTRACT, providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
    });
    const phi = await callReviewAi({
      working: makeCase(),
      userPrompt: '리뷰',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      skipLiterature: true,
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      prepareChatSession: async () => ({ send: sendPhi }),
      callAiWithAdrJsonRetry: vi.fn(),
    } as unknown as ReviewAiCallOptions);
    expect('phiCancelled' in phi.live && phi.live.phiCancelled).toBe(true);
    expect(phi.parsed).toBeNull();

    const sendOffline = vi.fn(async (req: { userPrompt: string }) => {
      if (req.userPrompt.includes('사건의 시각을 찾는')) {
        return { ok: true as const, data: { reply: '{"timeline":[]}', providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      if (req.userPrompt.includes('임상약물감시 추출기')) {
        return { ok: true as const, data: { reply: VALID_EXTRACT, providerUsed: 'eval', modelUsed: 'fixed', phiMasked: false } };
      }
      return { ok: false as const, offlinePreview: true, error: 'offline' };
    });
    const offline = await callReviewAi({
      working: makeCase(),
      userPrompt: '리뷰',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical',
      skipLiterature: true,
      userRefs: [],
      pathBCases: [],
      evidence: [],
      confirmedAnswers: [],
      llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      onAttempt: () => undefined,
      prepareChatSession: async () => ({ send: sendOffline }),
      callAiWithAdrJsonRetry: vi.fn(async () => ({ live: { ok: false as const, offlinePreview: true, error: 'offline' }, parsed: null })),
    } as unknown as ReviewAiCallOptions);
    expect(offline.parsed).toBeNull();
    expect(offline.opinionError).toBeUndefined();
  });
});
