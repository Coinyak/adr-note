import { WHOLE_SOURCE_MAX_CHARS_REMOTE } from '../utils/promptStages';
import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import type { AdrCase, LlmConfig, UserRefItem } from '../types/adr';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { callReviewAi } from '../workspace/ai/reviewAiCall';

const llmConfig: LlmConfig = {
  provider: 'openAiApi', model: 'test-model', ollamaLocalUrl: '', ollamaCloudUrl: '',
  customBaseUrl: '', maskPhiForCloud: true,
};

const complexConfig = {
  ...DEFAULT_REPORT_CONFIG,
  activeEvaluationProfileId: 'profile_ref_boundary',
  activeEvaluationProfileName: '경계 합성 방식',
  activeEvaluationCriteria: '검토의견은 존댓말로 작성하고 최대 6문장 이내로 쓰며 문헌 근거를 포함한다.',
  customRules: [{ id: 'g_ref', text: '추적 관찰 항목을 빠뜨리지 않는다.', enabled: true }],
};
const complexWritingSettings = {
  ...DEFAULT_WRITING_SETTINGS,
  format: 'timeline' as const,
  instructions: '합성 경계 지침을 반영한다.',
};

const synRefs: UserRefItem[] = [
  { id: 'ref_gui', name: '합성 원내 지침 v2', role: '원내 지침', summary: '발진 보고 시 중단 후 경과를 반드시 확인한다.' },
  { id: 'ref_empty', name: '승인되지 않은 빈 자료', role: '초안', summary: '   ' },
];

function count(text: string, needle: string): number {
  return needle ? text.split(needle).length - 1 : 0;
}

function syntheticEmrOfLength(length: number): string {
  const unit = '2026-12-01 합성약 A 10mg 투여 후 발진.\n';
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

function baseOptions(
  raw: string,
  caseId: string,
  overrides: Partial<Parameters<typeof callReviewAi>[0]> = {},
): Parameters<typeof callReviewAi>[0] {
  const working: AdrCase = {
    ...createBlankCase(),
    id: caseId,
    isBlank: false,
    rawEmr: raw,
    detail: '합성 본문',
    suspectRows: [{
      drug: '합성약 A 10mg', kpicQuery: '합성약 A', dose: '1', doseNote: '10mg',
      freq: '1', interval: '1', startDate: '', endDate: '', indication: '',
      meddraCode: '', action: '알 수 없음', rechallenge: '모름', lot: '',
    }],
  };
  return {
    working,
    userPrompt: '현재 보고서를 리뷰해 주세요.',
    reportConfig: complexConfig,
    caseRules: ['이번 문서 임시 규칙'],
    policy: 'clinical' as const,
    writingSettings: complexWritingSettings,
    userRefs: synRefs,
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig,
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: vi.fn(),
    onAttempt: vi.fn(),
    callAiWithAdrJsonRetry: legacyMock([]),
    ...overrides,
  };
}

function decomposedTransport(raw: string, caseId: string, prompts: Array<{ stage: string; prompt: string; systemPrompt: string }>) {
  const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
  const span = doc.spans[0];
  const quote = span.rawExcerpt.trim().slice(0, 8);
  return vi.fn(async (opts: { userPrompt: string; systemPrompt?: string }) => {
    const stage = opts.userPrompt.includes('사건의 시각을 찾는 정리자')
      ? 'map'
      : opts.userPrompt.includes('임상약물감시 추출기')
        ? 'extract'
        : opts.userPrompt.includes('검토의견 합성기')
          ? 'opinion'
          : 'other';
    prompts.push({ stage, prompt: opts.userPrompt, systemPrompt: opts.systemPrompt ?? '' });
    const reply = stage === 'map'
      ? JSON.stringify({ summary: '합성약 A 투여 후 발진', suspectedSignals: ['발진'] })
      : stage === 'extract'
        ? JSON.stringify({
            adrRows: [{ term: '발진', startDate: '', endDate: '', outcome: '', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            suspectRows: [{ drug: '합성약 A 10mg', dose: '1', doseNote: '10mg', freq: '1', interval: '1', startDate: '', endDate: '', indication: '', action: '알 수 없음', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            concomRows: [],
            clinicalReasoning: { onset: '', dechallenge: '', alternatives: '', limitations: '' },
            questions: [],
          })
        : JSON.stringify({ opinion: '발진은 합성약 A와 관련 가능하며 원문 근거를 확인했습니다.' });
    return { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } };
  });
}

function legacyMock(prompts: Array<{ systemPrompt: string; userPrompt: string }>) {
  return vi.fn(async (opts: { systemPrompt: string; userPrompt: string }) => {
    prompts.push({ systemPrompt: opts.systemPrompt, userPrompt: opts.userPrompt });
    const reply = '```adr-update\n{"opinion":"합성 검토의견"}\n```';
    return {
      live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
      parsed: { ok: true as const, data: { opinion: '합성 검토의견' }, warnings: [], cleanReply: '' },
    };
  });
}

const REF_MARK = '합성 원내 지침 v2';

function expectCompositeRulesOnce(prompt: string, label: string) {
  expect(count(prompt, complexConfig.activeEvaluationCriteria), label).toBe(1);
  expect(count(prompt, '- [case] 이번 문서 임시 규칙'), label).toBe(1);
  expect(count(prompt, '- [writing_settings] 합성 경계 지침을 반영한다.'), label).toBe(1);
  expect(count(prompt, '- [global] 추적 관찰 항목을 빠뜨리지 않는다.'), label).toBe(1);
}

describe('B — 경계 길이·분해 경로에서 선택한 참고자료를 한 번만 일관되게 전달한다', () => {
  test('8,000자 단문 경로는 선택한 참고자료를 한 번 전달하고 빈 요약 자료는 보내지 않는다', async () => {
    const raw = syntheticEmrOfLength(8000);
    const legacyPrompts: Array<{ systemPrompt: string; userPrompt: string }> = [];
    const result = await callReviewAi(baseOptions(raw, 'case_ref_8000', {
      callAiWithAdrJsonRetry: legacyMock(legacyPrompts),
    }));
    expect(result.live.ok).toBe(true);
    expect(legacyPrompts).toHaveLength(1);
    const systemPrompt = legacyPrompts[0].systemPrompt;
    expect(count(systemPrompt, REF_MARK)).toBe(1);
    expect(count(systemPrompt, '발진 보고 시 중단 후 경과를 반드시 확인한다.')).toBe(1);
    expect(systemPrompt).not.toContain('승인되지 않은 빈 자료');
    expect(systemPrompt).toContain('[참고자료]');
    expectCompositeRulesOnce(systemPrompt, '8000');
  });

  test.each([
    [8001, false],
    [WHOLE_SOURCE_MAX_CHARS_REMOTE, false],
    [WHOLE_SOURCE_MAX_CHARS_REMOTE + 1, true],
  ])('%i자 분해 경로는 참고자료를 검토의견 단계에만 한 번 전달하고 경계에서 누락하지 않는다', async (length, expectChunks) => {
    const raw = syntheticEmrOfLength(length);
    expect(raw.length).toBe(length);
    const prompts: Array<{ stage: string; prompt: string; systemPrompt: string }> = [];
    const sendChatRequest = decomposedTransport(raw, `case_ref_${length}`, prompts);
    const legacy = legacyMock([]);
    const result = await callReviewAi(baseOptions(raw, `case_ref_${length}`, {
      sendChatRequest,
      callAiWithAdrJsonRetry: legacy,
      evidence: [{
        drug: 'SyntheticA (OpenFDA)', role: '2순위 · FDA 라벨', status: '외부 공신력 문헌 ✓',
        quote: 'Synthetic label excerpt.', sourceLabel: 'OpenFDA (SyntheticA) ↗', url: 'https://example.invalid/label',
      }],
    }));
    expect(result.live.ok).toBe(true);
    expect(legacy).not.toHaveBeenCalled();
    const stages = prompts.map((item) => item.stage);
    expect(stages).toContain('extract');
    expect(stages).toContain('opinion');
    expect(stages.filter((stage) => stage === 'map').length > 1).toBe(expectChunks);

    // 참고자료는 검토의견 합성(Step C) 한 곳에만, 요청 시점 사본 그대로 전달한다.
    const refDeliveries = prompts.flatMap((item) => [
      ...Array(count(item.prompt, REF_MARK)).fill(item.stage),
      ...Array(count(item.systemPrompt, REF_MARK)).fill(`${item.stage}:system`),
    ]);
    expect(refDeliveries).toEqual(['opinion']);
    const opinionPrompt = prompts.find((item) => item.stage === 'opinion')!.prompt;
    expect(count(opinionPrompt, '발진 보고 시 중단 후 경과를 반드시 확인한다.')).toBe(1);
    expect(opinionPrompt).not.toContain('승인되지 않은 빈 자료');
    expect(opinionPrompt).toContain('[참고자료]');
    // 공식 문헌과 사용자 참고자료는 서로 다른 블록으로 구분된다.
    expect(opinionPrompt).toContain('[공식 문헌 근거]');
    expect(opinionPrompt).toContain('Synthetic label excerpt.');
    expectCompositeRulesOnce(opinionPrompt, String(length));
    const extractPrompt = prompts.find((item) => item.stage === 'extract')!.prompt;
    expect(extractPrompt).not.toContain(REF_MARK);
    const mapPrompt = prompts.find((item) => item.stage === 'map')?.prompt ?? '';
    expect(mapPrompt).not.toContain(REF_MARK);
  });

  test('분해 경로가 실패해 단문 대체 경로로 돌아가도 같은 참고자료 사본을 한 번 전달한다', async () => {
    const raw = syntheticEmrOfLength(8001);
    const legacyPrompts: Array<{ systemPrompt: string; userPrompt: string }> = [];
    const sendChatRequest = vi.fn(async () => ({ ok: false as const, offlinePreview: true as const }));
    const result = await callReviewAi(baseOptions(raw, 'case_ref_fallback', {
      sendChatRequest,
      callAiWithAdrJsonRetry: legacyMock(legacyPrompts),
    }));
    expect(sendChatRequest).toHaveBeenCalled();
    expect(legacyPrompts).toHaveLength(1);
    expect(result.live.ok).toBe(true);
    const systemPrompt = legacyPrompts[0].systemPrompt;
    expect(count(systemPrompt, REF_MARK)).toBe(1);
    expect(systemPrompt).not.toContain('승인되지 않은 빈 자료');
    expectCompositeRulesOnce(systemPrompt, 'fallback');
  });

  test('분해 전송을 기다리는 동안 원본이 바뀌어도 대체 경로는 요청 시점의 참고자료를 전달한다', async () => {
    const refs: UserRefItem[] = [{ id: 'r1', name: '합성 지침 원본', role: '원내 지침', summary: '원본 요약 내용' }];
    const legacyPrompts: Array<{ systemPrompt: string; userPrompt: string }> = [];
    let started!: () => void;
    let release!: () => void;
    const requested = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const call = callReviewAi(baseOptions(syntheticEmrOfLength(8001), 'case_ref_snapshot', {
      userRefs: refs,
      sendChatRequest: vi.fn(async () => {
        started();
        await gate;
        return { ok: false as const, offlinePreview: true as const };
      }),
      callAiWithAdrJsonRetry: legacyMock(legacyPrompts),
    }));
    await requested;
    refs[0].summary = '호출 뒤 변경된 요약';
    release();
    await call;
    expect(legacyPrompts).toHaveLength(1);
    expect(legacyPrompts[0].systemPrompt).toContain('원본 요약 내용');
    expect(legacyPrompts[0].systemPrompt).not.toContain('호출 뒤 변경된 요약');
  });
});
