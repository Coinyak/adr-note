import { beforeEach, describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal, saveEmrIndexLocal, textWithoutExcluded } from '../domain/emrIndex/index';
import type { AdrCase } from '../types/adr';
import { applyReviewMeddraExtraction } from '../workspace/ai/reviewMeddraApply';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { excludeSpan } from './support/excludeSpan';
import { baseLlmConfig } from './support/useAiWorkflowHarness';

/** 평가자가 '보고서에서 제외'한 문단은 단일 프롬프트로 보내는 리뷰에서도 빠진다. */
const A = '외래경과 작성과: 내과 (2026-12-01)\n합성정 10mg 1일 1회 복용 시작.\n\n';
const SECRET = '외래경과 작성과: 정형외과 (2026-12-02)\n제외표식 발목 염좌로 물리치료함.\n\n';
const B = '외래경과 작성과: 내과 (2026-12-05)\n전신 발진 발생하여 합성정 중단함.\n';
const RAW = A + SECRET + B;
const ID = 'case_excluded';
const reply = `\`\`\`adr-update\n${JSON.stringify({
  opinion: '합성정 복용 후 발진이 발생하였다.',
  suspectRows: [{ drug: '합성정 10mg' }], adrRows: [{ term: '전신 발진' }], questions: [],
  meddraTerms: [{ spanId: 'S0004', quote: '전신 발진', role: 'adverse_reaction', decision: 'lookup', queries: ['발진'] }],
})}\n\`\`\``;

const exclude = (raw: string, pick: (text: string) => boolean) => {
  const doc = indexEmrLocal(raw, ID);
  saveEmrIndexLocal(doc.spans.filter((span) => pick(span.rawExcerpt)).reduce((next, span) => excludeSpan(next, span.spanId), doc));
};

async function review(over: Partial<AdrCase>, options: { stagedReply?: string; stopAtOnce?: boolean } = {}) {
  const sent: string[] = [];
  const previews: string[] = [];
  const working: AdrCase = { ...createBlankCase(), id: ID, isBlank: false, ...over };
  const send = async (prompt: { systemPrompt: string; userPrompt: string }) => {
    sent.push(`${prompt.systemPrompt}\n${prompt.userPrompt}`);
    const staged = !prompt.systemPrompt.includes('adr-update');
    return { ok: true as const, data: { reply: staged ? options.stagedReply ?? reply : reply, providerUsed: 'test', modelUsed: 'm', phiMasked: true } };
  };
  const stop = new AbortController();
  const pending = callReviewAi({
    working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical',
    userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], llmConfig: baseLlmConfig, providerStatuses: [],
    signal: stop.signal, reportProgress: () => undefined, onAttempt: () => undefined,
    callAiWithAdrJsonRetry: async (prompt) => {
      const live = await send(prompt);
      const { parseAdrUpdateResponse } = await import('../domain/adrUpdate');
      return { live, parsed: parseAdrUpdateResponse(live.data.reply) };
    },
    prepareChatSession: async (prompt) => {
      previews.push(`${prompt.systemPrompt}\n${prompt.userPrompt}`);
      return { send } as never;
    },
  });
  if (options.stopAtOnce) stop.abort();
  return { working, result: await pending, sent, previews };
}

describe('보고서에서 제외한 문단', () => {
  beforeEach(() => exclude(RAW, (text) => text.includes('제외표식')));

  test('짧은 원문을 처음 리뷰할 때 본문에서 빠지고, 나머지 원문은 그대로 간다', async () => {
    const { sent } = await review({ rawEmr: RAW, detail: RAW });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('제외표식');
    expect(sent[0]).toContain('합성정 10mg 1일 1회 복용 시작');
    expect(sent[0]).toContain('전신 발진 발생하여');
  });

  test('본문을 정리한 뒤에는 원문과 쓰기 원문에서 모두 빠진다', async () => {
    const { sent } = await review({ rawEmr: RAW, detail: '정리한 상세내용.', originalDetail: `${RAW}\n\n덧붙인 문단.` });
    expect(sent[0]).not.toContain('제외표식');
    expect(sent[0]).toContain('정리한 상세내용.');
    expect(sent[0]).toContain('덧붙인 문단.');
  });

  test('원문이 비어 있고 쓰기 원문만 남은 예전 보고서에서도 빠진다', async () => {
    const { sent } = await review({ rawEmr: '', detail: `${A}${B}`.replace('복용 시작', '복용을 시작'), originalDetail: RAW });
    expect(sent[0]).not.toContain('제외표식');
  });

  test('본문이 원문과 줄바꿈 방식만 달라도 원문 그대로로 보고 뺀다', async () => {
    const { sent } = await review({ rawEmr: RAW.replace(/\n/g, '\r\n'), detail: RAW.trim() });
    expect(sent[0]).not.toContain('제외표식');
    expect(sent[0]).toContain('전신 발진 발생하여');
  });

  test('평가자가 고친 본문은 앱이 도려내지 않는다', async () => {
    const { sent } = await review({ rawEmr: RAW, detail: `${RAW}\n평가자가 덧붙인 문장.` });
    expect(sent[0].split('제외표식').length - 1).toBe(1);
  });

  test('긴 원문의 단계별 리뷰가 실패해 한 번에 보낼 때와 전송 확인 화면에서도 빠진다', async () => {
    const long = RAW + Array.from({ length: 220 }, (_, i) => `\n외래경과 작성과: 내과 (2025-01-01)\n경과 기록 ${i + 1}번째. 특이 변화 없이 지냄.\n`).join('');
    expect(long.length).toBeGreaterThan(8_000);
    exclude(long, (text) => text.includes('제외표식'));
    const { sent, previews } = await review({ rawEmr: long, detail: long }, { stagedReply: '형식이 아닌 응답' });
    expect(sent.some((prompt) => prompt.includes('adr-update'))).toBe(true);
    expect(previews).toHaveLength(1);
    for (const prompt of [...sent, ...previews]) expect(prompt).not.toContain('제외표식');
  });

  test('모든 문단을 제외하면 원문을 대신 보내지 않는다', async () => {
    exclude(RAW, () => true);
    const { sent } = await review({ rawEmr: RAW, detail: RAW });
    expect(sent[0]).not.toMatch(/제외표식|복용 시작|전신 발진 발생하여/);
  });

  test('제외한 문단이 없으면 보내는 내용이 그대로다', async () => {
    const doc = saveEmrIndexLocal(indexEmrLocal(RAW, ID));
    expect(textWithoutExcluded(RAW, doc)).toBe(RAW);
    const { sent } = await review({ rawEmr: RAW, detail: RAW });
    for (const line of RAW.split('\n').filter(Boolean)) expect(sent[0]).toContain(line);
  });

  test('줄 번호로 인용한 표준 용어 근거가 보낸 원문의 줄과 맞는다', async () => {
    const { sent, result, working } = await review({ rawEmr: RAW, detail: RAW });
    expect(sent[0]).toContain('[S0004] 전신 발진 발생하여 합성정 중단함.');
    expect(result.meddraExtraction?.segments?.find((item) => item.id === 'S0004')?.quote).toBe('전신 발진 발생하여 합성정 중단함.');
    const applied = await applyReviewMeddraExtraction({ working, extraction: result.meddraExtraction });
    expect(applied.meddraReviewTerms?.[0]?.sourceContext ?? '').toContain('전신 발진 발생하여');
  });

  test('제외 목록을 읽는 사이에 중단하면 보내지 않는다', async () => {
    const { sent, result } = await review({ rawEmr: RAW, detail: RAW }, { stopAtOnce: true });
    expect(sent).toEqual([]);
    expect(result.parsed).toBeNull();
  });

  test('제외는 보내는 글에만 적용하고 수치 확인과 보고서는 전체 원문을 쓴다', async () => {
    const { working, result } = await review({ rawEmr: RAW, detail: RAW });
    expect(working.rawEmr).toBe(RAW);
    expect(result.parsed?.ok && result.parsed.data.suspectRows).toMatchObject([{ drug: '합성정 10mg' }]);
  });
});
