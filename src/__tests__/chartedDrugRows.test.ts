import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex';
import type { AdrCase } from '../types/adr';
import { FAST_PATH_MAX_CHARS } from '../utils/promptStages';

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
].join('\n');
const PLAN = ['2026-12-05 10:00 외래경과 작성과: 소화기내과', '합성약 D 5mg 다음 방문일 시행 예정'].join('\n');
const routine = (year: number, visits: number) => Array.from({ length: visits }, (_, index) => [
  `${year}-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과`,
  'S) 특별한 불편 없음. 식사와 수면 양호함. 규칙적으로 걷기 운동 중.',
  'A) 혈압 조절 양호.',
  'P) 저염식과 운동 지속하도록 설명함. 다음 정기 방문 안내함.',
].join('\n'));

describe.each([['짧은 원문', 5], ['긴 원문', 40]])('%s', (_label, visits) => {
  test('원문 길이가 해당 경로를 탄다', () => expect(SOURCE.length > FAST_PATH_MAX_CHARS).toBe(visits === 40));

  const SOURCE = [...routine(2024, visits), ORDERS, NURSING, PLAN, ...routine(2023, visits)].join('\n\n');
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
      // 약마다 따로 알리지 않고 한 건으로 모은다. 다른 약의 hold를 A와 B의 기록으로 적지 않는다.
      expect(v1).toHaveLength(1);
      expect(v1[0]).toMatchObject({ severity: 'warning' });
      expect(v1[0].message).toContain('보류로 적힌 약: 합성약 K 100mg.');
      expect(v1[0].message).toContain('처방만 인용된 약: 합성약 A 40mg, 합성약 B 25mg.');
    });

    test('투약 기록도 함께 인용했으면 안내하지 않는다', async () => {
      const { suspects, v1 } = await review({
        suspectRows: [drug('합성약 A 40mg', cite('합성약 A 40mg inj 1 via [MIV]'), cite('합성약 A 투약 중 가려움증 호소함'))],
      });
      expect(suspects).toEqual(['합성약 A 40mg']);
      expect(v1).toEqual([]);
    });

    test('앞으로 쓸 예정이라고만 적힌 약은 지금처럼 투여한 약으로 올리지 않는다', async () => {
      const { suspects, concoms } = await review({ concomRows: [drug('합성약 D 5mg', cite('합성약 D 5mg 다음 방문일 시행 예정'))] });
      expect(suspects).toEqual(['합성약 A']);
      expect(concoms).toEqual([]);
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

    test('인용 하나가 원문에 없어도 다른 인용이 맞으면 그 인용만 뺀다', async () => {
      const { suspects, refs } = await review({ suspectRows: [drug('합성약 A', cite(quote), { spanId: wrongSpan, quote: '합성약 A 매일 복용함' })] });
      expect(suspects).toEqual(['합성약 A']);
      expect(refs).toEqual([cite(quote)]);
    });

    test('원문에 있는 인용이 하나도 없는 약은 지금처럼 표에 넣지 않는다', async () => {
      const { concoms } = await review({ concomRows: [drug('합성약 Z', { spanId: wrongSpan, quote: '합성약 Z 매일 복용함' })] });
      expect(concoms).toEqual([]);
    });
  });
});
