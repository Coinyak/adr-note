import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { compileRules } from '../domain/governance/ruleCompiler';
import * as tauriClinical from '../services/tauri/clinical';
import { applyReviewResponse } from '../workspace/reviewResult';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import type { LongEmrPipelineOutput } from '../workspace/ai/longEmrPipeline';
import { runReview as runHarnessReview, type SeriousnessCase } from '../../evals/seriousness/harness';

afterEach(() => { vi.restoreAllMocks(); });

describe('단계별 AI 등급 출처와 평가 도구', () => {
  test('분해 파이프라인 buildParsedReview에서 ruleEval.who 폴백은 명시적 AI 사례 등급으로 오인하지 않는다', () => {
    const doc = indexEmrLocal('합성약 A 투여 후 발진', 'case_decomp_who');
    const baseOutput: LongEmrPipelineOutput = {
      ok: true,
      mode: 'decomposed',
      rows: {
        adrRows: [{ term: '발진', meddra: '', startDate: '2026-11-03', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
        suspectRows: [{
          drug: '합성약 A', kpicQuery: '합성약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
          startDate: '2026-11-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
        }],
        concomRows: [],
      },
      opinion: '합성 검토의견.',
      aiWho: '',
      aiPairs: [],
      timeline: [],
      mapCalls: 0,
      extractCalls: 1,
      repairCalls: 0,
      opinionCalls: 1,
      llmCalls: 2,
      spans: doc.spans,
      annotations: doc.annotations,
      pageIndex: doc.pageIndex,
      compiledRules: compileRules({ reportConfig: DEFAULT_REPORT_CONFIG }),
      evidence: [],
      ruleEval: { who: 'Probable (상당히 확실함)', kor: '7점 (Probable)', naranjo: '5점 (Probable)' },
      violations: [],
      verification: [],
      repullContext: '',
      repullHits: [],
    };

    const parsedFallback = buildParsedReview(baseOutput)!;
    const appliedFallback = applyReviewResponse(createBlankCase(), parsedFallback);
    expect(appliedFallback.aiCaseWho).toBeUndefined();

    const parsedExplicit = buildParsedReview({ ...baseOutput, aiWho: 'Conditional (평가곤란)' })!;
    const appliedExplicit = applyReviewResponse(createBlankCase(), parsedExplicit);
    expect(appliedExplicit.aiCaseWho).toBe('Conditional (평가곤란)');
  });

  test('evals/seriousness/harness.ts runReview 실제 경로도 유효 쌍 없는 명시적 AI causality.who를 보존한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const syntheticItem: SeriousnessCase = {
      id: 'syn_harness_who',
      category: 'synthetic',
      source: '2026-11-01 합성약 A 투여. 2026-11-03 피부 발진 발생 후 중단하여 회복됨.',
      rows: [{ match: ['피부 발진'], expected: 'non-serious' }],
      basis: 'synthetic',
    };
    const res = await runHarnessReview(
      { ...createBlankCase(), isBlank: false, detail: syntheticItem.source },
      async () => '```adr-update\n' + JSON.stringify({
        adrRows: [{ term: '피부 발진', startDate: '2026-11-03', endDate: '', outcome: '회복됨', sae: '비중대', action: '' }],
        suspectRows: [{ drug: '합성약 A', startDate: '2026-11-01', endDate: '', action: '투여중지' }],
        concomRows: [],
        opinion: '발현 경과 추가 확인이 필요하여 Conditional로 평가함.',
        causality: { who: 'Conditional (평가곤란)' },
      }) + '\n```',
    );
    expect(res).not.toBeNull();
    expect(res!.final.evalSummary.who).toBe('Conditional (평가곤란)');
    for (const pair of res!.final.evalSummary.pairEvals ?? []) {
      expect(pair.aiWho).toBeUndefined();
    }
  });

});
