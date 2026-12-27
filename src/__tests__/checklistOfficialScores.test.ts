import { describe, expect, test } from 'vitest';
import charts from '../../evals/no-harm/charts.json';
import replies from '../../evals/no-harm/replies.json';
import type { NoHarmChart } from '../../evals/no-harm/score';
import { runReview } from '../../evals/seriousness/harness';
import { createBlankCase } from '../data/seedCases';
import {
  CAUSALITY_CHECKLIST_RULE,
  KOR_ALLOWED_SCORES,
  KOR_CHECKLIST_LABELS,
  NARANJO_ALLOWED_SCORES,
  NARANJO_CHECKLIST_LABELS,
  OFF_SCALE_MARK,
  sanitizeAndScoreAiChecklist,
} from '../domain/causalityScoring';
import type { AdrCase, CausalityChecklistItem, EvalCheckState, PairEval } from '../types/adr';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { extractJsonFromReply } from '../workspace/ai/longEmrPipelineSupport';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';

/** 앱은 날짜를 비교하거나 표를 읽어 확인한 사실로만 AI의 문항 점수를 바꾼다. 확인하지 못한 문항은 올리지 않는다. */
const LINK_ONLY = '직접 링크 연결됨 (본문 미추출)';
const caseOf = (over: { detail?: string; quote?: string; status?: string; drugDate?: string; adrDate?: string } = {}): AdrCase => ({
  ...createBlankCase(), id: 'synth_official_scores', isBlank: false,
  detail: over.detail ?? '합성약 A 복용력 있음. 두드러기 있음.',
  adrRows: [{ term: '두드러기', meddra: '', startDate: over.adrDate ?? '', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' }],
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A', startDate: over.drugDate ?? '', action: '알 수 없음', rechallenge: '모름' }],
  evidence: over.quote === undefined && !over.status ? [] : [{
    drug: '합성약 A', role: '의심약', status: over.status ?? '실시간 확인됨', quote: over.quote ?? '', sourceLabel: '식약처 허가사항', url: 'https://example.test',
  }],
});
const itemsOf = (labels: readonly string[], given: Record<number, number | null>): CausalityChecklistItem[] => labels.flatMap((label, index) => {
  const score = given[index + 1] ?? 0;
  const state: EvalCheckState = score > 0 ? 'ok' : score < 0 ? 'no' : 'na';
  return given[index + 1] === null ? [] : [{ label, state, score, note: '합성 판단' }];
});
const evaluate = async (c: AdrCase, kor?: Record<number, number | null>, naranjo: Record<number, number | null> = {}): Promise<PairEval> => (
  await buildPairEvalsForCase(c, 'clinical', kor && [{
    id: 'ai', term: '두드러기', drug: '합성약 A', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '알 수 없음',
    korItems: itemsOf(KOR_CHECKLIST_LABELS, kor), naranjoItems: itemsOf(NARANJO_CHECKLIST_LABELS, naranjo),
  }])
)[0];
const korScore = (pair: PairEval, slot: number) => pair.korItems?.[slot - 1].score;
const naranjoScore = (pair: PairEval, slot: number) => pair.naranjoItems?.[slot - 1].score;

describe('공식 배점에 없는 AI 점수', () => {
  test.each([
    [6, 'ok', 1, 0], [8, 'ok', 1, 0], [1, 'ok', 5, 3], [4, 'ok', 3, 2], [6, 'ok', 2.5, 2],
    [7, 'ok', -1, -2], [1, 'ok', -2, -3], [2, 'no', -1, -2], [7, 'no', -9, -2],
  ] as const)('한국형 %i번에 %s %d점을 주면 더 높지 않은 공식 점수 %d점으로 바꾸고 표시를 남긴다', (slot, state, given, expected) => {
    const result = sanitizeAndScoreAiChecklist([{ label: KOR_CHECKLIST_LABELS[slot - 1], state, score: given, note: '합성 판단' }], 'kor')!;
    expect(result.items[slot - 1]).toMatchObject({
      score: expected, state: expected > 0 ? 'ok' : expected < 0 ? 'no' : 'na',
      note: `합성 판단 (${OFF_SCALE_MARK} ${given}점을 ${expected}점으로 바꿈, 확인 필요)`,
    });
    expect(sanitizeAndScoreAiChecklist(result.items, 'kor')!.items).toEqual(result.items);
  });

  test('공식 점수는 그대로 두고 표시하지 않는다', () => {
    for (const [labels, allowed, kind] of [[KOR_CHECKLIST_LABELS, KOR_ALLOWED_SCORES, 'kor'], [NARANJO_CHECKLIST_LABELS, NARANJO_ALLOWED_SCORES, 'naranjo']] as const) {
      labels.forEach((label, index) => allowed[index + 1].forEach((score) => {
        const state: EvalCheckState = score > 0 ? 'ok' : score < 0 ? 'no' : 'na';
        expect(sanitizeAndScoreAiChecklist([{ label, state, score, note: '합성 판단' }], kind)!.items[index]).toMatchObject({ score, note: '합성 판단' });
      }));
    }
  });

  test('프롬프트가 두 척도의 문항별 공식 점수를 알려 준다', () => {
    for (const allowed of [KOR_ALLOWED_SCORES, NARANJO_ALLOWED_SCORES]) {
      for (const [slot, scores] of Object.entries(allowed)) expect(CAUSALITY_CHECKLIST_RULE).toContain(`${slot}번 ${scores.join('/')}`);
    }
  });

  test('숫자형 문자열 점수는 숫자로 해석하고, 비숫자 문자열은 0점으로 바꾸며 표시를 남긴다', () => {
    const strOk = sanitizeAndScoreAiChecklist([{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: '3' as unknown as number, note: '합성 판단' }], 'kor')!;
    expect(strOk.items[0]).toMatchObject({ score: 3, state: 'ok', note: '합성 판단' });
    const strOff = sanitizeAndScoreAiChecklist([{ label: KOR_CHECKLIST_LABELS[5], state: 'ok', score: '1' as unknown as number, note: '합성 판단' }], 'kor')!;
    expect(strOff.items[5]).toMatchObject({ score: 0, note: `합성 판단 (${OFF_SCALE_MARK} 1점을 0점으로 바꿈, 확인 필요)` });
    const nonNum = sanitizeAndScoreAiChecklist([{ label: KOR_CHECKLIST_LABELS[5], state: 'ok', score: '높음' as unknown as number, note: '합성 판단' }], 'kor')!;
    expect(nonNum.items[5]).toMatchObject({ score: 0, state: 'na', note: `합성 판단 (${OFF_SCALE_MARK} 입력값(높음)을 0점으로 바꿈, 확인 필요)` });
  });

  test('바꾼 문항은 리뷰 안내에 나오고, 평가자가 잠근 문항은 나오지 않는다', async () => {
    const c = caseOf();
    const pair = await evaluate(c, { 6: 1 });
    const noticesFor = (item: PairEval) => {
      const warnings = new Set<string>();
      applyReviewCausalityGuardrails({ ...c, evalSummary: { ...c.evalSummary, pairEvals: [item] } }, [], warnings);
      return [...warnings].filter((warning) => warning.includes(OFF_SCALE_MARK));
    };
    expect(noticesFor(pair)).toEqual([expect.stringContaining('합성약 A — 두드러기의 한국형 6. 약물에 대해 알려진 정보')]);
    expect(noticesFor({ ...pair, korItems: pair.korItems?.map((item) => ({ ...item, locked: true })) })).toEqual([]);
  });
});

describe('확인하지 못한 근거로 올리지 않는 문항', () => {
  test.each([
    ['다른 이상반응만 적힌 허가사항', { quote: '이상반응: 두통, 변비가 보고되었다.' }],
    ['이 이상반응이 없었다는 문장', { quote: '이상반응: 임상시험에서 두드러기는 보고되지 않았다.' }],
    ['본문을 가져오지 못한 링크', { status: LINK_ONLY }],
    ['조회 실패·빈 본문 문헌', { status: '조회 실패', quote: '' }],
    ['공백만 있는 본문 문헌', { status: '실시간 확인됨', quote: '   ' }],
  ])('%s만으로 AI가 답한 0점이나 빠뜨린 문항을 올리지 않는다', async (_name, over) => {
    const answered = await evaluate(caseOf(over), {}, {});
    expect([korScore(answered, 6), naranjoScore(answered, 1)]).toEqual([0, 0]);
    const omitted = await evaluate(caseOf(over), { 6: null }, { 1: null });
    expect([korScore(omitted, 6), naranjoScore(omitted, 1)]).toEqual([0, 0]);
  });

  test('AI가 허가사항을 읽고 준 점수는 그대로 둔다', async () => {
    const pair = await evaluate(caseOf({ quote: 'Adverse reactions: urticaria.' }), { 6: 3 }, { 1: 1 });
    expect([korScore(pair, 6), naranjoScore(pair, 1)]).toEqual([3, 1]);
  });

  test("다른 약의 '투여 후'만으로 시간적 선후관계를 올리지 않는다", async () => {
    const c = caseOf({ detail: '합성약 A 복용력 있음. 두드러기 있음. 조영제 투여 후 CT 촬영함.' });
    const answered = await evaluate(c, {}, {});
    expect([korScore(answered, 1), naranjoScore(answered, 2)]).toEqual([0, 0]);
    const omitted = await evaluate(c, { 1: null }, { 2: null });
    expect([korScore(omitted, 1), naranjoScore(omitted, 2)]).toEqual([0, 0]);
    const judged = await evaluate(caseOf({ detail: '합성약 A 복용력 있음. 두드러기 있음. 조영제 투여 후 CT 촬영함.' }), { 1: 3 }, { 2: 2 });
    expect([korScore(judged, 1), naranjoScore(judged, 2)]).toEqual([3, 2]);
  });

  test('부분 응답에서 빠뜨린 미확정 문항(중단 후 호전·객관적 증거)을 폴백으로 올리지 않는다', async () => {
    const base = caseOf({ detail: '합성약 A 투여 후 두드러기 발생. 중단 후 호전. ANC 420.' });
    const c: AdrCase = {
      ...base,
      adrRows: [{ ...base.adrRows[0], outcome: '회복됨' }],
      suspectRows: [{ ...base.suspectRows[0], action: '투여중지' }],
    };
    const omitted = await evaluate(c, { 2: null }, { 3: null, 10: null });
    expect([korScore(omitted, 2), naranjoScore(omitted, 3), naranjoScore(omitted, 10)]).toEqual([0, 0, 0]);
  });
});

describe('그대로 유지하는 계산', () => {
  test('표의 정순 날짜는 AI가 준 0점·음수 점수를 자동으로 올리지 않고, 빠뜨린 문항도 채우지 않는다', async () => {
    const zeroKept = await evaluate(caseOf({ drugDate: '2026-03-01', adrDate: '2026-03-03' }), { 1: 0 }, { 2: 0 });
    expect([korScore(zeroKept, 1), naranjoScore(zeroKept, 2)]).toEqual([0, 0]);
    const negKept = await evaluate(caseOf({ drugDate: '2026-03-01', adrDate: '2026-03-03' }), { 1: -3 }, { 2: -1 });
    expect([korScore(negKept, 1), naranjoScore(negKept, 2)]).toEqual([-3, -1]);
    const omitted = await evaluate(caseOf({ drugDate: '2026-03-01', adrDate: '2026-03-03' }), { 1: null }, { 2: null });
    expect([korScore(omitted, 1), naranjoScore(omitted, 2)]).toEqual([0, 0]);
  });

  test('표의 명시적 날짜 역전은 AI 점수보다 우선해 -3/-1로 바로잡는다', async () => {
    const before = await evaluate(caseOf({ drugDate: '2026-03-03', adrDate: '2026-03-01' }), { 1: 3 }, { 2: 2 });
    expect([korScore(before, 1), naranjoScore(before, 2)]).toEqual([-3, -1]);
  });

  test('AI 문항이 하나도 없으면 기존 규칙 계산을 쓰되, 본문이 없는 링크는 근거로 세지 않는다', async () => {
    const detail = '합성약 A 투여 후 두드러기 발생.';
    const read = await evaluate(caseOf({ detail, quote: 'Adverse reactions: urticaria.' }));
    expect([korScore(read, 1), korScore(read, 6), naranjoScore(read, 1)]).toEqual([3, 3, 1]);
    const link = await evaluate(caseOf({ detail, status: LINK_ONLY }));
    expect([korScore(link, 1), korScore(link, 6), naranjoScore(link, 1)]).toEqual([3, 0, 0]);
  });
});

describe('저장된 실제 답변', () => {
  type Reply = { causality?: { pairs?: { term: string; drug: string; korItems?: CausalityChecklistItem[]; naranjoItems?: CausalityChecklistItem[] }[] } };
  test.each(charts as unknown as NoHarmChart[])('$id $title: 앱이 AI가 준 문항 점수를 올리지 않는다', async (chart) => {
    const reply = (replies as Record<string, { short: string }>)[chart.id].short;
    const result = await runReview({ ...createBlankCase(), id: `official_${chart.id}`, isBlank: false, detail: chart.source, rawEmr: chart.source }, async () => reply);
    const finals = result!.final.evalSummary.pairEvals ?? [];
    const expectedPairs = extractJsonFromReply<Reply>(reply)?.causality?.pairs ?? [];
    if (expectedPairs.length > 0) expect(finals.length).toBeGreaterThan(0);
    const slotOf = (label: string) => Number(label.match(/^(\d+)\./)?.[1] ?? 0);
    const raised = expectedPairs.flatMap((pair, pairIndex) => {
      const final = finals.find((item) => item.term === pair.term && item.drug === pair.drug) ?? finals[pairIndex];
      return (['korItems', 'naranjoItems'] as const).flatMap((key) => (pair[key] ?? []).flatMap((item, index) => {
        const slot = slotOf(item.label) || index + 1;
        const score = final?.[key]?.find((cand) => (slotOf(cand.label) || -1) === slot)?.score;
        const lowest = Math.min(...(key === 'korItems' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES)[slot]);
        return score !== undefined && score > Math.max(item.score, lowest) ? [`${item.label}: ${item.score} → ${score}`] : [];
      }));
    });
    expect(raised).toEqual([]);
  });
});
