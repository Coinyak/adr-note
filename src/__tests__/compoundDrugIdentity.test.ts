import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { isOffTablePair } from '../domain/gradeStatus';
import type { AdrCase, PairEval } from '../types/adr';
import { classifyDrugMatch, drugIdentityKey } from '../utils/drugNameMatch';
import { parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import {
  buildPairEvalsForCase,
  dedupePairEvals,
  replaceAiPairEvals,
} from '../workspace/pairEvaluation';
import { applyParsedReview } from '../workspace/reviewResult';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import {
  adrRow,
  assertKaersDrugPairConsistency,
  countByKey,
  has8mgLock,
  hasMarker,
  LOCK_MEMO,
  makeChecklist,
  makeWorking,
  MARKER_8,
  POSSIBLE,
  PROBABLE,
  runPipelineScenario,
  suspectRow,
  TERM_RASH,
  UNLIKELY,
} from './support/pairIntegrityFixtures';

const MARKER_OTHER = '합성 근거 다른제품';
const COMP_BASE = '합성복합정';

function makePriorFor(target: string, tableDrugs: string[]): AdrCase {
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
        id: 'prior_x',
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
    },
  };
}

function makeCPair(drug: string, who: string, marker: string) {
  return {
    drug,
    term: TERM_RASH,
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
}) {
  const { output } = await runPipelineScenario({
    evaluator: params.previous,
    tableDrugs: params.tableDrugs,
    linkDrugs: params.linkDrugs,
    cDrug: params.cDrug ?? params.cPairs[0].drug,
    cWho: params.cWho ?? params.cPairs[0].who,
    cMarker: MARKER_8,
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
  return { parsed: parsed!, reloaded };
}

describe('결함 1: 복합제 성분별 함량 묶음 보존 및 동일성 판별', () => {
  test.each([
    {
      label: '성분마다 괄호',
      x: `${COMP_BASE} (성분가 8mg) (성분나 4mg)`,
      y: `${COMP_BASE} (성분가 4mg) (성분나 8mg)`,
    },
    {
      label: '한 괄호 내 + 결합',
      x: `${COMP_BASE} (성분가 8mg + 성분나 4mg)`,
      y: `${COMP_BASE} (성분가 4mg + 성분나 8mg)`,
    },
    {
      label: '괄호 없음 인라인 + 결합',
      x: `${COMP_BASE} 성분가 8mg + 성분나 4mg`,
      y: `${COMP_BASE} 성분가 4mg + 성분나 8mg`,
    },
    {
      label: '성분 먼저 괄호 + 결합 (pre)',
      x: `${COMP_BASE} (성분가) 8mg + (성분나) 4mg`,
      y: `${COMP_BASE} (성분나) 8mg + (성분가) 4mg`,
    },
    {
      label: '함량 먼저 괄호 + 결합 (post)',
      x: `${COMP_BASE} 8mg (성분가) + 4mg (성분나)`,
      y: `${COMP_BASE} 8mg (성분나) + 4mg (성분가)`,
    },
    {
      label: '성분 먼저 괄호 구분자 생략 (preNoPlus)',
      x: `${COMP_BASE} (성분가) 8mg (성분나) 4mg`,
      y: `${COMP_BASE} (성분나) 8mg (성분가) 4mg`,
    },
  ])('$label: X와 Y는 충돌로 분리되고 역순·양쪽 명시·표 밖 보존·행 복귀가 모두 정확하다', async ({ x, y }) => {
    expect(classifyDrugMatch(x, y)).toBe('conflict');
    expect(drugIdentityKey(x)).not.toBe(drugIdentityKey(y));

    const previous = makePriorFor(x, [x, y]);

    // 1. X만 명시 — 표 순서 정/역 모두 X에만 잠금·근거 유지
    for (const tableDrugs of [[x, y], [y, x]]) {
      const res = await runFullFlow({
        previous,
        tableDrugs,
        linkDrugs: [x],
        cPairs: [makeCPair(x, PROBABLE, MARKER_8)],
      });
      const pairs = res.reloaded.evalSummary.pairEvals ?? [];
      expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([x]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([x]);
      const pX = pairs.find((p) => p.drug === x);
      expect(pX && !isOffTablePair(pX)).toBe(true);
      const kaers68 = buildKaersReportText(res.reloaded, DEFAULT_REPORT_CONFIG).sections.find((s) => s.title.includes('6~8'))!.text;
      assertKaersDrugPairConsistency(kaers68, x, TERM_RASH, y);
    }

    // 2. 양쪽 명시 — Step C 파싱 직후부터 2건, A·C·표 순서 모두 무변화
    for (const order of [[x, y], [y, x]]) {
      const cRaw = order.map((drug) => (drug === x ? makeCPair(x, PROBABLE, MARKER_8) : makeCPair(y, UNLIKELY, MARKER_OTHER)));
      const parsedC = parseStepCReply(JSON.stringify({ pairs: cRaw })).aiPairs;
      expect(parsedC).toHaveLength(2);
      expect(parsedC.find((p) => p.drug === x)?.naranjoItems?.[1]?.note).toBe(MARKER_8);
      expect(parsedC.find((p) => p.drug === y)?.naranjoItems?.[1]?.note).toBe(MARKER_OTHER);

      const res = await runFullFlow({
        previous,
        tableDrugs: [y, x],
        linkDrugs: order,
        cPairs: cRaw,
        cDrug: x,
        cWho: PROBABLE,
      });
      const pairs = res.reloaded.evalSummary.pairEvals ?? [];
      expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([x]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([x]);
      expect(pairs.filter((p) => hasMarker(p, MARKER_OTHER)).map((p) => p.drug)).toEqual([y]);
      expect(pairs.find((p) => p.drug === y)?.aiWho).toBe(UNLIKELY);
      expect(has8mgLock(pairs.find((p) => p.drug === y))).toBe(false);
    }

    // 3. Y만 표에 남음 — X는 표 밖 보존, Y로 잠금·근거 이전 없음 → X 복귀 시 1회 재연결
    const onlyY = await runFullFlow({
      previous,
      tableDrugs: [y],
      linkDrugs: [x],
      cPairs: [makeCPair(x, PROBABLE, MARKER_8)],
    });
    const onlyPairs = onlyY.reloaded.evalSummary.pairEvals ?? [];
    expect(has8mgLock(onlyPairs.find((p) => p.drug === y))).toBe(false);
    expect(hasMarker(onlyPairs.find((p) => p.drug === y), MARKER_8)).toBe(false);
    const xOff = onlyPairs.find((p) => p.drug === x);
    expect(xOff && isOffTablePair(xOff)).toBe(true);
    expect(has8mgLock(xOff)).toBe(true);
    expect(hasMarker(xOff, MARKER_8)).toBe(true);

    const restored = structuredClone(onlyY.reloaded);
    restored.suspectRows.push(suspectRow(x));
    const reconnected = await applyCaseCausalityFromFacts(restored, 'clinical', DEFAULT_REPORT_CONFIG);
    const recPairs = reconnected.evalSummary.pairEvals ?? [];
    expect(countByKey(recPairs, x)).toBe(1);
    const xBack = recPairs.find((p) => p.drug === x);
    expect(xBack && !isOffTablePair(xBack)).toBe(true);
    expect(has8mgLock(xBack)).toBe(true);
    expect(hasMarker(xBack, MARKER_8)).toBe(true);

    // 4. direct replaceAiPairEvals — Y 단독 및 양쪽 순서 무관
    const yOnly = replaceAiPairEvals([{
      drug: y, term: TERM_RASH, source: 'ai', who: POSSIBLE,
      kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '',
    }], previous.evalSummary.pairEvals, [y]);
    expect(has8mgLock(yOnly.find((p) => p.drug === y))).toBe(false);
    expect(has8mgLock(yOnly.find((p) => p.drug === x))).toBe(true);
  }, 15000);

  test('필수 대조: 온전한 성분·함량 묶음의 순서만 바뀐 동일 제품(sameTwo)은 일치하고, 무성분 순서 역전(8mg/4mg vs 4mg/8mg)은 충돌이다', () => {
    const x = `${COMP_BASE} (성분가 8mg) (성분나 4mg)`;
    const xReordered = `${COMP_BASE} (성분나 4mg) (성분가 8mg)`;
    const xCombined = `${COMP_BASE} (성분가 8mg + 성분나 4mg)`;
    const xCombinedReordered = `${COMP_BASE} (성분나 4mg + 성분가 8mg)`;

    expect(classifyDrugMatch(x, xReordered)).toBe('exact');
    expect(drugIdentityKey(x)).toBe(drugIdentityKey(xReordered));
    expect(classifyDrugMatch(xCombined, xCombinedReordered)).toBe('exact');
    expect(drugIdentityKey(xCombined)).toBe(drugIdentityKey(xCombinedReordered));
    expect(parseStepCReply(JSON.stringify({
      pairs: [makeCPair(x, PROBABLE, MARKER_8), makeCPair(xReordered, PROBABLE, MARKER_8)],
    })).aiPairs).toHaveLength(1);

    // 성분 없는 함량 순서 역전·부분 변경·농도 단위 분모·단일 괄호 위치 변경·중복 개수는 자동 병합 금지
    expect(classifyDrugMatch(`${COMP_BASE} 8mg/4mg`, `${COMP_BASE} 4mg/8mg`)).toBe('conflict');
    expect(drugIdentityKey(`${COMP_BASE} 8mg/4mg`)).not.toBe(drugIdentityKey(`${COMP_BASE} 4mg/8mg`));
    expect(classifyDrugMatch(`${COMP_BASE} 8mg/4mg`, `${COMP_BASE} 8mg/2mg`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} (8mg) (4mg)`, `${COMP_BASE} (4mg) (8mg)`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} 10mg/ml`, `${COMP_BASE} 10mg`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} (성분가 8mg) (성분나 4mg)`, `${COMP_BASE} (성분가 8mg) (성분나 2mg)`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} (성분가) 8mg + 4mg`, `${COMP_BASE} 8mg + (성분가) 4mg`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} (성분가 8mg) (성분가 8mg)`, `${COMP_BASE} (성분가 8mg)`)).toBe('conflict');
    expect(classifyDrugMatch(`${COMP_BASE} 8mg/8mg`, `${COMP_BASE} 8mg`)).toBe('conflict');

    // 완전한 성분·함량 묶음 변형(공백 생략·괄호 사이 '+'·순수 인라인 재정렬) 동치
    expect(classifyDrugMatch(`${COMP_BASE} (성분가 8mg)(성분나 4mg)`, `${COMP_BASE} (성분가 8mg) (성분나 4mg)`)).toBe('exact');
    expect(classifyDrugMatch(`${COMP_BASE} (성분가 8mg) + (성분나 4mg)`, `${COMP_BASE} (성분나 4mg) + (성분가 8mg)`)).toBe('exact');
    expect(classifyDrugMatch('성분가 8mg + 성분나 4mg', '성분나 4mg + 성분가 8mg')).toBe('exact');

    // 공백 동치 및 중복 제거
    expect(classifyDrugMatch('합성정 8 mg', '합성정 8mg')).toBe('exact');
    expect(dedupePairEvals([
      { id: '1', drug: x, term: TERM_RASH, who: PROBABLE, aiWho: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
      { id: '2', drug: xReordered, term: TERM_RASH, who: PROBABLE, aiWho: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
    ])).toHaveLength(1);
    expect(dedupePairEvals([
      { id: '1', drug: x, term: TERM_RASH, who: PROBABLE, aiWho: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
      { id: '2', drug: `${COMP_BASE} (성분가 4mg) (성분나 8mg)`, term: TERM_RASH, who: UNLIKELY, aiWho: UNLIKELY, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
    ])).toHaveLength(2);
  });

  test('브랜드 접두 인라인 재정렬은 잠금·근거 이동 및 중복이 없고 Step C 6순열을 모두 보존한다', async () => {
    const inlineX = `${COMP_BASE} 성분가 8mg + 성분나 4mg`;
    const inlineY = `${COMP_BASE} 성분나 4mg + 성분가 8mg`;
    const prevInline = makePriorFor(inlineX, [inlineX, inlineY]);
    const res = await runFullFlow({
      previous: prevInline,
      tableDrugs: [inlineY, inlineX],
      linkDrugs: [inlineY, inlineX],
      cPairs: [makeCPair(inlineY, UNLIKELY, MARKER_OTHER), makeCPair(inlineX, PROBABLE, MARKER_8)],
      cDrug: inlineX,
      cWho: PROBABLE,
    });
    const pairs = res.reloaded.evalSummary.pairEvals ?? [];
    expect(pairs.filter((p) => has8mgLock(p)).map((p) => p.drug)).toEqual([inlineX]);
    expect(pairs.filter((p) => hasMarker(p, MARKER_8)).map((p) => p.drug)).toEqual([inlineX]);
    expect(pairs.filter((p) => hasMarker(p, MARKER_OTHER)).map((p) => p.drug)).toEqual([inlineY]);
    expect(countByKey(pairs, inlineX)).toBe(1);
    expect(countByKey(pairs, inlineY)).toBe(1);

    const a = { drug: '합성제제 모래 8mg', term: TERM_RASH, who: PROBABLE };
    const b = { drug: '합성제제 모래 4mg', term: TERM_RASH, who: UNLIKELY };
    const z = { drug: '합성제제 모래', term: TERM_RASH, who: POSSIBLE };
    const sortKey = (items: ReadonlyArray<{ drug: string; term: string; who?: string }>) =>
      items.map((p) => JSON.stringify([p.drug, p.term, p.who])).sort();
    for (const perm of [[a, z, b], [b, z, a], [a, b, z], [b, a, z], [z, a, b], [z, b, a]]) {
      const got = parseStepCReply(JSON.stringify({ pairs: perm })).aiPairs;
      expect(sortKey(got)).toEqual(sortKey([a, b, z]));
    }
  });

  test('단일 복합제의 약칭 보완 및 동일 약 다회차 유지', async () => {
    const x = `${COMP_BASE} (성분가 8mg) (성분나 4mg)`;
    const c: AdrCase = {
      ...makeWorking(),
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [
        suspectRow(x, { startDate: '2026-01-01', action: '용량변경없음' }),
        suspectRow(x, { startDate: '2026-02-01', action: '투여중지' }),
      ],
    };
    const pairs: PairEval[] = [
      { id: 'p1', drug: x, term: TERM_RASH, who: PROBABLE, aiWho: PROBABLE, kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '비중대', outcome: '', source: 'ai' },
    ];
    const built = await buildPairEvalsForCase(c, 'clinical', pairs);
    expect(built).toHaveLength(1);
    expect(built[0].drug).toBe(x);
    expect(built[0].who).toBe(PROBABLE);

    // 단일 제품 약칭 부분 보완
    const repaired = parseStepCReply(
      JSON.stringify({ pairs: [{ drug: COMP_BASE, term: TERM_RASH, who: POSSIBLE }] }),
      [{ drug: x, term: TERM_RASH, who: PROBABLE, naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8) }],
    ).aiPairs;
    expect(repaired).toHaveLength(1);
    expect(repaired[0].drug).toBe(x);
    expect(repaired[0].who).toBe(POSSIBLE);
    expect(repaired[0].naranjoItems?.[1]?.note).toBe(MARKER_8);
  });
});
