import { describe, expect, test } from 'vitest';
import { runReviewIntegrityEval } from '../../evals/review-integrity/runner';
import { scoreReviewIntegrity, scoreReviewIntegrityStages } from '../../evals/review-integrity/scorer';
import type {
  PartialReviewIntegrityOutput,
  ReviewIntegrityCaseSpec,
} from '../../evals/review-integrity/types';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';

const items = (labels: readonly string[], first = 0) =>
  labels.map((label, i) => ({
    label,
    state: i === 0 && first > 0 ? ('ok' as const) : ('na' as const),
    score: i === 0 ? first : 0,
    note: '합성 근거',
  }));

const pair = (term: string, drug = '합성약 A') => ({
  drug,
  term,
  who: 'Possible',
  korItems: items(KOR_CHECKLIST_LABELS, 3),
  naranjoItems: items(NARANJO_CHECKLIST_LABELS),
});

const spec: ReviewIntegrityCaseSpec = {
  id: 'gaps',
  pairGroup: 'gaps',
  riskCategory: 'scorer_gaps',
  variant: 'short',
  source: '2026-01-05 합성약 A 투여 후 설사와 발진 발생.',
  expectedDrugs: [{ name: '합성약 A', aliases: ['A'], roleMode: 'suspect_only' }],
  expectedEvents: [{ term: '설사' }, { term: '발진' }],
  basis: '채점기 결함 재현',
};

const output = (pairEvals: unknown): PartialReviewIntegrityOutput => ({
  opinion: 'WHO-UMC Possible로 판단한다.',
  suspectRows: [{ drug: '합성약 A' } as never],
  concomRows: [],
  adrRows: [{ term: '설사' } as never, { term: '발진' } as never],
  evalSummary: { who: 'Possible', pairEvals: pairEvals as never },
});

const both = [pair('설사'), pair('발진')];

describe('채점기·실행기 결함 재현', () => {
  test('1. 기술 오류가 있으면 통과할 수 없다', () => {
    const empty = { ...spec, expectedDrugs: [], expectedEvents: [] };
    const res = scoreReviewIntegrity(empty, { adrRows: [] }, { scope: 'table_only', techError: 'x' });
    expect(res.pass).toBe(false);
    expect(res.automatedStatus).toBe('unverified');
  });

  test('2. 기대 평가 쌍이 빠지면 missing_pair로 실패하고, spec에서 제외할 수 있다', () => {
    expect(scoreReviewIntegrity(spec, output(both)).pass).toBe(true);
    const res = scoreReviewIntegrity(spec, output([pair('설사')]));
    expect(res.pass).toBe(false);
    expect(res.findings).toEqual([
      expect.objectContaining({ code: 'missing_pair', targetKey: 'pair:합성약 A/발진:presence' }),
    ]);
    const limited = { ...spec, expectedPairs: [{ drug: '합성약 A', event: '설사' }] };
    expect(scoreReviewIntegrity(limited, output([pair('설사')])).pass).toBe(true);
  });

  test.each([
    ['pairEvals: null', null],
    ['pairEvals: [null]', [null]],
    ['korItems: null', [{ ...pair('설사'), korItems: null }, pair('발진')]],
    ['korItems: [null]', [{ ...pair('설사'), korItems: [null] }, pair('발진')]],
  ])('3. %s는 예외 없이 실패로 기록한다', (_name, pairEvals) => {
    expect(scoreReviewIntegrity(spec, output(pairEvals)).automatedStatus).toBe('fail');
  });

  test('3. 표의 null 행도 형식 오류로 기록한다', () => {
    const res = scoreReviewIntegrity(spec, { ...output(both), adrRows: [null] as never });
    expect(res.findings.map((f) => f.code)).toContain('format_error');
  });

  const reply = (pairs: unknown) => `\`\`\`adr-update\n${JSON.stringify({
    adrRows: [{ term: '설사', startDate: '2026-01-07' }],
    suspectRows: [{ drug: '합성약 A' }],
    concomRows: [],
    opinion: '합성약 A 투여 후 설사 WHO-UMC Possible.',
    causality: { who: 'Possible', pairs },
  })}\n\`\`\``;

  test.each([
    ['pairs: null', null],
    ['pairs: [null]', [null]],
    ['korItems: null', [{ ...pair('설사'), korItems: null }]],
    ['korItems: [null]', [{ ...pair('설사'), korItems: [null] }]],
  ])('3. 실행기는 모델의 %s에도 결과를 돌려준다', async (_name, pairs) => {
    const res = await runReviewIntegrityEval(spec, async () => reply(pairs));
    expect(res.stageComparison?.firstScore?.pass).toBe(false);
  });

  test('4. ask가 던지면 실패 호출을 기록하고 techError를 채운다', async () => {
    const res = await runReviewIntegrityEval(spec, async () => { throw new Error('timeout'); });
    expect(res.techError).toBe('timeout');
    expect(res.calls).toEqual([expect.objectContaining({ stageName: 'single_primary', error: 'timeout' })]);
    expect(res.finalScore).toBeNull();
  });

  test('4. 장문 Step A만 던지고 단문으로 대체해도 실패 호출이 남는다', async () => {
    const res = await runReviewIntegrityEval({ ...spec, variant: 'long' }, async (req) => {
      if (req.userPrompt.includes('"timeline"')) return '{"timeline":[]}';
      if (req.userPrompt.includes('당신은 임상약물감시 추출기다')) throw new Error('step a down');
      return reply(both);
    });
    expect(res.fallbackUsed).toBe(true);
    expect(res.calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ stageName: 'stepA_extract', error: 'step a down' }),
    ]));
  });

  const stages = (first: unknown, final: unknown) =>
    scoreReviewIntegrityStages(spec, { first: output(first), final: output(final) });
  const clean = () => stages(both, both).ruleMetrics!.counts;

  test('5. 범위 밖 점수가 새로 생기면 passToFail로 센다', () => {
    const res = stages(both, [{ ...pair('설사'), korItems: items(KOR_CHECKLIST_LABELS, 99) }, pair('발진')]);
    expect(res.ruleMetrics?.counts.passToFail).toBe(1);
    expect(res.ruleMetrics?.counts.unverified).toBe(clean().unverified);
    expect(res.stageFindings).toEqual([
      expect.objectContaining({ code: 'invalid_scale_score', transition: 'introduced_later' }),
    ]);
  });

  test('5. 최종에서 쌍이 사라지면 기존 쌍의 척도도 훼손으로 센다', () => {
    const res = stages(both, [pair('설사')]);
    // missing_pair 1건 + 국내·Naranjo 척도 2건
    expect(res.ruleMetrics?.counts.passToFail).toBe(3);
    expect(res.stageFindings.filter((f) => f.targetKey.startsWith('scale:'))).toHaveLength(2);
  });

  test('5. 약물 표기만 달라진 쌍은 사라진 것으로 세지 않는다', () => {
    const res = stages(both, [pair('설사', '합성약 A 10mg'), pair('발진', 'A')]);
    expect(res.ruleMetrics?.counts.passToFail).toBe(0);
    expect(res.ruleMetrics?.counts.unverified).toBe(clean().unverified);
  });
});
