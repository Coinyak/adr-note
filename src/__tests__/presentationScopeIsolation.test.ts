import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import { classifySlotValues } from '../domain/governance/ruleConflicts';
import { resolveStepAExtractionScope } from '../domain/governance/presentationScope';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { buildSingleReviewPrompt } from '../workspace/ai/singleReviewPrompt';
import type { PathBCase } from '../types/adr';

const EXPRESSION_RULES = [
  '상세내용은 두 문장으로 써줘',
  '상세내용은 핵심만 두 문장으로 써줘',
  '검토의견은 핵심만 짧게 작성',
  'Naranjo 이름은 의견에 생략',
];

const SYNTH_PATH_B: PathBCase = {
  id: 'synth_pb_1',
  title: 'SYNTH_PB_TITLE_99',
  emr: 'SYNTH_PB_EMR_88 과거 합성약 구 500mg 투여 후 두드러기',
  detail: 'SYNTH_PB_DETAIL_77 과거 합성 상세',
  evalText: 'SYNTH_PB_EVAL_66 WHO-UMC Certain (확실함), Naranjo 9점',
};

describe('표현 설정 적용 범위 분리 및 pathBCases 리뷰 격리 (4A)', () => {
  test('4종 표현 지시는 extractionScope로 승격되지 않는다', () => {
    for (const rule of EXPRESSION_RULES) {
      const slots = classifySlotValues(rule);
      expect(slots.extractionScope, rule).toBeUndefined();
      const compiled = compileRules({
        reportConfig: DEFAULT_REPORT_CONFIG,
        caseRules: [rule],
        requestScope: 'review',
      });
      expect(resolveStepAExtractionScope(compiled, undefined), rule).toBeUndefined();
    }
  });

  test('장문 파이프라인에서 구조화 표현 규칙만 바뀌면 Map·Step A 요청은 불변이고 Step C에만 전달된다', async () => {
    const runFor = async (rule?: string) => {
      const prompts: { map: string[]; extract: string; opinion: string } = { map: [], extract: '', opinion: '' };
      await runLongEmrPipeline({
        rawEmr: '합성약 가 100mg 투여 후 2026-05-02 발진 발생. 2026-05-03 중단 후 호전.\n'.repeat(180),
        caseId: 'synth_4a_pipeline',
        reportConfig: DEFAULT_REPORT_CONFIG,
        caseRules: rule ? [rule] : [],
        skipLiterature: true,
        callAi: async (prompt, meta) => {
          if (meta.stage === 'map') {
            prompts.map.push(prompt);
            return JSON.stringify({ timeline: [] });
          }
          if (meta.stage === 'extract') {
            prompts.extract = prompt;
            return JSON.stringify({ adrRows: [], suspectRows: [], concomRows: [] });
          }
          prompts.opinion = prompt;
          return JSON.stringify({ opinion: '합성 검토의견', who: 'Possible (가능함)' });
        },
      });
      return prompts;
    };
    const base = await runFor();
    expect(base.map.length).toBeGreaterThan(0);
    for (const rule of EXPRESSION_RULES) {
      const variant = await runFor(rule);
      expect(variant.map, rule).toEqual(base.map);
      expect(variant.extract, rule).toBe(base.extract);
      expect(variant.opinion, rule).toContain(rule);
    }
  });

  test('pathBCases 표식은 단문 리뷰·대체 경로·PHI 미리보기 프롬프트에 섞이지 않고 새 환자 자료는 보존된다', () => {
    const curCase = {
      ...createBlankCase(),
      id: 'synth_new_patient',
      isBlank: false,
      rawEmr: 'NEW_PATIENT_EMR_MARKER 합성약 다 투여 후 오심 발생',
      detail: 'NEW_PATIENT_DETAIL_MARKER',
      evidence: [{
        drug: '합성약 다',
        role: '1순위 · MFDS',
        status: '실시간 확인됨',
        quote: 'NEW_PATIENT_EVIDENCE_MARKER',
        sourceLabel: 'MFDS',
        url: 'https://example.test/mfds',
      }],
    };
    const opts = {
      working: curCase,
      userPrompt: '리뷰해 주세요.',
      reportConfig: DEFAULT_REPORT_CONFIG,
      caseRules: [],
      policy: 'clinical' as const,
      userRefs: [{ id: 'ref1', name: 'REF_TITLE', role: '임상 가이드라인', summary: 'NEW_PATIENT_REF_MARKER' }],
      pathBCases: [SYNTH_PATH_B],
      evidence: curCase.evidence,
      confirmedAnswers: [],
      llmConfig: {
        provider: 'ollamaLocal' as const,
        model: 'gemma4:31b-cloud',
        reasoningEffort: 'auto' as const,
        ollamaLocalUrl: 'http://127.0.0.1:11434',
        ollamaCloudUrl: 'https://ollama.com',
        customBaseUrl: '',
        maskPhiForCloud: true,
      },
      providerStatuses: [],
      signal: new AbortController().signal,
      reportProgress: () => {},
      onAttempt: () => {},
      callAiWithAdrJsonRetry: async () => ({ live: { ok: false as const, offlinePreview: true, error: '' }, parsed: null }),
    };
    const previewAndSingle = buildSingleReviewPrompt(opts, curCase);
    const directReview = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: opts.userRefs,
      pathBCases: [SYNTH_PATH_B],
      curCase,
      evidence: curCase.evidence,
    });
    for (const text of [previewAndSingle, directReview]) {
      expect(text).not.toContain('SYNTH_PB_TITLE_99');
      expect(text).not.toContain('SYNTH_PB_EMR_88');
      expect(text).not.toContain('SYNTH_PB_DETAIL_77');
      expect(text).not.toContain('SYNTH_PB_EVAL_66');
      expect(text).toContain('NEW_PATIENT_EMR_MARKER');
      expect(text).toContain('NEW_PATIENT_DETAIL_MARKER');
      expect(text).toContain('NEW_PATIENT_EVIDENCE_MARKER');
      expect(text).toContain('NEW_PATIENT_REF_MARKER');
    }
  });

  test('자유 지시 reviewInstruction은 필터링으로 버려지지 않고 Step A와 Step C 모두에 도달한다', async () => {
    const cases = [
      '병용약을 모두 검토하고 검토의견은 두 문장으로 써줘',
      '병용약을 모두 검토한 뒤 검토의견은 두 문장으로 써줘',
      '병용약을 모두 검토해 주세요. 검토의견은 두 문장으로 써줘.',
      '약물 투여 시각을 표에 넣은 다음 검토의견은 간결하게 써줘',
      '미복용 약은 표에서 제외한 뒤 검토의견은 한 줄로 써줘',
    ];
    for (const instruction of cases) {
      let extractPrompt = '';
      let opinionPrompt = '';
      await runLongEmrPipeline({
        rawEmr: '합성약 가 100mg 투여 후 2026-05-02 발진 발생. 2026-05-03 중단 후 호전.',
        caseId: 'synth_p12_4cond',
        reportConfig: DEFAULT_REPORT_CONFIG,
        reviewInstruction: instruction,
        skipLiterature: true,
        enableChunkMap: false,
        callAi: async (prompt, meta) => {
          if (meta.stage === 'extract') {
            extractPrompt = prompt;
            return JSON.stringify({ adrRows: [], suspectRows: [], concomRows: [] });
          }
          opinionPrompt = prompt;
          return JSON.stringify({ opinion: '합성 검토의견', who: 'Possible (가능함)' });
        },
      });
      expect(extractPrompt, instruction).toContain(instruction);
      expect(opinionPrompt, instruction).toContain(instruction);
      expect(extractPrompt, instruction).toContain('문체·분량·표기 요청으로 표 추출 범위를 축소하지 않는다');
    }
  });

  test('P1-2: 장문 파이프라인의 승인된 확인 답변이 Step A와 Step C 모두에 도달한다', async () => {
    let extractPrompt = '';
    let opinionPrompt = '';
    await runLongEmrPipeline({
      rawEmr: '합성약 가 100mg 투여 후 2026-05-02 발진 발생.',
      caseId: 'synth_p12_answers',
      reportConfig: DEFAULT_REPORT_CONFIG,
      confirmedAnswers: '중단 후 호전되었나요?: 예',
      skipLiterature: true,
      enableChunkMap: false,
      callAi: async (prompt, meta) => {
        if (meta.stage === 'extract') {
          extractPrompt = prompt;
          return JSON.stringify({ adrRows: [], suspectRows: [], concomRows: [] });
        }
        opinionPrompt = prompt;
        return JSON.stringify({ opinion: '합성 검토의견', who: 'Possible (가능함)' });
      },
    });
    expect(extractPrompt).toContain('중단 후 호전되었나요?: 예');
    expect(opinionPrompt).toContain('중단 후 호전되었나요?: 예');
  });
});
