import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { FAST_PATH_MAX_CHARS } from '../utils/promptStages';

/** 기록에 있는 중단일은 지우지 않고, 외래에서 처방이 바뀐 날을 종료일로 적은 경우만 비운다. 원문은 모두 합성이다. */
const visit = (date: string, note: string, orders: string[]) => [
  `외래경과     작성과: 심장내과  (${date})`, '', note, '', '정규 오더 >', ...orders.map((order, index) => `  (${index + 1}) ${order}`), '',
].join('\n');
const FIRST = visit('2026-11-03', '고지혈증으로 약 시작.', ['Synstatin 20mg tab (synvastatin) 1 tab [P.O] 1일 1회']);
const LATER = '11월 20일경부터 근육통 있음.';
const NEXT = ['Lipizet 10mg tab 1 tab [P.O] 1일 1회'];
const WARD = [
  '2026-12-03 09:00 입원경과 작성과: 감염내과\n정규 오더\n(1) 합성약 A 2g inj 1일 1회 정맥 주사',
  '2026-12-04 13:10 간호기록 작성과: 간호부\n합성약 A 투약 중 근육통 발생함. 의사 확인 후 합성약 A 중단함.',
].join('\n\n');
const PROCEDURE = '2026-12-08 시술기록 작성과: 소화기내과\n정규 오더\n(1) 합성약 M 3mg inj\n시술 전 합성약 M 3mg 정맥 투여함. 시술 후 근육통 호소함.';
const padding = (year: number) => Array.from({ length: 45 }, (_, index) => `${year}-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중임.\n저염식과 운동을 지속하도록 설명함. 다음 방문 안내함.`).join('\n\n');

async function review(note: string, drug: string, endDate: string, long: boolean) {
  const source = long ? [padding(2024), note, padding(2022)].join('\n\n') : note;
  expect(source.length > FAST_PATH_MAX_CHARS).toBe(long);
  const reply = {
    opinion: `${drug} 투여 후 근육통이 발생하였다.`, adrRows: [{ term: '근육통', outcome: '알 수 없음', sae: '비중대' }],
    suspectRows: [{ drug, startDate: '', endDate }], concomRows: [],
  };
  const prompts: string[] = [];
  const result = await runReview({ ...createBlankCase(), id: `stop_${drug}_${endDate}_${long}`, isBlank: false, detail: source, rawEmr: source }, async ({ systemPrompt, userPrompt }) => {
    prompts.push(`${systemPrompt}\n${userPrompt}`);
    return `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``;
  });
  return { prompts, endDate: result?.final.suspectRows[0]?.endDate, v2: result?.violations.filter((item) => item.code === 'V2').map((item) => item.message) };
}

describe.each([['짧은 원문', false], ['긴 원문', true]])('%s', (_label, long) => {
  test.each([
    ['입원 간호기록의 머리글 날짜에 중단', WARD, '합성약 A', '2026-12-04'],
    ['시술 당일 한 번 투여', PROCEDURE, '합성약 M', '2026-12-08'],
    ['외래 방문 기록에 중단', [FIRST, visit('2026-12-01', `${LATER}\n오늘까지 Synstatin 복용하고 중단하기로 함.`, NEXT)].join('\n'), 'Synstatin 20mg', '2026-12-01'],
    ['외래 방문 기록에 약 이름 없이 중단', [FIRST, visit('2026-12-01', `${LATER}\n기존 약 중단하고 다른 약으로 변경함.`, NEXT)].join('\n'), 'Synstatin 20mg', '2026-12-01'],
    ['방문 사이에 환자가 스스로 중단', [FIRST, visit('2026-12-01', `${LATER}\n환자가 11월 25일에 약을 끊었다고 함.`, NEXT)].join('\n'), 'Synstatin 20mg', '2026-11-25'],
  ])('%s: 종료일을 지우거나 의심하지 않는다', async (_case, note, drug, endDate) => {
    expect(await review(note, drug, endDate, long)).toMatchObject({ endDate, v2: [] });
  });

  test.each([
    ['다른 약으로 바뀐 날', NEXT, 'Synstatin 20mg'],
    ['처방에서 빠지기만 한 날', [], 'Synstatin 20mg'],
    ['성분명으로 적은 약이 바뀐 날', NEXT, 'synvastatin'],
  ])('%s을 종료일로 적으면 비우고 알린다', async (_case, orders, drug) => {
    const note = [FIRST, visit('2026-12-01', `${LATER}\n주의: 근육통 심해지면 약 중단하도록 설명함.`, orders)].join('\n');
    const result = await review(note, drug, '2026-12-01', long);
    expect(result.endDate).toBe('');
    expect(result.v2).toEqual([expect.stringContaining(`처방이 바뀐 날(2026-12-01)을 '${drug}'의 종료일로`)]);
  });

  test('처방 변경일을 종료일로 추정하지 말라고 AI에게 먼저 알려 준다', async () => {
    const { prompts } = await review(WARD, '합성약 A', '2026-12-04', long);
    expect(prompts[0]).toContain('외래 처방 변경일을 실제 마지막 복용일로 추정하지 않는다.');
  });
});
