import { describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import type { AdrCase } from '../types/adr';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import { applyParsedReview } from '../workspace/reviewResult';

type Row = Record<string, unknown>;
const drugRow = (drug: string, doseNote: string, over: Row = {}): Row => ({
  drug, kpicQuery: '', dose: '1', doseNote, freq: '1', interval: '1', startDate: '', endDate: '', indication: '', meddraCode: '',
  action: '투여중지', rechallenge: '모름', lot: '', ...over,
});
const adrRow = (term: string, timeNote: string, over: Row = {}): Row => ({
  term, meddra: '', startDate: '', endDate: '', timeNote, outcome: '', sae: '', action: '', ...over,
});
const cites = (spanId: string) => ({ evidenceSpans: [{ spanId }] });
const caseOf = (source: string, over: Row): AdrCase => ({ ...createBlankCase(), id: `rows_${Math.random()}`, isBlank: false, detail: source, rawEmr: source, ...over }) as AdrCase;

/** 앱의 리뷰 경로를 그대로 거친다. 긴 원문은 단계마다 같은 답을 받는 분해 경로를 탄다. */
async function review(working: AdrCase, answer: Row) {
  const reply = `\`\`\`adr-update\n${JSON.stringify(answer)}\n\`\`\``;
  const live = { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false } };
  const send = vi.fn(async () => live);
  const { parsed, verification } = await callReviewAi({
    working, userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical', skipLiterature: true,
    userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], providerStatuses: [],
    llmConfig: { provider: 'openAiApi', model: 'fixed', reasoningEffort: 'auto' },
    signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: () => undefined,
    prepareChatSession: async () => ({ send }),
    callAiWithAdrJsonRetry: async () => ({ live, parsed: parseAdrUpdateResponse(reply) }),
  } as unknown as ReviewAiCallOptions);
  if (!parsed?.ok) throw new Error('답변을 읽지 못했습니다.');
  const applied = applyParsedReview({ working, parsed, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined });
  return {
    working: applied.working, source: verification?.source, calls: send.mock.calls.length,
    held: applied.confirmProposals.map((item) => item.kind),
    v3: (verification?.violations ?? []).filter((item) => item.code === 'V3').map((item) => `${item.severity}:${item.details?.field}:${item.details?.value ?? item.details?.date}`),
  };
}

const LONG = Array.from({ length: 120 }, (_, index) => `2026-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과\nS) 특별한 불편 없음. 식사와 수면 양호함.\nP) 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.`).join('\n\n');

describe.each([['짧은 원문', '', 'single'], ['긴 원문', `${LONG}\n\n`, 'decomposed']])('%s: 평가자가 표에만 적은 값', (_label, prefix, path) => {
  const source = `${prefix}합성약 A 투여 후 발진.`;
  const table = { suspectRows: [drugRow('합성약 A', '50mg', { startDate: '2026-12-01' })], adrRows: [adrRow('발진', 'ANC 420/µL')] };

  test('AI가 그대로 돌려주면 오류로 보고하지 않고 다시 고쳐 달라고 부르지도 않는다', async () => {
    const result = await review(caseOf(source, table), { ...table, opinion: '합성약 A 50mg 투여 후 발진이 발생하였다.' });
    expect(result.source).toBe(path);
    const plain = await review(caseOf(source, {}), { suspectRows: [drugRow('합성약 A', '')], adrRows: [adrRow('발진', '')], opinion: '합성약 A 투여 후 발진이 발생하였다.' });
    expect(result.calls).toBe(plain.calls);
    expect(result.v3).toEqual([]);
    expect(result.held).toEqual([]);
    expect(result.working.suspectRows[0].doseNote).toBe('50mg');
  });

  test('AI가 띄어쓰기나 빈도만 더해도 되돌리지 않는다', async () => {
    for (const doseNote of ['50 mg', '50mg 1일 2회']) {
      const result = await review(caseOf(source, table), { ...table, suspectRows: [{ ...table.suspectRows[0], doseNote }] });
      expect(result.working.suspectRows[0].doseNote).toBe(doseNote);
      expect(result.v3).toEqual([]);
    }
  });

  test('AI가 바꾸면 되돌린다', async () => {
    const result = await review(caseOf(source, table), { ...table, suspectRows: [{ ...table.suspectRows[0], doseNote: '70mg' }], opinion: '합성약 A 투여 후 발진이 발생하였다.' });
    expect(result.working.suspectRows[0].doseNote).toBe('50mg');
    expect(result.held).toEqual(['suspect']);
  });
});

test('평가자가 적은 검사값이 원문과 다르면 지우지 않고 다르다고 알린다', async () => {
  const table = { adrRows: [adrRow('발진', 'ANC 1,700/µL')], suspectRows: [drugRow('합성약 A', '')] };
  const working = caseOf('합성약 A 투여 후 발진. ANC 1,200/µL 확인.', table);
  for (const timeNote of ['ANC 1,700/µL', 'ANC 1,900/µL']) {
    const result = await review(working, { ...table, adrRows: [{ ...table.adrRows[0], timeNote }] });
    expect(result.working.adrRows[0].timeNote).toBe('ANC 1,700/µL');
    expect(result.v3).toContain('warning:timeNote:1700/ul');
  }
});

describe('같은 이름의 행이 여럿일 때 되돌릴 행', () => {
  const source = '합성약 A 투여 후 발진.\n\n이후 다시 발진 발생함.';
  const doses = (result: Awaited<ReturnType<typeof review>>) => result.working.suspectRows.map((row) => row.doseNote);

  test('다른 칸이 우연히 같아도 같은 문장을 인용한 행의 값으로 되돌린다', async () => {
    const adrRows = [adrRow('발진', 'ANC 420/µL', { outcome: '회복됨', sae: '비중대', ...cites('S0001') }), adrRow('발진', 'ANC 240/µL', cites('S0002'))];
    const result = await review(caseOf(source, { adrRows, suspectRows: [drugRow('합성약 A', '')] }), {
      adrRows: [adrRows[0], { ...adrRows[1], timeNote: 'ANC 999/µL', outcome: '회복됨', sae: '비중대' }], suspectRows: [drugRow('합성약 A', '')],
    });
    expect(result.working.adrRows.map((row) => row.timeNote)).toEqual(['ANC 420/µL', 'ANC 240/µL']);
  });

  test('AI가 두 행을 하나로 줄여 어느 행인지 갈려도 평가자가 적은 검사값을 보류하지 않는다', async () => {
    const adrRows = [adrRow('발진', 'ANC 420/µL', { outcome: '회복됨' }), adrRow('발진', 'ANC 240/µL', { outcome: '회복됨' })];
    const suspectRows = [drugRow('합성약 A', '')];
    const result = await review(caseOf(source, { adrRows, suspectRows }), { adrRows: [{ ...adrRows[1] }], suspectRows });
    expect(result.working.adrRows.map((row) => row.timeNote)).toEqual(['ANC 240/µL']);
    expect(result.held).toEqual([]);
  });

  test('AI가 두 행에 같은 문장을 인용해도 평가자의 두 값을 모두 지킨다', async () => {
    const adrRows = [adrRow('발진', 'ANC 420/µL', { outcome: '회복됨', sae: '비중대', ...cites('S0001') }), adrRow('발진', 'ANC 240/µL', { outcome: '회복중', ...cites('S0002') })];
    const suspectRows = [drugRow('합성약 A', '')];
    const result = await review(caseOf(source, { adrRows, suspectRows }), { adrRows: [{ ...adrRows[0], timeNote: 'ANC 999/µL', ...cites('S0002') }, adrRows[1]], suspectRows });
    expect(result.working.adrRows.map((row) => row.timeNote)).toEqual(['ANC 420/µL', 'ANC 240/µL']);
    expect(result.held).toEqual(['adr']);
  });

  test.each([['시작일이 다르면', '2026-12-05'], ['용량만 다르면', '2026-12-01']])('%s 첫 회차를 둘째 회차의 용량으로 바꿔도 되돌린다', async (_label, second) => {
    const suspectRows = [drugRow('합성약 A', '50mg', { startDate: '2026-12-01' }), drugRow('합성약 A', '25mg', { startDate: second })];
    const working = caseOf(source, { suspectRows, adrRows: [adrRow('발진', '')] });
    expect(doses(await review(working, { suspectRows: suspectRows.map((row) => ({ ...row, doseNote: '25mg' })) }))).toEqual(['50mg', '25mg']);
    expect(doses(await review(working, { suspectRows: suspectRows.map((row, index) => ({ ...row, doseNote: ['80mg', '25mg'][index] })) }))).toEqual(['50mg', '25mg']);
  });

  test('AI가 새로 추가한 회차는 이전 값이 없으므로 AI 값을 유지한다', async () => {
    const existing = drugRow('합성약 A', '50mg', { startDate: '2026-12-01', ...cites('S0001') });
    const added = drugRow('합성약 A', '80mg', { startDate: '2026-12-05', ...cites('S0002') });
    expect(doses(await review(caseOf(source, { suspectRows: [existing], adrRows: [adrRow('발진', '')] }), { suspectRows: [existing, added] }))).toEqual(['50mg', '80mg']);
  });
});

test('어느 회차의 값인지 가를 수 없으면 AI 값을 유지하고 V3 경고를 남긴다', async () => {
  const suspectRows = [drugRow('합성약 A', '50mg'), drugRow('합성약 A', '25mg')];
  const working = caseOf('합성약 A 10mg 투여 후 발진.', { suspectRows, adrRows: [adrRow('발진', '')] });
  const result = await review(working, { suspectRows: [drugRow('합성약 A', '30mg')] });
  expect(result.working.suspectRows[0].doseNote).toBe('30mg');
  expect(result.v3.some((item) => item.includes('30mg'))).toBe(true);
});

test('옆 칸에 적힌 다른 약 이름을 이 칸 용량의 주인으로 읽지 않는다', async () => {
  const table = { suspectRows: [drugRow('합성약 A', '20mg')], concomRows: [{ note: '합성약 A 투여', ...drugRow('합성약 B', '50mg'), dose: '50mg' }], adrRows: [adrRow('발진', '')] };
  const working = caseOf('합성약 A와 합성약 B 투여 후 발진.', table);
  expect((await review(working, { ...table, opinion: '합성약 B 50mg 병용 중 발진이 발생하였다.' })).held).toEqual([]);
  const wrongOpinion = await review(working, { ...table, opinion: '합성약 A 50mg 투여 후 발진이 발생하였다.' });
  expect(wrongOpinion.held).toEqual([]);
  expect(wrongOpinion.v3.some((item) => item.startsWith('error:opinion:50mg'))).toBe(true);
});
