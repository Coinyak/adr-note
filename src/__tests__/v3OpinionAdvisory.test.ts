import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { DETAIL_H1_RULES } from '../utils/detailDistill';
import { buildStepBContext, buildStepCPrompt, buildTimelinePrompt, WHOLE_SOURCE_MAX_CHARS } from '../utils/promptStages';
import { kaersCopyWarnings } from '../workspace/kaersReportText';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { collectStepACitedContext, type StepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';
import type { EmrSpan } from '../types/emrIndex';

const makeSpan = (spanId: string, rawExcerpt: string): EmrSpan => ({
  spanId,
  sourceId: 'src_1',
  caseId: 'case_1',
  seq: 0,
  nodeLevel: 1,
  docType: 'progress',
  sectionKind: 'body',
  charStart: 0,
  charEnd: rawExcerpt.length,
  lineStart: 1,
  lineEnd: 1,
  rawExcerpt,
});

describe('검토의견 V3 미발견 수치는 숨기지 않고 확인 안내만 남긴다', () => {
  test('원문에 없는 수치(정상범위·미기재 검사)는 warning으로 남겨 의견을 유지하고 재호출하지 않는다', async () => {
    const rawEmr = '2026-12-01 합성약 A 10mg 투여. 2026-12-02 발진 발생. 2026-12-03 ANC 420/µL 확인.';
    const opinion = '합성약 A 투여 후 발진이 발생했다. Hb 12.0~16.0 g/dL, ALT 512 U/L 확인 필요.';
    const output = await runLongEmrPipeline({
      rawEmr,
      caseId: 'advisory_keep',
      reportConfig: DEFAULT_REPORT_CONFIG,
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (_prompt, { stage }) => {
        if (stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '발진', startDate: '2026-12-02', endDate: '', outcome: '회복중', sae: '비중대', action: '', evidenceSpans: [{ spanId: 'S0001', quote: '발진 발생' }] }],
            suspectRows: [{ drug: '합성약 A', dose: '10mg', startDate: '2026-12-01', endDate: '', indication: '', action: '', rechallenge: '', evidenceSpans: [{ spanId: 'S0001', quote: '합성약 A 10mg 투여' }] }],
            concomRows: [],
            pairEvals: [{ term: '발진', drug: '합성약 A' }],
            clinicalReasoning: { onset: '투여 다음 날 발진' },
            questions: [],
          });
        }
        return JSON.stringify({ opinion, causality: { who: 'Possible (가능함)', pairs: [{ term: '발진', drug: '합성약 A', who: 'Possible (가능함)' }] } });
      },
    });
    expect(output.repairCalls).toBe(0);
    expect(output.opinion).toBe(opinion);
    expect(output.numericHold?.opinion).toBeUndefined();
    const opinionV3 = output.violations.filter((item) => item.code === 'V3' && item.details?.kind === 'opinion');
    expect(opinionV3.length).toBeGreaterThanOrEqual(2);
    expect(opinionV3.every((item) => item.severity === 'warning' && item.details?.reason === 'missing_evidence')).toBe(true);
    expect(opinionV3.every((item) => item.message.includes('원문에서 찾지 못했습니다'))).toBe(true);
  });

  test('원문의 같은 항목과 모순되는 수치는 계속 error로 보류한다', () => {
    const result = verifyNumericFormulationGuard({
      rawText: '2026-12-01 합성약 A 투여. 2026-12-03 ANC 420/µL 확인.',
      opinion: 'ANC 240/µL로 확인되었다.',
    });
    expect(result.violations.map((item) => [item.severity, item.details?.reason])).toEqual([['error', 'contradiction']]);
  });

  test('kaersCopyWarnings는 현재 문서의 검토의견 V3 경고만 복사 전 확인에 포함한다', () => {
    const curCase = {
      ...createBlankCase(),
      id: 'case_warn',
      isBlank: false,
      rawEmr: '2026-12-01 합성약 A 10mg 투여. ANC 420/µL.',
      opinion: 'ALT 512 U/L, ALT 512 U/L, Hb 12 g/dL, AST 90 U/L, Cr 2.1 mg/dL 확인.',
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
    };
    const summary: ReviewVerificationSummary = {
      caseId: 'case_warn',
      source: 'decomposed',
      violations: [
        { code: 'V3', severity: 'warning', message: '미발견', details: { kind: 'opinion', analyte: 'ALT', value: '512u/l', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '중복', details: { kind: 'opinion', analyte: 'ALT', value: '512u/l', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '미발견', details: { kind: 'opinion', analyte: 'Hb', value: '12g/dl', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '미발견', details: { kind: 'opinion', analyte: 'AST', value: '90u/l', reason: 'missing_evidence' } },
        { code: 'V3', severity: 'warning', message: '미발견', details: { kind: 'opinion', analyte: 'Cr', value: '2.1mg/dl', reason: 'missing_evidence' } },
      ],
      comparisonCards: [],
      questions: [],
      repullHits: [],
      blockedRowKeys: [],
      causalityConflicts: [],
    };
    expect(kaersCopyWarnings(curCase)).toContain('검토의견에 원문 대조가 필요한 수치가 있습니다(AST 90u/l, ALT 512u/l, Hb 12g/dl 외 1건)');
    const cleanCase = { ...curCase, opinion: 'ANC 420/µL 확인.' };
    expect(kaersCopyWarnings(cleanCase, summary)).not.toEqual(
      expect.arrayContaining([expect.stringContaining('원문 대조가 필요한 수치')]),
    );
    expect(kaersCopyWarnings(cleanCase, { ...summary, caseId: 'other_case' })).not.toEqual(
      expect.arrayContaining([expect.stringContaining('원문 대조가 필요한 수치')]),
    );
  });
});

describe('PR #196 선별 반영: 실명·검수 말투 제외 및 초장문 Step A 근거 보강', () => {
  test('리뷰·Step C·H.1 정리 규칙에 의료진 실명·내부 검수 말투 제외가 포함된다', () => {
    const shortPrompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: createBlankCase(),
      policy: 'clinical',
    });
    const stepCPrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: buildStepBContext({}),
      reportConfig: DEFAULT_REPORT_CONFIG,
    });
    expect(shortPrompt).toContain('의료진·작성자 실명은 쓰지 않는다');
    expect(stepCPrompt).toContain('의료진·작성자 실명은 쓰지 않는다');
    expect(DETAIL_H1_RULES).toContain('의료진 실명은 쓰지 않고');
  });

  test('사건표 프롬프트는 실혈·활력징후·검사 핵심 수치를 포함하고, 초장문에서만 Step A 근거를 Step C에 전달한다', () => {
    const timelinePrompt = buildTimelinePrompt({ chunkId: 'C001', index: 0, charStart: 0, charEnd: 10, text: '기록' }, 1);
    expect(timelinePrompt).toContain('실혈·검사·활력징후·수혈·처치의 핵심 수치와 변화');

    const longPrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: buildStepBContext({}),
      reportConfig: DEFAULT_REPORT_CONFIG,
      clinicalReasoning: { onset: '투여 2시간 후 저혈압', limitations: '' },
    });
    expect(longPrompt).toContain('[Step A 임상 근거 메모');
    expect(longPrompt).toContain('onset: 투여 2시간 후 저혈압');

    const wholePrompt = buildStepCPrompt({
      rows: { adrRows: [], suspectRows: [], concomRows: [] },
      officialContext: buildStepBContext({}),
      reportConfig: DEFAULT_REPORT_CONFIG,
      sourceText: '원문 전체',
      clinicalReasoning: { onset: '투여 2시간 후 저혈압' },
    });
    expect(wholePrompt).not.toContain('[Step A 임상 근거 메모');

    expect(WHOLE_SOURCE_MAX_CHARS).toBeGreaterThan(0);
    const spans = [makeSpan('S0001', '이미 재조회된 구간'), makeSpan('S0002', 'Step A가 인용한 핵심 구간')];
    const rows: StepAExtraction = {
      adrRows: [{ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '', evidenceSpans: [{ spanId: 'S0001', quote: '이미' }, { spanId: 'S0002', quote: '핵심' }] } as never],
      suspectRows: [],
      concomRows: [],
    };
    const context = collectStepACitedContext(rows, spans, new Set(['S0001']));
    expect(context).toContain('[Step A 인용 원문 스팬]');
    expect(context).toContain('S0002');
    expect(context).not.toContain('S0001');
  });
});
