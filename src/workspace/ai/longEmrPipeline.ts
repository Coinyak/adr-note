import type {
  LiteratureItem,
  PolicyMode,
  ReportConfig,
  WritingSettings,
} from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type {
  EmrIndexDocument,
  EmrPageIndexNode,
  EmrSpan,
  EmrSpanAnnotation,
} from '../../types/emrIndex';
import { indexEmrLocal, saveEmrIndexLocal } from '../../domain/emrIndex/index';
import {
  verifyLiteratureCitationAudit,
  verifyParity,
  verifyTier1GuidelineAudit,
  type ComparisonCard,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';
import { compileRules, type CompiledRuleSet } from '../../domain/governance/ruleCompiler';
import {
  buildChunkMapPrompt,
  buildStepAPrompt,
  buildStepBContext,
  buildStepCPrompt,
  buildStepCComparisonContext,
  choosePipelineMode,
  formatSpanBlock,
  needsChunkMap,
  splitEmrIntoChunks,
} from '../../utils/promptStages';
import { buildTargetedRepairPrompt, runTargetedRepair } from './targetedRepair';
import { repullEmrSpans } from './emrRepull';
import {
  buildFactsFromRows,
  extractJsonFromReply,
  normalizeStepAExtraction,
  pageIndexPaths,
  spansForExtraction,
  verifyExtractionStage,
} from './longEmrPipelineSupport';
import type { PipelineRuleEval, StepAExtraction } from './longEmrPipelineSupport';
export { extractJsonFromReply } from './longEmrPipelineSupport';
export type { PipelineRuleEval, StepAClinicalReasoning, StepAExtraction } from './longEmrPipelineSupport';

export interface LongEmrPipelineInput {
  rawEmr: string;
  caseId?: string;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  caseRules?: readonly string[];
  policy?: PolicyMode;
  doc?: EmrIndexDocument | null;
  spans?: readonly EmrSpan[];
  annotations?: readonly EmrSpanAnnotation[];
  primaryDept?: string;
  referenceDate?: string;
  confirmedAnswers?: string;
  evidence?: readonly LiteratureItem[];
  facts?: ClinicalFactsPayload;
  ruleEval?: PipelineRuleEval;
  repullQueries?: readonly string[];
  enableChunkMap?: boolean;
  callAi: (
    prompt: string,
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion'; systemPrompt?: string },
  ) => Promise<string>;
  fetchEvidence?: () => Promise<LiteratureItem[]>;
  evaluateRules?: (rows: StepAExtraction) => Promise<PipelineRuleEval> | PipelineRuleEval;
}

export interface LongEmrPipelineOutput {
  ok: boolean;
  mode: 'fast' | 'decomposed';
  error?: string;
  rows: StepAExtraction;
  opinion: string;
  chunkSummaries: string[];
  mapCalls: number;
  extractCalls: number;
  repairCalls: number;
  opinionCalls: number;
  llmCalls: number;
  spans: EmrSpan[];
  annotations: EmrSpanAnnotation[];
  pageIndex: EmrPageIndexNode[];
  compiledRules: CompiledRuleSet;
  evidence: LiteratureItem[];
  ruleEval: PipelineRuleEval | null;
  comparisonCards: ComparisonCard[];
  violations: VerificationViolation[];
  verification: VerificationResult[];
  repullContext: string;
}

export async function runLongEmrPipeline(input: LongEmrPipelineInput): Promise<LongEmrPipelineOutput> {
  const rawEmr = input.rawEmr ?? '';
  const caseId = input.caseId || 'pipeline_case';
  const mode = choosePipelineMode(rawEmr);
  const compiledRules = compileRules({
    reportConfig: input.reportConfig,
    caseRules: input.caseRules,
    policy: input.policy,
    writingSettings: input.writingSettings,
  });
  let mapCalls = 0;
  let extractCalls = 0;
  let repairCalls = 0;
  let opinionCalls = 0;
  const chunkSummaries: string[] = [];

  const ensureDoc = (): EmrIndexDocument => {
    if (input.doc) return input.doc;
    if (input.spans?.length) {
      const generated = indexEmrLocal(rawEmr, caseId, {
        primaryDept: input.primaryDept,
        referenceDate: input.referenceDate,
      });
      const annotations = input.annotations?.length ? [...input.annotations] : generated.annotations;
      return { ...generated, spans: [...input.spans], annotations };
    }
    const doc = indexEmrLocal(rawEmr, caseId, {
      primaryDept: input.primaryDept,
      referenceDate: input.referenceDate,
    });
    saveEmrIndexLocal(doc);
    return doc;
  };
  const doc = ensureDoc();
  const allSpans = input.spans?.length ? [...input.spans] : doc.spans;
  const allAnnotations = input.annotations?.length ? [...input.annotations] : doc.annotations;
  const { spans, annotations } = spansForExtraction(doc, allSpans, allAnnotations);

  const runMapIfNeeded = async () => {
    if (!needsChunkMap(rawEmr) || input.enableChunkMap === false) return;
    const chunks = splitEmrIntoChunks(rawEmr);
    for (const chunk of chunks) {
      mapCalls += 1;
      const reply = await input.callAi(buildChunkMapPrompt(chunk, chunks.length), { stage: 'map' });
      const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
      const summary = typeof parsed?.summary === 'string' ? parsed.summary.trim() : '';
      const signals = Array.isArray(parsed?.suspectedSignals) ? parsed.suspectedSignals.slice(0, 6).join('; ') : '';
      if (summary || signals) chunkSummaries.push(`${chunk.chunkId} ${summary}${signals ? ` [${signals}]` : ''}`.trim());
    }
  };
  await runMapIfNeeded();

  const confirmedAnswers = input.confirmedAnswers?.trim() || undefined;
  const buildExtractionPrompt = () => buildStepAPrompt({
    spans,
    annotations,
    extractionScope: input.writingSettings?.extractionScope,
    chunkSummaries,
    pageIndexPaths: pageIndexPaths(doc.pageIndex),
    confirmedAnswers,
  });

  const askStepA = async (prompt: string): Promise<StepAExtraction | null> => {
    extractCalls += 1;
    const reply = await input.callAi(prompt, { stage: 'extract' });
    return extractJsonFromReply<Record<string, unknown>>(reply) ? normalizeStepAExtraction(extractJsonFromReply(reply)) : null;
  };

  let rows: StepAExtraction | null = null;
  try {
    rows = await askStepA(buildExtractionPrompt());
  } catch (error) {
    return emptyFailure(error instanceof Error ? error.message : String(error), mode, compiledRules, allSpans, allAnnotations, doc);
  }
  if (!rows) {
    return emptyFailure('Step A 추출 응답을 JSON으로 해석하지 못했습니다.', mode, compiledRules, allSpans, allAnnotations, doc);
  }

  let stage = verifyExtractionStage(rows, spans, annotations, rawEmr);
  const fatal = stage.violations.filter((item) => item.severity === 'error');
  if (fatal.length > 0) {
    const repairInput = {
      stage: 'A' as const,
      violations: fatal,
      rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
      spans,
      annotations,
      reasoning: rows.clinicalReasoning,
    };
    const repaired = await runTargetedRepair<StepAExtraction>({
      input: repairInput,
      repair: async (prompt) => {
        repairCalls += 1;
        const reply = await input.callAi(prompt, { stage: 'repair' });
        const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
        if (!parsed) return null;
        const next = normalizeStepAExtraction(parsed);
        return { ...rows, ...next };
      },
      verify: (candidate) => verifyExtractionStage(candidate, spans, annotations, rawEmr).violations,
    });
    rows = repaired.result;
    stage = verifyExtractionStage(rows, spans, annotations, rawEmr);
  }

  // Step B: 공식 문헌 선조회와 로컬 공식 규칙 계산을 병렬 실행한다(0 LLM 호출).
  const fallbackRule = buildFactsFromRows(rawEmr, rows, input.reportConfig);
  const facts = input.facts ?? fallbackRule.facts;
  const [evidence, ruleEval] = await Promise.all([
    (async (): Promise<LiteratureItem[]> => {
      if (input.evidence) return [...input.evidence];
      if (!input.fetchEvidence) return [];
      try {
        return await input.fetchEvidence();
      } catch {
        return [];
      }
    })(),
    (async (): Promise<PipelineRuleEval> => {
      if (input.ruleEval) return input.ruleEval;
      if (!input.evaluateRules) return fallbackRule.ruleEval;
      return input.evaluateRules(rows);
    })(),
  ]);

  // Step B-2: 접힌 원문 스팬 온디맨드 재조회(리뷰 요청 또는 추출 표의 핵심 용어 기준).
  const repullQueries = input.repullQueries?.length
    ? [...input.repullQueries]
    : [
        ...rows.adrRows.map((row) => String(row.term ?? '').trim()),
        ...rows.suspectRows.map((row) => String(row.drug ?? '').trim()),
        ...rows.concomRows.map((row) => String(row.drug ?? '').trim()),
      ];
  const repullBlocks: string[] = [];
  for (const query of Array.from(new Set(repullQueries.filter((item) => item.length >= 2))).slice(0, 6)) {
    if (!query.trim()) continue;
    const repull = await repullEmrSpans({
      caseId,
      query,
      rawText: rawEmr,
      doc,
      limit: 6,
      primaryDept: input.primaryDept,
      referenceDate: input.referenceDate,
    });
    if (repull.contextBlock) repullBlocks.push(repull.contextBlock);
  }
  const repullContext = repullBlocks.join('\n\n');

  const officialContext = buildStepBContext({
    evidence,
    ruleEval: {
      who: ruleEval.who,
      kor: ruleEval.kor,
      naranjo: ruleEval.naranjo,
      ctcae: ruleEval.ctcae,
      emrBox: ruleEval.emrBox,
      dataSufficiency: ruleEval.dataSufficiency,
    },
  });
  const preCards = verifyTier1GuidelineAudit({ facts, ruleWho: ruleEval.who, opinion: '' });
  const stepCPrompt = buildStepCPrompt({
    rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
    officialContext,
    reportConfig: input.reportConfig,
    writingSettings: input.writingSettings,
    caseRules: input.caseRules,
    policy: input.policy,
    comparisonCards: buildStepCComparisonContext([], preCards.cards),
    repullContext,
  });
  let opinion: string;
  try {
    opinionCalls += 1;
    const reply = await input.callAi(stepCPrompt, { stage: 'opinion' });
    const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
    if (parsed && typeof parsed.opinion === 'string') opinion = parsed.opinion.trim();
    else opinion = reply.trim();
  } catch {
    opinion = '';
  }
  const aiParsed = extractJsonFromReply<Record<string, unknown>>(opinion);
  const aiWho = aiParsed?.causality && typeof aiParsed.causality === 'object'
    ? String((aiParsed.causality as Record<string, unknown>).who ?? '')
    : '';
  const v4 = verifyParity({
    adrRows: rows.adrRows as unknown as Parameters<typeof verifyParity>[0]['adrRows'],
    suspectRows: rows.suspectRows as unknown as Parameters<typeof verifyParity>[0]['suspectRows'],
    concomRows: rows.concomRows as unknown as Parameters<typeof verifyParity>[0]['concomRows'],
    opinion,
  });
  const v5 = verifyTier1GuidelineAudit({
    facts,
    ruleWho: ruleEval.who,
    aiWho: aiWho || undefined,
    opinion,
    policy: input.policy,
  });
  const v6 = verifyLiteratureCitationAudit({ opinion, evidence });
  const results: VerificationResult[] = [...stage.results, v4, v5, v6];
  const violations = results.flatMap((result) => result.violations);
  return {
    ok: violations.every((item) => item.severity !== 'error'),
    mode,
    rows,
    opinion,
    chunkSummaries,
    mapCalls,
    extractCalls,
    repairCalls,
    opinionCalls,
    llmCalls: mapCalls + extractCalls + repairCalls + opinionCalls,
    spans: allSpans,
    annotations: allAnnotations,
    pageIndex: doc.pageIndex,
    compiledRules,
    evidence,
    ruleEval,
    comparisonCards: v5.cards,
    violations,
    verification: results,
    repullContext,
  };
}

function emptyFailure(
  error: string,
  mode: 'fast' | 'decomposed',
  compiledRules: CompiledRuleSet,
  spans: EmrSpan[],
  annotations: EmrSpanAnnotation[],
  doc: EmrIndexDocument,
): LongEmrPipelineOutput {
  const empty: StepAExtraction = { adrRows: [], suspectRows: [], concomRows: [], questions: [] };
  return {
    ok: false,
    mode,
    error,
    rows: empty,
    opinion: '',
    chunkSummaries: [],
    mapCalls: 0,
    extractCalls: 0,
    repairCalls: 0,
    opinionCalls: 0,
    llmCalls: 0,
    spans,
    annotations,
    pageIndex: doc.pageIndex,
    compiledRules,
    evidence: [],
    ruleEval: null,
    comparisonCards: [],
    violations: [],
    verification: [],
    repullContext: '',
  };
}

export { buildTargetedRepairPrompt, formatSpanBlock };
