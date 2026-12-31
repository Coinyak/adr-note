import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { matchPairForSentence, reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { isOffTablePair, representativePair } from '../domain/gradeStatus';
import type { AdrCase, PairEval } from '../types/adr';
import { buildGradeRecheckPrompt, gradeRecheckTargets, parseGradeRecheckReply } from '../workspace/ai/gradeRecheck';
import { correctOpinionWithReport } from '../workspace/ai/gradeRecheckOpinion';
import { parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import {
  buildPairEvalsForCase,
  dedupePairEvals,
  listedPairEvals,
  replaceAiPairEvals,
  resolveRepresentativeRows,
} from '../workspace/pairEvaluation';
import { applyParsedReview } from '../workspace/reviewResult';
import { derivePairFactsWithSources } from '../workspace/scopedFactAuthority';
import { choosePairWho } from '../workspace/whoChoice';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import {
  adrRow,
  BASE,
  countByKey,
  DRUG_4,
  DRUG_8,
  DRUG_8_SPACED,
  DRUG_80,
  DRUG_C,
  has8mgLock,
  hasMarker,
  LOCK_MEMO,
  makeChecklist,
  makePriorWith8mgLock,
  makeWorking,
  MARKER_8,
  MARKER_80,
  POSSIBLE,
  PROBABLE,
  suspectRow,
  TERM_ITCH,
  TERM_RASH,
  UNLIKELY,
} from './support/pairIntegrityFixtures';

describe('함량 충돌 · 공백 변형 · 모호 후보 · 다중 회차 반례', () => {
  test('A 4mg 명시 vs C 80mg 충돌은 병합하지 않고 각각 분리 보존한다', () => {
    const parsed = buildParsedReview({
      ok: true,
      mode: 'decomposed',
      rows: {
        adrRows: [adrRow(TERM_RASH)],
        suspectRows: [suspectRow(DRUG_4)],
        concomRows: [],
        pairEvals: [{ drug: DRUG_4, term: TERM_RASH }],
      },
      opinion: `${DRUG_80}의 ${TERM_RASH}은 Probable로 평가.`,
      aiWho: PROBABLE,
      aiPairs: [{
        drug: DRUG_80,
        term: TERM_RASH,
        who: PROBABLE,
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_80),
      }],
      timeline: [],
      mapCalls: 0, extractCalls: 0, repairCalls: 0, opinionCalls: 0, llmCalls: 0,
      spans: [], annotations: [], pageIndex: [],
      compiledRules: { promptBlock: '' } as never,
      evidence: [], ruleEval: null, violations: [], verification: [], repullContext: '', repullHits: [],
    });
    const pairs = parsed?.data.causality?.pairs ?? [];
    expect(pairs).toHaveLength(2);
    expect(hasMarker(pairs.find((pair) => pair.drug === DRUG_4) as PairEval, MARKER_80)).toBe(false);
    expect(hasMarker(pairs.find((pair) => pair.drug === DRUG_80) as PairEval, MARKER_80)).toBe(true);
  });

  test('8mg vs 8 mg 공백 차이는 정상 단일 연결되고 잠금과 중복 0건을 유지한다', async () => {
    const base = makeWorking();
    const previous = makePriorWith8mgLock(base, [DRUG_8]);
    const parsed = buildParsedReview({
      ok: true,
      mode: 'decomposed',
      rows: {
        adrRows: [adrRow(TERM_RASH)],
        suspectRows: [suspectRow(DRUG_8)],
        concomRows: [],
        pairEvals: [{ drug: DRUG_8_SPACED, term: TERM_RASH }],
      },
      opinion: `${DRUG_8_SPACED}의 ${TERM_RASH}은 Possible.`,
      aiWho: POSSIBLE,
      aiPairs: [{
        drug: DRUG_8_SPACED,
        term: TERM_RASH,
        who: POSSIBLE,
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 3, MARKER_8),
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8),
      }],
      timeline: [],
      mapCalls: 0, extractCalls: 0, repairCalls: 0, opinionCalls: 0, llmCalls: 0,
      spans: [], annotations: [], pageIndex: [],
      compiledRules: { promptBlock: '' } as never,
      evidence: [], ruleEval: null, violations: [], verification: [], repullContext: '', repullHits: [],
    })!;
    expect(parsed.data.causality?.pairs).toHaveLength(1);
    const applied = applyParsedReview({
      working: previous,
      parsed,
      sourceDetail: previous.detail,
      sourceRawEmr: previous.rawEmr,
      reportProgress: () => {},
    });
    expect(applied.working.evalSummary.pairEvals).toHaveLength(1);
    expect(has8mgLock(applied.working.evalSummary.pairEvals![0])).toBe(true);
    const calc = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: false, newAiReview: true,
    });
    expect(calc.evalSummary.pairEvals).toHaveLength(1);
    expect(isOffTablePair(calc.evalSummary.pairEvals![0])).toBe(false);
    expect(has8mgLock(calc.evalSummary.pairEvals![0])).toBe(true);
    expect(dedupePairEvals([
      { ...calc.evalSummary.pairEvals![0], drug: DRUG_8 },
      { ...calc.evalSummary.pairEvals![0], drug: DRUG_8_SPACED, id: 'dup_spaced' },
    ])).toHaveLength(1);
  });

  test('두 후보 모두 함량 미상이면 순서와 무관하게 어느 행에도 임의 귀속하지 않는다', async () => {
    const tablet = `${BASE} 정`;
    const inj = `${BASE} 주사`;
    for (const drugs of [[tablet, inj], [inj, tablet]]) {
      const c: AdrCase = {
        ...createBlankCase(),
        id: 'ambig_no_strength',
        isBlank: false,
        adrRows: [adrRow(TERM_RASH)],
        suspectRows: drugs.map((drug) => suspectRow(drug)),
        evalSummary: {
          ...createBlankCase().evalSummary,
          pairEvals: [{
            id: 'ai_pair_0_발진',
            term: TERM_RASH,
            drug: BASE,
            who: PROBABLE,
            aiWho: PROBABLE,
            kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai',
          }],
        },
      };
      const built = await buildPairEvalsForCase(c, 'clinical', c.evalSummary.pairEvals);
      expect(built.filter((pair) => !isOffTablePair(pair)).some((pair) => pair.who === PROBABLE)).toBe(false);
      expect(built.filter((pair) => isOffTablePair(pair)).some((pair) => pair.drug === BASE && pair.who === PROBABLE)).toBe(true);
    }
  });

  test('동일 약 다중 회차와 2증상: 회차 불일치 시 첫 행 사실을 단정하지 않고 쌍 중복을 만들지 않는다', async () => {
    const ep1 = suspectRow(DRUG_8, { startDate: '2026-01-01', action: '용량변경없음', rechallenge: '모름' });
    const ep2 = suspectRow(DRUG_8, { startDate: '2026-02-10', action: '투여중지', rechallenge: '재투여함 - 이상사례 재발' });
    const c: AdrCase = {
      ...createBlankCase(),
      id: 'multi_episode',
      isBlank: false,
      adrRows: [
        adrRow(TERM_RASH, { startDate: '2026-02-04', outcome: '회복됨' }),
        adrRow(TERM_ITCH, { startDate: '2026-02-05', outcome: '회복됨' }),
      ],
      suspectRows: [ep1, ep2],
    };
    const prev: PairEval[] = [
      { id: 'ai_pair_0_발진', term: TERM_RASH, drug: DRUG_8, who: POSSIBLE, aiWho: POSSIBLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '회복됨', source: 'ai' },
      { id: 'ai_pair_1_가려움', term: TERM_ITCH, drug: DRUG_8, who: UNLIKELY, aiWho: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '회복됨', source: 'ai' },
    ];
    const built = await buildPairEvalsForCase(c, 'clinical', prev);
    expect(built).toHaveLength(2);
    expect(built.map((pair) => pair.term)).toEqual([TERM_RASH, TERM_ITCH]);
    expect(resolveRepresentativeRows(c, built)).toBeNull();
    const facts = derivePairFactsWithSources(c, c.adrRows[0], ep1);
    expect(facts.authoritativeFacts.rechallengeRecurred).not.toBe(true);
    const builtPair = await buildPairEvalsForCase({ ...c, detail: '' }, 'clinical', [{ ...prev[0], aiWho: PROBABLE, who: PROBABLE }]);
    expect(builtPair.find((pair) => pair.term === TERM_RASH)?.gradeConflict ?? '').not.toContain('용량변경없음');
  });

  test('Step C 부분 수리 병합은 공백 변형과 명시 함량을 유지한다', () => {
    const merged = parseStepCReply(
      JSON.stringify({ opinion: '수리 의견', pairs: [{ drug: DRUG_8, term: TERM_RASH, who: POSSIBLE }] }),
      [{ drug: BASE, term: TERM_RASH, who: PROBABLE, naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8) }],
    );
    expect(merged.aiPairs).toHaveLength(1);
    expect(merged.aiPairs[0].drug).toBe(DRUG_8);
    expect(merged.aiPairs[0].naranjoItems?.some((item) => item.note === MARKER_8)).toBe(true);
  });
});

describe('AI 생략 vs 직접 편집 · 표 밖 보존 후 편집 3종', () => {
  test('AI 재리뷰가 잠긴 8mg 쌍을 누락해도 표 밖 보존하고, 없는 AI 원답을 만들지 않으며, 행 복귀 시 1회 재연결한다', async () => {
    const base = makeWorking();
    const priorRuleLocked: AdrCase = {
      ...structuredClone(base),
      suspectRows: [suspectRow(DRUG_8), suspectRow(DRUG_4)],
      adrRows: [adrRow(TERM_RASH)],
      evalSummary: {
        ...base.evalSummary,
        pairEvals: [{
          id: 'pair_0_0_발진',
          drug: DRUG_8,
          term: TERM_RASH,
          who: POSSIBLE,
          kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'rule',
          korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: LOCK_MEMO }],
        }],
      },
    };
    const aiOmitted = replaceAiPairEvals(
      [{ drug: DRUG_4, term: TERM_RASH, who: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' }],
      priorRuleLocked.evalSummary.pairEvals,
    );
    const afterOmit = await buildPairEvalsForCase(
      { ...priorRuleLocked, suspectRows: [suspectRow(DRUG_4)] },
      'clinical',
      aiOmitted,
      { preserveUnmatchedLocked: true },
    );
    const off8 = afterOmit.find((pair) => pair.drug === DRUG_8 && pair.term === TERM_RASH);
    expect(off8).toBeDefined();
    expect(isOffTablePair(off8!)).toBe(true);
    expect(has8mgLock(off8)).toBe(true);
    expect(off8?.aiWho).toBeUndefined();
    expect(off8?.aiKor).toBeUndefined();
    expect(off8?.aiNaranjo).toBeUndefined();
    expect(off8?.aiKorItems).toBeUndefined();
    expect(off8?.aiNaranjoItems).toBeUndefined();

    const restoredCase: AdrCase = {
      ...priorRuleLocked,
      suspectRows: [suspectRow(DRUG_4), suspectRow(DRUG_8)],
      evalSummary: { ...priorRuleLocked.evalSummary, pairEvals: afterOmit },
    };
    const reconnected = await buildPairEvalsForCase(restoredCase, 'clinical', afterOmit);
    expect(countByKey(reconnected, DRUG_8)).toBe(1);
    const pair8 = reconnected.find((pair) => pair.drug === DRUG_8)!;
    expect(isOffTablePair(pair8)).toBe(false);
    expect(has8mgLock(pair8)).toBe(true);
    expect(pair8.aiWho).toBeUndefined();

    const unlocked = choosePairWho({ ...restoredCase, evalSummary: { ...restoredCase.evalSummary, pairEvals: reconnected } }, pair8.id, null);
    const [reloaded] = parseSavedCases([JSON.stringify(unlocked)], DEFAULT_REPORT_CONFIG);
    const reloaded8 = reloaded.evalSummary.pairEvals!.find((pair) => pair.drug === DRUG_8)!;
    expect(reloaded8.aiWho).toBeUndefined();
    expect(reloaded8.aiKorItems).toBeUndefined();
    expect(reloaded8.aiNaranjoItems).toBeUndefined();
  });

  test('표 밖 8mg 보존 직후 무관한 제3약 삭제·개명, 함량 보정, 동일 약 2행 중 1행 삭제를 올바르게 처리한다', async () => {
    const base = makeWorking();
    const start: AdrCase = {
      ...base,
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [suspectRow(DRUG_4), suspectRow(DRUG_C)],
      evalSummary: {
        ...base.evalSummary,
        pairEvals: [{
          id: 'ai_pair_0_발진',
          drug: DRUG_8,
          term: TERM_RASH,
          who: PROBABLE,
          aiWho: PROBABLE,
          kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai',
          korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: LOCK_MEMO }],
          naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8),
        }],
      },
    };
    const withOffTable = await applyCaseCausalityFromFacts(start, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { recomputePairs: false });
    expect(isOffTablePair(withOffTable.evalSummary.pairEvals!.find((p) => p.drug === DRUG_8)!)).toBe(true);

    const dropThird = { ...withOffTable, suspectRows: [suspectRow(DRUG_4)] };
    expect(listedPairEvals(dropThird).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);
    const recalcDropThird = await applyCaseCausalityFromFacts(dropThird, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(recalcDropThird.evalSummary.pairEvals!.some((p) => p.drug === DRUG_8 && has8mgLock(p) && hasMarker(p, MARKER_8))).toBe(true);

    const renameThird = { ...withOffTable, suspectRows: [suspectRow(DRUG_4), suspectRow('개명된 제3약 20mg')] };
    expect(listedPairEvals(renameThird).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);

    const unspecifiedStart: AdrCase = {
      ...base,
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [suspectRow(BASE)],
      evalSummary: {
        ...base.evalSummary,
        pairEvals: [{
          id: 'off_0_발진',
          drug: DRUG_8,
          term: TERM_RASH,
          who: PROBABLE,
          aiWho: PROBABLE,
          kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai',
          tableNames: JSON.stringify([[TERM_RASH], [BASE]]),
          korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, locked: true, note: LOCK_MEMO }],
          naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8),
        }],
      },
    };
    const fixedTo8 = { ...unspecifiedStart, suspectRows: [suspectRow(DRUG_8)] };
    expect(listedPairEvals(fixedTo8).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);
    const recalcFixed = await applyCaseCausalityFromFacts(fixedTo8, 'clinical', DEFAULT_REPORT_CONFIG);
    const fixed8 = recalcFixed.evalSummary.pairEvals!.find((p) => p.drug === DRUG_8)!;
    expect(isOffTablePair(fixed8)).toBe(false);
    expect(has8mgLock(fixed8)).toBe(true);
    expect(hasMarker(fixed8, MARKER_8)).toBe(true);

    const two4mg = await applyCaseCausalityFromFacts(
      { ...withOffTable, suspectRows: [suspectRow(DRUG_4), suspectRow(DRUG_4)] },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const one4mg = { ...two4mg, suspectRows: [suspectRow(DRUG_4)] };
    expect(listedPairEvals(one4mg).some((p) => p.drug === DRUG_8 && has8mgLock(p))).toBe(true);
    const no4mg = await applyCaseCausalityFromFacts({ ...one4mg, suspectRows: [] }, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(no4mg.evalSummary.pairEvals!.some((p) => p.drug === DRUG_8)).toBe(false);
  });
});

describe('하류 매칭(가드 · 재확인 · 의견 문장 귀속) 함량 일관성', () => {
  test('matchPairForSentence는 8mg 문장을 4mg 쌍에 오귀속하지 않고 8mg·4mg 공존 시 정확히 고른다', () => {
    const only4 = [{ drug: DRUG_4, term: TERM_RASH, who: UNLIKELY }];
    expect(matchPairForSentence(`${DRUG_8}의 ${TERM_RASH}은 Probable로 평가한다.`, only4)).toBeNull();

    const both = [
      { drug: DRUG_4, term: TERM_RASH, who: UNLIKELY },
      { drug: DRUG_8, term: TERM_RASH, who: PROBABLE },
    ];
    expect(matchPairForSentence(`${DRUG_8}의 ${TERM_RASH}은 Probable로 평가한다.`, both)?.drug).toBe(DRUG_8);
    expect(matchPairForSentence(`${DRUG_8_SPACED}의 ${TERM_RASH}은 Probable로 평가한다.`, both)?.drug).toBe(DRUG_8);

    const reconciled = reconcileOpinionCausality(`${DRUG_8}의 ${TERM_RASH}은 WHO-UMC Probable로 판단한다.`, {
      ...createBlankCase().evalSummary,
      who: UNLIKELY,
      pairEvals: [
        { id: 'p4', drug: DRUG_4, term: TERM_RASH, who: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '' },
        { id: 'p8', drug: DRUG_8, term: TERM_RASH, who: POSSIBLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '' },
      ],
    });
    expect(reconciled.conflicts.every((c) => c.drug !== DRUG_4)).toBe(true);
    expect(reconciled.conflicts.some((c) => c.drug === DRUG_8)).toBe(true);

    const fix = correctOpinionWithReport(
      `${DRUG_8}의 ${TERM_RASH}은 WHO-UMC Probable로 판단한다.`,
      JSON.stringify({ sentences: [{ before: `${DRUG_8}의 ${TERM_RASH}은 WHO-UMC Probable로 판단한다.`, after: `${DRUG_8}의 ${TERM_RASH}은 WHO-UMC Possible로 판단한다.` }] }),
      { changed: [{ drug: DRUG_8, term: TERM_RASH, from: 'Probable', to: 'Possible' }], pairs: both },
    );
    expect(fix.appliedCount).toBe(1);
    expect(fix.opinion).toContain('Possible');
  });

  test('reviewCausalityGuard와 gradeRecheck은 8mg와 4mg을 혼동하지 않고 8mg/8 mg 공백만 같게 취급한다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [suspectRow(DRUG_4), suspectRow(DRUG_8)],
      evalSummary: {
        ...createBlankCase().evalSummary,
        pairEvals: [
          { id: 'p4', drug: DRUG_4, term: TERM_RASH, who: UNLIKELY, aiWho: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
          { id: 'p8', drug: DRUG_8, term: TERM_RASH, who: POSSIBLE, aiWho: POSSIBLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
        ],
      },
    };
    const warnings = new Set<string>();
    applyReviewCausalityGuardrails(
      c,
      [{ id: 'ai_pair_0_발진', drug: BASE, term: TERM_RASH, who: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '' }],
      warnings,
    );
    expect([...warnings].some((w) => w.includes(DRUG_4))).toBe(false);

    const targets = gradeRecheckTargets({
      pairs: [
        { drug: DRUG_4, term: TERM_RASH, who: UNLIKELY },
        {
          drug: DRUG_8_SPACED,
          term: TERM_RASH,
          who: PROBABLE,
          korItems: makeChecklist(KOR_CHECKLIST_LABELS, 2, 0, '미확인'),
          naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 3, 0, '미확인'),
        },
      ],
      who: PROBABLE,
      opinion: `${DRUG_8_SPACED} 발진 Probable.`,
      rows: { adrRows: c.adrRows, suspectRows: c.suspectRows, concomRows: [] },
      evaluator: c,
    });
    expect(targets.map((target) => target.pair.drug)).toEqual([DRUG_8_SPACED]);
    expect(buildGradeRecheckPrompt({ source: '합성 원문', targets, onlyPair: false })).toContain(DRUG_8_SPACED);
    expect(parseGradeRecheckReply(
      JSON.stringify({ pairs: [{ drug: DRUG_8, reaction: TERM_RASH, who: 'Possible' }] }),
      targets,
      false,
    ).get(targets[0].index)).toBe('Possible');
    expect(parseGradeRecheckReply(
      JSON.stringify({ pairs: [{ drug: DRUG_4, reaction: TERM_RASH, who: 'Possible' }] }),
      targets,
      false,
    ).size).toBe(0);
    expect(representativePair(c.evalSummary.pairEvals)?.drug).toBe(DRUG_8);
  });
});
