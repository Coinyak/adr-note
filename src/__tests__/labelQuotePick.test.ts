import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, LiteratureItem, LlmConfig } from '../types/adr';
import { buildLabelBatches, fillLabelQuotes, pickLabelQuotes, readLabelPicks } from '../workspace/ai/labelQuotePick';
import type { LiveChatResult } from '../workspace/usePhiGate';

const LIVER = '2) 간장 : AST, ALT의 상승';
const item = (over: Partial<LiteratureItem> = {}): LiteratureItem => ({
  drug: '합성약 A', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote: `1) 소화기 : 구역\n${LIVER}`, sourceLabel: '의약품안전나라 ↗', url: 'https://example.test', ...over,
});
const fda = item({ drug: 'synthetic (OpenFDA)', role: '2순위 · FDA 라벨', status: '외부 공신력 문헌 ✓', quote: '“Nausea was common. Dizziness occurred.”' });
const dur = item({ role: '1순위 · 식약처 DUR 안전정보', quote: '[노인주의] 합성약 A' });
const caseOf = (terms: string[], evidence: LiteratureItem[]): AdrCase => ({
  ...createBlankCase(), id: 'synth_pick', isBlank: false, patientName: '합성환자', rawEmr: '합성환자 간수치 상승 기록', detail: '합성 상세내용', evidence,
  adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' })),
});
const config = { provider: 'ollamaCloud', model: '', maskPhiForCloud: true, confirmPhiBeforeSend: false } as unknown as LlmConfig;
const reply = (value: unknown): LiveChatResult => ({ ok: true, data: { reply: typeof value === 'string' ? value : JSON.stringify(value) } } as LiveChatResult);
const run = (caseItem: AdrCase, send: (opts: { userPrompt: string }) => Promise<LiveChatResult | null>, over: Partial<LlmConfig> = {}, signal = new AbortController().signal) => (
  pickLabelQuotes({ caseItem, llmConfig: { ...config, ...over } as LlmConfig, signal, send: send as never })
);

const batchOf = (...sentences: string[]) => ({ sentences: new Map(sentences.map((sentence, index) => [`1-${index + 1}`, { label: 0, sentence }])) });

describe('라벨에서 이상반응 문장을 AI가 고르기', () => {
  test('국내와 해외 라벨의 번호를 원문 문장과 말로 바꾼다', async () => {
    const send = vi.fn(async (_: { userPrompt: string }) => reply({ '간효소 상승': ['1-2 AST, ALT의 상승'], 오심: ['1-1 구역', '2-1 nausea'] }));
    const evidence = await run(caseOf(['간효소 상승', '오심'], [item(), fda, dur]), send);
    expect(evidence?.map((entry) => entry.reactionQuotes)).toEqual([
      { '간효소 상승': [{ sentence: LIVER, word: 'AST, ALT의 상승' }], 오심: [{ sentence: '1) 소화기 : 구역', word: '구역' }] },
      { '간효소 상승': [], 오심: [{ sentence: 'Nausea was common.', word: 'Nausea' }] },
      undefined,
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('라벨 원문과 이상반응 이름만 보내고 차트 내용은 보내지 않는다', async () => {
    const send = vi.fn(async (_: { userPrompt: string }) => reply({ 오심: [] }));
    await run(caseOf(['오심'], [item()]), send);
    const { userPrompt } = send.mock.calls[0][0];
    expect(userPrompt).toContain(`1-2 ${LIVER}`);
    expect(userPrompt).not.toMatch(/합성환자|합성 상세내용|간수치 상승 기록/);
  });

  test.each([
    ['없는 번호', ['1-999 구역']], ['다른 라벨 번호', ['2-1 구역']], ['형식이 다른 번호', ['아님1-1오류']], ['문장에 없는 말', ['1-1 발열']], ['다른 낱말 안의 글자', ['1-1 화기']], ['말이 없는 답', ['1-1']],
  ])('%s는 받지 않고, 못 찾은 것으로도 저장하지 않는다', async (_name, values) => {
    expect(readLabelPicks(JSON.stringify({ 오심: values }), batchOf('소화기 : 구역'), ['오심']).get('오심')).toEqual({ picks: [], doubtful: true });
    const evidence = await run(caseOf(['오심'], [item({ quote: '소화기 : 구역' })]), async () => reply({ 오심: values }));
    expect(evidence).toEqual([item({ quote: '소화기 : 구역' })]);
  });

  test('영문 말은 낱말 단위로 맞춘다', () => {
    const answer = (values: string[]) => readLabelPicks(JSON.stringify({ '간효소 상승': values }), batchOf('Gastric ulcer', 'Fasting glucose; AST elevated'), ['간효소 상승']).get('간효소 상승');
    expect(answer(['1-1 AST'])?.picks).toEqual([]);
    expect(answer(['1-2 ast elevated'])?.picks).toEqual([{ label: 0, sentence: 'Fasting glucose; AST elevated', word: 'AST elevated' }]);
  });

  test('요청하지 않은 이름은 읽지 않고, 빈 답과 답하지 않은 것을 구분한다', () => {
    const answers = readLabelPicks(JSON.stringify({ 오심: ['1-1 구역', null], 두통: [], 황달: ['1-1 구역'], 발열: '없음' }), batchOf('소화기 : 구역'), ['오심', '두통', '발열']);
    expect(Object.fromEntries(answers)).toEqual({
      오심: { picks: [{ label: 0, sentence: '소화기 : 구역', word: '구역' }], doubtful: true }, 두통: { picks: [], doubtful: false },
    });
    expect(readLabelPicks('찾지 못했습니다', batchOf('가'), ['오심']).size).toBe(0);
  });

  test('한 칸에 함께 적힌 이상반응을 AI가 나눠 답하면 모두 그 칸의 문장으로 받는다', async () => {
    const quote = '소화기 : 구역\n피부 : 가려움증\n전신 : 발열\n신장 : 신손상';
    const together = '오심, 가려움, 발열';
    const ask = async (terms: string[], answer: unknown) => (await run(caseOf(terms, [item({ quote })]), async () => reply(answer)))?.[0].reactionQuotes;
    expect(await ask([together], { 오심: ['1-1 구역'], 가려움: ['1-2 가려움증'], 발열: ['1-3 발열'] })).toEqual({
      [together]: [{ sentence: '소화기 : 구역', word: '구역' }, { sentence: '피부 : 가려움증', word: '가려움증' }, { sentence: '전신 : 발열', word: '발열' }],
    });
    // 일부만 답했을 수 있으므로 없다고 굳히지 않고, 따로 물은 이름이나 칸에 없는 이름의 답은 빌려 쓰지 않는다.
    expect(await ask([together], { 오심: [] })).toBeUndefined();
    expect(await ask(['급성 신손상', '신손상'], { 신손상: ['1-4 신손상'] })).toEqual({ 신손상: [{ sentence: '신장 : 신손상', word: '신손상' }] });
    expect(await ask([together], { 두통: ['1-1 구역'] })).toBeUndefined();
  });

  test('한 라벨의 답이 틀렸으면 그 라벨만 못 찾은 것으로 굳히지 않는다', async () => {
    const evidence = await run(caseOf(['오심'], [item(), fda]), async () => reply({ 오심: ['1-1 구역', '2-9 nausea'] }));
    expect(evidence?.map((entry) => entry.reactionQuotes)).toEqual([{ 오심: [{ sentence: '1) 소화기 : 구역', word: '구역' }] }, undefined]);
  });

  test('이름이 그대로 적힌 문장을 먼저 남기고, 한 문장의 여러 말을 지킨다', async () => {
    const quote = '가 : 구역\n나 : 메스꺼움\n다 : 오심, 구역';
    const evidence = await run(caseOf(['오심'], [item({ quote })]), async () => reply({ 오심: ['1-1 구역', '1-2 메스꺼움', '1-3 오심', '1-3 구역'] }));
    expect(evidence?.[0].reactionQuotes?.오심).toEqual([
      { sentence: '다 : 오심, 구역', word: '오심' }, { sentence: '가 : 구역', word: '구역' }, { sentence: '다 : 오심, 구역', word: '구역' },
    ]);
  });

  test('상한까지 라벨을 묶고, 상한보다 긴 라벨도 나누지 않아 표 제목이 함께 간다', async () => {
    const labelOf = (drug: string, count: number) => ({ drug, quote: drug, sentences: Array.from({ length: count }, (_, index) => `${index}${'가'.repeat(98)}`) });
    const batches = buildLabelBatches([labelOf('A', 4), labelOf('B', 4), labelOf('C', 25), labelOf('D', 2)], ['오심'], 1_000);
    expect(batches.map(({ sentences }) => [...new Set([...sentences.keys()].map((id) => id.split('-')[0]))])).toEqual([['1', '2'], ['3'], ['4']]);
    expect([...batches[1].sentences.keys()]).toEqual(Array.from({ length: 25 }, (_, index) => `3-${index + 1}`));
    expect(buildLabelBatches([], ['오심'])).toEqual([]);

    const long = item({ quote: ['위약군에서만 관찰된 이상반응 목록이다.', ...Array.from({ length: 300 }, (_, index) => `${index}) 구역 ${'가'.repeat(200)}`)].join('\n') });
    const send = vi.fn(async (_: { userPrompt: string }) => reply({ 오심: [] }));
    await run(caseOf(['오심'], [item(), long]), send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].userPrompt).toContain('위약군에서만 관찰된');
    expect(send.mock.calls[1][0].userPrompt).toContain('2-301 299) 구역');
  });

  test('표 안에 제목이 없으면 바로 위의 줄을 표에 붙여 보낸다', () => {
    const sentences = ['위약군에서만 보고된 이상반응', '| 기관계 | 이상반응 |', '| 피부 | 발진 |', 'See Table 2.', '| Table 2: Reactions |', '| Reaction | % |'];
    const [{ prompt }] = buildLabelBatches([{ drug: '합성약', quote: '', sentences }], ['발진']);
    expect(prompt.slice(prompt.indexOf('[라벨 1'))).toBe([
      '[라벨 1: 합성약]', '1-1 위약군에서만 보고된 이상반응', '[표: 위약군에서만 보고된 이상반응]', '1-2 | 기관계 | 이상반응 |', '1-3 | 피부 | 발진 |',
      '1-4 See Table 2.', '1-5 | Table 2: Reactions |', '1-6 | Reaction | % |',
    ].join('\n'));
  });

  test('이상반응을 더해 다시 물어도 이미 찾은 문장을 지우거나 바꾸지 않는다', async () => {
    const kept = { 오심: [{ sentence: '1) 소화기 : 구역', word: '구역' }] };
    const evidence = await run(caseOf(['오심', '간효소 상승'], [item({ reactionQuotes: kept })]), async () => reply({ 오심: [], '간효소 상승': ['1-2 AST, ALT의 상승'] }));
    expect(evidence?.[0].reactionQuotes).toEqual({ ...kept, '간효소 상승': [{ sentence: LIVER, word: 'AST, ALT의 상승' }] });
  });

  test.each([
    ['호출 실패', async () => ({ ok: false, offlinePreview: false, error: '실패' } as LiveChatResult)],
    ['전송 취소', async () => null],
    ['예외', async () => { throw new Error('네트워크'); }],
  ])('%s이면 저장하지 않아 다음에 다시 묻는다', async (_name, send) => {
    expect(await run(caseOf(['오심'], [item()]), send)).toBeNull();
  });

  test('읽을 수 없는 답이면 근거를 건드리지 않는다', async () => {
    expect(await run(caseOf(['오심'], [item()]), async () => reply('문장을 찾지 못했습니다'))).toEqual([item()]);
  });

  test('이미 고른 라벨, 이상반응이나 라벨이 없는 보고서, 전송 전 확인을 켠 사용자에게는 묻지 않는다', async () => {
    const send = vi.fn(async (_: { userPrompt: string }) => reply({ 오심: [] }));
    await run(caseOf(['오심'], [item({ reactionQuotes: { 오심: [] } })]), send);
    await run(caseOf([], [item()]), send);
    await run(caseOf(['오심'], [dur]), send);
    await run(caseOf(['오심'], [item()]), send, { confirmPhiBeforeSend: true });
    await run(caseOf(['오심'], [item()]), send, { confirmPhiBeforeSend: true, provider: 'ollamaLocal', model: 'synthetic:cloud' });
    expect(send).not.toHaveBeenCalled();
    await run(caseOf(['오심'], [item()]), send, { confirmPhiBeforeSend: true, provider: 'ollamaLocal', model: 'synthetic:4b' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('늦은 답은 근거 문장만 채우고, 새 리뷰가 시작됐으면 버린다', async () => {
    const start = caseOf(['오심'], [item()]);
    let stored: AdrCase = { ...start, opinion: '그동안 고친 의견', evidence: [item(), fda] };
    const updateCaseById = vi.fn((_: string, update: (current: AdrCase) => AdrCase) => { stored = update(stored); });
    const send = async () => reply({ 오심: ['1-1 구역'] });
    await fillLabelQuotes({ caseItem: start, llmConfig: config, signal: new AbortController().signal, updateCaseById, send });
    expect(stored).toEqual({ ...start, opinion: '그동안 고친 의견', evidence: [item({ reactionQuotes: { 오심: [{ sentence: '1) 소화기 : 구역', word: '구역' }] } }), fda] });
    const cancelled = new AbortController();
    await fillLabelQuotes({ caseItem: start, llmConfig: config, signal: cancelled.signal, updateCaseById, send: async () => { cancelled.abort(); return reply({ 오심: [] }); } });
    expect(updateCaseById).toHaveBeenCalledTimes(1);
  });
});
