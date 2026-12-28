import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { PairEvalGrid } from '../components/PairEvalDetail';
import { createBlankCase } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS, WHO_UMC_CRITERIA_RULE } from '../domain/causalityScoring';
import type { AdrCase, CausalityChecklistItem, PairEval } from '../types/adr';
import { createGradeAsk, GRADE_RECHECK_PROGRESS, recheckGrades, type RecheckPair } from '../workspace/ai/gradeRecheck';
import { buildPairEvalsForCase, replaceAiPairEvals } from '../workspace/pairEvaluation';
import type { PreparedChatSession } from '../workspace/usePhiGate';

const checklist = (labels: readonly string[], scores: Record<number, number>): CausalityChecklistItem[] =>
  labels.map((label, index) => ({ label, state: 'na', score: scores[index + 1] ?? 0, note: `근거 ${index + 1}` }));
const noResponse = {
  korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 4: 2, 5: 1 }),
  naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2 }),
};
const response = {
  korItems: checklist(KOR_CHECKLIST_LABELS, { 1: 3, 2: 3, 4: 2, 5: 1 }),
  naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, { 2: 2, 3: 1 }),
};
const pair = (drug: string, term: string, extra: Partial<RecheckPair> = {}): RecheckPair =>
  ({ drug, term, who: 'Probable (상당히 확실함)', ...noResponse, ...extra });
const rows = (drugs: string[], terms: string[], action = '투여중지') => ({
  adrRows: terms.map((term) => ({ term }) as AdrCase['adrRows'][number]),
  suspectRows: drugs.map((drug) => ({ drug, action }) as AdrCase['suspectRows'][number]),
  concomRows: [] as AdrCase['concomRows'],
});
const one = { source: '합성 기록', opinion: '합성 의견', rows: rows(['합성약 A'], ['발진']), evaluator: createBlankCase() };
const reply = (who: string) => JSON.stringify({ check: '합성', who });

describe('등급 다시 묻기', () => {
  test('낮은 답을 받고 처음 답을 남긴다. 요청에는 앱의 WHO 정의와 AI 문항이 간다', async () => {
    const ask = vi.fn(async (_prompt: string) => reply('Possible'));
    const out = await recheckGrades({ ...one, pairs: [pair('합성약 A', '발진')], who: 'Probable', ask });
    expect(out.pairs[0]).toMatchObject({ who: 'Possible', aiFirstWho: 'Probable' });
    expect(out.who).toBe('Possible');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toContain(WHO_UMC_CRITERIA_RULE);
    expect(ask.mock.calls[0][0]).toContain('1. 시간적 선후관계: 3점 근거 1');
  });

  test.each([
    ['더 높은 답', reply('Certain')],
    ['같은 답', reply('Probable')],
    ['보기를 그대로 옮긴 답', reply('Certain|Probable|Possible|Unlikely|Conditional|Unassessable')],
    ['등급 낱말을 품은 다른 말', reply('Impossible')],
    ['한글만 적은 답', reply('불가능함')],
    ['JSON이 아닌 답', 'Possible로 생각합니다.'],
    ['등급이 없는 답', '{"check":"x"}'],
    ['빈 답', ''],
    ['답 없음', null],
  ])('%s은 첫 답을 둔다', async (_name, answer) => {
    const pairs = [pair('합성약 A', '발진')];
    const out = await recheckGrades({ ...one, pairs, ask: async () => answer });
    expect(out.pairs).toEqual(pairs);
    expect(out.who).toBeUndefined();
  });

  test('AI가 답에 적은 처음 등급은 읽지 않는다', () => {
    const text = JSON.stringify({ causality: { pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible', aiFirstWho: 'Certain' }] } });
    const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${text}\n\`\`\``);
    expect(parsed.ok && parsed.data.causality?.pairs?.[0]).not.toHaveProperty('aiFirstWho');
  });

  test('신호가 없으면 묻지 않는다', async () => {
    const ask = vi.fn(async () => reply('Unlikely'));
    await recheckGrades({ ...one, pairs: [pair('합성약 A', '발진', response)], ask });
    expect(ask).not.toHaveBeenCalled();
  });

  test('평가자가 잠근 쌍과 평가자가 답한 중단 후 경과는 묻지 않는다', async () => {
    const ask = vi.fn(async () => reply('Possible'));
    const locked = { id: 'p', term: '발진', drug: '합성약 A', who: 'Probable', whoLocked: true } as PairEval;
    const evaluator = createBlankCase();
    await recheckGrades({ ...one, pairs: [pair('합성약 A', '발진')], evaluator: { ...evaluator, evalSummary: { ...evaluator.evalSummary, pairEvals: [locked] } }, ask });
    const option = { value: 'no', label: '호전 없음', structuredValue: { kind: 'dechallenge', value: 'no' } };
    const answered = { ...evaluator, editQuestionItems: [{ id: 'q', question: '합성', slot: 'dechallenge', status: 'answered', targetDrug: '합성약 A', targetAdr: '발진', selectedOption: 'no', answerValue: option.structuredValue, options: [option] }] } as unknown as AdrCase;
    await recheckGrades({ ...one, pairs: [pair('합성약 A', '발진')], evaluator: answered, ask });
    expect(ask).not.toHaveBeenCalled();
  });

  test('여러 쌍 가운데 신호가 있는 쌍만 한 번에 묻고 약과 이상반응이 맞는 답만 붙인다', async () => {
    const input = {
      ...one,
      rows: rows(['합성약 A', '합성약 B', '합성약 C'], ['발진', '설사', '두통']),
      pairs: [pair('합성약 A', '발진', response), pair('합성약 B', '설사'), pair('합성약 C', '두통')],
    };
    const ask = vi.fn(async (_prompt: string) => JSON.stringify({ pairs: [
      { drug: '합성약 A', reaction: '발진', who: 'Unlikely' },
      { drug: '합성약 B', reaction: '설사', who: 'Possible' },
      { drug: '다른 약', reaction: '두통', who: 'Unlikely' },
      { drug: '합성약 C', reaction: '어지럼', who: 'Unlikely' },
    ] }));
    const out = await recheckGrades({ ...input, ask });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).not.toContain('약: 합성약 A');
    expect(ask.mock.calls[0][0]).toContain('약: 합성약 B / 이상반응: 설사');
    expect(out.pairs.map((item) => item.who)).toEqual(['Probable (상당히 확실함)', 'Possible', 'Probable (상당히 확실함)']);
  });

  test('쌍 하나만 신호가 있어도 보고서에 쌍이 여럿이면 이름 없는 답을 붙이지 않는다', async () => {
    const pairs = [pair('합성약 A', '발진', response), pair('합성약 B', '설사')];
    const out = await recheckGrades({ ...one, rows: rows(['합성약 A', '합성약 B'], ['발진', '설사']), pairs, ask: async () => reply('Unlikely') });
    expect(out.pairs).toEqual(pairs);
  });

  test('쌍에 등급이 없고 사례 등급이나 의견에만 있어도 묻고, 낮아지지 않으면 아무것도 쓰지 않는다', async () => {
    const bare = pair('합성약 A', '발진', { who: '미평가' });
    const lowered = await recheckGrades({ ...one, pairs: [bare], who: 'Probable', ask: async () => reply('Possible') });
    expect(lowered.pairs[0]).toMatchObject({ who: 'Possible', aiFirstWho: 'Probable' });
    const same = await recheckGrades({ ...one, pairs: [bare], opinion: 'WHO-UMC Probable로 평가합니다.', ask: async () => reply('Probable') });
    expect(same.pairs[0]).toBe(bare);
  });

  const options = (signal = new AbortController().signal, reportProgress = vi.fn()) =>
    ({ signal, reportProgress, llmConfig: { reasoningEffort: 'auto' } as never });
  const session = (send: PreparedChatSession['send']): PreparedChatSession => ({ send });

  test('한 리뷰에서 한 번만, 승인된 수신처로만 보낸다', async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: { reply: 'r' } }) as never);
    const progress = vi.fn();
    const ask = createGradeAsk(options(undefined, progress));
    expect(await ask(session(send))!('p')).toBe('r');
    expect(await ask(session(send))!('p')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ approvedOnly: true, reasoningEffort: 'medium', injectStreamReviewBrief: false }));
    expect(progress).toHaveBeenCalledWith(GRADE_RECHECK_PROGRESS);
    expect(ask(null)).toBeUndefined();
  });

  test('실패·예외·중단은 답 없음이 된다', async () => {
    const failed = session(async () => ({ ok: false, offlinePreview: false, error: 'timeout' }));
    expect(await createGradeAsk(options())(failed)!('p')).toBeNull();
    expect(await createGradeAsk(options())(session(async () => { throw new Error('x'); }))!('p')).toBeNull();
    const controller = new AbortController();
    const cancelled = session(async () => { controller.abort(); return { ok: true, data: { reply: 'r' } } as never; });
    expect(await createGradeAsk(options(controller.signal))(cancelled)!('p')).toBeNull();
    const send = vi.fn();
    expect(await createGradeAsk(options(controller.signal))(session(send))!('p')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test('처음 답은 표 다시 계산에도 남고 상세 펼침에 한 줄로 보이며, 없는 저장 문서도 그대로 연다', async () => {
    const c = { ...createBlankCase(), ...rows(['합성약 A'], ['발진']) } as AdrCase;
    const incoming = { term: '발진', drug: '합성약 A', who: 'Possible', aiFirstWho: 'Probable', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '', outcome: '' };
    const [kept] = await buildPairEvalsForCase(c, 'clinical', replaceAiPairEvals([incoming]));
    expect(kept).toMatchObject({ who: 'Possible', aiWho: 'Possible', aiFirstWho: 'Probable' });
    expect(renderToStaticMarkup(React.createElement(PairEvalGrid, { pe: kept }))).toContain('AI의 처음 답');
    const { aiFirstWho: _first, ...saved } = kept;
    const [reopened] = await buildPairEvalsForCase(c, 'clinical', [saved as PairEval]);
    expect(reopened).not.toHaveProperty('aiFirstWho');
    expect(renderToStaticMarkup(React.createElement(PairEvalGrid, { pe: reopened }))).not.toContain('AI의 처음 답');
  });
});
