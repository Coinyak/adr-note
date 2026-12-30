import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { textWithoutExcluded } from '../domain/emrIndex/excludedText';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import * as emr from '../services/tauri/emr';
import type { AdrCase } from '../types/adr';
import { applyReviewMeddraExtraction } from '../workspace/ai/reviewMeddraApply';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { REWRITTEN_EXCLUDED_SENT } from '../workspace/ai/singleReviewPrompt';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';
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

/** 앱이 리뷰 결과를 보고서에 저장하는 함수로 다음 리뷰의 보고서를 만든다. */
function saved({ working, result }: Awaited<ReturnType<typeof review>>): AdrCase {
  if (!result.parsed?.ok) throw new Error('리뷰 결과가 없습니다.');
  const applied = applyParsedReview({ working, parsed: result.parsed, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined });
  return prepareReviewedCase(applied.working, applied.confirmProposals, '2026-12-24T00:00:00.000Z', '2026-12-24');
}

describe('보고서에서 제외한 문단', () => {
  afterEach(() => { vi.restoreAllMocks(); });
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

  test.each([
    ['다른 줄을 고친', RAW.replace('복용 시작', '복용을 시작'), '복용을 시작'],
    ['문장을 덧붙인', `${RAW}\n평가자가 덧붙인 문장.`, '평가자가 덧붙인 문장.'],
    ['빈 줄을 지워 문단이 붙은', RAW.replace(/\n\n/g, '\n'), '전신 발진 발생하여'],
    ['제외한 문단의 띄어쓰기를 교정한', RAW.replace('물리치료함', '물리 치료함'), '전신 발진 발생하여'],
    ['제외한 문단의 머리줄을 지운', RAW.replace('외래경과 작성과: 정형외과 (2026-12-02)\n', ''), '전신 발진 발생하여'],
    ['제외한 문단의 두 줄을 합친', RAW.replace('(2026-12-02)\n', '(2026-12-02) '), '전신 발진 발생하여'],
  ])('%s 본문에서도 빠지고, 고친 내용과 저장된 본문은 그대로다', async (_label, detail, kept) => {
    const { sent, working } = await review({ rawEmr: RAW, detail, originalDetail: RAW });
    expect(sent[0]).not.toContain('제외표식');
    expect(sent[0]).toContain(kept);
    expect(working.detail).toBe(detail);
  });

  test('제외한 문단의 낱말을 고쳐 쓰면 추측으로 빼지 않고 함께 보냈다고 알린다', async () => {
    const { sent, result } = await review({ rawEmr: RAW, detail: RAW.replace('물리치료함', '도수치료 시행함'), originalDetail: RAW });
    expect(sent[0].match(/제외표식/g)).toHaveLength(1);
    expect(result.rewrittenExcluded).toEqual(['제외표식 발목 염좌로 도수치료 시행함.']);
    expect(REWRITTEN_EXCLUDED_SENT).not.toContain('제외표식');
  });

  test.each([
    ['정리한 본문', '환자는 합성정 복용 나흘 뒤 전신 발진이 생겨 약을 중단하였다.'],
    ['다른 줄만 고친 본문', RAW.replace('복용 시작', '복용을 시작')],
    ['원문 그대로인 본문', RAW],
  ])('%s에는 고쳐 쓴 문장이 있다고 알리지 않는다', async (_label, detail) => {
    const { result } = await review({ rawEmr: RAW, detail, originalDetail: RAW });
    expect(result.rewrittenExcluded).toEqual([]);
  });

  test('같은 문단이 두 번 나오면 제외한 쪽만 뺀다', async () => {
    const note = '외래경과 작성과: 내과 (2026-12-03)\n특이 변화 없음.\n\n';
    const raw = `${note}${A}${note}${B}`;
    const doc = indexEmrLocal(raw, ID);
    const first = doc.spans.find((span) => span.rawExcerpt.includes('특이 변화'))!;
    saveEmrIndexLocal(excludeSpan(doc, first.spanId));
    const { sent } = await review({ rawEmr: raw, detail: raw.replace('복용 시작', '복용을 시작') });
    expect(sent[0].match(/특이 변화 없음/g)).toHaveLength(2); // 원문 사본과 본문에 하나씩
  });

  test('표에 붙은 근거 인용으로도 나가지 않고, 남긴 문단의 인용은 그대로 간다', async () => {
    const raw = `${A}${SECRET.replace('발목', '합성정 10mg 복용 중 발목')}${B}`;
    saveEmrIndexLocal(indexEmrLocal(raw, ID));
    const next = saved(await review({ rawEmr: raw, detail: raw, originalDetail: raw }));
    expect(JSON.stringify(next.suspectRows)).toContain('제외표식');
    exclude(raw, (text) => text.includes('제외표식'));
    const { sent } = await review(next);
    expect(sent[0]).not.toContain('제외표식');
    expect(sent[0]).toMatch(/의심약 표: .*evidenceSpans.*복용 시작/);
    expect(JSON.stringify(next.suspectRows)).toContain('제외표식');
  });

  test('원문이 빈 예전 보고서를 거듭 리뷰해도 제외가 풀리지 않는다', async () => {
    const next = saved(await review({ rawEmr: '', detail: `${A}${B}`, originalDetail: RAW }));
    const { sent } = await review(next);
    expect(sent[0]).not.toContain('제외표식');
  });

  test('저장된 제외를 읽지 못하면 모르는 채로 보내지 않고 이유를 알린다', async () => {
    vi.spyOn(emr, 'loadEmrIndexOrThrow').mockRejectedValue(new Error('database is locked'));
    const { sent, previews, result } = await review({ rawEmr: RAW, detail: RAW });
    expect([...sent, ...previews]).toEqual([]);
    expect(result.live).toMatchObject({ ok: false, offlinePreview: false, error: expect.stringContaining('제외한 문단을 확인하지 못해') });
  });

  test('긴 원문의 단계별 리뷰가 실패해 한 번에 보낼 때와 전송 확인 화면에서도 빠진다', async () => {
    const long = RAW + Array.from({ length: 220 }, (_, i) => `\n외래경과 작성과: 내과 (2025-01-01)\n경과 기록 ${i + 1}번째. 특이 변화 없이 지냄.\n`).join('');
    expect(long.length).toBeGreaterThan(8_000);
    exclude(long, (text) => text.includes('제외표식'));
    const { sent, previews } = await review({ rawEmr: long, detail: long.replace('복용 시작', '복용을 시작') }, { stagedReply: '형식이 아닌 응답' });
    expect(sent.some((prompt) => prompt.includes('adr-update'))).toBe(true);
    expect(previews).toHaveLength(1);
    for (const prompt of [...sent, ...previews]) expect(prompt).not.toContain('제외표식');
  });

  test('모든 문단을 제외하면 원문을 대신 보내지 않는다', async () => {
    exclude(RAW, () => true);
    const { sent, previews } = await review({ rawEmr: RAW, detail: RAW });
    expect(sent.length).toBeGreaterThan(0);
    // '복용 시작'은 공통 지시에도 나온다. 각 문단의 고유 내용과 머리글을 모든 요청에서 확인한다.
    for (const prompt of [...sent, ...previews]) {
      for (const marker of ['합성정 10mg', '제외표식', '전신 발진 발생하여']) {
        expect(prompt).not.toContain(marker);
      }
      for (const line of RAW.split('\n').filter(Boolean)) expect(prompt).not.toContain(line);
    }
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
