import { expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, UserRefItem } from '../types/adr';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { baseLlmConfig } from './support/useAiWorkflowHarness';

/** 긴 원문 리뷰는 승인 한 번으로 모든 단계를 보낸다. 보내는 사용자 자료는 모두 확인 화면에 있어야 한다. */
const LINES = Array.from({ length: 260 }, (_, i) => `2026-12-01 외래경과 ${i + 1}번째 기록: 합성약 A 10mg 투여 후 발진 호전. 활력징후 안정.`);
const MATERIAL = {
  ref: '합성 참고자료 요약: 가상병원 내부 기준',
  detail: '합성 상세내용 고유 문장',
  rule: '합성 보고서 규칙 고유 문장',
  request: '합성 리뷰 요청 고유 문장',
};

async function review(reply: (prompt: string) => string) {
  const sent: string[] = [];
  const prepare = vi.fn(async (_opts: { systemPrompt: string; userPrompt: string }) => ({
    send: async (stage: { systemPrompt: string; userPrompt: string }) => {
      sent.push(`${stage.systemPrompt}\n${stage.userPrompt}`);
      return { ok: true as const, data: { reply: reply(stage.userPrompt), providerUsed: 'test', modelUsed: 'm', phiMasked: true } };
    },
  }));
  const working: AdrCase = { ...createBlankCase(), id: 'case_send_preview', isBlank: false, rawEmr: LINES.join('\n'), detail: MATERIAL.detail };
  const userRefs = [{ id: 'r1', name: '합성 자료', role: '기준', summary: MATERIAL.ref }] as unknown as UserRefItem[];
  await callReviewAi({
    working, userPrompt: MATERIAL.request, reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [MATERIAL.rule], policy: 'clinical',
    userRefs, pathBCases: [], evidence: [], confirmedAnswers: [],
    llmConfig: baseLlmConfig, providerStatuses: [], signal: new AbortController().signal,
    reportProgress: vi.fn(), onAttempt: vi.fn(), callAiWithAdrJsonRetry: vi.fn(), sendChatRequest: vi.fn(),
    prepareChatSession: prepare as never,
  });
  expect(prepare).toHaveBeenCalledTimes(1);
  const preview = `${prepare.mock.calls[0][0].userPrompt}\n${prepare.mock.calls[0][0].systemPrompt}`;
  return { sent: sent.join('\n'), preview };
}

function expectPreviewCovers({ sent, preview }: { sent: string; preview: string }) {
  for (const [name, text] of Object.entries(MATERIAL)) {
    if (sent.includes(text)) expect(preview.includes(text), name).toBe(true);
  }
  expect(LINES.filter((line) => sent.includes(line) && !preview.includes(line))).toEqual([]);
}

test('분해 단계로 보내는 참고자료와 규칙이 전송 확인 화면에 있다', async () => {
  const result = await review((prompt) => (prompt.includes('사건의 시각을 찾는 정리자')
    ? JSON.stringify({ timeline: [{ time: '2026-12-01', event: '외래경과', quote: '합성약 A 10mg 투여 후 발진 호전.' }] })
    : prompt.includes('임상약물감시 추출기')
      ? JSON.stringify({ adrRows: [], suspectRows: [], concomRows: [], clinicalReasoning: {}, questions: [] })
      : JSON.stringify({ opinion: '합성 의견입니다.' })));
  expect(result.sent.includes(MATERIAL.ref)).toBe(true);
  expectPreviewCovers(result);
});

test('분해가 실패해 단일 프롬프트로 보내는 내용도 전송 확인 화면에 있다', async () => {
  const result = await review(() => '형식이 아닌 응답');
  expect(result.sent.includes(MATERIAL.detail)).toBe(true);
  expectPreviewCovers(result);
});
