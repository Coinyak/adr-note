import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
  Channel: class {
    constructor(readonly onmessage: (message: string) => void) {}
  },
}));

import { runReview, type ModelRequest } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { indexEmrLocal } from '../domain/emrIndex';
import type { LlmConfig, ProviderStatus } from '../types/adr';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { usePhiGate } from '../workspace/usePhiGate';

const checklist = (labels: readonly string[], scores: Record<number, number>) =>
  labels.map((label, index) => ({ label, state: 'na', score: scores[index + 1] ?? 0, note: '합성' }));
/** 중단 후 호전 점수가 없는데 Probable이라고 한 답. */
const PAIR = {
  term: '설사', drug: '합성약 A', who: 'Probable (상당히 확실함)', sae: '비중대',
  korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 }),
  naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
};
const OPINION = '합성약 A 투여 후 설사가 발생하여 WHO-UMC Probable로 판단함.';
const RECHECK = '앞에서 같은 기록을 평가한 답';
const OPFIX = '바뀌었다. 다시 평가한 근거';
const FIXED = '합성약 A 투여 후 설사가 발생하여 WHO-UMC Possible로 판단함.';
const answer = (patch: Record<string, unknown> = {}) => ({
  adrRows: [{ term: '설사', startDate: '2026-01-07', endDate: '', outcome: '', sae: '비중대', action: '' }],
  suspectRows: [{ drug: '합성약 A', startDate: '2026-01-05', action: '투여중지' }],
  concomRows: [],
  opinion: OPINION,
  causality: { who: PAIR.who, pairs: [PAIR] },
  ...patch,
});
const source = '2026-01-05 합성약 A 10mg 투여 후 2026-01-07 설사 발생.';
const caseOf = (raw: string) => ({ ...createBlankCase(), id: 'recheck_case', isBlank: false, detail: raw, rawEmr: raw });
const long = `${Array.from({ length: 200 }, (_, i) => `2025-01-01 외래 ${i}번째 정기 방문. 식사와 수면 양호함. 특이 호소 없음.`).join('\n\n')}\n\n${source}`;

function model(seen: ModelRequest[]) {
  return async (request: ModelRequest) => {
    seen.push(request);
    if (request.userPrompt.includes('"timeline"')) return JSON.stringify({ timeline: [{ time: '2026-01-07', event: '설사', quote: '설사 발생' }] });
    if (request.userPrompt.includes(RECHECK)) return '{"check":"합성","who":"Possible"}';
    if (request.userPrompt.includes(OPFIX)) return JSON.stringify({ sentences: [{ before: OPINION, after: FIXED }] });
    return `\`\`\`adr-update\n${JSON.stringify(answer())}\n\`\`\``;
  };
}

describe('두 리뷰 경로의 등급 다시 묻기', () => {
  test.each([['단문', source], ['장문', long]])('%s 리뷰는 한 번만 다시 묻고 낮은 답과 처음 답을 남긴다', async (name, raw) => {
    const seen: ModelRequest[] = [];
    const result = await runReview(caseOf(raw), model(seen));
    const rechecks = seen.filter((request) => request.userPrompt.includes(RECHECK));
    expect(rechecks).toHaveLength(1);
    expect(rechecks[0].userPrompt).toContain('합성약 A 10mg 투여 후');
    expect(rechecks[0].injectStreamReviewBrief).toBe(false);
    expect(seen.filter((request) => request.userPrompt.includes(OPFIX))).toHaveLength(1);
    expect(rechecks[0].userPrompt).toContain(name === '장문' ? '의무기록에서 관련된 단락:' : '의무기록:');
    if (name === '장문') expect(rechecks[0].userPrompt).not.toContain('100번째 정기 방문');
    expect(result!.final.opinion).toContain('Possible');
    expect(result!.final.opinion).not.toContain('Probable');
    expect(seen.length > 3).toBe(name === '장문');
    expect(result!.final.evalSummary.pairEvals?.[0]).toMatchObject({ who: 'Possible', aiWho: 'Possible', aiFirstWho: 'Probable' });
    expect(result!.final.evalSummary.who).toBe('Possible');
    expect(result!.violations.filter((item) => item.code === 'V5')).toEqual([]);
  });

  test.each([['상한 안이면 전체 원문으로 묻고', 32_000, 1], ['상한을 넘으면 묻지 않는다', 1_000, 0]])('인용이 원문과 맞지 않을 때 %s', async (_name, wholeSourceMaxChars, asked) => {
    const doc = indexEmrLocal(long, 'recheck_limit');
    const prompts: string[] = [];
    await runLongEmrPipeline({
      rawEmr: long, caseId: 'recheck_limit', reportConfig: DEFAULT_REPORT_CONFIG,
      doc, spans: doc.spans, annotations: doc.annotations, skipLiterature: true, enableChunkMap: false, wholeSourceMaxChars,
      callAi: async (prompt, { stage }) => {
        if (stage === 'recheck') { prompts.push(prompt); return '{"who":"Probable"}'; }
        return JSON.stringify(stage === 'opinion' ? { opinion: OPINION, pairs: [PAIR] } : answer());
      },
    });
    expect(prompts).toHaveLength(asked);
    if (asked) expect(prompts[0]).toContain('의무기록:\n');
  });

  test('다시 묻는 요청이 실패해도 리뷰는 첫 답으로 끝난다', async () => {
    for (const raw of [source, long]) {
      const result = await runReview(caseOf(raw), async (request) => {
        if (request.userPrompt.includes(RECHECK)) throw new Error('timeout');
        return `\`\`\`adr-update\n${JSON.stringify(answer())}\n\`\`\``;
      });
      expect(result!.final.evalSummary.pairEvals?.[0]).toMatchObject({ who: PAIR.who });
      expect(result!.final.evalSummary.pairEvals?.[0]).not.toHaveProperty('aiFirstWho');
    }
  });

  test('장문 V5 자기모순은 수리하지 않고 다시 묻고, V4는 계속 수리하되 수리 답의 등급은 받지 않는다', async () => {
    const doc = indexEmrLocal(source, 'recheck_long');
    const spanId = doc.spans[0].spanId;
    const run = async (opinion: string) => {
      const stages: string[] = [];
      const out = await runLongEmrPipeline({
        rawEmr: source, caseId: 'recheck_long', reportConfig: DEFAULT_REPORT_CONFIG,
        doc, spans: doc.spans, annotations: doc.annotations, skipLiterature: true, enableChunkMap: false,
        callAi: async (_prompt, { stage }) => {
          stages.push(stage);
          if (stage === 'extract') {
            const rows = answer();
            const cited = <T extends object>(row: T) => ({ ...row, evidenceSpans: [{ spanId, quote: '설사 발생' }] });
            return JSON.stringify({ adrRows: rows.adrRows.map(cited), suspectRows: rows.suspectRows.map(cited), concomRows: [] });
          }
          if (stage === 'recheck') return '{"who":"Probable"}';
          if (stage === 'repair') return JSON.stringify({ opinion: '설사로 판단함.', who: 'Unlikely', pairs: [{ term: '설사', drug: '합성약 A', who: 'Unlikely' }] });
          return JSON.stringify({ opinion, pairs: [{ ...PAIR, korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: -3 }) }] });
        },
      });
      return { out, stages };
    };
    const v5 = await run(OPINION);
    expect(v5.stages).toEqual(['extract', 'opinion', 'recheck']);
    expect(v5.out.violations.some((item) => item.code === 'V5' && item.severity === 'error')).toBe(true);
    const v4 = await run(`[중대한 이상사례] ${OPINION}`);
    expect(v4.stages).toEqual(['extract', 'opinion', 'recheck', 'repair']);
    expect(v4.out.opinion).toBe('설사로 판단함.');
    expect(v4.out.aiPairs?.[0].who).toBe(PAIR.who);
  });
});

const config: LlmConfig = {
  provider: 'ollamaLocal', model: 'local-model', ollamaLocalUrl: 'http://127.0.0.1:11434', ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '', maskPhiForCloud: true, confirmPhiBeforeSend: true, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
};
const provider = (id: ProviderStatus['id'], models: string[]): ProviderStatus =>
  ({ id, label: id, category: 'api_key', available: true, detail: '연결됨', models });
const statuses = [provider('ollamaLocal', ['local-model']), provider('openAiApi', ['gpt-6.2-sol'])];

afterEach(() => {
  cleanup();
  mockInvoke.mockReset();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('다시 묻기는 새 전송 확인 창을 띄우지 않는다', () => {
  test.each([['확인이 필요한', true], ['확인을 꺼 둔', false]])('첫 요청을 받은 AI가 실패해 %s 다른 AI로 넘어가야 하면 보내지 않는다', async (_name, confirmPhiBeforeSend) => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    let localFails = false;
    const external: unknown[] = [];
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'detect_providers_cmd') return statuses;
      if (cmd !== 'send_llm_chat_cmd') return undefined;
      if (args.request.config.provider !== 'ollamaLocal') external.push(args.request);
      else if (localFails) throw 'Ollama 오류 (503)';
      return { reply: '```adr-update\n{"opinion":"합성 의견"}\n```', providerUsed: 'x', phiMasked: false };
    });
    const { result } = renderHook(() => usePhiGate({ llmConfig: { ...config, confirmPhiBeforeSend }, providerStatuses: statuses }));
    await act(async () => {
      const first = await result.current.callAiWithAdrJsonRetry({ systemPrompt: 'S', userPrompt: 'P', patientNames: [], injectStreamReviewBrief: true });
      localFails = true;
      const again = await first.session!.send({ systemPrompt: 'S', userPrompt: 'P', injectStreamReviewBrief: false, approvedOnly: true });
      expect(again.ok).toBe(false);
    });
    expect(result.current.pendingPhiConfirm).toBeNull();
    expect(external).toHaveLength(0);
  });
});
