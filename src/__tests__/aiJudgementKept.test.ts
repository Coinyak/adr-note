import { describe, expect, test } from 'vitest';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { buildDefaultKorItems, buildDefaultNaranjoItems } from '../domain/evalChecklist';
import type { AdrCase, EvalSummary } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';

/**
 * 앱은 AI의 WHO-UMC 등급과 문항 점수를 규칙 값으로 바꾸거나 지우거나 만들어 넣지 않는다.
 * 예외는 평가자가 직접 잠그거나 답한 값뿐이다. 입력은 모두 합성이며 AI 호출 없이 실제 리뷰 경로를 지난다.
 */
type Fields = Record<string, unknown>;
const SOURCE = '2026-03-01 합성약 A 50mg 1일 2회 시작. 2026-03-04 전신 발진 발생하여 합성약 A 중단함. 2026-03-08 발진 회복됨.';
const CERTAIN = 'Certain (확실함)';
const PROBABLE = 'Probable (상당히 확실함)';

const suspect = (fields: Fields = {}) => ({
  drug: '합성약 A', dose: '50mg', freq: '1일 2회', startDate: '2026-03-01', endDate: '2026-03-04', action: '투여중지', rechallenge: '모름', ...fields,
});
const adr = (fields: Fields = {}) => ({ term: '발진', startDate: '2026-03-04', endDate: '', outcome: '회복됨', sae: '비중대', action: '', ...fields });
const items = (labels: readonly string[], scores: readonly (number | undefined)[]) => labels.map((label, i) => ({
  label, state: 'na', ...(scores[i] === undefined ? {} : { score: scores[i] }), note: `합성 근거 ${i + 1}`,
}));
const KOR = [3, 3, 0, 2, 1, 3, 3, 0];
const NARANJO = [1, 2, 1, 2, 2, 0, 0, 0, 0, 1];
const pair = (fields: Fields = {}) => ({
  term: '발진', drug: '합성약 A', who: PROBABLE,
  korItems: items(KOR_CHECKLIST_LABELS, KOR), naranjoItems: items(NARANJO_CHECKLIST_LABELS, NARANJO), ...fields,
});
const answer = (pairs: Fields[], fields: Fields = {}) => ({
  opinion: '합성약 A 투여 후 발진이 발생하였고 중단 후 회복되었다.',
  adrRows: [adr()], suspectRows: [suspect()], concomRows: [], causality: { pairs }, ...fields,
});

async function review(reply: object, table: Partial<AdrCase> = {}, source = SOURCE) {
  const working = { ...createBlankCase(), id: 'kept', isBlank: false, detail: source, rawEmr: source, ...table } as AdrCase;
  const result = await runReview(working, async () => `\`\`\`adr-update\n${JSON.stringify(reply)}\n\`\`\``);
  const final = result!.final;
  return { ...result!, pairs: final.evalSummary.pairEvals!, summary: final.evalSummary };
}
const recompute = (c: AdrCase, patch: Partial<EvalSummary>) =>
  applyCaseCausalityFromFacts({ ...c, evalSummary: { ...c.evalSummary, ...patch } }, 'clinical', DEFAULT_REPORT_CONFIG);
const scoresOf = (list?: { score: number }[]) => list?.map((item) => item.score);

describe('AI의 인과성 판단을 그대로 둔다', () => {
  test('재투여 양성 사례의 AI Certain을 규칙 등급으로 바꾸지 않는다', async () => {
    const { pairs, summary } = await review(answer([pair({ who: CERTAIN })]));
    expect([pairs[0].who, pairs[0].aiWho, summary.who]).toEqual([CERTAIN, CERTAIN, CERTAIN]);
    expect(scoresOf(pairs[0].korItems)).toEqual(KOR);
    expect(scoresOf(pairs[0].aiKorItems)).toEqual(KOR);
    expect(pairs[0].gradeConflict).toBeUndefined();
  });

  test('표 날짜와 어긋나는 AI 문항도 그대로 두고 등급 안내 한 줄만 붙인다', async () => {
    const source = SOURCE.replace('2026-03-04 전신', '2026-02-20 전신');
    const { pairs } = await review(answer([pair()], { adrRows: [adr({ startDate: '2026-02-20' })] }), {}, source);
    expect(pairs[0].who).toBe(PROBABLE);
    expect(scoresOf(pairs[0].korItems)).toEqual(KOR);
    expect(pairs[0].gradeConflict).toContain('투약 전에');
    expect(pairs[0].scaleConflict).toBeUndefined();
  });

  test('공식 배점에 없는 점수는 그대로 보이고 그 척도의 총점만 미산정이다', async () => {
    const off = [3, 3, 0, 2, 1, 2, 2, 0];
    const { pairs } = await review(answer([pair({ korItems: items(KOR_CHECKLIST_LABELS, off) })]));
    expect(scoresOf(pairs[0].korItems)).toEqual(off);
    expect(pairs[0].kor).toBe('미산정');
    expect(pairs[0].naranjo).toBe('9점 (Definite)');
  });

  test('문항 없이 온 한국어 요약은 쓴 그대로 두고 아래에 규칙 문항을 만들지 않는다', async () => {
    const written = '7점 (상당히 확실함)';
    const { pairs, summary } = await review(answer([pair({ korItems: undefined, kor: written })]));
    expect([pairs[0].kor, summary.kor]).toEqual([written, written]);
    expect(pairs[0].korItems).toBeUndefined();
    expect(summary.korItems).toBeUndefined();
  });

  test('적지 않은 점수는 AI가 준 0점과 구분한다', async () => {
    const partial = [3, undefined, 0, 2, 1, 3, 0, 0];
    const { pairs } = await review(answer([pair({ korItems: items(KOR_CHECKLIST_LABELS, partial) })]));
    expect(pairs[0].aiKorItems?.[1]).toMatchObject({ score: 0, unanswered: true });
    expect(pairs[0].aiKorItems?.[2]).not.toHaveProperty('unanswered');
    expect(pairs[0].korItems?.[1].unanswered).toBe(true);
    expect(pairs[0].gradeConflict).toBeUndefined();
  });

  test('의심약 두 개의 조치가 다르면 규칙 문항이 서로의 근거를 쓰지 않는다', async () => {
    const two = [suspect(), suspect({ drug: '합성약 B', action: '용량변경없음', endDate: '' })];
    const reviewed = await review(
      answer([{ term: '발진', drug: '합성약 A' }, { term: '발진', drug: '합성약 B' }], { suspectRows: two }),
      {}, `${SOURCE} 합성약 B 는 2026-03-01 50mg 시작 후 계속 투여함.`,
    );
    expect(reviewed.pairs.map((p) => p.korItems)).toEqual([undefined, undefined]);
    const rule = await applyCaseCausalityFromFacts(reviewed.final, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { recomputePairs: true });
    const pairs = rule.evalSummary.pairEvals!;
    const b = pairs.find((p) => p.drug === '합성약 B')!;
    expect(b.korItems?.[1]).toMatchObject({ score: 0 });
    expect(b.korItems?.[1].note).not.toContain('투여중지');
    expect(b.naranjoItems?.[2].score).toBe(0);
  });

  test('평가자가 잠근 등급과 문항은 그대로 이긴다', async () => {
    const { final } = await review(answer([pair()]));
    const own = final.evalSummary.pairEvals![0];
    const locked = { ...own.korItems![1], state: 'no' as const, score: -2, note: '평가자 메모', locked: true };
    const next = await recompute(final, {
      pairEvals: [{ ...own, who: 'Unlikely (가능성 적음)', whoLocked: true, korItems: own.korItems!.map((item, i) => (i === 1 ? locked : item)) }],
    });
    const [after] = next.evalSummary.pairEvals!;
    expect(after.who).toBe('Unlikely (가능성 적음)');
    expect(after.korItems?.[1]).toMatchObject({ score: -2, locked: true });
    expect(after.aiKorItems?.[1].score).toBe(3);
  });

  test('평가자 답변은 그 문항 하나만 바꾼다', async () => {
    const value = { kind: 'dechallenge', value: 'no' };
    const question = {
      id: 'q1', question: '중단 후 호전?', slot: 'dechallenge', targetDrug: '합성약 A', targetAdr: '발진', status: 'answered',
      selectedOption: 'no', answerValue: value, options: [{ value: 'no', label: '호전 없음', structuredValue: value }],
    };
    const { pairs } = await review(answer([pair()]), { editQuestionItems: [question] } as unknown as Partial<AdrCase>);
    expect(pairs[0].who).toBe(PROBABLE);
    expect(pairs[0].korItems?.[1]).toMatchObject({ score: -2, note: '평가자 답변 반영 (중단 후 호전 없음)' });
    expect(scoresOf(pairs[0].korItems)).toEqual(KOR.map((score, i) => (i === 1 ? -2 : score)));
    expect(pairs[0].aiKorItems?.[1].score).toBe(3);
    expect(pairs[0].gradeConflict).toContain('평가자 답변');
  });

  test('계속 투여했다는 표는 점수를 바꾸지 않고 안내만 한다', async () => {
    const { pairs } = await review(answer([pair()], { suspectRows: [suspect({ action: '용량변경없음' })] }));
    expect(scoresOf(pairs[0].korItems)).toEqual(KOR);
    expect(pairs[0].gradeConflict).toContain('계속 투여');
  });

  test('사례 요약에서 한 문항만 잠가도 나머지는 규칙 값이 되지 않는다', async () => {
    const { final } = await review(answer([pair({ who: CERTAIN })]));
    const next = await recompute(final, {
      korItems: final.evalSummary.korItems!.map((item, i) => (i === 2 ? { ...item, score: 1, locked: true } : item)),
    });
    expect(scoresOf(next.evalSummary.korItems)).toEqual(KOR.map((score, i) => (i === 2 ? 1 : score)));
    expect(next.evalSummary.who).toBe(CERTAIN);
  });

  test('AI 등급이 규칙과 다르다는 것만으로는 아무것도 알리지 않는다', async () => {
    for (const who of [PROBABLE, CERTAIN, 'Possible (가능함)']) {
      const run = await review(answer([pair({ who })]));
      expect(run.pairs[0].who).toBe(who);
      expect(run.pairs[0].gradeConflict).toBeUndefined();
      expect(run.violations.some((item) => item.message.includes('다릅니다'))).toBe(false);
    }
  });

  test('예전 저장 문서의 규칙 등급은 다시 계산하면 AI 등급으로 돌아온다', async () => {
    const { final } = await review(answer([pair({ who: CERTAIN })]));
    const old = { ...final.evalSummary.pairEvals![0], who: 'Possible (가능함)', whoBlocked: true, source: 'rule' as const };
    const next = await recompute(final, { pairEvals: [old] });
    expect(next.evalSummary.pairEvals?.[0].who).toBe(CERTAIN);
  });
});

describe('규칙 문항은 근거를 만들지 않는다', () => {
  const facts = { temporalOk: true, dechallengeImproved: true, labelStatus: 'unknown' } as never;
  const rows = (action: string, outcome = '회복됨') => ({
    ...createBlankCase(),
    suspectRows: [suspect({ action }), suspect({ drug: '합성약 B', action: '투여중지' })],
    adrRows: [adr({ outcome }), adr({ term: '두통', outcome })],
  }) as unknown as AdrCase;
  const onePair = (action: string, outcome = '회복됨') => {
    const many = rows(action, outcome);
    return { ...many, suspectRows: many.suspectRows.slice(0, 1), adrRows: many.adrRows.slice(0, 1) };
  };

  test.each([['용량변경없음', '용량 변경 없음'], ['', '기록 없음']])('조치가 %j이면 중단 후 호전 점수는 0이다', (action, note) => {
    const kor = buildDefaultKorItems(facts, onePair(action))[1];
    expect(kor).toMatchObject({ score: 0, note: expect.stringContaining(note) });
    expect(buildDefaultNaranjoItems(facts, onePair(action))[2].score).toBe(0);
  });

  test('여러 행의 값을 이어 붙이지 않고, 한 쌍이면 그 행의 값을 쓴다', () => {
    const [temporal, dechallenge] = buildDefaultKorItems(facts, rows('투여중지'));
    expect(temporal.note).not.toContain('합성약 A, 합성약 B');
    expect(dechallenge).toMatchObject({ score: 0, note: expect.stringContaining('기록 없음') });
    expect(buildDefaultKorItems(facts, onePair('투여중지'))[1]).toMatchObject({ score: 3, note: '투여중지 후 회복됨 (+3)' });
  });
});
