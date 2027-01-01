import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { isOffTablePair } from '../domain/gradeStatus';
import { applyReviewCausalityGuardrails } from '../workspace/ai/reviewCausalityGuard';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { applyParsedReview } from '../workspace/reviewResult';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import {
  assertKaersDrugPairConsistency,
  BASE,
  countByKey,
  DRUG_4,
  DRUG_8,
  has8mgLock,
  hasMarker,
  makeChecklist,
  makeLongSource,
  makePriorWith8mgLock,
  makeWorking,
  MARKER_4,
  MARKER_8,
  PROBABLE,
  runPipelineScenario,
  TERM_RASH,
  UNLIKELY,
} from './support/pairIntegrityFixtures';

describe('약물별 평가 근거와 수동 기록 보존 매트릭스', () => {
  test('음성 대조: KAERS 검증 도우미는 4mg 쌍 행과 8mg 의견 혼재를 반드시 실패시킨다', () => {
    const mismatched = [
      'WHO-UMC: Possible / CTCAE: CTCAE 미평가 · SAE 미확인',
      `- ${DRUG_4} — ${TERM_RASH}: WHO-UMC Possible / CTCAE CTCAE 미평가 · 비중대`,
      '',
      `${DRUG_8}의 ${TERM_RASH}은 WHO-UMC Possible로 판단한다.`,
    ].join('\n');
    expect(() => assertKaersDrugPairConsistency(mismatched, DRUG_8, TERM_RASH, DRUG_4)).toThrow();
  });

  test.each([
    { name: '8mg·4mg 표 / 8mg 명시', tableDrugs: [DRUG_8, DRUG_4], linkDrugs: [DRUG_8], expectOnTable: true },
    { name: '8mg·4mg 표 / 8mg 명시 (순서 반전)', tableDrugs: [DRUG_4, DRUG_8], linkDrugs: [DRUG_8], expectOnTable: true },
    { name: '8mg·4mg 표 / 함량 생략', tableDrugs: [DRUG_8, DRUG_4], linkDrugs: [BASE], expectOnTable: true },
    { name: '8mg·4mg 표 / 함량 생략 (순서 반전)', tableDrugs: [DRUG_4, DRUG_8], linkDrugs: [BASE], expectOnTable: true },
    { name: '4mg만 표 / 함량 생략', tableDrugs: [DRUG_4], linkDrugs: [BASE], expectOnTable: false },
    { name: '4mg만 표 / 8mg 명시', tableDrugs: [DRUG_4], linkDrugs: [DRUG_8], expectOnTable: false },
    { name: '4mg만 표 / A 연결 없음', tableDrugs: [DRUG_4], linkDrugs: [], expectOnTable: false },
    { name: '8mg만 표 / 함량 생략 (적용 직후 잠금 보존)', tableDrugs: [DRUG_8], linkDrugs: [BASE], expectOnTable: true },
  ])('$name (잠금 있음 & 없음 대조군, 무재계산 직렬화 포함)', async ({ tableDrugs, linkDrugs, expectOnTable }) => {
    for (const withLock of [true, false]) {
      const baseWorking = makeWorking();
      const previous = withLock ? makePriorWith8mgLock(baseWorking, [DRUG_8, DRUG_4]) : baseWorking;
      const { output } = await runPipelineScenario({ tableDrugs, linkDrugs, evaluator: previous });
      const parsed = buildParsedReview(output);
      expect(parsed?.ok).toBe(true);
      if (!parsed?.ok) continue;

      expect(parsed.data.causality?.pairs?.map((pair) => pair.drug)).toContain(DRUG_8);
      const merged4 = parsed.data.causality?.pairs?.find((pair) => pair.drug === DRUG_4);
      expect(merged4?.naranjoItems?.some((item) => item.note === MARKER_8) ?? false).toBe(false);

      const applied = applyParsedReview({
        working: structuredClone(previous),
        parsed,
        sourceDetail: previous.detail,
        sourceRawEmr: previous.rawEmr,
        reportProgress: () => {},
      });
      const immediatePairs = applied.working.evalSummary.pairEvals ?? [];
      const [immediateReloaded] = parseSavedCases([JSON.stringify(applied.working)], DEFAULT_REPORT_CONFIG);
      const immediateReloadedPairs = immediateReloaded.evalSummary.pairEvals ?? [];

      for (const pairs of [immediatePairs, immediateReloadedPairs]) {
        const pair8 = pairs.find((pair) => pair.drug === DRUG_8 && pair.term === TERM_RASH);
        const pair4 = pairs.find((pair) => pair.drug === DRUG_4 && pair.term === TERM_RASH);
        expect(countByKey(pairs, DRUG_8)).toBe(1);
        expect(hasMarker(pair8, MARKER_8)).toBe(true);
        expect(hasMarker(pair4, MARKER_8)).toBe(false);
        if (withLock) {
          expect(has8mgLock(pair8)).toBe(true);
          expect(has8mgLock(pair4)).toBe(false);
        }
      }

      const beforeRules = applied.working.evalSummary.pairEvals ?? [];
      const calculated = await applyCaseCausalityFromFacts(
        applied.working,
        'clinical',
        DEFAULT_REPORT_CONFIG,
        undefined,
        { recomputePairs: !applied.hasNewAiPairs, newAiReview: true, aiCaseWho: applied.aiCaseWho },
      );
      const warnings = new Set(applied.guardrailWarnings);
      const guarded = applyReviewCausalityGuardrails(calculated, beforeRules, warnings, { aiCaseWho: applied.aiCaseWho }).working;
      const [reloaded] = parseSavedCases([JSON.stringify(guarded)], DEFAULT_REPORT_CONFIG);
      const finalPairs = reloaded.evalSummary.pairEvals ?? [];
      const final8 = finalPairs.find((pair) => pair.drug === DRUG_8 && pair.term === TERM_RASH);
      const final4 = finalPairs.find((pair) => pair.drug === DRUG_4 && pair.term === TERM_RASH);

      expect(countByKey(finalPairs, DRUG_8)).toBe(1);
      expect(Boolean(final8 && !isOffTablePair(final8))).toBe(expectOnTable);
      expect(reloaded.suspectRows.some((row) => row.drug === DRUG_8)).toBe(tableDrugs.includes(DRUG_8));
      expect(hasMarker(final8, MARKER_8)).toBe(true);
      expect(hasMarker(final4, MARKER_8)).toBe(false);
      if (withLock) {
        expect(has8mgLock(final8)).toBe(true);
        expect(has8mgLock(final4)).toBe(false);
      }
      const row8 = reloaded.suspectRows.find((row) => row.drug === DRUG_8);
      if (row8) expect(row8.evidenceSpans?.length ?? 0).toBeGreaterThan(0);

      const kaers68 = buildKaersReportText(reloaded, DEFAULT_REPORT_CONFIG).sections.find((s) => s.title.includes('6~8'))!.text;
      assertKaersDrugPairConsistency(kaers68, DRUG_8, TERM_RASH, DRUG_4);
      expect(buildKaersReportText(guarded, DEFAULT_REPORT_CONFIG).sections.find((s) => s.title.includes('6~8'))!.text).toBe(kaers68);
    }
  });

  test('무관한 본문 문장을 추가해도 귀속과 잠금이 동일하다', async () => {
    const extra = '무관한 추적 기록: 혈압 120/80 mmHg 유지, 수분 섭취 양호.\n';
    const previous = makePriorWith8mgLock(makeWorking(makeLongSource(extra)), [DRUG_4, DRUG_8]);
    const { output } = await runPipelineScenario({
      source: makeLongSource(extra),
      tableDrugs: [DRUG_4, DRUG_8],
      linkDrugs: [BASE],
      evaluator: previous,
    });
    const parsed = buildParsedReview(output)!;
    const applied = applyParsedReview({
      working: previous,
      parsed,
      sourceDetail: previous.detail,
      sourceRawEmr: previous.rawEmr,
      reportProgress: () => {},
    });
    const calc = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: false, newAiReview: true,
    });
    const pairs = calc.evalSummary.pairEvals ?? [];
    expect(pairs.filter((pair) => hasMarker(pair, MARKER_8)).map((pair) => pair.drug)).toEqual([DRUG_8]);
    expect(pairs.filter((pair) => has8mgLock(pair)).map((pair) => pair.drug)).toEqual([DRUG_8]);
  });

  test('8mg과 4mg이 각자 다른 근거를 가지면 교차 오염되지 않는다', async () => {
    const { output } = await runPipelineScenario({
      tableDrugs: [DRUG_4, DRUG_8],
      linkDrugs: [DRUG_8, DRUG_4],
      cPairs: [
        {
          drug: DRUG_8,
          term: TERM_RASH,
          who: PROBABLE,
          korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 3, MARKER_8),
          naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 2, MARKER_8),
        },
        {
          drug: DRUG_4,
          term: TERM_RASH,
          who: UNLIKELY,
          korItems: makeChecklist(KOR_CHECKLIST_LABELS, 1, 0, MARKER_4),
          naranjoItems: makeChecklist(NARANJO_CHECKLIST_LABELS, 2, 0, MARKER_4),
        },
      ],
    });
    const parsed = buildParsedReview(output)!;
    const applied = applyParsedReview({
      working: makePriorWith8mgLock(makeWorking(), [DRUG_4, DRUG_8]),
      parsed,
      sourceDetail: makeLongSource(),
      sourceRawEmr: makeLongSource(),
      reportProgress: () => {},
    });
    const calc = await applyCaseCausalityFromFacts(applied.working, 'clinical', DEFAULT_REPORT_CONFIG, undefined, {
      recomputePairs: false, newAiReview: true,
    });
    const p8 = calc.evalSummary.pairEvals!.find((p) => p.drug === DRUG_8)!;
    const p4 = calc.evalSummary.pairEvals!.find((p) => p.drug === DRUG_4)!;
    expect(hasMarker(p8, MARKER_8)).toBe(true);
    expect(hasMarker(p8, MARKER_4)).toBe(false);
    expect(has8mgLock(p8)).toBe(true);
    expect(hasMarker(p4, MARKER_4)).toBe(true);
    expect(hasMarker(p4, MARKER_8)).toBe(false);
    expect(has8mgLock(p4)).toBe(false);
    expect(p4.korItems?.find((i) => i.label === KOR_CHECKLIST_LABELS[0])?.score).toBe(0);
    expect(p4.korItems?.find((i) => i.label === KOR_CHECKLIST_LABELS[0])?.unanswered).toBeFalsy();
  });
});
