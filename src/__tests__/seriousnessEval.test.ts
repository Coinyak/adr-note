import { describe, expect, test } from 'vitest';
import { runSeriousnessCase, scriptedModel, SERIOUSNESS_CASES, sourceOf, type AskModel } from '../../evals/seriousness/harness';
import { scoreRows, wilson } from '../../evals/seriousness/score';

const perfect = (expected: string) => (expected === 'serious' ? '중대 (의학적으로 중요)' : '비중대');

describe('중대성 평가 하네스', () => {
  test('놓치면 안 되는 사례와 올리면 안 되는 사례를 비슷하게 담고 긴 원문은 분해 경로를 탄다', () => {
    const rows = SERIOUSNESS_CASES.flatMap((item) => item.rows.map((row) => row.expected));
    const serious = rows.filter((expected) => expected === 'serious').length;
    expect(Math.abs(serious - (rows.length - serious))).toBeLessThanOrEqual(2);
    expect(new Set(SERIOUSNESS_CASES.map((item) => item.id)).size).toBe(SERIOUSNESS_CASES.length);
    for (const item of SERIOUSNESS_CASES) {
      expect(sourceOf(item, 'long').length, item.id).toBeGreaterThan(8_000);
      expect(sourceOf(item, 'long')).toContain(item.source);
    }
  });

  test('앱이 실제로 만드는 리뷰 프롬프트를 모델에 보낸다', async () => {
    const item = SERIOUSNESS_CASES[0];
    const sent: string[] = [];
    const spy: AskModel = async (request) => {
      sent.push(`${request.systemPrompt}\n${request.userPrompt}`);
      return scriptedModel(item, perfect)(request);
    };
    await runSeriousnessCase(item, 'short', spy);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('ADR Note');
    expect(sent[0]).toContain(item.source);
  });

  test('누락과 과잉을 따로 세고 미결정·빠진 행도 놓친 것으로 본다', () => {
    const row = (expected: 'serious' | 'non-serious', final: 'serious' | 'non-serious' | 'undecided' | 'missing-row') => ({
      caseId: 'x', variant: 'short', expected, ai: final, final,
    });
    const score = scoreRows([row('serious', 'serious'), row('serious', 'undecided'), row('serious', 'missing-row'), row('non-serious', 'serious'), row('non-serious', 'non-serious')], 'final');
    expect([score.missed.count, score.missed.total, score.overcalled.count, score.overcalled.total]).toEqual([2, 3, 1, 2]);
    expect(wilson(0, 30).high).toBeGreaterThan(0.1);
  });

  test('정답대로 답한 AI의 행은 채점기가 맞은 것으로 읽는다', async () => {
    const rows = (await Promise.all(SERIOUSNESS_CASES.map((item) => runSeriousnessCase(item, 'short', scriptedModel(item, perfect))))).flat();
    const ai = scoreRows(rows, 'ai');
    expect([ai.missed.count, ai.overcalled.count]).toEqual([0, 0]);
  });
});
