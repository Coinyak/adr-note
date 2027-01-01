import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex';
import { buildTimelineFromCase } from '../domain/timeline';
import { verifyFullTemporalGuard } from '../domain/verification/temporalGuard';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { buildStepAPrompt, buildTimelinePrompt, WHOLE_SOURCE_MAX_CHARS, WHOLE_SOURCE_MAX_CHARS_REMOTE } from '../utils/promptStages';
import { collectEventTimeline, formatTimeline, normalizeTimeline } from '../workspace/ai/eventTimeline';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { extractJsonFromReply, normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { callReviewAi, type ReviewAiCallOptions } from '../workspace/ai/reviewAiCall';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { excludeSpan } from './support/excludeSpan';

/** 같은 날 안에서 증상이 약보다 먼저였는지 의견 단계가 볼 수 있어야 한다. 원문은 모두 합성이다. */
const ORDERS = '정규 오더 (2026-12-03)\n(1) 합성약 A 50mg inj 1 amp\tD1\t16:00/Y';
const NURSING = '간호일지 (2026-12-03)\n14:25\n메스꺼워 식사를 남겼다고 함.';
const HIDDEN = '간호일지 (2026-12-02)\n평가자가 뺀 문단임.';
const filler = (length: number) => Array.from({ length: Math.ceil(length / 50) }, (_, day) => `외래경과 (${2000 + (day % 25)}-0${(day % 9) + 1}-10)\n특별한 불편 없음. 식사와 수면 양호함. ${day}번째 방문.`).join('\n\n');
const event = (time: string, name: string, quote: string) => ({ time, event: name, quote });

describe('시각순 사건표', () => {
  const source = `${NURSING}\n\n${ORDERS}`;

  test('시각순으로 늘어놓고, 시각을 모르는 사건은 버리지 않고 뒤에 둔다', () => {
    const events = normalizeTimeline([
      event('', '약 투여', '합성약 A 50mg'), event('2026-12-03 16:00', '합성약 A 첫 투여', '1 amp D1 16:00/Y'),
      event('2026-12-03 14:25', '오심 첫 기록', '메스꺼워 식사를 남겼다고 함'), event('2026-12-03', '간호 기록', '간호일지'),
    ], source);
    expect(events.map((item) => item.event)).toEqual(['간호 기록', '오심 첫 기록', '합성약 A 첫 투여', '약 투여']);
    expect(events[2].quote).toBe('1 amp\tD1\t16:00/Y');
    expect(formatTimeline(events).split('\n').map((line) => line.split(' | ')[0])).toEqual(['- 2026-12-03 (시각 미상)', '- 2026-12-03 14:25', '- 2026-12-03 16:00', '- 시각 불명']);
  });

  test('원문에 없는 인용과 잘못된 형식의 사건은 넣지 않는다', () => {
    expect(normalizeTimeline([event('2026-12-03 10:00', '지어낸 투여', '합성약 Z 투여함'), event('2026-12-03 10:00', '인용 없음', ''), event('2026-12-03 10:00', '', '간호일지'), null, 3, { time: 5 }], source)).toEqual([]);
    expect(normalizeTimeline('없음', source)).toEqual([]);
  });

  test('1자리 시·ISO T 형식·비날짜 문자열·중복 사건을 일관되게 정렬하고 정리한다', () => {
    const events = normalizeTimeline([
      event('미상', '시각 비날짜', '간호일지'),
      event('2026-12-03 16:00', '합성약 A 첫 투여', '1 amp D1 16:00/Y'),
      event('2026-12-03 9:00', '아침 확인', '간호일지'),
      event('2026-12-03T09:30', '오심 첫 기록', '메스꺼워 식사를 남겼다고 함'),
      event('2026-12-03 09:30', '오심 첫 기록', '메스꺼워 식사를 남겼다고 함'),
    ], source);
    expect(events.map((item) => [item.time, item.event])).toEqual([
      ['2026-12-03 09:00', '아침 확인'],
      ['2026-12-03 09:30', '오심 첫 기록'],
      ['2026-12-03 16:00', '합성약 A 첫 투여'],
      ['', '시각 비날짜'],
    ]);
  });
});

test('날짜 칸에 시각까지 적힌 답은 날짜와 시각을 나눠 담고, 같은 날 약이 늦으면 확인을 묻는다', () => {
  const rows = normalizeStepAExtraction({
    adrRows: [
      { term: '오심', startDate: '2026-12-03 14:25', endDate: '2026-12-03 18:22', timeNote: '오후' },
      { term: '발진', startDate: '2026-12-03', timeNote: '저녁' },
      { term: '두통', startDate: '알 수 없음' },
    ],
    suspectRows: [{ drug: '합성약 A', startDate: '2026-12-03 16:00', endDate: '2026-12-03 20:00' }],
    concomRows: [{ drug: '합성약 B', startDate: '2026-12-03 09:10', endDate: '2026-12-03 12:00' }],
  });
  expect(rows.adrRows.map(({ startDate, endDate, endTime, timeNote }) => [startDate, endDate, endTime ?? '', timeNote])).toEqual([
    ['2026-12-03', '2026-12-03', '18:22', '14:25 (오후)'],
    ['2026-12-03', '', '', '저녁'],
    ['알 수 없음', '', '', ''],
  ]);
  expect(rows.suspectRows[0]).toMatchObject({ startDate: '2026-12-03', startTime: '16:00', endDate: '2026-12-03', endTime: '20:00' });
  expect(rows.concomRows[0]).toMatchObject({ startDate: '2026-12-03', startTime: '09:10', endDate: '2026-12-03', endTime: '12:00' });

  const reparsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows })}\n\`\`\``);
  expect(reparsed.ok).toBe(true);
  if (reparsed.ok) {
    expect(reparsed.data.adrRows?.[0]).toMatchObject({ endTime: '18:22', timeNote: '14:25 (오후)' });
    expect(reparsed.data.suspectRows?.[0]).toMatchObject({ startTime: '16:00', endTime: '20:00' });
    expect(reparsed.data.concomRows?.[0]).toMatchObject({ startTime: '09:10', endTime: '12:00' });
    const nodes = buildTimelineFromCase({ ...createBlankCase(), adrRows: reparsed.data.adrRows ?? [], suspectRows: reparsed.data.suspectRows ?? [], concomRows: reparsed.data.concomRows ?? [] });
    expect(nodes.find((node) => node.label === '오심' && node.tag === '이상반응 발현')).toMatchObject({ time: '2026-12-03 14:25' });
    expect(nodes.find((node) => node.label === '오심' && node.detail === '증상 회복/종료 시점')).toMatchObject({ time: '2026-12-03 18:22' });
    expect(nodes.find((node) => node.label === '합성약 A' && node.tag.includes('개시'))).toMatchObject({ time: '2026-12-03 16:00' });
    expect(nodes.find((node) => node.label === '합성약 A' && node.tag.includes('종료'))).toMatchObject({ time: '2026-12-03 20:00' });
    expect(nodes.find((node) => node.label === '합성약 B')).toMatchObject({ time: '2026-12-03 09:10' });
  }

  const { violations, questions } = verifyFullTemporalGuard(rows as unknown as Parameters<typeof verifyFullTemporalGuard>[0]);
  expect(violations.map((item) => [item.severity, item.message])).toEqual([['warning', "의심약 '합성약 A'의 시작일(2026-12-03 16:00)이 오심 발현일(2026-12-03 14:25)보다 늦어 시간 역전입니다."]]);
  expect(questions).toHaveLength(1);
});

describe.each([['한 번에 들어가는 원문', 12_500, true], ['더 긴 원문', WHOLE_SOURCE_MAX_CHARS + 4_000, false]])('%s', (_label, length, whole) => {
  const raw = [NURSING, HIDDEN, ORDERS, filler(length)].join('\n\n');
  const indexed = indexEmrLocal(raw, 'opinion_timeline');
  const id = (text: string) => indexed.spans.find((span) => span.rawExcerpt.includes(text))!.spanId;
  const doc = excludeSpan(indexed, id('평가자가 뺀 문단임'));
  const run = async (timeline?: unknown) => {
    const sent: Array<{ stage: string; prompt: string }> = [];
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: 'opinion_timeline', reportConfig: DEFAULT_REPORT_CONFIG, doc, skipLiterature: true,
      callAi: async (prompt, { stage }) => {
        sent.push({ stage, prompt });
        if (stage === 'map') return JSON.stringify(sent.length === 1 ? { timeline } : { timeline: [] });
        if (stage !== 'extract') return '{"opinion":"오심은 합성약 A 첫 투여보다 먼저 기록되었다.","causality":{"who":"Unlikely","pairs":[]}}';
        return JSON.stringify({
          concomRows: [], questions: [],
          adrRows: [{ term: '오심', startDate: '2026-12-03', sae: '비중대', evidenceSpans: [{ spanId: id('메스꺼워'), quote: '메스꺼워 식사를 남겼다고 함.' }] }],
          suspectRows: [{ drug: '합성약 A', startDate: '2026-12-03', evidenceSpans: [{ spanId: id('합성약 A'), quote: '합성약 A 50mg inj' }] }],
        });
      },
    });
    const prompt = (stage: string) => sent.find((item) => item.stage === stage)!.prompt;
    return { output, stages: sent.map((item) => item.stage), extract: prompt('extract'), opinion: prompt('opinion'), all: sent.map((item) => item.prompt).join('\n') };
  };

  test('원문 길이가 해당 경로를 탄다', () => {
    expect(raw.length > 12_000).toBe(true);
    expect(raw.length - HIDDEN.length > WHOLE_SOURCE_MAX_CHARS).toBe(!whole);
  });

  test('의견 단계에 사건표를 주고, 원문은 길이에 맞게 준다', async () => {
    const { output, stages, extract, opinion, all } = await run([event('2026-12-03 16:00', '첫 투여', '합성약 A 50mg inj'), event('2026-12-03 14:25', '오심', '메스꺼워 식사를 남겼다고 함.')]);
    expect(output.ok).toBe(true);
    expect(stages.slice(0, 2)).toEqual(['map', whole ? 'extract' : 'map']);
    expect(stages.slice(-2)).toEqual(['extract', 'opinion']);
    expect(extract).toContain('2026-12-03 14:25 | 오심');
    expect(opinion.indexOf('2026-12-03 14:25 | 오심')).toBeGreaterThan(0);
    expect(opinion.indexOf('2026-12-03 14:25 | 오심')).toBeLessThan(opinion.indexOf('2026-12-03 16:00 | 첫 투여'));
    expect(opinion.includes('[원문 전체]')).toBe(whole);
    expect(opinion.includes('[온디맨드 원문 재조회]')).toBe(!whole);
    expect(all).not.toContain('평가자가 뺀 문단임');
  });

  test('AI가 사건표를 적지 않아도 리뷰를 끝낸다', async () => {
    for (const timeline of [undefined, [], '없음']) {
      const { output, opinion } = await run(timeline);
      expect(output.ok).toBe(true);
      expect(opinion).not.toContain('[시각순 사건표');
    }
  });
});

test('V3 detail 위반이 있어도 국소 수리를 부르지 않고 의견·등급·상세내용을 모두 남긴다', async () => {
  const raw = [NURSING, ORDERS, filler(9_000)].join('\n\n');
  const doc = indexEmrLocal(raw, 'repair_without_opinion');
  const cite = (quote: string) => [{ spanId: doc.spans.find((span) => span.rawExcerpt.includes(quote))!.spanId, quote }];
  const rows = {
    concomRows: [], questions: [],
    adrRows: [{ term: '오심', startDate: '2026-12-03', sae: '비중대', evidenceSpans: cite('메스꺼워 식사를 남겼다고 함.') }],
    suspectRows: [{ drug: '합성약 A', startDate: '2026-12-03', evidenceSpans: cite('합성약 A 50mg inj') }],
  };
  const opinion = '오심은 합성약 A 첫 투여보다 먼저 기록되었다.';
  const detail = '합성약 A 75mg 투여 후 오심이 발생하였다.';
  const output = await runLongEmrPipeline({
    rawEmr: raw, caseId: 'repair_without_opinion', reportConfig: DEFAULT_REPORT_CONFIG, doc, skipLiterature: true, detailDistill: true,
    callAi: async (_prompt, { stage }) => {
      if (stage === 'map') return '{"timeline":[]}';
      if (stage === 'opinion') return JSON.stringify({ opinion, detail, causality: { who: 'Unlikely', pairs: [] } });
      return `\`\`\`json\n${JSON.stringify(rows)}\n\`\`\``;
    },
  });
  expect(output.repairCalls).toBe(0);
  expect(output.opinion).toBe(opinion);
  expect(output.aiWho).toBe('Unlikely');
  expect(output.detail).toBe(detail);
  expect(output.violations.some((v) => v.code === 'V3')).toBe(true);
  const parsed = buildParsedReview(output);
  expect(parsed?.ok && parsed.data.opinion).toBe(opinion);
});

test('단위를 $\\mu$g처럼 적어 JSON의 역슬래시가 깨져도 답을 읽는다', () => {
  const broken = '```adr-update\n{"detail":"농도 34.6 $\\mu$g/mL, 0.88 $\\underline{x}$","opinion":"첫 줄\\n둘째 줄 \\u00b5g C:\\\\a"}\n```';
  expect(() => JSON.parse(broken.slice(13, -4)) as unknown).toThrow();
  const expected = { detail: '농도 34.6 $\\mu$g/mL, 0.88 $\\underline{x}$', opinion: '첫 줄\n둘째 줄 µg C:\\a' };
  expect(extractJsonFromReply(broken)).toEqual(expected);
  const parsed = parseAdrUpdateResponse(broken);
  expect(parsed.ok && parsed.data.detail).toBe(expected.detail);
  expect(parsed.ok && parsed.data.opinion).toBe(expected.opinion);
});

test('깨진 답을 바로잡을 때 수식 명령을 줄바꿈이나 탭으로 바꾸지 않는다', () => {
  const broken = '{"opinion":"$\\mu$g, $\\nu$, $\\text{단위}$, $\\beta$, $\\\\alpha$\\n둘째 줄"}';
  expect(() => JSON.parse(broken) as unknown).toThrow();
  expect(extractJsonFromReply(broken)).toEqual({ opinion: '$\\mu$g, $\\nu$, $\\text{단위}$, $\\beta$, $\\alpha$\n둘째 줄' });
});

test.each([['{"adrRows":[]}'], ['```json\n{"adrRows":[]}\n```'], ['{"opinion":"깨진 답']])('첫 의견 답에 의견이 없으면 JSON을 의견으로 저장하지 않고 대체 경로로 넘긴다: %s', async (reply) => {
  const output = await runLongEmrPipeline({
    rawEmr: [NURSING, ORDERS, filler(9_000)].join('\n\n'), caseId: 'opinion_missing', reportConfig: DEFAULT_REPORT_CONFIG, skipLiterature: true,
    callAi: async (_prompt, { stage }) => (stage === 'map' ? '{"timeline":[]}' : stage === 'extract' ? '{"adrRows":[],"suspectRows":[],"concomRows":[]}' : reply),
  });
  expect(output.opinion).toBe('');
  expect(output.error).toContain('검토의견이 없습니다');
});

test('수식 안에 따옴표가 있어도 두 읽기 경로 모두 명령을 보존한다', () => {
  const broken = '{"opinion":"$\\mu$ $\\text{\\"단위\\"}$","detail":"5$\\n둘째 줄"}';
  expect(() => JSON.parse(broken) as unknown).toThrow();
  const expected = { opinion: '$\\mu$ $\\text{"단위"}$', detail: '5$\n둘째 줄' };
  expect(extractJsonFromReply(broken)).toEqual(expected);
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${broken}\n\`\`\``);
  expect(parsed.ok && [parsed.data.opinion, parsed.data.detail]).toEqual([expected.opinion, expected.detail]);
});

test('화폐 금액 사이의 줄바꿈은 보존하고 수식 명령만 이스케이프한다', () => {
  const broken = '{"opinion":"가격 $100\\nnext $200\\n$2\\times 10^3$ $\\mu$g"}';
  expect(() => JSON.parse(broken) as unknown).toThrow();
  const expected = { opinion: '가격 $100\nnext $200\n$2\\times 10^3$ $\\mu$g' };
  expect(extractJsonFromReply(broken)).toEqual(expected);
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${broken}\n\`\`\``);
  expect(parsed.ok && parsed.data.opinion).toBe(expected.opinion);
});

describe('원문을 통째로 보여 줄 상한은 실제로 부를 AI에 맞춘다', () => {
  const middle = Math.round((WHOLE_SOURCE_MAX_CHARS + WHOLE_SOURCE_MAX_CHARS_REMOTE) / 2);
  const local = { id: 'ollamaLocal', label: '', category: 'ollama', installed: true, available: true, detail: '', models: ['synthetic:8b'] };
  test.each([
    ['외부 API', { provider: 'openAiApi', model: 'synthetic' }, [], middle, true],
    ['외부 API의 상한을 넘는 원문', { provider: 'openAiApi', model: 'synthetic' }, [], WHOLE_SOURCE_MAX_CHARS_REMOTE + 4_000, false],
    ['로컬 Ollama', { provider: 'ollamaLocal', model: 'synthetic:8b' }, [], middle, false],
    ['로컬 Ollama로 부르는 클라우드 모델', { provider: 'ollamaLocal', model: 'synthetic:31b-cloud' }, [], middle, true],
    ['사용자 지정 서버', { provider: 'customOpenAi', model: 'synthetic' }, [], middle, false],
    ['자동 선택이 로컬로 정해질 때', { provider: 'auto', model: '' }, [local], middle, false],
    ['자동 선택을 아직 모를 때', { provider: 'auto', model: '' }, [], middle, false],
  ])('%s', async (label, llmConfig, providerStatuses, length, whole) => {
    // filler는 요청한 길이보다 조금 길거나 짧아, 필요한 길이로 자른다.
    const raw = [NURSING, ORDERS, filler(length * 2)].join('\n\n').slice(0, length);
    const sent: string[] = [];
    await callReviewAi({
      working: { ...createBlankCase(), id: `whole_source_${label}`, isBlank: false, rawEmr: raw, detail: raw },
      userPrompt: '리뷰해 주세요.', reportConfig: DEFAULT_REPORT_CONFIG, caseRules: [], policy: 'clinical', skipLiterature: true,
      userRefs: [], pathBCases: [], evidence: [], confirmedAnswers: [], llmConfig: { ...llmConfig, reasoningEffort: 'auto' }, providerStatuses,
      signal: new AbortController().signal, reportProgress: () => undefined, onAttempt: () => undefined,
      sendChatRequest: async ({ userPrompt }: { userPrompt: string }) => {
        sent.push(userPrompt);
        const reply = sent.length === 1 || userPrompt.includes('"timeline"') ? '{"timeline":[]}' : '{"adrRows":[],"suspectRows":[],"concomRows":[],"questions":[],"opinion":"합성 의견입니다."}';
        return { ok: true, data: { reply, providerUsed: 'test', phiMasked: false } };
      },
      callAiWithAdrJsonRetry: async () => ({ live: { ok: false, offlinePreview: false, error: '대체 경로' }, parsed: null }),
    } as unknown as ReviewAiCallOptions);
    expect(sent.some((prompt) => prompt.includes('[원문 전체]'))).toBe(whole);
    expect(sent.filter((prompt) => prompt.includes('"timeline"')).length === 1).toBe(whole);
  });
});

test('사건표(map) 단계에서 예외가 나면 미처리 오류 대신 실패 결과를 돌려준다', async () => {
  const raw = [NURSING, ORDERS, filler(12_500)].join('\n\n');
  const output = await runLongEmrPipeline({
    rawEmr: raw, caseId: 'opinion_timeline_map_error', reportConfig: DEFAULT_REPORT_CONFIG, skipLiterature: true,
    callAi: async (_prompt, { stage }) => {
      if (stage === 'map') throw new Error('사건표 호출 실패');
      return '{}';
    },
  });
  expect(output.ok).toBe(false);
  expect(output.error).toContain('사건표 호출 실패');
  expect(output.mapCalls).toBe(1);
});

test('32,000자를 넘는 원문에서도 검증된 환자 진단·진료과를 의견 단계에 넘기고 근거 없는 체중은 뺀다', async () => {
  const raw = [NURSING, ORDERS, filler(WHOLE_SOURCE_MAX_CHARS + 4_000)].join('\n\n');
  const doc = indexEmrLocal(raw, 'opinion_timeline_patient');
  const id = (text: string) => doc.spans.find((span) => span.rawExcerpt.includes(text))!.spanId;
  let opinionPrompt = '';
  const output = await runLongEmrPipeline({
    rawEmr: raw, caseId: 'opinion_timeline_patient', reportConfig: DEFAULT_REPORT_CONFIG, doc, skipLiterature: true,
    callAi: async (prompt, { stage }) => {
      if (stage === 'map') return JSON.stringify({ timeline: [] });
      if (stage === 'extract') {
        return JSON.stringify({
          patient: { dept: '정형외과', dx: '합성 진단명', weight: '99kg' },
          concomRows: [], questions: [],
          adrRows: [{ term: '오심', startDate: '2026-12-03', sae: '비중대', evidenceSpans: [{ spanId: id('메스꺼워'), quote: '메스꺼워 식사를 남겼다고 함.' }] }],
          suspectRows: [{ drug: '합성약 A', startDate: '2026-12-03', evidenceSpans: [{ spanId: id('합성약 A'), quote: '합성약 A 50mg inj' }] }],
        });
      }
      opinionPrompt = prompt;
      return '{"opinion":"합성 의견입니다.","causality":{"who":"Possible","pairs":[]}}';
    },
  });
  expect(output.ok).toBe(true);
  expect(opinionPrompt).not.toContain('[원문 전체]');
  const verifiedSection = opinionPrompt.split('[검증된 표]')[1]?.split('\n\n')[0] ?? '';
  expect(verifiedSection).not.toContain('합성 진단명');
  expect(opinionPrompt).toContain('[환자·진단 추출 정보 — 원문과 다르면 원문 우선]');
  expect(opinionPrompt).toContain('"dept":"정형외과"');
  expect(opinionPrompt).toContain('"dx":"합성 진단명"');
  expect(opinionPrompt).toContain('"weight":"99kg"');
  expect(output.violations.some((v) => v.message.includes('99kg'))).toBe(true);
});

test('사건 하나를 잘못 적어 JSON이 깨져도 나머지 사건은 남긴다', async () => {
  const source = `${NURSING}\n\n${ORDERS}`;
  const broken = '```json\n{"timeline":[{"time":"2026-12-03 14:25","event":"오심","quote":"메스꺼워 식사를 남겼다고 함"},{"time":"2026-12-03","event":"검사","quote":"TTE", "Carotid US"},{"time":"2026-12-03 16:00","event":"첫 투여","quote":"합성약 A 50mg inj"}]}\n```';
  const events = await collectEventTimeline({ sentText: source, wholeSource: true, callMap: async () => broken, extractJson: extractJsonFromReply });
  expect(events.map((item) => item.event)).toEqual(['오심', '첫 투여']);
});

describe('표와 의견에서 약 이름을 다르게 적은 평가', () => {
  const raw = [NURSING, ORDERS, '(2) 합성약 B 75mg tab 1 tab\tD0\t09:00/Y', filler(9_000)].join('\n\n');
  const doc = indexEmrLocal(raw, 'pair_names');
  const cite = (quote: string) => [{ spanId: doc.spans.find((span) => span.rawExcerpt.includes(quote))!.spanId, quote }];
  const evaluate = async (links: string[], aiPairs: Array<[string, string]>) => {
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: 'pair_names', reportConfig: DEFAULT_REPORT_CONFIG, doc, skipLiterature: true, enableChunkMap: false,
      callAi: async (_prompt, { stage }) => JSON.stringify(stage === 'opinion'
        ? { opinion: '합성 의견이다.', causality: { who: 'Possible', pairs: aiPairs.map(([drug, who]) => ({ term: '오심', drug, who })) } }
        : {
          concomRows: [], questions: [], pairEvals: links.map((drug) => ({ term: '오심', drug })),
          adrRows: [{ term: '오심', startDate: '2026-12-03', evidenceSpans: cite('메스꺼워 식사를 남겼다고 함.') }],
          suspectRows: [{ drug: '합성약 A 50mg inj (성분가)', evidenceSpans: cite('합성약 A 50mg inj') }, { drug: '합성약 B 75mg tab (성분나)', evidenceSpans: cite('합성약 B 75mg tab') }],
        }),
    });
    return buildParsedReview(output)?.data.causality?.pairs?.map((pair) => [pair.drug, pair.who]);
  };

  test('의심약이 둘이어도 짧은 이름의 연결에 AI 평가를 채우고 빈 평가를 남기지 않는다', async () => {
    expect(await evaluate(['합성약 A', '합성약 B'], [['합성약 A 50mg inj (성분가)', 'Unlikely'], ['합성약 B 75mg tab (성분나)', 'Possible']])).toEqual([['합성약 A 50mg inj (성분가)', 'Unlikely'], ['합성약 B 75mg tab (성분나)', 'Possible']]);
  });

  test('이름이나 함량이 다른 약의 평가를 가져오지 않는다', async () => {
    const pairs = await evaluate(['합성약 A 50mg', '합성약 B'], [['합성약 A 100mg', 'Unlikely'], ['합성약 C', 'Certain']]);
    expect(pairs?.filter(([drug]) => ['합성약 A 50mg', '합성약 B'].includes(String(drug))).every(([, who]) => who !== 'Unlikely' && who !== 'Certain')).toBe(true);
  });
});

describe('클라우드 사건표 제한 병렬 수집과 Step A 스키마 생략', () => {
  test('concurrency: 2로 최대 2개까지 동시 실행하고 오류 시 새 청크 시작을 멈춘다', async () => {
    const raw = Array.from({ length: 3 }, (_, idx) => `기록 ${idx + 1}\n2026-12-0${idx + 1} 10:00 사건${idx + 1} 발생.\n${filler(10_000)}`).join('\n\n');
    let active = 0;
    let maxActive = 0;
    const seen: string[] = [];
    const resolvers: Array<(value: string) => void> = [];
    const promise = collectEventTimeline({
      sentText: raw,
      wholeSource: false,
      concurrency: 2,
      extractJson: extractJsonFromReply,
      callMap: (prompt) => new Promise<string>((resolve) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        seen.push(prompt.slice(0, 60));
        resolvers.push((value) => {
          active -= 1;
          resolve(value);
        });
      }),
    });
    expect(maxActive).toBe(2);
    expect(resolvers).toHaveLength(2);
    resolvers[1]('{"timeline":[{"time":"2026-12-02 10:00","event":"사건2","quote":"사건2 발생."}]}');
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvers).toHaveLength(3);
    resolvers[0]('{"timeline":[{"time":"2026-12-01 10:00","event":"사건1","quote":"사건1 발생."}]}');
    resolvers[2]('{"timeline":[{"time":"2026-12-03 10:00","event":"사건3","quote":"사건3 발생."}]}');
    const events = await promise;
    expect(events.map((item) => item.event)).toEqual(['사건1', '사건2', '사건3']);
    expect(seen).toHaveLength(3);

    let errorCalls = 0;
    await expect(collectEventTimeline({
      sentText: raw,
      wholeSource: false,
      concurrency: 2,
      extractJson: extractJsonFromReply,
      callMap: async () => {
        errorCalls += 1;
        if (errorCalls === 1) throw new Error('청크 오류');
        // 두 번째 청크가 끝나지 않아도 첫 오류는 즉시 반환해야 한다.
        return new Promise<string>(() => {});
      },
    })).rejects.toThrow('청크 오류');
    expect(errorCalls).toBe(2);
  });

  test('buildStepAPrompt와 runLongEmrPipeline은 wholeSource일 때 미사용 clinicalReasoning을 생략한다', async () => {
    expect(buildTimelinePrompt({ chunkId: 'C001', index: 0, charStart: 0, charEnd: 4, text: '합성기록' }, 1)).toContain('중간 생략(..., …) 없이');
    expect(buildStepAPrompt({ spans: [] })).toContain('"clinicalReasoning"');
    expect(buildStepAPrompt({ spans: [], includeClinicalReasoning: false })).not.toContain('"clinicalReasoning"');
    expect(buildStepAPrompt({ spans: [], includeClinicalReasoning: false })).not.toContain('clinicalReasoning과');

    const askStepAPrompt = async (raw: string) => {
      let captured = '';
      await runLongEmrPipeline({
        rawEmr: raw,
        caseId: 'step_a_reasoning_toggle',
        reportConfig: DEFAULT_REPORT_CONFIG,
        skipLiterature: true,
        enableChunkMap: false,
        callAi: async (prompt, { stage }) => {
          if (stage === 'extract') {
            captured = prompt;
            return '{"adrRows":[],"suspectRows":[],"concomRows":[],"questions":[]}';
          }
          return '{"opinion":"합성 의견입니다.","causality":{"who":"Possible","pairs":[]}}';
        },
      });
      return captured;
    };

    const shortWhole = await askStepAPrompt([NURSING, ORDERS, filler(9_000)].join('\n\n'));
    const ultraLong = await askStepAPrompt([NURSING, ORDERS, filler(WHOLE_SOURCE_MAX_CHARS + 4_000)].join('\n\n'));
    expect(shortWhole).not.toContain('"clinicalReasoning"');
    expect(ultraLong).toContain('"clinicalReasoning"');
  });
});
