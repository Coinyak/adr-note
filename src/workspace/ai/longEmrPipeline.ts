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
  EmrSpanSearchHit,
} from '../../types/emrIndex';
import { indexEmrSafe } from '../../services/tauri/emr';
import {
  verifyLiteratureCitationAudit,
  verifyParity,
  verifySpanConTextGuard,
  verifyTier1GuidelineAudit,
  type ComparisonCard,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';
import { compileRules, type CompiledRuleSet } from '../../domain/governance/ruleCompiler';
import { hasExplicitRecoveryEvidence } from '../../domain/temporalFacts';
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
import { collectMeddraDictionaryForRows } from './meddraVerificationSnapshot';
import { attachFallbackEvidenceSpans } from './evidenceSpanFallback';
import {
  buildFactsFromRows,
  dropV1BlockedRows,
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
  reviewInstruction?: string;
  skipLiterature?: boolean;
  evidence?: readonly LiteratureItem[];
  facts?: ClinicalFactsPayload;
  ruleEval?: PipelineRuleEval;
  repullQueries?: readonly string[];
  enableChunkMap?: boolean;
  callAi: (
    prompt: string,
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion'; systemPrompt?: string },
  ) => Promise<string>;
  fetchEvidence?: (rows: StepAExtraction) => Promise<LiteratureItem[]> | LiteratureItem[];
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
  repullHits: EmrSpanSearchHit[];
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

  const ensureDoc = async (): Promise<EmrIndexDocument> => {
    // 기존 인덱스가 현재 원문과 같으면 사용자 편입·접기 큐레이션을 그대로 보존한다.
    if (input.doc && input.doc.source.rawText === rawEmr) return input.doc;
    const indexed = await indexEmrSafe(caseId, rawEmr, {
      sourceId: input.doc?.source.sourceId,
      primaryDept: input.primaryDept,
      referenceDate: input.referenceDate,
    });
    if (input.spans?.length || input.annotations?.length) {
      return {
        ...indexed,
        spans: input.spans?.length ? [...input.spans] : indexed.spans,
        annotations: input.annotations?.length ? [...input.annotations] : indexed.annotations,
      };
    }
    return indexed;
  };
  const doc = await ensureDoc();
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
  const extractionSlot = compiledRules.slots.find((slot) => slot.slot === 'extractionScope');
  const extractionScopeText = extractionSlot?.overridden
    ? extractionSlot.value.replace(/^추출 범위:\s*/, '').trim()
    : undefined;
  const buildExtractionPrompt = () => buildStepAPrompt({
    spans,
    annotations,
    extractionScope: input.writingSettings?.extractionScope,
    extractionScopeText,
    chunkSummaries,
    pageIndexPaths: pageIndexPaths(doc.pageIndex),
    confirmedAnswers,
    reviewInstruction: input.reviewInstruction,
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
    return emptyFailure(error instanceof Error ? error.message : String(error), mode, compiledRules, allSpans, allAnnotations, doc, {
      chunkSummaries, mapCalls, extractCalls, repairCalls, opinionCalls,
    });
  }
  if (!rows) {
    return emptyFailure('Step A 추출 응답을 JSON으로 해석하지 못했습니다.', mode, compiledRules, allSpans, allAnnotations, doc, {
      chunkSummaries, mapCalls, extractCalls, repairCalls, opinionCalls,
    });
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
      initial: rows,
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
  rows = dropV1BlockedRows(rows, stage.violations);
  attachFallbackEvidenceSpans(doc, {
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
  });
  const finalV1 = verifySpanConTextGuard({
    adrRows: rows.adrRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['adrRows'],
    suspectRows: rows.suspectRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['suspectRows'],
    concomRows: rows.concomRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['concomRows'],
    spans,
    annotations,
  });
  if (finalV1.violations.length > 0 || stage.violations.some((item) => item.code === 'V1' && item.severity === 'warning')) {
    const violationKey = (item: VerificationViolation) =>
      `${item.code}|${item.severity}|${item.rowKey ?? ''}|${item.spanId ?? ''}|${item.message}`;
    const droppedErrors = stage.violations.filter((item) => item.code === 'V1' && item.severity === 'error');
    const finalV1Violations = Array.from(
      new Map([...finalV1.violations, ...droppedErrors].map((item) => [violationKey(item), item])).values(),
    );
    const nonV1 = stage.violations.filter((item) => item.code !== 'V1');
    stage = {
      ...stage,
      violations: [...nonV1, ...finalV1Violations],
      results: stage.results.map((result) => (
        result.code === 'V1'
          ? { ...finalV1, violations: finalV1Violations, ok: finalV1Violations.every((item) => item.severity !== 'error') }
          : result
      )),
    };
  }

  // Step B: 공식 문헌 선조회와 로컬 공식 규칙 계산을 병렬 실행한다(0 LLM 호출).
  const fallbackRule = buildFactsFromRows(rawEmr, rows, input.reportConfig, input.policy);
  const facts = input.facts ?? fallbackRule.facts;
  const hasRecoveryEvidence = hasExplicitRecoveryEvidence(rawEmr)
    || rows.adrRows.some((row) => /(?:회복됨|회복중|호전)/.test(String(row.outcome ?? '')));
  const [evidence, ruleEval] = await Promise.all([
    (async (): Promise<LiteratureItem[]> => {
      if (input.evidence?.length) return [...input.evidence];
      if (input.skipLiterature || !input.fetchEvidence) return input.evidence ? [...input.evidence] : [];
      try {
        const fetched = await input.fetchEvidence(rows);
        return fetched.length > 0 ? [...fetched] : input.evidence ? [...input.evidence] : [];
      } catch {
        return input.evidence ? [...input.evidence] : [];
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
  const repullHits: EmrSpanSearchHit[] = [];
  const repullSeen = new Set<string>();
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
    for (const hit of repull.hits) {
      const key = `${hit.span.sourceId}:${hit.span.spanId}`;
      if (repullSeen.has(key)) continue;
      repullSeen.add(key);
      repullHits.push(hit);
    }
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
  const preCards = verifyTier1GuidelineAudit({
    facts,
    ruleWho: ruleEval.who,
    opinion: '',
    hasRecoveryEvidence,
  });
  const stepCPrompt = buildStepCPrompt({
    rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
    officialContext,
    reportConfig: input.reportConfig,
    writingSettings: input.writingSettings,
    caseRules: input.caseRules,
    policy: input.policy,
    comparisonCards: buildStepCComparisonContext([], preCards.cards),
    repullContext,
    reviewInstruction: input.reviewInstruction,
  });
  const stripInternalSpanMarkers = (text: string): string => text
    .replace(/\s*[\(\[]\s*S\d{3,6}(?:\s*[,·/]\s*S\d{3,6})*\s*[\)\]]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();

  const parseStepCReply = (reply: string): { opinion: string; aiWho: string } => {
    const parsed = extractJsonFromReply<Record<string, unknown>>(reply);
    const parsedOpinion = parsed && typeof parsed.opinion === 'string' ? parsed.opinion.trim() : '';
    const causality = parsed?.causality;
    const aiWho = causality && typeof causality === 'object'
      ? String((causality as Record<string, unknown>).who ?? '').trim()
      : '';
    return { opinion: stripInternalSpanMarkers(parsedOpinion || reply.trim()), aiWho };
  };
  let opinion: string;
  let aiWho = '';
  try {
    opinionCalls += 1;
    const reply = await input.callAi(stepCPrompt, { stage: 'opinion' });
    const parsed = parseStepCReply(reply);
    opinion = parsed.opinion;
    aiWho = parsed.aiWho;
  } catch (error) {
    return emptyFailure(error instanceof Error ? error.message : String(error), mode, compiledRules, allSpans, allAnnotations, doc, {
      chunkSummaries, mapCalls, extractCalls, repairCalls, opinionCalls,
    });
  }
  const meddraDictionary = await collectMeddraDictionaryForRows([
    ...rows.adrRows, ...rows.suspectRows, ...rows.concomRows,
  ]);
  const verifyOpinionStage = (candidateOpinion: string, candidateAiWho: string) => {
    const v4 = verifyParity({
      adrRows: rows.adrRows as unknown as Parameters<typeof verifyParity>[0]['adrRows'],
      suspectRows: rows.suspectRows as unknown as Parameters<typeof verifyParity>[0]['suspectRows'],
      concomRows: rows.concomRows as unknown as Parameters<typeof verifyParity>[0]['concomRows'],
      opinion: candidateOpinion,
    });
    const v5 = verifyTier1GuidelineAudit({
      facts,
      ruleWho: ruleEval.who,
      aiWho: candidateAiWho || undefined,
      opinion: candidateOpinion,
      policy: input.policy,
      hasRecoveryEvidence,
    });
    const v6 = verifyLiteratureCitationAudit({
      opinion: candidateOpinion,
      evidence,
      adrRows: rows.adrRows,
      suspectRows: rows.suspectRows,
      concomRows: rows.concomRows,
      meddraDictionary,
    });
    const results: VerificationResult[] = [v4, v5, v6];
    return { v4, v5, v6, results, violations: results.flatMap((result) => result.violations) };
  };
  let opinionStage = verifyOpinionStage(opinion, aiWho);
  const fatalC = opinionStage.violations.filter((item) => item.severity === 'error');
  if (fatalC.length > 0) {
    // V4~V6 치명 위반은 같은 승인 게이트로 최대 1회 국소 수리한다.
    const repaired = await runTargetedRepair<{ opinion: string; aiWho: string }>({
      input: {
        stage: 'C',
        violations: fatalC,
        rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
        spans,
        annotations,
        opinion,
        reasoning: rows.clinicalReasoning,
      },
      initial: { opinion, aiWho },
      repair: async (prompt) => {
        repairCalls += 1;
        const reply = await input.callAi(prompt, { stage: 'repair' });
        return parseStepCReply(reply);
      },
      verify: (candidate) => verifyOpinionStage(candidate.opinion, candidate.aiWho).violations,
    });
    if (repaired.attempted) {
      opinion = repaired.result.opinion;
      aiWho = repaired.result.aiWho;
      opinionStage = verifyOpinionStage(opinion, aiWho);
    }
  }
  const results: VerificationResult[] = [...stage.results, ...opinionStage.results];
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
    comparisonCards: opinionStage.v5.cards,
    violations,
    verification: results,
    repullContext,
    repullHits,
  };
}

interface PipelineCallCounts {
  chunkSummaries?: string[];
  mapCalls?: number;
  extractCalls?: number;
  repairCalls?: number;
  opinionCalls?: number;
}

function emptyFailure(
  error: string,
  mode: 'fast' | 'decomposed',
  compiledRules: CompiledRuleSet,
  spans: EmrSpan[],
  annotations: EmrSpanAnnotation[],
  doc: EmrIndexDocument,
  counts: PipelineCallCounts = {},
): LongEmrPipelineOutput {
  const empty: StepAExtraction = { adrRows: [], suspectRows: [], concomRows: [], questions: [] };
  const mapCalls = counts.mapCalls ?? 0;
  const extractCalls = counts.extractCalls ?? 0;
  const repairCalls = counts.repairCalls ?? 0;
  const opinionCalls = counts.opinionCalls ?? 0;
  return {
    ok: false,
    mode,
    error,
    rows: empty,
    opinion: '',
    chunkSummaries: counts.chunkSummaries ?? [],
    mapCalls,
    extractCalls,
    repairCalls,
    opinionCalls,
    llmCalls: mapCalls + extractCalls + repairCalls + opinionCalls,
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
    repullHits: [],
  };
}

export { buildTargetedRepairPrompt, formatSpanBlock };
