import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';

/** 기록에 실제로 적힌 시간 역전은 추출 오류가 아니다. AI에게 고치라고 하면 의심약을 지운다. */
const SOURCE = '피부과 2026-03-05\n3/1부터 팔에 붉은 반점이 있었음. 3/3 감기로 합성약 A 500mg 1일 3회 복용 시작.\n합성약 A 3/5 중단. 3/4부터 합성약 B 5mg 1일 1회 복용.\n피부과 2026-03-12\n반점 없어짐.';
const LONG = Array.from({ length: 90 }, (_, index) => `2024-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중임.\n저염식과 운동을 지속하도록 설명함. 다음 방문 안내함.`).join('\n\n');
const row = (drug: string, over: object) => ({ drug, kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', ...over });

describe.each([['짧은 원문', ''], ['긴 원문', `${LONG}\n\n`]])('%s', (_label, prefix) => {
  test('발현보다 늦게 시작한 의심약과 병용약을 지우지 않고 평가자에게 확인을 부탁한다', async () => {
    const repairs: string[] = [];
    const tables = {
      adrRows: [{ term: '반점', startDate: '2026-03-01', endDate: '2026-03-12', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [] }],
      suspectRows: [row('합성약 A', { doseNote: '500mg', startDate: '2026-03-03', endDate: '2026-03-05' })],
      concomRows: [row('합성약 B', { doseNote: '5mg', startDate: '2026-03-04' })],
    };
    const source = prefix + SOURCE;
    const result = await runReview({ ...createBlankCase(), id: `reversed_${prefix.length}`, isBlank: false, detail: source, rawEmr: source }, async ({ systemPrompt, userPrompt }) => {
      const prompt = `${systemPrompt}\n${userPrompt}`;
      if (prompt.includes('국소 수리기')) { repairs.push(prompt); return JSON.stringify({ ...tables, suspectRows: [], concomRows: [] }); }
      const spanId = prompt.match(/\[?(S\d{4,})\]?[^\n]*3\/1부터/)?.[1];
      const cite = <T extends object>(items: T[], quote: string) => items.map((item) => ({ ...item, evidenceSpans: spanId ? [{ spanId, quote }] : [] }));
      const cited = { ...tables, adrRows: cite(tables.adrRows, '3/1부터 팔에 붉은 반점이 있었음.'), suspectRows: cite(tables.suspectRows, '합성약 A 500mg 1일 3회 복용 시작'), concomRows: cite(tables.concomRows, '합성약 B 5mg 1일 1회 복용') };
      return `\`\`\`adr-update\n${JSON.stringify({ ...cited, edits: [], questions: [], opinion: '합성약 A 복용 전에 반점이 먼저 나타났다.', causality: { who: 'Unlikely (가능성 적음)', pairs: [{ term: '반점', drug: '합성약 A', who: 'Unlikely (가능성 적음)' }] } })}\n\`\`\``;
    });
    expect(result?.final.suspectRows.map((item) => item.drug)).toEqual(['합성약 A']);
    expect(result?.final.concomRows.map((item) => item.drug)).toEqual(['합성약 B']);
    expect(repairs.filter((prompt) => prompt.includes('시간 역전') || prompt.includes('병용약으로 볼 수 없'))).toEqual([]);
    expect(result?.violations.filter((item) => item.code === 'V2').map((item) => item.message).join('\n')).toContain('시간 역전');
  });
});
