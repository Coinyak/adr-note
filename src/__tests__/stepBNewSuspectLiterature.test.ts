import { describe, expect, test, vi } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import type { LiteratureItem, SuspectRow } from '../types/adr';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { mergeLiteratureItems, resolveStepBLiteraturePlan } from '../workspace/ai/reviewLiterature';

const missingFacts: ClinicalFactsPayload = {
  temporalOk: null,
  temporalState: 'missing_supplementable',
  dechallengeImproved: null,
  priorExposureAdr: null,
  concomCanExplain: null,
  nonDrugExplain: null,
  labelStatus: 'unknown',
  rechallengeRecurred: null,
  specificTestPositive: null,
  placeboRecurred: null,
  toxicLevelDetected: null,
  doseDependent: null,
  objectiveEvidence: false,
  delayedAfterStop: false,
  firstDoseIrr: false,
  ctcaeGrade: 0,
  saeHospitalization: false,
  saeMedicallyImportant: false,
};

const makeSuspect = (drug: string, over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug,
  kpicQuery: '',
  dose: '1',
  doseNote: '',
  freq: '1',
  interval: '1',
  startDate: '2026-11-01',
  endDate: '',
  indication: '',
  meddraCode: '',
  action: '투여중지',
  rechallenge: '모름',
  lot: '',
  ...over,
});

const litA: LiteratureItem = {
  drug: '합성약 A 10mg',
  role: '1순위 · 테스트',
  status: '실시간 확인됨 ✓',
  quote: 'Synthetic evidence A PMID 11111111',
  sourceLabel: '식약처 공식',
  url: 'https://example.test/a',
};

const litB: LiteratureItem = {
  drug: '합성약 B 50mg',
  role: '2순위 · 테스트',
  status: '실시간 확인됨 ✓',
  quote: 'Synthetic evidence B PMID 22222222',
  sourceLabel: 'PubMed',
  url: 'https://example.test/b',
};

function makeDecomposedExtractReply(raw: string, caseId: string, suspectDrugs: string[]) {
  const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
  const span = doc.spans[0];
  const quote = span.rawExcerpt.trim().slice(0, 12);
  return {
    doc,
    reply: {
      adrRows: [
        {
          term: '발진',
          startDate: '2026-11-02',
          endDate: '',
          outcome: '회복중',
          sae: '비중대',
          action: '',
          evidenceSpans: [{ spanId: span.spanId, quote }],
        },
      ],
      suspectRows: suspectDrugs.map((drug) => ({
        ...makeSuspect(drug),
        evidenceSpans: [{ spanId: span.spanId, quote }],
      })),
      concomRows: [],
      pairEvals: suspectDrugs.map((drug) => ({ term: '발진', drug })),
      clinicalReasoning: { onset: '합성 추론', limitations: '합성 제한' },
      questions: [],
    },
  };
}

describe('Step B — newly discovered suspect drug literature lookup', () => {
  test('fetches only missing newly extracted suspect drug, merges into evidence/Step C, and passes V6', async () => {
    const raw = '합성약 A 10mg과 합성약 B 50mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_new_drug', ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidence = vi.fn(async (_rows: unknown, _excludeKeys?: ReadonlySet<string>) => [litB]);
    const opinionPrompts: string[] = [];

    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_new_drug',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence,
      callAi: async (prompt, meta) => {
        if (meta.stage === 'extract') return JSON.stringify(reply);
        opinionPrompts.push(prompt);
        return JSON.stringify({
          opinion: '합성약 A(PMID 11111111) 및 합성약 B(PMID 22222222) 문헌 근거를 확인했습니다.',
          causality: { who: 'Possible (가능함)' },
        });
      },
    });

    expect(fetchEvidence).toHaveBeenCalledTimes(1);
    const excludeKeys = fetchEvidence.mock.calls[0]?.[1];
    expect(excludeKeys?.has('합성약 a 10mg::')).toBe(true);
    expect(excludeKeys?.has('합성약 b 50mg::')).toBe(false);
    expect(output.evidence).toEqual([litA, litB]);
    expect(opinionPrompts[0]).toContain('Synthetic evidence A PMID 11111111');
    expect(opinionPrompts[0]).toContain('Synthetic evidence B PMID 22222222');
    expect(output.violations.some((item) => item.code === 'V6' && item.severity === 'error')).toBe(false);
  });

  test('skips fetchEvidence when all Step A suspect drugs are already covered by evidence or queriedKeys', async () => {
    const raw = '합성약 A 10mg 투여 후 발진이 발생하였다. 중단 후 호전되었다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_covered', ['합성약 A 10mg']);
    const fetchEvidenceA = vi.fn(async () => [litB]);

    const outA = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_covered',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence: fetchEvidenceA,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 A 검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidenceA).not.toHaveBeenCalled();
    expect(outA.evidence).toEqual([litA]);

    const fetchEvidenceB = vi.fn(async () => [litA]);
    const outB = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_queried_only',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      fetchEvidence: fetchEvidenceB,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 A 검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidenceB).not.toHaveBeenCalled();
    expect(outB.evidence).toEqual([]);
  });

  test('fetches only unqueried drug when queriedLiteratureKeys covers the first drug with empty evidence', async () => {
    const raw = '합성약 A 10mg과 합성약 B 50mg 투여 후 발진이 발생하였다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_partial_queried', ['합성약 A 10mg', '합성약 B 50mg']);
    const fetchEvidence = vi.fn(async (_rows: unknown, _excludeKeys?: ReadonlySet<string>) => [litB]);

    const output = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_partial_queried',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [],
      queriedLiteratureKeys: new Set(['합성약 a 10mg::']),
      fetchEvidence,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '합성약 B 근거를 확인했습니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(fetchEvidence).toHaveBeenCalledTimes(1);
    const excludeKeys = fetchEvidence.mock.calls[0]?.[1];
    expect(excludeKeys?.has('합성약 a 10mg::')).toBe(true);
    expect(excludeKeys?.has('합성약 b 50mg::')).toBe(false);
    expect(output.evidence).toEqual([litB]);
  });

  test('resolveStepBLiteraturePlan handles generic, non-prefix guards, combo secondary ingredient, and kpicQuery', () => {
    const genericPlan = resolveStepBLiteraturePlan(
      [makeSuspect('반코마이신 1g')],
      [{ ...litA, drug: 'vancomycin (OpenFDA)' }],
    );
    expect(genericPlan.missingKeys).toEqual([]);

    const prefixGuardPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 A')],
      [{ ...litA, drug: '합성약 AB' }],
    );
    expect(prefixGuardPlan.missingKeys).toEqual(['합성약 a::']);

    // S1: adrResponseParser truncating kpicQuery to first word must not collide with a broader drug label
    const truncatedKpicPlan = resolveStepBLiteraturePlan(
      [makeSuspect('비타민 D 1000IU', { kpicQuery: '비타민' })],
      [{ ...litA, drug: '비타민' }],
    );
    expect(truncatedKpicPlan.missingKeys).toEqual(['비타민::']);

    const sameDrugTruncatedPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 A 10mg', { kpicQuery: '합성약' })],
      [{ ...litA, drug: '합성약 A 10mg' }],
    );
    expect(sameDrugTruncatedPlan.missingKeys).toEqual([]);

    const comboPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성복합정 (tramadol/acetaminophen)')],
      [{ ...litA, drug: '트라마돌 (OpenFDA)' }],
    );
    expect(comboPlan.excludeKeys.has('합성복합정::tramadol')).toBe(true);
    expect(comboPlan.missingKeys).toEqual(['합성복합정::acetaminophen']);

    const kpicPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 X', { kpicQuery: '합성성분 Y' })],
      [{ ...litA, drug: '합성성분 Y' }],
    );
    expect(kpicPlan.missingKeys).toEqual([]);

    // Link-only stubs (no extracted quote body) must not suppress lookup
    const linkOnlyPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성약 A 10mg')],
      [{ ...litA, status: '직접 링크 연결됨 (본문 미추출)', quote: '' }],
    );
    expect(linkOnlyPlan.missingKeys).toEqual(['합성약 a 10mg::']);

    // Different Korean brand sharing a generic must not be skipped (generic refs still match above)
    const brandPlan = resolveStepBLiteraturePlan(
      [makeSuspect('노바스크정 5mg')],
      [{ ...litA, drug: '아모프렐정 5mg' }],
    );
    expect(brandPlan.missingKeys).toEqual(['노바스크정 5mg::amlodipine']);

    // 0-result pre-parse key continuity vs distinct drug
    const zeroResultPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성신약 50mg', { kpicQuery: '합성신약' })],
      [],
      new Set(['합성신약 50mg::']),
    );
    expect(zeroResultPlan.missingKeys).toEqual([]);
    const distinctDrugPlan = resolveStepBLiteraturePlan(
      [makeSuspect('합성신약 B 50mg', { kpicQuery: '합성신약' })],
      [],
      new Set(['합성신약 50mg::']),
    );
    expect(distinctDrugPlan.missingKeys).toEqual(['합성신약::']);
  });

  test('respects skipLiterature, fetch errors, and deduplicates merged literature', async () => {
    const raw = '2026-11-01 합성약 A 10mg과 합성약 B 50mg 투여 후 2026-11-02 발진이 발생하였다.';
    const { doc, reply } = makeDecomposedExtractReply(raw, 'case_step_b_guards', ['합성약 A 10mg', '합성약 B 50mg']);

    const skippedFetch = vi.fn(async () => [litB]);
    const skippedOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      skipLiterature: true,
      fetchEvidence: skippedFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(skippedFetch).not.toHaveBeenCalled();
    expect(skippedOut.evidence).toEqual([litA]);

    const failingFetch = vi.fn(async () => {
      throw new Error('문헌 서버 오류');
    });
    const failedOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards_err',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Conditional (평가곤란)' },
      evidence: [litA],
      fetchEvidence: failingFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Conditional (평가곤란)' },
      }),
    });
    expect(failingFetch).toHaveBeenCalledTimes(1);
    expect(failedOut.violations).toEqual([]);
    expect(failedOut.ok).toBe(true);
    expect(failedOut.evidence).toEqual([litA]);

    const dupFetch = vi.fn(async () => [litA, litB]);
    const dupOut = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_step_b_guards_dup',
      reportConfig: DEFAULT_REPORT_CONFIG,
      doc,
      facts: missingFacts,
      ruleEval: { who: 'Possible (가능함)' },
      evidence: [litA],
      fetchEvidence: dupFetch,
      callAi: async (_prompt, meta) => JSON.stringify(meta.stage === 'extract' ? reply : {
        opinion: '검토의견입니다.',
        causality: { who: 'Possible (가능함)' },
      }),
    });
    expect(dupOut.evidence).toEqual([litA, litB]);
    expect(mergeLiteratureItems([litA], [litA, litB])).toEqual([litA, litB]);
  });
});
