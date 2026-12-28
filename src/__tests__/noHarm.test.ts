import { describe, expect, test } from 'vitest';
import charts from '../../evals/no-harm/charts.json';
import replies from '../../evals/no-harm/replies.json';
import { scoreTables, type NoHarmChart, type Tables } from '../../evals/no-harm/score';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import { extractJsonFromReply } from '../workspace/ai/longEmrPipelineSupport';

/**
 * 앱에서 쓰는 모델이 합성 차트에 실제로 답한 내용을 AI 호출 없이 다시 처리한다.
 * AI가 맞게 답한 칸을 앱이 틀리게 만들면 실패한다. 규칙을 더할 때 이 목록을 줄이거나 기대값을 앱의 결과에 맞추지 않는다.
 */
const CHARTS = charts as unknown as NoHarmChart[];
const REPLIES = replies as Record<string, { short: string; longExtract: string; longOpinion: string }>;
const padding = (year: number) => Array.from({ length: 45 }, (_, index) => `${year}-0${(index % 9) + 1}-10 외래경과 작성과: 가정의학과\n${index}번째 정기 방문. 식사와 수면 양호하고 규칙적으로 걷기 운동 중임.\n저염식과 운동을 지속하도록 설명함. 다음 방문 안내함.`).join('\n\n');

describe.each(['short', 'long'] as const)('%s', (path) => {
  test.each(CHARTS)('$id $title: AI가 맞게 답한 칸을 앱이 틀리게 만들지 않는다', async (chart) => {
    const source = path === 'long' ? [padding(2022), chart.source, padding(2021)].join('\n\n') : chart.source;
    const { short, longExtract, longOpinion } = REPLIES[chart.id];
    const tables = path === 'long' ? longExtract : short;
    const result = await runReview({ ...createBlankCase(), id: `no_harm_${path}_${chart.id}`, isBlank: false, detail: source, rawEmr: source },
      async ({ systemPrompt, userPrompt }) => (`${systemPrompt}${userPrompt}`.includes('검토의견 합성기') ? longOpinion : tables));
    const reply = extractJsonFromReply<{ who?: string; causality?: { who?: string } }>(path === 'long' ? longOpinion : short);
    const answered = reply?.causality?.who ?? reply?.who;
    const before = scoreTables(chart, extractJsonFromReply<Tables>(tables)!, answered);
    const after = scoreTables(chart, result!.final, result!.final.evalSummary.who);
    expect(Object.keys(before).filter((cell) => before[cell] && !after[cell])).toEqual([]);
    expect(result!.final.opinion.trim()).not.toBe('');
    expect(result!.violations.filter((item) => item.details?.reason === 'date').map((item) => item.message)).toEqual([]);
  });
});
