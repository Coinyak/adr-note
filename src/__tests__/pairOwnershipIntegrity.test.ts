import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { matchPairForSentence } from '../domain/evalChecklistOpinion';
import { isOffTablePair, representativePair } from '../domain/gradeStatus';
import type { AdrCase, PairEval } from '../types/adr';
import { parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import {
  buildPairEvalsForCase,
  dedupePairEvals,
  listedPairEvals,
  replaceAiPairEvals,
} from '../workspace/pairEvaluation';
import { applyParsedReview } from '../workspace/reviewResult';
import { derivePairFactsWithSources } from '../workspace/scopedFactAuthority';
import { applyEvalSummaryPatchWithStatus, choosePairWho } from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import {
  adrRow,
  assertKaersDrugPairConsistency,
  BASE,
  countByKey,
  DRUG_4,
  DRUG_8,
  has8mgLock,
  hasMarker,
  LOCK_MEMO,
  makeChecklist,
  makePriorWith8mgLock,
  makeWorking,
  MARKER_8,
  POSSIBLE,
  PROBABLE,
  runPipelineScenario,
  suspectRow,
  TERM_ITCH,
  TERM_RASH,
  UNLIKELY,
} from './support/pairIntegrityFixtures';

const MARKER_OTHER = '합성 근거 다른제품';
const MARKER_FRESH = '합성 근거 재리뷰 신규';
const MARKER_FRESH_KOR = '합성 근거 한국형 신규';

const BASE_B = '가상제제 조약돌';
const DRUG_B_10 = `${BASE_B} 10mg`;
const DRUG_B_10_ER = `${BASE_B} 서방 10mg`;
const DRUG_B_5 = `${BASE_B} 5mg`;

function makePriorFor(target: string, other: string, tableDrugs: string[]): AdrCase {
  const base = makeWorking();
  return {
    ...base,
    adrRows: [adrRow(TERM_RASH)],
    suspectRows: tableDrugs.map((drug) => suspectRow(drug, {
      startDate: drug === target ? '2026-02-03' : '2026-02-06',
      action: drug === target ? '투여중지' : '용량변경없음',
    })),
    evalSummary: {
      ...base.evalSummary,
      pairEvals: [{
        id: 'prior_target',
        drug: target,
        term: TERM_RASH,
        who: POSSIBLE,
        aiWho: POSSIBLE,
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '',
        source: 'ai',
        korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: LOCK_MEMO }],
      }],
      _unused: other,
    } as AdrCase['evalSummary'],
  };
}

function makeCPair(drug: string, who: string, marker: string, term = TERM_RASH) {
  return {
    drug,
    term,
    who,
    korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, who === PROBABLE ? 3 : who === UNLIKELY ? 0 : 1, marker),
    naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, who === PROBABLE ? 2 : who === UNLIKELY ? 0 : 1, marker),
  };
}

async function runFullFlow(params: {
  previous: AdrCase;
  tableDrugs: string[];
  linkDrugs: string[];
  cPairs: ReturnType<typeof makeCPair>[];
  cDrug?: string;
  cWho?: string;
  cMarker?: string;
}) {
  const { output } = await runPipelineScenario({
    evaluator: params.previous,
    tableDrugs: params.tableDrugs,
    linkDrugs: params.linkDrugs,
    cDrug: params.cDrug ?? params.cPairs[0]?.drug,
    cWho: params.cWho ?? params.cPairs[0]?.who,
    cMarker: params.cMarker ?? MARKER_8,
    cPairs: params.cPairs,
  });
  const parsed = buildParsedReview(output);
  expect(parsed?.ok).toBe(true);
  const applied = applyParsedReview({
    working: structuredClone(params.previous),
    parsed: parsed!,
    sourceDetail: params.previous.detail,
    sourceRawEmr: params.previous.rawEmr,
    reportProgress: () => {},
  });
  const beforeRules = applied.working.evalSummary.pairEvals ?? [];
  const calc = await applyCaseCausalityFromFacts(
    applied.working,
    'clinical',
    DEFAULT_REPORT_CONFIG,
    undefined,
    { recomputePairs: !applied.hasNewAiPairs, newAiReview: true, aiCaseWho: applied.aiCaseWho },
  );
  const warnings = new Set(applied.guardrailWarnings);
  const guarded = applyReviewCausalityGuardrails(calc, beforeRules, warnings, { aiCaseWho: applied.aiCaseWho }).working;
  const [reloaded] = parseSavedCases([JSON.stringify(guarded)], DEFAULT_REPORT_CONFIG);
  return { output, parsed: parsed!, applied, calc, guarded, reloaded, warnings: [...warnings] };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([items[i], ...tail]);
  }
  return out;
}

describe('문제 ①: 동일 함량 서방형·명시 성분 분리 및 순서 독립성', () => {
  test.each([
    { label: '일반형 vs 서방형 (모래 8mg)', target: `${BASE} 8mg`, other: `${BASE} 서방 8mg` },
    { label: '일반형 vs 서방형 (조약돌 10mg)', target: DRUG_B_10, other: DRUG_B_10_ER },
    { label: '명시 성분가 vs 성분나', target: `${BASE} 8mg (성분가)`, other: `${BASE} 8mg (성분나)` },
    { label: '일부 겹침 복합 함량 (8mg vs 8mg/4mg)', target: `${BASE} 8mg`, other: `${BASE} 8mg/4mg` },
  ])('$label: 단일·양쪽 명시, 역순, 다른 제품만 남음, direct replace 모두 오귀속·소실 0건', async ({ target, other }) => {
    const previous = makePriorFor(target, other, [target, other]);

    // 1. 단일 명시 — 표 순서 정/역 모두 target 소유 유지
    for (const tableDrugs of [[target, other], [other, target]]) {
      const res = await runFullFlow({
        previous,
        tableDrugs,
        linkDrugs: [target],
        cPairs: [makeCPair(target, PROBABLE, MARKER_8)],
      });
      const pairs = res.reloaded.evalSummary.pairEvals ?? [];
      expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([target]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([target]);
      const pTarget = pairs.find((p) => p.drug === target);
      expect(pTarget && !isOffTablePair(pTarget)).toBe(true);
      const kaers68 = buildKaersReportText(res.reloaded, DEFAULT_REPORT_CONFIG).sections.find((s) => s.title.includes('6~8'))!.text;
      assertKaersDrugPairConsistency(kaers68, target, TERM_RASH, other);
    }

    // 2. 양쪽 명시 — 첫 C 파싱 직후부터 2개 유지, A·C·표 순서 모두 무변화
    for (const cOrder of [[target, other], [other, target]]) {
      const cRaw = cOrder.map((drug) => (
        drug === target ? makeCPair(drug, PROBABLE, MARKER_8) : makeCPair(drug, UNLIKELY, MARKER_OTHER)
      ));
      const parsedC = parseStepCReply(JSON.stringify({ pairs: cRaw })).aiPairs;
      expect(parsedC).toHaveLength(2);
      expect(parsedC.find((p) => p.drug === target)?.naranjoItems?.[1]?.note).toBe(MARKER_8);
      expect(parsedC.find((p) => p.drug === other)?.naranjoItems?.[1]?.note).toBe(MARKER_OTHER);

      const res = await runFullFlow({
        previous,
        tableDrugs: [other, target],
        linkDrugs: cOrder,
        cPairs: cRaw,
        cDrug: target,
        cWho: PROBABLE,
        cMarker: MARKER_8,
      });
      const pairs = res.reloaded.evalSummary.pairEvals ?? [];
      expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([target]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([target]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_OTHER)).map((p) => p.drug)).toEqual([other]);
      const pTarget = pairs.find((p) => p.drug === target);
      const pOther = pairs.find((p) => p.drug === other);
      expect(pTarget?.aiWho).toBeDefined();
      expect(pOther?.aiWho).toBe(UNLIKELY);
      expect(pOther && has8mgLock(pOther)).toBe(false);
    }

    // 3. 다른 명시 제품만 표에 남음 — target의 잠금·근거가 other로 이전되지 않음
    const onlyOther = await runFullFlow({
      previous,
      tableDrugs: [other],
      linkDrugs: [target],
      cPairs: [makeCPair(target, PROBABLE, MARKER_8)],
    });
    const onlyPairs = onlyOther.reloaded.evalSummary.pairEvals ?? [];
    const otherPair = onlyPairs.find((p) => p.drug === other);
    expect(has8mgLock(otherPair)).toBe(false);
    expect(hasMarker(otherPair, MARKER_8)).toBe(false);
    const targetOff = onlyPairs.find((p) => p.drug === target);
    expect(targetOff && isOffTablePair(targetOff)).toBe(true);
    expect(has8mgLock(targetOff)).toBe(true);
    expect(hasMarker(targetOff, MARKER_8)).toBe(true);

    // 4. direct replaceAiPairEvals — 입력 순서 무관
    for (const order of [[other, target], [target, other]]) {
      const incoming = order.map((drug) => ({
        drug,
        term: TERM_RASH,
        source: 'ai' as const,
        who: POSSIBLE,
        kor: '미평가',
        naranjo: '미평가',
        ctcae: '미평가',
        sae: '비중대',
        outcome: '',
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 3, drug === target ? MARKER_8 : MARKER_OTHER),
      }));
      const replaced = replaceAiPairEvals(incoming, previous.evalSummary.pairEvals, [other, target]);
      expect(replaced.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([target]);
    }
  }, 15000);

  test('한쪽만 괄호 설명이 붙은 단일 제품과 표 약칭/C 함량 명시 정상 연결을 유지한다', async () => {
    const plain = '합성약 A';
    const withParen = '합성약 A (성분명)';
    const singleParsed = buildParsedReview({
      ok: true,
      mode: 'decomposed',
      rows: {
        adrRows: [adrRow(TERM_RASH)],
        suspectRows: [suspectRow(withParen)],
        concomRows: [],
        pairEvals: [{ drug: plain, term: TERM_RASH }],
      },
      opinion: `${withParen} 발진 Probable.`,
      aiWho: PROBABLE,
      aiPairs: [{ drug: withParen, term: TERM_RASH, who: PROBABLE, korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 3, MARKER_8) }],
      timeline: [],
      mapCalls: 0, extractCalls: 0, repairCalls: 0, opinionCalls: 0, llmCalls: 0,
      spans: [], annotations: [], pageIndex: [],
      compiledRules: { promptBlock: '' } as never,
      evidence: [], ruleEval: null, violations: [], verification: [], repullContext: '', repullHits: [],
    });
    expect(singleParsed?.data.causality?.pairs).toHaveLength(1);
    expect(singleParsed?.data.causality?.pairs?.[0].drug).toBe(withParen);

    // 표 [4mg, 8mg], A 약칭(BASE), C 8mg 명시 -> C는 8mg에만 연결
    const res = await runFullFlow({
      previous: makePriorWith8mgLock(makeWorking(), [DRUG_4, DRUG_8]),
      tableDrugs: [DRUG_4, DRUG_8],
      linkDrugs: [BASE],
      cPairs: [makeCPair(DRUG_8, PROBABLE, MARKER_8)],
    });
    const pairs = res.reloaded.evalSummary.pairEvals ?? [];
    expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([DRUG_8]);
    expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([DRUG_8]);
  });

  test('표 [4mg, 8mg], A 8mg 명시, C 함량 생략 -> 모호한 C를 8mg에 강제 병합하지 않고 분리 보존한다', async () => {
    const previous = makePriorWith8mgLock(makeWorking(), [DRUG_4, DRUG_8]);
    const res = await runFullFlow({
      previous,
      tableDrugs: [DRUG_4, DRUG_8],
      linkDrugs: [DRUG_8],
      cPairs: [makeCPair(BASE, POSSIBLE, MARKER_FRESH)],
      cDrug: BASE,
      cWho: POSSIBLE,
      cMarker: MARKER_FRESH,
    });
    const pairs = res.reloaded.evalSummary.pairEvals ?? [];
    const p8 = pairs.find((p) => p.drug === DRUG_8 && !isOffTablePair(p));
    expect(has8mgLock(p8)).toBe(true);
    expect(hasMarker(p8, MARKER_FRESH)).toBe(false);
    const ambigOff = pairs.find((p) => p.drug === BASE && isOffTablePair(p));
    expect(hasMarker(ambigOff, MARKER_FRESH)).toBe(true);
  });
});

describe('Step C 순서 독립성 및 부분 보완 병합', () => {
  test.each([
    { base: BASE, a: DRUG_8, b: DRUG_4 },
    { base: BASE_B, a: DRUG_B_10, b: DRUG_B_5 },
  ])('$base: 명시 2개 + 함량 생략 1개의 6순열 모두 3개를 무손실 보존한다', ({ base, a, b }) => {
    const pA = { drug: a, term: TERM_RASH, who: 'Probable' };
    const pB = { drug: b, term: TERM_RASH, who: 'Unlikely' };
    const pZ = { drug: base, term: TERM_RASH, who: 'Possible' };
    const expected = [pA, pB, pZ].map((p) => JSON.stringify([p.drug, p.term, p.who])).sort();
    for (const perm of permutations([pA, pB, pZ])) {
      const got = parseStepCReply(JSON.stringify({ pairs: perm })).aiPairs;
      expect(got.map((p) => JSON.stringify([p.drug, p.term, p.who])).sort()).toEqual(expected);
    }
  });

  test('한 응답 안의 완전 중복(8mg vs 8 mg)은 1개로 합치고, 부분 보완은 경쟁 후보가 없을 때만 병합한다', () => {
    const dup = parseStepCReply(JSON.stringify({
      pairs: [
        { drug: DRUG_8, term: TERM_RASH, who: 'Probable' },
        { drug: `${BASE} 8 mg`, term: TERM_RASH, naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8) },
      ],
    })).aiPairs;
    expect(dup).toHaveLength(1);
    expect(dup[0].who).toBe('Probable');
    expect(dup[0].naranjoItems?.[1]?.note).toBe(MARKER_8);

    const priorOne = [{
      term: TERM_RASH,
      drug: DRUG_8,
      who: PROBABLE,
      kor: '9점 (Probable)',
      naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8),
    }];
    const repairedOne = parseStepCReply(
      JSON.stringify({ pairs: [{ term: TERM_RASH, drug: BASE, who: POSSIBLE }] }),
      priorOne,
    ).aiPairs;
    expect(repairedOne).toHaveLength(1);
    expect(repairedOne[0]).toMatchObject({ drug: DRUG_8, who: POSSIBLE, kor: '9점 (Probable)' });
    expect(repairedOne[0].naranjoItems?.[1]?.note).toBe(MARKER_8);

    // 이전 후보가 [8mg, 4mg]이고 부분 응답이 [8mg, BASE]면 경쟁 후보가 있어 BASE를 4mg에 붙이지 않는다
    const priorTwo = [
      { term: TERM_RASH, drug: DRUG_8, who: PROBABLE },
      { term: TERM_RASH, drug: DRUG_4, who: UNLIKELY },
    ];
    const repairedTwo = parseStepCReply(
      JSON.stringify({ pairs: [{ term: TERM_RASH, drug: DRUG_8, who: POSSIBLE }, { term: TERM_RASH, drug: BASE, who: POSSIBLE }] }),
      priorTwo,
    ).aiPairs;
    expect(repairedTwo).toHaveLength(3);
    expect(repairedTwo.find((p) => p.drug === DRUG_4)?.who).toBe(UNLIKELY);
    expect(repairedTwo.find((p) => p.drug === BASE)?.who).toBe(POSSIBLE);
  });
});

describe('문제 ②: 표 밖 잠금의 공백 편집 보존 및 행 복귀·실제 삭제 대조', () => {
  test('4mg -> 4 mg 공백 편집 직후(재계산 전/저장/재열기/정책 전환/복귀/8mg 행 추가) 8mg 보존', async () => {
    const previous = makePriorWith8mgLock(makeWorking(), [DRUG_8, DRUG_4]);
    const started = await runFullFlow({
      previous,
      tableDrugs: [DRUG_4],
      linkDrugs: [DRUG_8],
      cPairs: [makeCPair(DRUG_8, PROBABLE, MARKER_8)],
    });
    expect(started.reloaded.evalSummary.pairEvals?.some((p) => p.drug === DRUG_8 && isOffTablePair(p) && has8mgLock(p) && hasMarker(p, MARKER_8))).toBe(true);

    // 공백 편집: 4mg -> 4 mg
    const spaced = structuredClone(started.reloaded);
    spaced.suspectRows[0].drug = `${BASE} 4 mg`;
    // 재계산 전 목록·저장·재열기
    expect(listedPairEvals(spaced).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);
    const [spacedPreReload] = parseSavedCases([JSON.stringify(spaced)], DEFAULT_REPORT_CONFIG);
    expect(listedPairEvals(spacedPreReload).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);

    // 평가 방식(정책) 전환 재계산
    const switched = await applyCaseCausalityFromFacts(spacedPreReload, 'strict', DEFAULT_REPORT_CONFIG);
    const [switchedReload] = parseSavedCases([JSON.stringify(switched)], DEFAULT_REPORT_CONFIG);
    const p8Switched = switchedReload.evalSummary.pairEvals?.find((p) => p.drug === DRUG_8);
    expect(p8Switched && isOffTablePair(p8Switched)).toBe(true);
    expect(has8mgLock(p8Switched)).toBe(true);
    expect(hasMarker(p8Switched, MARKER_8)).toBe(true);

    // 4 mg -> 4mg 복귀
    const back = structuredClone(switchedReload);
    back.suspectRows[0].drug = DRUG_4;
    const backCalc = await applyCaseCausalityFromFacts(back, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(backCalc.evalSummary.pairEvals?.some((p) => p.drug === DRUG_8 && isOffTablePair(p) && has8mgLock(p) && hasMarker(p, MARKER_8))).toBe(true);

    // 8mg 행 다시 추가 -> 중복 없이 1회 재연결
    const reAdded = structuredClone(backCalc);
    reAdded.suspectRows.push(suspectRow(DRUG_8));
    const reconnected = await applyCaseCausalityFromFacts(reAdded, 'clinical', DEFAULT_REPORT_CONFIG);
    const allPairs = reconnected.evalSummary.pairEvals ?? [];
    expect(countByKey(allPairs, DRUG_8)).toBe(1);
    const p8Reconnected = allPairs.find((p) => p.drug === DRUG_8);
    expect(p8Reconnected && !isOffTablePair(p8Reconnected)).toBe(true);
    expect(has8mgLock(p8Reconnected)).toBe(true);
    expect(hasMarker(p8Reconnected, MARKER_8)).toBe(true);

    // 실제 개명·마지막 행 삭제 대조: 기존 의미 유지
    const renamed = structuredClone(started.reloaded);
    renamed.suspectRows[0].drug = '완전히다른약 99mg';
    const renamedCalc = await applyCaseCausalityFromFacts(renamed, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(renamedCalc.evalSummary.pairEvals?.some((p) => p.drug === DRUG_8)).toBe(false);

    const lastDeleted = structuredClone(started.reloaded);
    lastDeleted.suspectRows = [];
    const deletedCalc = await applyCaseCausalityFromFacts(lastDeleted, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(deletedCalc.evalSummary.pairEvals?.some((p) => p.drug === DRUG_8)).toBe(false);
  });
});

describe('문제 ③: 단일 약물 함량 생략 재리뷰 시 잠금 + 최신 AI 원답 동시 보존', () => {
  test('한국형 1번 메모만 잠근 뒤 함량 생략 재리뷰: 잠금 보존 + Naranjo 2번 원답·표시값 모두 갱신 (역방향 포함)', async () => {
    const start = await runFullFlow({
      previous: makeWorking(),
      tableDrugs: [DRUG_8],
      linkDrugs: [DRUG_8],
      cPairs: [makeCPair(DRUG_8, PROBABLE, MARKER_8)],
    });
    const prior = structuredClone(start.reloaded);
    const pair0 = prior.evalSummary.pairEvals!.find((p) => p.drug === DRUG_8)!;
    pair0.korItems![0].locked = true;
    pair0.korItems![0].note = LOCK_MEMO;
    const [prev] = parseSavedCases([JSON.stringify(prior)], DEFAULT_REPORT_CONFIG);

    const reReviewed = await runFullFlow({
      previous: prev,
      tableDrugs: [DRUG_8],
      linkDrugs: [BASE],
      cPairs: [makeCPair(BASE, POSSIBLE, MARKER_FRESH)],
      cDrug: BASE,
      cWho: POSSIBLE,
      cMarker: MARKER_FRESH,
    });
    const afterPairs = reReviewed.reloaded.evalSummary.pairEvals ?? [];
    expect(afterPairs).toHaveLength(1);
    const final8 = afterPairs[0];
    expect(final8.drug).toBe(DRUG_8);
    expect(isOffTablePair(final8)).toBe(false);
    expect(has8mgLock(final8)).toBe(true);
    expect(final8.aiNaranjoItems?.some((item) => item.note === MARKER_FRESH)).toBe(true);
    expect(final8.naranjoItems?.some((item) => item.note === MARKER_FRESH)).toBe(true);
    expect(final8.aiNaranjoItems?.some((item) => item.note === MARKER_8)).toBe(false);
    expect(final8.naranjoItems?.some((item) => item.note === MARKER_8)).toBe(false);

    // 역방향: Naranjo 2번 잠금 + 한국형 1번 새 근거
    const priorNar = structuredClone(start.reloaded);
    const pairNar = priorNar.evalSummary.pairEvals!.find((p) => p.drug === DRUG_8)!;
    pairNar.naranjoItems![1].locked = true;
    pairNar.naranjoItems![1].note = LOCK_MEMO;
    const [prevNar] = parseSavedCases([JSON.stringify(priorNar)], DEFAULT_REPORT_CONFIG);
    const reReviewedNar = await runFullFlow({
      previous: prevNar,
      tableDrugs: [DRUG_8],
      linkDrugs: [BASE],
      cPairs: [{
        drug: BASE,
        term: TERM_RASH,
        who: POSSIBLE,
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 1, MARKER_FRESH_KOR),
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 1, MARKER_FRESH),
      }],
      cDrug: BASE,
      cWho: POSSIBLE,
      cMarker: MARKER_FRESH,
    });
    const finalNar = reReviewedNar.reloaded.evalSummary.pairEvals![0];
    expect(finalNar.drug).toBe(DRUG_8);
    expect(finalNar.naranjoItems?.some((item) => item.locked && item.note === LOCK_MEMO)).toBe(true);
    expect(finalNar.aiKorItems?.some((item) => item.note === MARKER_FRESH_KOR)).toBe(true);
    expect(finalNar.korItems?.some((item) => item.note === MARKER_FRESH_KOR)).toBe(true);
    expect(finalNar.aiNaranjoItems?.some((item) => item.note === MARKER_FRESH)).toBe(true);

    // 복원: 1회차 복원은 해당 대상의 최신 AI 원답으로 돌아가고, 2회차 복원은 무변화다.
    const latestKorLocked = reReviewed.reloaded;
    const targetPair = latestKorLocked.evalSummary.pairEvals![0];
    const targetKey = `${TERM_RASH.toLowerCase()}::${DRUG_8.toLowerCase()}`;
    const r1 = applyEvalSummaryPatchWithStatus(
      latestKorLocked,
      {},
      {
        caseId: latestKorLocked.id,
        target: { kind: 'pair', pairKey: targetKey },
        action: { kind: 'reset', scale: 'kor' },
      },
    );
    expect(r1.status).toBe('applied');
    const restoredPair = r1.next.evalSummary.pairEvals!.find((p) => p.id === targetPair.id)!;
    expect(restoredPair.korItems?.some((item) => item.locked)).toBe(false);
    expect(restoredPair.korItems?.[0]?.note).toBe(MARKER_FRESH);
    const r2 = applyEvalSummaryPatchWithStatus(
      r1.next,
      {},
      {
        caseId: r1.next.id,
        target: { kind: 'pair', pairKey: targetKey },
        action: { kind: 'reset', scale: 'kor' },
      },
    );
    expect(r2.status).toBe('unchanged');
  });

  test('WHO 잠금·유효 0점·미응답·규칙 전용 쌍·구형 요약 전용 쌍 경계 보존', async () => {
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'boundary_preservation',
      isBlank: false,
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [suspectRow(DRUG_8)],
    };
    const ruleOnlyLocked: PairEval = {
      id: 'rule_only',
      drug: DRUG_8,
      term: TERM_RASH,
      who: POSSIBLE,
      whoLocked: true,
      kor: '0점 (Unlikely)',
      naranjo: '미평가',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '',
      source: 'rule',
      korItems: [
        { label: KOR_CHECKLIST_LABELS[0], state: 'na', score: 0, note: '유효 0점 잠금', locked: true },
        { label: KOR_CHECKLIST_LABELS[1], state: 'na', score: 0, note: '미응답 잠금', unanswered: true, locked: true },
      ],
    };
    const built = await buildPairEvalsForCase(c, 'clinical', [ruleOnlyLocked]);
    expect(built).toHaveLength(1);
    expect(built[0].who).toBe(POSSIBLE);
    expect(built[0].whoLocked).toBe(true);
    expect(built[0].aiWho).toBeUndefined();
    expect(built[0].aiKorItems).toBeUndefined();
    expect(built[0].korItems?.[0]).toMatchObject({ score: 0, locked: true, note: '유효 0점 잠금' });
    expect(built[0].korItems?.[1]).toMatchObject({ unanswered: true, locked: true, note: '미응답 잠금' });
    expect(choosePairWho({ ...c, evalSummary: { ...c.evalSummary, pairEvals: built } }, built[0].id, null).evalSummary.pairEvals![0].whoLocked).toBeUndefined();

    // 구형 요약 전용 쌍(문항 없음)
    const legacy: PairEval = {
      id: 'legacy_pair',
      drug: DRUG_8,
      term: TERM_RASH,
      who: PROBABLE,
      aiWho: PROBABLE,
      kor: '6점 (Probable)',
      naranjo: '미평가',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '',
      source: 'ai',
    };
    const legacyBuilt = await buildPairEvalsForCase(c, 'clinical', [legacy]);
    expect(legacyBuilt[0].kor).toBe('6점 (Probable)');
    expect(legacyBuilt[0].aiKorItems).toBeUndefined();

    // 대표 선정 일치 및 다중 회차·두 증상 분리
    const twoSym: AdrCase = {
      ...c,
      adrRows: [adrRow(TERM_RASH), adrRow(TERM_ITCH)],
      suspectRows: [suspectRow(DRUG_8, { startDate: '2026-01-01', action: '용량변경없음' }), suspectRow(DRUG_8, { startDate: '2026-02-01', action: '투여중지' })],
    };
    const builtTwo = await buildPairEvalsForCase(twoSym, 'clinical', [
      { id: 's1', drug: DRUG_8, term: TERM_RASH, who: PROBABLE, aiWho: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
      { id: 's2', drug: DRUG_8, term: TERM_ITCH, who: UNLIKELY, aiWho: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
    ]);
    expect(builtTwo).toHaveLength(2);
    expect(representativePair(builtTwo)?.term).toBe(TERM_RASH);
    expect(derivePairFactsWithSources(twoSym, twoSym.adrRows[0], twoSym.suspectRows[0]).authoritativeFacts).toBeDefined();
    expect(dedupePairEvals([
      { ...legacy, drug: `${BASE} 8mg` },
      { ...legacy, id: 'dup', drug: `${BASE} 8 mg` },
    ])).toHaveLength(1);
    expect(dedupePairEvals([
      { ...legacy, drug: `${BASE} 8mg` },
      { ...legacy, id: 'er', drug: `${BASE} 서방 8mg` },
    ])).toHaveLength(2);
  });

  test('문장 귀속(matchPairForSentence)은 서방형과 명시 성분을 혼동하지 않는다', () => {
    const releasePairs = [
      { drug: `${BASE} 서방 8mg`, term: TERM_RASH, who: UNLIKELY },
      { drug: `${BASE} 8mg`, term: TERM_RASH, who: PROBABLE },
    ];
    expect(matchPairForSentence(`${BASE} 8mg의 ${TERM_RASH}은 Probable.`, releasePairs)?.drug).toBe(`${BASE} 8mg`);
    expect(matchPairForSentence(`${BASE} 서방 8mg의 ${TERM_RASH}은 Unlikely.`, releasePairs)?.drug).toBe(`${BASE} 서방 8mg`);

    const compPairs = [
      { drug: `${BASE} 8mg (성분가)`, term: TERM_RASH, who: PROBABLE },
      { drug: `${BASE} 8mg (성분나)`, term: TERM_RASH, who: UNLIKELY },
    ];
    expect(matchPairForSentence(`${BASE} 8mg (성분가)의 ${TERM_RASH}은 Probable.`, compPairs)?.drug).toBe(`${BASE} 8mg (성분가)`);
    expect(matchPairForSentence(`${BASE} 8mg (성분나)의 ${TERM_RASH}은 Unlikely.`, compPairs)?.drug).toBe(`${BASE} 8mg (성분나)`);
    expect(matchPairForSentence(`${BASE} 8mg (성분가)의 ${TERM_RASH}은 Probable.`, [compPairs[1]])).toBeNull();
  });

  test('reviewCausalityGuard는 서방형과 일반형이 공존할 때 각 쌍을 섞지 않는다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [suspectRow(`${BASE} 서방 8mg`), suspectRow(`${BASE} 8mg`)],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          { id: 'p_er', drug: `${BASE} 서방 8mg`, term: TERM_RASH, who: UNLIKELY, aiWho: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
          { id: 'p_reg', drug: `${BASE} 8mg`, term: TERM_RASH, who: POSSIBLE, aiWho: POSSIBLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
        ],
      },
    };
    const warnings = new Set<string>();
    applyReviewCausalityGuardrails(
      c,
      [{ id: 'ai_reg', drug: `${BASE} 8mg`, term: TERM_RASH, who: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '' }],
      warnings,
    );
    expect([...warnings].some((w) => w.includes(`${BASE} 서방 8mg`))).toBe(false);
    expect([...warnings].some((w) => w.includes(`${BASE} 8mg`) && !w.includes('서방'))).toBe(true);
  });
});
