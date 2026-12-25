import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex';
import { buildTimelineFromCase } from '../domain/timeline';
import { verifyFullTemporalGuard } from '../domain/verification/temporalGuard';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { DETAIL_H1_RULES } from '../utils/detailDistill';
import { WHOLE_SOURCE_MAX_CHARS } from '../utils/promptStages';
import { formatTimeline, normalizeTimeline } from '../workspace/ai/eventTimeline';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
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
  expect(opinionPrompt).not.toContain('99kg');
});

test('32,000자 초과 원문은 Step A 임상 근거 메모와 인용 스팬을 의견 단계에 보강하고, 32,000자 이하에서는 중복하지 않는다', async () => {
  const extraSpanText = '수술기록 EBL 950 cc 출혈 확인됨.';
  const runCase = async (fillerLen: number) => {
    const raw = [NURSING, ORDERS, extraSpanText, filler(fillerLen)].join('\n\n');
    const doc = indexEmrLocal(raw, `opinion_timeline_ctx_${fillerLen}`);
    const id = (text: string) => doc.spans.find((span) => span.rawExcerpt.includes(text))!.spanId;
    let opinionPrompt = '';
    const output = await runLongEmrPipeline({
      rawEmr: raw, caseId: `opinion_timeline_ctx_${fillerLen}`, reportConfig: DEFAULT_REPORT_CONFIG, doc, skipLiterature: true,
      callAi: async (prompt, { stage }) => {
        if (stage === 'map') return JSON.stringify({ timeline: [] });
        if (stage === 'extract') {
          return JSON.stringify({
            concomRows: [], questions: [],
            clinicalReasoning: { alternatives: '수술 중 EBL 950 cc 실혈 가능성' },
            adrRows: [{ term: '오심', startDate: '2026-12-03', sae: '비중대', evidenceSpans: [{ spanId: id('메스꺼워'), quote: '메스꺼워 식사를 남겼다고 함.' }, { spanId: id('EBL 950 cc'), quote: extraSpanText }] }],
            suspectRows: [{ drug: '합성약 A', startDate: '2026-12-03', evidenceSpans: [{ spanId: id('합성약 A'), quote: '합성약 A 50mg inj' }] }],
          });
        }
        opinionPrompt = prompt;
        return '{"opinion":"합성 의견입니다.","causality":{"who":"Possible","pairs":[]}}';
      },
    });
    expect(output.ok).toBe(true);
    return opinionPrompt;
  };
  const overPrompt = await runCase(WHOLE_SOURCE_MAX_CHARS + 4_000);
  expect(overPrompt).toContain('[Step A 임상 근거 메모');
  expect(overPrompt).toContain('수술 중 EBL 950 cc 실혈 가능성');
  expect(overPrompt).toContain('[Step A 인용 원문 스팬]');
  expect(overPrompt).toContain(extraSpanText);
  const shortPrompt = await runCase(12_500);
  expect(shortPrompt).not.toContain('[Step A 임상 근거 메모');
  expect(shortPrompt).not.toContain('[Step A 인용 원문 스팬]');
});

test('상세내용·장문 리뷰·단문 리뷰 지침은 의료진 실명 비노출과 내부 검수 문구 금지를 포함한다', async () => {
  expect(DETAIL_H1_RULES).toContain('의료진 실명은 쓰지 않고');
  const raw = [NURSING, ORDERS, filler(12_500)].join('\n\n');
  let stepCPrompt = '';
  await runLongEmrPipeline({
    rawEmr: raw, caseId: 'opinion_timeline_style', reportConfig: DEFAULT_REPORT_CONFIG, skipLiterature: true,
    callAi: async (prompt, { stage }) => {
      if (stage === 'map') return '{"timeline":[]}';
      if (stage === 'extract') return '{"adrRows":[],"suspectRows":[],"concomRows":[],"questions":[]}';
      stepCPrompt = prompt;
      return '{"opinion":"합성 의견입니다.","causality":{"who":"Unassessable","pairs":[]}}';
    },
  });
  expect(stepCPrompt).toContain('내부 검수 문구');
  expect(stepCPrompt).toContain('실명은 쓰지 않는다');
  const chatPrompt = buildReportSystemPrompt({
    history: '',
    scope: 'review',
    curCase: { ...createBlankCase(), isBlank: false, rawEmr: raw.slice(0, 500) },
    reportConfig: DEFAULT_REPORT_CONFIG,
    reportRules: [],
    policy: 'clinical',
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
  });
  expect(chatPrompt).toContain('내부 검수 문구');
  expect(chatPrompt).toContain('실명은 쓰지 않는다');
});
