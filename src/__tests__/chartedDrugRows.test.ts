import { act } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { indexEmrLocal, saveEmrIndexLocal } from '../domain/emrIndex';
import type { AdrCase } from '../types/adr';
import { hyphenateCompactDate } from '../utils/dateValidation';
import { FAST_PATH_MAX_CHARS } from '../utils/promptStages';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { excludeSpan } from './support/excludeSpan';
import { setupWithStatefulChat } from './support/useAiWorkflowHarness';

/** 긴 입원 차트에서 AI가 찾은 약을 앱이 근거 없이 지우지 않는다. 원문은 모두 합성이다. */
const ORDERS = [
  '2026-12-03 09:00 입원경과 작성과: 소화기내과',
  '정규 오더',
  '합성약 K 100mg hold d/t 시술',
  '(1) 합성약 A 40mg inj 1 via [MIV] 1일 2회 12시간마다 주사하세요',
  '(2) 합성약 B 25mg tab 1 tab [P.O] 1일 1회 아침 식전에 복용하세요',
].join('\n');
const NURSING = [
  '2026-12-04 13:10 간호기록 작성과: 간호부',
  '합성약 A 투약 중 가려움증 호소함. 의사 확인 후 합성약 A 중단함.',
  '합성약 E 5mg 환자가 복용 거부함.',
].join('\n');
const routine = (year: number, visits: number) => Array.from({ length: visits }, (_, index) => [
  `${year}-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과`,
  'S) 특별한 불편 없음. 식사와 수면 양호함. 규칙적으로 걷기 운동 중.',
  'A) 혈압 조절 양호.',
  'P) 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.',
].join('\n'));

describe.each([['짧은 원문', 5], ['긴 원문', 40]])('%s', (_label, visits) => {
  test('원문 길이가 해당 경로를 탄다', () => expect(SOURCE.length > FAST_PATH_MAX_CHARS).toBe(visits === 40));

  const SOURCE = [...routine(2024, visits), ORDERS, NURSING, ...routine(2023, visits)].join('\n\n');
  const spans = indexEmrLocal(SOURCE, 'charted').spans;
  const cite = (quote: string, spanId = spans.find((span) => span.rawExcerpt.includes(quote))?.spanId) => {
    if (!spanId) throw new Error(`합성 원문에 없는 문구: ${quote}`);
    return { spanId, quote };
  };
  const wrongSpan = spans.find((span) => span.rawExcerpt.includes('특별한 불편 없음'))!.spanId;

  async function review(tables: { suspectRows?: object[]; concomRows?: object[] }) {
    const working: AdrCase = { ...createBlankCase(), id: 'charted', isBlank: false, detail: SOURCE, rawEmr: SOURCE };
    const reply = {
      opinion: '합성약 A 투여 중 가려움증이 발생하였다.', concomRows: [],
      adrRows: [{ term: '가려움증', startDate: '2026-12-04', outcome: '알 수 없음', sae: '비중대', evidenceSpans: [cite('합성약 A 투약 중 가려움증 호소함')] }],
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [cite('합성약 A 투약 중 가려움증 호소함')] }],
      ...tables,
    };
    let repairs = 0;
    const result = await runReview(working, async ({ systemPrompt, userPrompt }) => {
      if (`${systemPrompt}${userPrompt}`.includes('국소 수리기')) repairs += 1;
      return `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``;
    });
    if (!result) throw new Error('답변을 읽지 못했습니다.');
    const v1 = result.violations.filter((item) => item.code === 'V1');
    return {
      suspects: result.final.suspectRows.map((row) => row.drug), concoms: result.final.concomRows.map((row) => row.drug),
      refs: result.final.suspectRows.flatMap((row) => row.evidenceSpans ?? []), v1, repairs,
    };
  }
  const drug = (name: string, ...evidenceSpans: object[]) => ({ drug: name, evidenceSpans });

  describe('처방 목록에 적힌 약', () => {
    test('같은 문단의 다른 약에 hold가 적혀 있어도 의심약과 병용약을 지우지 않고 AI를 다시 부르지 않는다', async () => {
      const { suspects, concoms, v1, repairs } = await review({
        suspectRows: [drug('합성약 A 40mg', cite('합성약 A 40mg inj 1 via [MIV]'))],
        concomRows: [drug('합성약 B 25mg', cite('합성약 B 25mg tab 1 tab')), drug('합성약 K 100mg', cite('합성약 K 100mg hold d/t 시술'))],
      });
      expect(suspects).toEqual(['합성약 A 40mg']);
      expect(concoms).toEqual(['합성약 B 25mg', '합성약 K 100mg']);
      expect(repairs).toBe(0);
      // 처방 줄만 인용한 약은 묻지 않고, 보류한 약만 한 건으로 묻는다.
      expect(v1).toHaveLength(1);
      expect(v1[0]).toMatchObject({ severity: 'warning' });
      expect(v1[0].message).toBe('원문을 확인해 주세요. 투약 여부: 합성약 K 100mg.');
    });

    test('투약 기록도 함께 인용했으면 안내하지 않는다', async () => {
      const { suspects, v1 } = await review({
        suspectRows: [drug('합성약 A 40mg', cite('합성약 A 40mg inj 1 via [MIV]'), cite('합성약 A 투약 중 가려움증 호소함'))],
      });
      expect(suspects).toEqual(['합성약 A 40mg']);
      expect(v1).toEqual([]);
    });

    test('복용을 거부했다고 적힌 약을 AI가 넣으면 지우지 않고 투약 여부를 묻는다', async () => {
      const { suspects, concoms, v1 } = await review({ concomRows: [drug('합성약 E 5mg', cite('합성약 E 5mg 환자가 복용 거부함'))] });
      expect(suspects).toEqual(['합성약 A']);
      expect(concoms).toEqual(['합성약 E 5mg']);
      expect(v1.map((item) => item.message)).toEqual(['원문을 확인해 주세요. 투약 여부: 합성약 E 5mg.']);
    });
  });

  describe('구간 번호가 틀린 인용', () => {
    const quote = '합성약 A 투약 중 가려움증 호소함';

    test('문구가 원문에 있으면 맞는 구간으로 바로잡고 행을 남긴다', async () => {
      const { suspects, refs, v1 } = await review({ suspectRows: [drug('합성약 A', cite(quote, wrongSpan))] });
      expect(suspects).toEqual(['합성약 A']);
      expect(refs).toEqual([cite(quote)]);
      expect(v1).toEqual([]);
    });

    test('줄바꿈을 빈칸으로 바꿔 옮긴 인용만 있어도 약을 지우지 않는다', async () => {
      const copied = '합성약 E 5mg 환자가 복용 거부함.';
      const { suspects, concoms, v1 } = await review({
        suspectRows: [drug('합성약 A 40mg', { spanId: wrongSpan, quote: '아침 식전에 복용하세요 (1) 합성약 A 40mg' }, { spanId: wrongSpan, quote: '합성약 K 100mg hold d/t 시술 (1) 합성약 A 40mg inj' })],
        concomRows: [drug('합성약 E 5mg', { spanId: wrongSpan, quote: `합성약 A 중단함.  ${copied}` })],
      });
      expect(suspects).toEqual(['합성약 A 40mg']);
      expect(concoms).toEqual(['합성약 E 5mg']);
      expect(v1.every((item) => item.severity === 'warning')).toBe(true);
    });

    test('인용 하나가 원문에 없어도 다른 인용이 맞으면 그 인용만 뺀다', async () => {
      const { suspects, refs } = await review({ suspectRows: [drug('합성약 A', cite(quote), { spanId: wrongSpan, quote: '합성약 A 매일 복용함' })] });
      expect(suspects).toEqual(['합성약 A']);
      expect(refs).toEqual([cite(quote)]);
    });

    test('원문에 있는 인용이 하나도 없는 약도 표에 남기고 확인 표시를 남긴다', async () => {
      const { concoms, v1 } = await review({ concomRows: [drug('합성약 Z', { spanId: wrongSpan, quote: '합성약 Z 매일 복용함' })] });
      expect(concoms).toEqual(['합성약 Z']);
      expect(v1.some((item) => item.severity === 'warning' && item.message.includes('인용 확인 필요'))).toBe(true);
    });
  });
});

test('확인 안내를 저장되는 리뷰 대화에도 남긴다', async () => {
  const curCase: AdrCase = { ...createBlankCase(), id: 'charted_chat', isBlank: false, detail: ORDERS, rawEmr: ORDERS };
  const [span] = indexEmrLocal(ORDERS, curCase.id).spans.filter((item) => item.rawExcerpt.includes('합성약 K 100mg hold'));
  const reply = `\`\`\`adr-update\n${JSON.stringify({
    opinion: '합성약 K와 가려움증의 관련성을 평가하였다.', adrRows: [{ term: '가려움증', outcome: '알 수 없음', sae: '비중대' }],
    suspectRows: [{ drug: '합성약 K', evidenceSpans: [{ spanId: span.spanId, quote: '합성약 K 100mg hold d/t 시술' }] }],
  })}\n\`\`\``;
  const live = { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: false } };
  const { result, chatThreadsRef } = setupWithStatefulChat({ curCase, getCaseById: () => curCase, callAiWithAdrJsonRetry: async () => ({ live, parsed: parseAdrUpdateResponse(reply) }) });
  await act(() => result.current.runReview());
  expect(JSON.stringify(chatThreadsRef.current)).toContain('원문을 확인해 주세요. 투약 여부: 합성약 K.');
});

test.each([['짧은 원문', 0], ['긴 원문', 40]])('%s: AI가 근거를 비워 보내도 앱이 고른 문단과 다르다며 약 이름과 용량을 지우지 않는다', async (_label, visits) => {
  const source = [
    ...routine(2024, visits),
    '2026-12-03 12:00 간호기록 작성과: 간호부\n합성약 A 2g 정맥 투약함. 합성약 E 5mg 환자가 복용 거부하여 투약하지 않음.',
    '2026-12-04 13:10 간호기록 작성과: 간호부\n합성약 A 투약 중 전신 발진 발생함. 의사 확인 후 합성약 A 중단함.',
    ...routine(2023, visits),
  ].join('\n\n');
  const reply = { opinion: '합성약 A 투여 후 발진이 발생하였다.', adrRows: [{ term: '전신 발진', startDate: '2026-12-04', outcome: '알 수 없음', sae: '비중대' }], suspectRows: [{ drug: '합성약 A 2g', dose: '2g', startDate: '2026-12-03' }] };
  const working: AdrCase = { ...createBlankCase(), id: 'charted_uncited', isBlank: false, detail: source, rawEmr: source };
  const result = await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``);
  expect(result?.final.suspectRows).toMatchObject([{ drug: '합성약 A 2g', dose: '2g' }]);
  expect(result?.violations.filter((item) => item.code === 'V3' || (item.code === 'V1' && item.severity === 'error'))).toEqual([]);
  // 화면에서 원문을 열어 볼 근거는 검증이 끝난 뒤에 붙인다.
  expect(result?.final.suspectRows[0].evidenceSpans?.length).toBeGreaterThan(0);
});

describe('활력징후나 부정 표현과 한 문단에 적힌 기록', () => {
  const note = '2026-12-04 09:00 간호기록 작성과: 간호부\nBP 120/80 HR 80. 합성정 10mg 복용 후 전신 발진 발생함. 호흡곤란 부인.';
  const source = [...routine(2024, 40), note, ...routine(2023, 40)].join('\n\n');
  const reply = { opinion: '합성정 복용 후 발진이 발생하였다.', adrRows: [{ term: '전신 발진', outcome: '알 수 없음', sae: '비중대' }], suspectRows: [{ drug: '합성정 10mg' }] };
  const reviewNote = async (id: string) => {
    let extraction = '';
    const result = await runReview({ ...createBlankCase(), id, isBlank: false, detail: source, rawEmr: source }, async ({ systemPrompt, userPrompt }) => {
      extraction ||= `${systemPrompt}${userPrompt}`.includes('임상약물감시 추출기') ? `${systemPrompt}${userPrompt}` : '';
      return `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``;
    });
    return { extraction, result };
  };

  test('긴 원문에서도 AI에게 보낸다', async () => {
    expect((await reviewNote('charted_sent')).extraction).toContain('합성정 10mg 복용 후 전신 발진 발생함.');
  });

  test('AI가 칸을 빠뜨리거나 null로 보내도 긴 원문용 검증을 건너뛰지 않는다', async () => {
    const partial = { opinion: '합성정 복용 후 발진이 발생하였다.', adrRows: [{ term: '전신 발진', outcome: null }], suspectRows: [{ drug: '합성정 10mg', startDate: null }], concomRows: [{ drug: '합성약 B', action: null }] };
    const output = await runLongEmrPipeline({ rawEmr: source, caseId: 'charted_partial', reportConfig: DEFAULT_REPORT_CONFIG, callAi: async () => JSON.stringify(partial) });
    expect(output.ok).toBe(true);
    expect(output.rows.adrRows).toMatchObject([{ term: '전신 발진', outcome: '', sae: '' }]);
    expect(output.rows.suspectRows).toMatchObject([{ drug: '합성정 10mg', startDate: '' }]);
  });

  test.each([['한 번에 읽고', 40], ['여러 번 나눠 읽고', 300]])('평가자가 제외한 문단은 %s 시작하는 리뷰의 어느 단계에서도 보내지 않는다', async (_label, visits) => {
    const long = [note, ...routine(2024, visits), note.replace('발진 발생함', '발진 지속됨'), ...routine(2023, visits)].join('\n\n');
    const id = `charted_excluded_${visits}`;
    const doc = indexEmrLocal(long, id);
    saveEmrIndexLocal(doc.spans.filter((item) => item.rawExcerpt.includes('합성정 10mg')).reduce((next, item) => excludeSpan(next, item.spanId), doc));
    const sent: string[] = [];
    await runReview({ ...createBlankCase(), id, isBlank: false, detail: long, rawEmr: long }, async ({ systemPrompt, userPrompt }) => {
      sent.push(`${systemPrompt}${userPrompt}`);
      return `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``;
    });
    expect(sent.filter((prompt) => prompt.includes('사건의 시각을 찾는 정리자')).length > 1).toBe(visits === 300);
    expect(sent.some((prompt) => prompt.includes('검토의견 합성기'))).toBe(true);
    for (const prompt of sent) expect(prompt).not.toMatch(/BP 120\/80 HR 80|호흡곤란 부인|2026-12-04 09:00/);
  });

  test('모든 문단을 제외하면 제외한 원문을 대신 보내지 않는다', async () => {
    const doc = indexEmrLocal(source, 'charted_all_excluded');
    const prompts: string[] = [];
    await runLongEmrPipeline({
      rawEmr: source, caseId: 'charted_all_excluded', reportConfig: DEFAULT_REPORT_CONFIG,
      doc: doc.spans.reduce((next, item) => excludeSpan(next, item.spanId), doc),
      callAi: async (prompt) => { prompts.push(prompt); return JSON.stringify(reply); },
    });
    for (const prompt of prompts) expect(prompt).not.toMatch(/호흡곤란 부인|규칙적으로 걷기 운동/);
  });

  test('AI가 숫자로 보낸 용량과 날짜를 버리지 않고, 읽을 수 없는 형식은 빈칸으로 둔다', async () => {
    const typed = {
      opinion: '합성정 복용 후 발진이 발생하였다.', adrRows: [{ term: '전신 발진', startDate: 2026, sae: ['비중대'] }],
      suspectRows: [{ drug: '합성정', dose: 10, doseNote: 'mg', freq: 1, interval: 1 }], concomRows: [{ drug: '합성약 B', dose: 2, note: false }],
    };
    const output = await runLongEmrPipeline({ rawEmr: source, caseId: 'charted_typed', reportConfig: DEFAULT_REPORT_CONFIG, callAi: async () => JSON.stringify(typed) });
    expect(output.ok).toBe(true);
    expect(output.rows.adrRows).toMatchObject([{ startDate: '2026', sae: '' }]);
    expect(output.rows.concomRows).toMatchObject([{ dose: '2', note: '' }]);
    const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(typed)}\n\`\`\``);
    expect(parsed.ok && parsed.data.suspectRows).toMatchObject([{ dose: '10', freq: '1', interval: '1' }]);
    expect(parsed.ok && parsed.data.adrRows).toMatchObject([{ startDate: '2026' }]);
    // 붙여 쓴 날짜는 읽을 수 있게 바꾸고, 정확한 값을 알 수 없는 큰 숫자는 넣지 않는다.
    for (const [written, read] of [['26.03.05', '2026-03-05'], ['26-3-5', '2026-03-05'], ['98/12/01', '1998-12-01'], ['03/05/26', '03/05/26'], ['12.04.26', '12.04.26'], ['2020.03.05', '2020.03.05'], ['26.13.05', '26.13.05'], ['03/05/2026', '03/05/2026'], ['26년 3월 5일', '26년 3월 5일'], ['3/5', '3/5'], ['26.03.05~26.03.09', '26.03.05~26.03.09']]) {
      expect(hyphenateCompactDate(written)).toBe(read);
    }
    const odd = parseAdrUpdateResponse('```adr-update\n{"suspectRows":[{"drug":"합성정","lot":9007199254740993,"startDate":20261204,"endDate":"20261231"},{"drug":"합성약 C","startDate":20261399}]}\n```');
    expect(odd.ok && odd.data.suspectRows).toMatchObject([{ lot: '', startDate: '2026-12-04', endDate: '2026-12-31' }, { startDate: '20261399' }]);
  });

  test('평가자가 제외한 문단은 보내지 않지만, 거기에만 적힌 약과 이상반응을 지우지는 않는다', async () => {
    const doc = indexEmrLocal(source, 'charted_excluded');
    const span = doc.spans.find((item) => item.rawExcerpt.includes('합성정 10mg'))!;
    saveEmrIndexLocal(excludeSpan(doc, span.spanId));
    const { extraction, result } = await reviewNote('charted_excluded');
    expect(extraction).not.toContain('합성정 10mg');
    expect(result?.final.suspectRows.map((row) => row.drug)).toEqual(['합성정 10mg']);
    expect(result?.final.adrRows.map((row) => row.term)).toEqual(['전신 발진']);
    expect(result?.violations.filter((item) => item.code === 'V1' && item.severity === 'error')).toEqual([]);
  });
});
