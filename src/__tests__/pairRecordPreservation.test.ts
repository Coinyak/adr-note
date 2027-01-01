import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { isOffTablePair } from '../domain/gradeStatus';
import type { AdrCase, PairEval } from '../types/adr';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { classifyDrugMatch, drugIdentityKey } from '../utils/drugNameMatch';
import { parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import {
  dedupePairEvals,
  replaceAiPairEvals,
} from '../workspace/pairEvaluation';
import { applyParsedReview, applyReviewResponse } from '../workspace/reviewResult';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import {
  adrRow,
  LOCK_MEMO,
  makeChecklist,
  makeWorking,
  POSSIBLE,
  PROBABLE,
  runPipelineScenario,
  suspectRow,
  TERM_RASH,
  UNLIKELY,
} from './support/pairIntegrityFixtures';

const BASE = '시험정 여울';
const PRE_A = `${BASE} (성분다) 10mg + (성분라) 5mg`;
const PRE_B = `${BASE} (성분라) 5mg + (성분다) 10mg`;
const POST_A = `${BASE} 10mg (성분다) + 5mg (성분라)`;
const POST_B = `${BASE} 5mg (성분라) + 10mg (성분다)`;
const INLINE_A = `${BASE} 성분다 10mg + 성분라 5mg`;
const INLINE_B = `${BASE} 성분라 5mg + 성분다 10mg`;
const SWAPPED_PRE = `${BASE} (성분다) 5mg + (성분라) 10mg`;

const MEMO_A = '독립메모-갑';
const MEMO_B = '독립메모-을';
const RAW_A = '독립원답-갑';
const RAW_B = '독립원답-을';

function makeSavedPair(
  id: string,
  drug: string,
  who: string,
  memo: string,
  rawNote: string,
  opts?: { locked?: boolean; term?: string },
): PairEval {
  const locked = opts?.locked ?? true;
  const term = opts?.term ?? TERM_RASH;
  const baseItem = { label: KOR_CHECKLIST_LABELS[0], score: 3, state: 'ok' as const };
  return {
    id,
    drug,
    term,
    who,
    aiWho: who,
    source: 'ai',
    kor: '미완성 (1/8문항)',
    naranjo: '미평가',
    ctcae: '미평가',
    sae: '비중대',
    outcome: '',
    korItems: [{ ...baseItem, locked, note: memo }],
    aiKorItems: [{ ...baseItem, note: rawNote }],
  };
}

function makeTwoOwnerCase(tableDrugs: [string, string], savedPairs: PairEval[]): AdrCase {
  const base = makeWorking();
  return {
    ...base,
    id: 'synth_two_owners',
    adrRows: [adrRow(TERM_RASH)],
    suspectRows: [
      suspectRow(tableDrugs[0], { startDate: '2026-05-01', endDate: '2026-05-07', action: '투여중지', rechallenge: '모름' }),
      suspectRow(tableDrugs[1], { startDate: '2026-05-14', endDate: '', action: '용량변경없음', rechallenge: '모름' }),
    ],
    evalSummary: { ...base.evalSummary, who: PROBABLE, pairEvals: savedPairs },
  };
}

function ownerSignatures(pairs: readonly PairEval[]) {
  return pairs
    .map((p) => JSON.stringify([
      p.drug,
      (p.korItems ?? []).filter((x) => x.locked).map((x) => x.note),
      p.aiWho ?? p.who,
      (p.aiKorItems ?? []).map((x) => x.note),
    ]))
    .sort();
}

function kaersLines(c: AdrCase): string[] {
  const section = buildKaersReportText(c, DEFAULT_REPORT_CONFIG).sections.find((s) => s.title.includes('6~8'));
  return (section?.text ?? '').split('\n').filter((line) => line.startsWith('- ')).sort();
}

describe('독립 평가 기록 보존 및 주인 분리 (PR #252)', () => {
  test('1→1: 성분 표기·순서가 바뀐 재리뷰와 다회 투여행 공유는 평가 1개·복제 0개·표 밖 유령 0개를 유지한다', async () => {
    const base = makeWorking();
    const initial: AdrCase = {
      ...base,
      adrRows: [adrRow(TERM_RASH)],
      suspectRows: [
        suspectRow(PRE_A, { startDate: '2026-05-01', endDate: '2026-05-07', action: '투여중지' }),
        suspectRow(PRE_A, { startDate: '2026-05-14', endDate: '', action: '용량변경없음' }),
      ],
      evalSummary: {
        ...base.evalSummary,
        who: PROBABLE,
        pairEvals: [makeSavedPair('single_a', PRE_A, PROBABLE, MEMO_A, RAW_A)],
      },
    };
    const [reopened] = parseSavedCases([JSON.stringify(initial)], DEFAULT_REPORT_CONFIG);
    const rebuilt = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(rebuilt.evalSummary.pairEvals).toHaveLength(1);
    expect(isOffTablePair(rebuilt.evalSummary.pairEvals![0])).toBe(false);
    expect(rebuilt.evalSummary.pairEvals![0].korItems?.[0]?.note).toBe(MEMO_A);

    // 표기 순서만 바뀐 재리뷰 (1→1)
    const renamed = await runPipelineScenario({
      evaluator: { ...reopened, suspectRows: [suspectRow(PRE_B)] },
      tableDrugs: [PRE_B],
      linkDrugs: [PRE_B],
      cDrug: PRE_A,
      cWho: POSSIBLE,
      cMarker: RAW_B,
      cPairs: [{
        drug: PRE_A,
        term: TERM_RASH,
        who: POSSIBLE,
        korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 1, RAW_B),
        naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 1, RAW_B),
      }],
    });
    const parsed = buildParsedReview(renamed.output);
    expect(parsed?.ok).toBe(true);
    const applied = applyParsedReview({
      working: { ...reopened, suspectRows: [suspectRow(PRE_B)] },
      parsed: parsed!,
      sourceDetail: reopened.detail,
      sourceRawEmr: reopened.rawEmr,
      reportProgress: () => {},
    });
    const calc = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: false,
      newAiReview: true,
    });
    expect(calc.evalSummary.pairEvals).toHaveLength(1);
    expect(isOffTablePair(calc.evalSummary.pairEvals![0])).toBe(false);
    expect(calc.evalSummary.pairEvals![0].korItems?.some((x) => x.locked && x.note === MEMO_A)).toBe(true);
  });

  test.each([
    { label: 'pre', a: PRE_A, b: PRE_B },
    { label: 'post', a: POST_A, b: POST_B },
    { label: 'inline-labelled', a: INLINE_A, b: INLINE_B },
    { label: 'identical-surface', a: PRE_A, b: PRE_A },
  ])('2→2 ($label): 표·저장 pairEvals·Step C pairs 순서를 모두 바꿔도 두 독립 기록과 KAERS 결과 집합이 동일하다', async ({ a, b }) => {
    const recA = makeSavedPair('rec_a', a, PROBABLE, MEMO_A, RAW_A);
    const recB = makeSavedPair('rec_b', b, UNLIKELY, MEMO_B, RAW_B);
    const expectedOwners = ownerSignatures([recA, recB]);
    const expectedKaers = [
      `- ${a} — ${TERM_RASH}: WHO-UMC ${PROBABLE}`,
      `- ${b} — ${TERM_RASH}: WHO-UMC ${UNLIKELY}`,
    ].sort();

    // Step C parseStepCReply 순서 독립성
    for (const cOrder of [[recA, recB], [recB, recA]]) {
      const cReply = JSON.stringify({
        pairs: cOrder.map((p) => ({
          drug: p.drug,
          term: p.term,
          who: p.aiWho,
          korItems: p.aiKorItems,
        })),
      });
      const parsedC = parseStepCReply(cReply);
      expect(parsedC.aiPairs, `StepC ${cOrder.map((x) => x.id).join('→')}`).toHaveLength(2);
      expect(parsedC.aiPairs.map((p) => p.who).sort()).toEqual([PROBABLE, UNLIKELY].sort());
      expect(parsedC.aiPairs.map((p) => p.korItems?.[0]?.note).sort()).toEqual([RAW_A, RAW_B].sort());

      const builtOut = buildParsedReview({
        rows: {
          title: '합성',
          adrRows: [adrRow(TERM_RASH)],
          suspectRows: [suspectRow(a), suspectRow(b)],
          concomRows: [],
          pairEvals: [],
        },
        opinion: '',
        detail: '',
        aiWho: PROBABLE,
        aiPairs: parsedC.aiPairs,
      } as never);
      expect(builtOut?.data.causality?.pairs).toHaveLength(2);
      expect(builtOut?.data.causality?.pairs?.map((p) => p.who).sort()).toEqual([PROBABLE, UNLIKELY].sort());
    }

    // 기존 저장 기록 재계산 순서 독립성 (표 순서 × 저장 pairEvals 순서)
    for (const tableDrugs of [[a, b], [b, a]] as Array<[string, string]>) {
      for (const savedOrder of [[recA, recB], [recB, recA]]) {
        const opened = parseSavedCases([JSON.stringify(makeTwoOwnerCase(tableDrugs, savedOrder))], DEFAULT_REPORT_CONFIG)[0];
        expect(dedupePairEvals(opened.evalSummary.pairEvals ?? [])).toHaveLength(2);
        const calc = await applyCaseCausalityFromFacts(opened, 'clinical', DEFAULT_REPORT_CONFIG);
        const reopened = parseSavedCases([JSON.stringify(calc)], DEFAULT_REPORT_CONFIG)[0];
        expect(ownerSignatures(reopened.evalSummary.pairEvals ?? [])).toEqual(expectedOwners);
        expect(kaersLines(reopened).map((line) => line.split(' / ')[0]).sort()).toEqual(expectedKaers);
        // 정책 전환(strict)에서도 두 주인이 모두 유지되어야 함
        const strict = await applyCaseCausalityFromFacts(reopened, 'strict', DEFAULT_REPORT_CONFIG);
        expect(ownerSignatures(strict.evalSummary.pairEvals ?? [])).toEqual(expectedOwners);
      }
    }
  }, 20000);

  test('단문 리뷰(parseAdrUpdateResponse → applyReviewResponse → applyCaseCausalityFromFacts)도 같은 구조의 서로 다른 유효 판단 2건을 순서 무관 보존한다', async () => {
    for (const order of [[PRE_A, PRE_B], [PRE_B, PRE_A]]) {
      const payload = {
        adrRows: [adrRow(TERM_RASH)],
        suspectRows: [suspectRow(PRE_A), suspectRow(PRE_B)],
        concomRows: [],
        causality: {
          who: PROBABLE,
          pairs: order.map((drug) => ({
            drug,
            term: TERM_RASH,
            who: drug === PRE_A ? PROBABLE : UNLIKELY,
            korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 3, note: drug === PRE_A ? RAW_A : RAW_B }],
          })),
        },
      };
      const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const base = makeWorking();
      const applied = applyReviewResponse(base, parsed);
      expect(applied.working.evalSummary.pairEvals).toHaveLength(2);
      const calc = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
        recomputePairs: false,
        newAiReview: true,
      });
      const pairs = calc.evalSummary.pairEvals ?? [];
      expect(pairs).toHaveLength(2);
      expect(pairs.map((p) => p.aiWho).sort()).toEqual([PROBABLE, UNLIKELY].sort());
      expect(pairs.map((p) => p.aiKorItems?.[0]?.note).sort()).toEqual([RAW_A, RAW_B].sort());
    }
  });

  test('원약명조차 같은 잠금 기록 2개에 주인 불명 답 1개가 와도 덮어쓰거나 누적 복제하지 않고, 표 밖 이동 후 복귀는 1회만 연결한다', async () => {
    const recA = makeSavedPair('same_a', PRE_A, PROBABLE, MEMO_A, RAW_A);
    const recB = makeSavedPair('same_b', PRE_A, UNLIKELY, MEMO_B, RAW_B);
    const baseCase = makeTwoOwnerCase([PRE_A, PRE_A], [recA, recB]);
    const ambiguousIncoming: Omit<PairEval, 'id'> = {
      drug: PRE_A,
      term: TERM_RASH,
      who: POSSIBLE,
      kor: '미평가',
      naranjo: '미평가',
      ctcae: '미평가',
      sae: '비중대',
      outcome: '',
      source: 'ai',
      korItems: [{ label: KOR_CHECKLIST_LABELS[0], state: 'ok', score: 1, note: '모호한-새답' }],
    };

    const replaced1 = replaceAiPairEvals([ambiguousIncoming], baseCase.evalSummary.pairEvals, [PRE_A, PRE_A]);
    const calc1 = await applyCaseCausalityFromFacts(
      { ...baseCase, evalSummary: { ...baseCase.evalSummary, pairEvals: replaced1 } },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const pairs1 = calc1.evalSummary.pairEvals ?? [];
    expect(pairs1.filter((p) => p.korItems?.some((x) => x.locked && x.note === MEMO_A))).toHaveLength(1);
    expect(pairs1.filter((p) => p.korItems?.some((x) => x.locked && x.note === MEMO_B))).toHaveLength(1);
    const ambig1 = pairs1.find((p) => p.aiKorItems?.some((x) => x.note === '모호한-새답'));
    expect(ambig1 && isOffTablePair(ambig1)).toBe(true);

    // 같은 답 2회 반복 처리 시 누적 복제·경고 반복 0건
    const warn1 = new Set<string>();
    applyReviewCausalityGuardrails(calc1, pairs1, warn1);
    const replaced2 = replaceAiPairEvals([ambiguousIncoming], pairs1, [PRE_A, PRE_A]);
    const calc2 = await applyCaseCausalityFromFacts(
      { ...calc1, evalSummary: { ...calc1.evalSummary, pairEvals: replaced2 } },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(calc2.evalSummary.pairEvals).toHaveLength(pairs1.length);
    const warn2 = new Set<string>();
    applyReviewCausalityGuardrails(calc2, calc2.evalSummary.pairEvals ?? [], warn2);
    expect([...warn2]).toEqual([...warn1]);

    // 표 밖 이동 후 복귀: B 행 삭제 → B는 표 밖 보존 → B 행 복귀 시 1건만 재연결
    const recPreA = makeSavedPair('pa', PRE_A, PROBABLE, MEMO_A, RAW_A);
    const recPreB = makeSavedPair('pb', PRE_B, UNLIKELY, MEMO_B, RAW_B);
    const onlyA = await applyCaseCausalityFromFacts(
      { ...makeTwoOwnerCase([PRE_A, PRE_B], [recPreA, recPreB]), suspectRows: [suspectRow(PRE_A)] },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    const onlyAPairs = onlyA.evalSummary.pairEvals ?? [];
    expect(onlyAPairs.filter((p) => p.korItems?.some((x) => x.locked && x.note === MEMO_A))).toHaveLength(1);
    const bOff = onlyAPairs.find((p) => p.korItems?.some((x) => x.locked && x.note === MEMO_B));
    expect(bOff && isOffTablePair(bOff)).toBe(true);

    const restored = await applyCaseCausalityFromFacts(
      { ...onlyA, suspectRows: [suspectRow(PRE_A), suspectRow(PRE_B)] },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(restored.evalSummary.pairEvals).toHaveLength(2);
    expect(restored.evalSummary.pairEvals!.every((p) => !isOffTablePair(p))).toBe(true);
    expect(ownerSignatures(restored.evalSummary.pairEvals!)).toEqual(ownerSignatures([recPreA, recPreB]));
  });

  test('함량 교환·다른 제품·제형·분모는 분리하고 무관한 본문·약 추가는 기존 판정을 바꾸지 않는다', async () => {
    expect(classifyDrugMatch(PRE_A, SWAPPED_PRE)).toBe('conflict');
    expect(drugIdentityKey(PRE_A)).not.toBe(drugIdentityKey(SWAPPED_PRE));
    expect(classifyDrugMatch('시험정 여울 10mg/ml', '시험정 여울 10mg')).toBe('conflict');
    expect(classifyDrugMatch('시험정 여울 10mg 서방정', '시험정 여울 10mg 정')).toBe('conflict');
    expect(classifyDrugMatch(`모의약 솔잎 (성분다) 10mg + (성분라) 5mg`, PRE_A)).toBe('conflict');

    const baseCase = makeTwoOwnerCase([PRE_A, PRE_B], [
      makeSavedPair('pa', PRE_A, PROBABLE, MEMO_A, RAW_A),
      makeSavedPair('pb', PRE_B, UNLIKELY, MEMO_B, RAW_B),
    ]);
    const clean = await applyCaseCausalityFromFacts(baseCase, 'clinical', DEFAULT_REPORT_CONFIG);
    const withUnrelated = await applyCaseCausalityFromFacts(
      {
        ...baseCase,
        detail: `${baseCase.detail}\n무관한 외래 정기 추적 메모. 특이 호소 없음.`,
        suspectRows: [...baseCase.suspectRows, suspectRow('무관약 들꽃 25mg')],
      },
      'clinical',
      DEFAULT_REPORT_CONFIG,
    );
    expect(ownerSignatures(clean.evalSummary.pairEvals ?? [])).toEqual(
      ownerSignatures([
        makeSavedPair('pa', PRE_A, PROBABLE, MEMO_A, RAW_A),
        makeSavedPair('pb', PRE_B, UNLIKELY, MEMO_B, RAW_B),
      ]),
    );
    for (const memo of [MEMO_A, MEMO_B]) {
      const a = clean.evalSummary.pairEvals!.find((p) => p.korItems?.some((x) => x.note === memo))!;
      const b = withUnrelated.evalSummary.pairEvals!.find((p) => p.korItems?.some((x) => x.note === memo))!;
      expect(b.who).toBe(a.who);
      expect(b.drug).toBe(a.drug);
      expect(b.aiKorItems).toEqual(a.aiKorItems);
    }
    expect(LOCK_MEMO.length).toBeGreaterThan(0);
  });
});
