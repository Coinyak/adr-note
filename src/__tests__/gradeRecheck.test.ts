import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { PairEvalGrid } from '../components/PairEvalDetail';
import { createBlankCase } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS, WHO_UMC_CRITERIA_RULE } from '../domain/causalityScoring';
import type { AdrCase, CausalityChecklistItem, PairEval } from '../types/adr';
import { citedParagraphs, createGradeAsk, GRADE_RECHECK_PROGRESS, recheckGrades, type RecheckPair } from '../workspace/ai/gradeRecheck';
import { applyOpinionSentencesWithReport } from '../workspace/ai/gradeRecheckOpinion';
const applyOpinionSentences = (
  opinion: string,
  sentences: readonly { before?: unknown; after?: unknown }[],
  scope: Parameters<typeof applyOpinionSentencesWithReport>[2],
) => applyOpinionSentencesWithReport(opinion, sentences, scope).opinion;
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

const options = (signal = new AbortController().signal, reportProgress = vi.fn()) =>
  ({ signal, reportProgress, llmConfig: { reasoningEffort: 'auto' } as never });
const session = (send: PreparedChatSession['send']): PreparedChatSession => ({ send });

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
    ['부정한 답', reply('Not Possible')],
    ['뒤에 다른 말이 붙은 답', reply('Possible 아님')],
    ['괄호 안이 다른 등급인 답', reply('Possible (상당히 확실함)')],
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

  test.each([
    ['같은 쌍에 서로 다른 등급', [{ drug: '합성약 B', reaction: '설사', who: 'Certain' }, { drug: '합성약 B', reaction: '설사', who: 'Possible' }]],
    ['약 칸이 글이 아님', [{ drug: { toString: null }, reaction: '설사', who: 'Possible' }, null, 3]],
  ])('%s인 답은 받지 않고 첫 답을 둔다', async (_name, answers) => {
    const pairs = [pair('합성약 A', '발진', response), pair('합성약 B', '설사')];
    const input = { ...one, rows: rows(['합성약 A', '합성약 B'], ['발진', '설사']), pairs };
    for (const list of [answers, [...answers].reverse()]) {
      expect((await recheckGrades({ ...input, ask: async () => JSON.stringify({ pairs: list }) })).pairs).toEqual(pairs);
    }
  });

  test('다른 쌍이 더 높아도 AI가 말한 사례 등급을 올리지 않는다', async () => {
    const pairs = [pair('합성약 A', '발진', { ...response, who: 'Certain' }), pair('합성약 B', '설사')];
    const out = await recheckGrades({
      ...one, rows: rows(['합성약 A', '합성약 B'], ['발진', '설사']), pairs, who: 'Probable',
      ask: async () => JSON.stringify({ pairs: [{ drug: '합성약 B', reaction: '설사', who: 'Possible' }] }),
    });
    expect([out.pairs[1].who, out.who]).toEqual(['Possible', 'Probable']);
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

  test('한 리뷰에서 질문은 한 번만, 승인된 수신처로만 보낸다', async () => {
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

describe('장문에서 묻는 원문 단락', () => {
  const spans = ['첫 단락. 합성약 A 투여.\n\n', '둘째 단락. 특이 호소 없음.\n\n', '셋째 단락. 발진 발생.\n'].map((rawExcerpt) => ({ rawExcerpt }));

  test('사건표 인용이 있는 단락만 원문 순서대로 글자 그대로 모은다', () => {
    expect(citedParagraphs(spans, [{ quote: '발진 발생' }, { quote: '합성약 A 투여' }])).toBe('첫 단락. 합성약 A 투여.\n\n셋째 단락. 발진 발생.');
  });

  test('단락에 걸친 인용은 걸친 단락을 모두 넣고, 맞는 인용이 없으면 비운다', () => {
    expect(citedParagraphs(spans, [{ quote: '투여.\n\n둘째' }])).toContain('특이 호소 없음');
    expect(citedParagraphs(spans, [{ quote: '원문에 없는 말' }, { quote: '' }])).toBe('');
    expect(citedParagraphs(spans, [])).toBe('');
  });

  test('모은 단락이 있으면 그 단락과 제목으로, 없으면 전체 원문으로 묻는다', async () => {
    const ask = vi.fn(async (_prompt: string) => null);
    await recheckGrades({ ...one, cited: '인용 단락', pairs: [pair('합성약 A', '발진')], ask });
    expect(ask.mock.calls[0][0]).toContain('의무기록에서 관련된 단락:\n"""인용 단락"""');
    expect(ask.mock.calls[0][0]).not.toContain('합성 기록');
    await recheckGrades({ ...one, cited: '', pairs: [pair('합성약 A', '발진')], ask });
    expect(ask.mock.calls[1][0]).toContain('의무기록:\n"""합성 기록"""');
  });
});

describe('바뀐 등급의 의견 문장 고치기', () => {
  const opinion = '합성약 A 10mg 투여 3일 뒤 발진이 생겼다. 중단 후 호전되어 Probable로 평가한다. Naranjo 5점이다.';
  const before = '중단 후 호전되어 Probable로 평가한다.';
  const sentences = (after: string, target = before) => JSON.stringify({ sentences: [{ before: target, after }] });
  const run = async (fix: string | null, extra: Partial<Parameters<typeof recheckGrades>[0]> = {}, first = reply('Possible')) => {
    const ask = vi.fn(async (_prompt: string, kind?: string) => (kind === 'opinion' ? fix : first));
    const out = await recheckGrades({ ...one, opinion, pairs: [pair('합성약 A', '발진')], ...extra, ask });
    return { out, ask };
  };

  // 정책 변경(0.1.46): 자동 수정은 수동 동기화와 동일한 구조적 허용목록(명시적 WHO-UMC 앵커 + 결론 도입부/정확한 쌍 헤더)만 허용한다.
  // 임상 서술·비앵커 문장은 원문을 보존하고 사용자 확인 경고로 남긴다.
  test('등급이 바뀌면 한 번 더 요청해 구조적 WHO 등급 표기만 바꾼 문장은 반영하고 이유/서술 결합 문장은 보존한다', async () => {
    const structured = '합성약 A 10mg 투여 3일 뒤 발진이 생겼다. WHO-UMC Probable로 평가한다. Naranjo 5점이다.';
    const gradeOnly = await run(sentences('WHO-UMC Possible로 평가한다.', 'WHO-UMC Probable로 평가한다.'), { opinion: structured });
    expect(gradeOnly.ask).toHaveBeenCalledTimes(2);
    expect(gradeOnly.ask.mock.calls[1][0]).toContain('WHO-UMC 등급이 Probable (상당히 확실함)에서 Possible (가능함)(으)로 바뀌었다');
    expect(gradeOnly.out.opinion).toBe(structured.replace('WHO-UMC Probable로 평가한다.', 'WHO-UMC Possible로 평가한다.'));
    expect(gradeOnly.out.opinionWarnings ?? []).toEqual([]);

    const narrativeCombined = await run(sentences('중단 후 호전되어 Possible로 평가한다.'));
    expect(narrativeCombined.ask).toHaveBeenCalledTimes(2);
    expect(narrativeCombined.out.opinion).toBe(opinion);
    expect((narrativeCombined.out.opinionWarnings ?? []).length).toBeGreaterThan(0);

    const reasonChanged = await run(sentences('중단 후 경과가 불분명해 Possible로 평가한다.'));
    expect(reasonChanged.ask).toHaveBeenCalledTimes(2);
    expect(reasonChanged.out.opinion).toBe(opinion);
    expect((reasonChanged.out.opinionWarnings ?? []).length).toBeGreaterThan(0);
  });

  test('옛 등급이 적혀 있지 않으면 요청하지 않는다', async () => {
    expect((await run('', { opinion: '합성약 A 투여 뒤 발진이 생겼다.' })).ask).toHaveBeenCalledTimes(1);
    expect((await run('', { opinion: 'WHO-UMC Possible이며 Naranjo 점수는 6점으로 Probable이다.' })).ask).toHaveBeenCalledTimes(1);
  });

  test('등급이 그대로거나 의견이 비었으면 요청하지 않는다', async () => {
    expect((await run('', {}, reply('Probable'))).ask).toHaveBeenCalledTimes(1);
    expect((await run('', { opinion: '' })).ask).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['실패·중단', null],
    ['읽지 못한 답', 'Possible로 고쳤습니다.'],
    ['빈 목록', '{"sentences":[]}'],
    ['없는 문장', sentences('Possible로 평가한다.', '의견에 없는 문장.')],
    ['수치를 더한 문장', sentences('2일 뒤 Possible로 평가한다.')],
    ['빈 고친 문장', sentences('')],
  ])('%s이면 의견을 그대로 둔다', async (_name, fix) => {
    expect((await run(fix)).out.opinion).toBe(opinion);
  });

  test('두 번 나오는 문장, 수치나 약 이름을 잃는 문장, 이유를 덧쓴 문장은 적용하지 않는다', () => {
    const scope = { changed: [{ drug: '아스피린', term: '발진', from: 'Probable', to: 'Possible' }], pairs: [{ drug: '아스피린', term: '발진' }] };
    const twice = 'Probable로 본다. Probable로 본다.';
    expect(applyOpinionSentences(twice, [{ before: 'Probable로 본다.', after: 'Possible로 본다.' }], scope)).toBe(twice);
    const text = '아스피린 3일 복용. 아스피린은 3일 만에 발진이 나서 Probable로 본다.';
    const target = '아스피린은 3일 만에 발진이 나서 Probable로 본다.';
    const fix = (after: string, before = target) => applyOpinionSentences(text, [{ before, after }], scope);
    expect(fix('아스피린은 발진이 나서 Possible로 본다.')).toBe(text);
    expect(fix('그 약은 3일 만에 발진이 나서 Possible로 본다.')).toBe(text);
    // 정책 변경(0.1.46): 새로운 임상 이유('경과가 불분명해')를 추가하는 수정은 자동 적용하지 않는다.
    expect(fix('아스피린은 3일 만에 발진이 났고 경과가 불분명해 Possible로 본다.')).toBe(text);
    // 정책 변경(0.1.46): 비앵커·자유서술 결합 문장은 자동 치환하지 않고 원문을 보존한다.
    expect(fix('아스피린은 3일 만에 발진이 나서 Possible로 본다.')).toBe(text);
    // 명시적 WHO-UMC 앵커 + 구조 헤더 문장의 등급 표기만 바꾼 수정은 정상 적용된다.
    const anchoredText = '아스피린 3일 복용. 아스피린 발진은 WHO-UMC Probable로 평가한다.';
    const anchoredTarget = '아스피린 발진은 WHO-UMC Probable로 평가한다.';
    expect(applyOpinionSentences(anchoredText, [{ before: anchoredTarget, after: '아스피린 발진은 WHO-UMC Possible로 평가한다.' }], scope))
      .toBe('아스피린 3일 복용. 아스피린 발진은 WHO-UMC Possible로 평가한다.');
  });

  test.each([
    ['등급이 없는 임상 사실', '호흡곤란은 없었다.', '호흡곤란은 있었다.'],
    ['문장의 일부인 임상 사실', '없었다', '있었다'],
    ['여러 문장을 한꺼번에', '인과성은 Probable로 평가한다. 호흡곤란은 없었다.', '인과성은 Possible로 평가한다. 호흡곤란은 있었다.'],
    ['처음보다 높은 등급', '인과성은 Probable로 평가한다.', '인과성은 Certain으로 평가한다.'],
    ['등급을 뺀 문장', '인과성은 Probable로 평가한다.', '인과성을 평가한다.'],
  ])('%s은 고치지 않는다', async (_name, target, after) => {
    const text = '합성약 A 투여 뒤 발진이 생겼다. 인과성은 Probable로 평가한다. 호흡곤란은 없었다.';
    expect((await run(sentences(after, target), { opinion: text })).out.opinion).toBe(text);
  });

  test('쌍이 여럿이면 바뀐 쌍을 가리키는 구조적 WHO 문장만 고친다', async () => {
    const text = '합성약 A에 의한 발진은 WHO-UMC Probable로 평가한다. 합성약 B에 의한 설사는 WHO-UMC Probable로 평가한다. 종합하면 WHO-UMC Probable로 평가한다.';
    const fix = JSON.stringify({ sentences: ['합성약 A에 의한 발진은', '합성약 B에 의한 설사는', '종합하면'].map((head) => (
      { before: `${head} WHO-UMC Probable로 평가한다.`, after: `${head} WHO-UMC Possible로 평가한다.` })) });
    const { out } = await run(fix, {
      opinion: text,
      rows: rows(['합성약 A', '합성약 B'], ['발진', '설사']),
      pairs: [pair('합성약 A', '발진', response), pair('합성약 B', '설사')],
    }, JSON.stringify({ pairs: [{ drug: '합성약 B', reaction: '설사', who: 'Possible' }] }));
    expect(out.opinion).toBe(text.replace('설사는 WHO-UMC Probable', '설사는 WHO-UMC Possible'));
  });

  test('사례 등급만 내려가도 의견의 처음 등급을 고친다', async () => {
    const low = [pair('합성약 A', '발진', { who: 'Possible' })];
    const structured = '합성약 A 10mg 투여 3일 뒤 발진이 생겼다. WHO-UMC Probable로 평가한다. Naranjo 5점이다.';
    const { out } = await run(sentences('WHO-UMC Possible로 평가한다.', 'WHO-UMC Probable로 평가한다.'), { opinion: structured, pairs: low, who: 'Probable' });
    expect([out.who, out.pairs[0], out.opinion]).toEqual(['Possible', low[0], structured.replace('WHO-UMC Probable', 'WHO-UMC Possible')]);
  });

  test('순위가 같은 다른 등급은 더 낮은 답이 아니므로 받지 않는다', async () => {
    const low = [pair('합성약 A', '발진', { who: 'Possible' })];
    const { out } = await run(null, { pairs: low, who: 'Probable' }, reply('Conditional'));
    expect([out.who, out.pairs[0], out.opinion]).toEqual(['Probable', low[0], opinion]);
  });

  test('모든 쌍이 똑같이 바뀌었으면 쌍을 적지 않은 결론 문장도 고친다', async () => {
    const text = '두 이상반응 모두 시간관계가 맞는다. 종합하면 WHO-UMC Probable로 평가한다.';
    const fix = sentences('종합하면 WHO-UMC Possible로 평가한다.', '종합하면 WHO-UMC Probable로 평가한다.');
    const answer = (second: string) => JSON.stringify({ pairs: [{ drug: '합성약 A', reaction: '발진', who: 'Possible' }, { drug: '합성약 A', reaction: '설사', who: second }] });
    const extra = { opinion: text, rows: rows(['합성약 A'], ['발진', '설사']), pairs: [pair('합성약 A', '발진'), pair('합성약 A', '설사')] };
    expect((await run(fix, extra, answer('Possible'))).out.opinion).toBe(text.replace('WHO-UMC Probable', 'WHO-UMC Possible'));
    expect((await run(fix, extra, answer('Unlikely'))).out.opinion).toBe(text);
  });

  test('쌍이 여럿이면 바뀐 쌍의 약과 이상반응을 적는다', async () => {
    const answer = JSON.stringify({ pairs: [{ drug: '합성약 B', reaction: '설사', who: 'Unlikely' }] });
    const { ask } = await run(null, {
      opinion: '합성약 A 발진은 WHO-UMC Probable로 평가한다. 합성약 B 설사는 WHO-UMC Probable로 평가한다.',
      rows: rows(['합성약 A', '합성약 B'], ['발진', '설사']),
      pairs: [pair('합성약 A', '발진', response), pair('합성약 B', '설사')],
    }, answer);
    expect(ask.mock.calls[1][0]).toContain('약: 합성약 B / 이상반응: 설사');
    expect(ask.mock.calls[1][0]).not.toContain('약: 합성약 A / 이상반응: 발진');
  });

  test('질문과 의견 요청은 각각 한 번까지만 보낸다', async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: { reply: 'r' } }) as never);
    const ask = createGradeAsk(options())(session(send))!;
    expect([await ask('a'), await ask('b', 'opinion'), await ask('c'), await ask('d', 'opinion')]).toEqual(['r', 'r', null, null]);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
