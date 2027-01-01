import { resolveEffectiveSinglePairKorItems } from '../whoChoice';
import { pairKey } from '../pairEvaluation';
import type {
  AdrCase, CausalityChecklistItem, EditQuestionItem, LiteratureItem,
  PolicyMode,
  ReportConfig,
  UserRefItem,
  WritingSettings,
} from '../../types/adr';
import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import { isSinglePairCase } from '../../domain/causalityScoring';
import { resolveSinglePairAiWho, selectOpinionRepairInput } from './stepCVerification';
import { citedParagraphs, recheckGrades, type GradeRecheckEvent } from './gradeRecheck';
import type {
  EmrIndexDocument,
  EmrPageIndexNode,
  EmrSpan,
  EmrSpanAnnotation,
  EmrSpanSearchHit,
} from '../../types/emrIndex';
import { concatEmrSpans } from '../../domain/emrIndex';
import { indexEmrSafe } from '../../services/tauri/emr';
import {
  verifyLiteratureCitationAudit,
  verifyParity,
  verifySpanConTextGuard,
  verifyTier1GuidelineAudit,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';
import { compileRules, type CompiledRuleSet } from '../../domain/governance/ruleCompiler';
import { resolveStepAExtractionScope } from '../../domain/governance/presentationScope';
import { applyDeterministicOpinionToolRules } from '../../domain/governance/toolMentionPolicy';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from '../../domain/verification/numericGuard';
import { deriveKnownDrugs } from '../../domain/verification/numericEvidence';
import { keepTableValues } from '../../domain/verification/previousRows';
import { ignoreUnrequestedClears } from '../../utils/clearedCells';
import {
  quarantineStructuredRows,
  type NumericHoldInfo,
  type NumericHoldRow,
} from '../../domain/verification/numericQuarantine';
import {
  buildStepAPrompt,
  buildStepBContext,
  buildStepCPrompt,
  choosePipelineMode,
  WHOLE_SOURCE_MAX_CHARS,
} from '../../utils/promptStages';
import { buildUserRefsPromptBlock } from '../../utils/userRefsPrompt';
import { runTargetedRepair } from './targetedRepair';
import { appendStepCRetryNotice, buildOpinionMissingOutput } from './stepCOpinionRecovery';
import { repullEmrSpansForRows } from './emrRepull';
import { resolveStepBEvidence } from './reviewLiterature';
import { collectEventTimeline, formatTimeline, type TimelineEvent } from './eventTimeline';
import { collectMeddraDictionaryForRows } from './meddraVerificationSnapshot';
import { attachFallbackEvidenceSpans } from './evidenceSpanFallback';
import { emptyFailure } from './longEmrPipelineFailure';
import {
  applySinglePairSpecificTestLock, buildFactsFromRows, collectStepACitedContext,
  extractJsonFromReply,
  normalizeStepAExtraction,
  pageIndexPaths,
  parseStepCReply,
  resolvePipelineAuthoritativeFacts,
  sanitizePatientForStepC,
  spansForExtraction,
  verifyExtractionStage,
} from './longEmrPipelineSupport';
import type { PipelineRuleEval, StepAExtraction, StepCAiPair } from './longEmrPipelineSupport';
export type { PipelineRuleEval, StepAExtraction } from './longEmrPipelineSupport';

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
  queriedLiteratureKeys?: ReadonlySet<string>;
  /** 요청 시점에 선택된 사용자 참고자료. 검토의견 합성 단계(Step C)에만 전달한다. */
  userRefs?: readonly UserRefItem[];
  /** 같은 문서의 기존 수동 의견. Step C 의견 실패 시 검증된 표와의 모순을 읽기 전용으로 확인한다. */
  existingOpinion?: string;
  /** 등급을 다시 물을 때 평가자의 잠금·답변을 보는 현재 보고서. */
  evaluator?: AdrCase;
  /** 중단·전송 취소·오프라인·상한 거부 등 재시도·부분 보존하면 안 되는 오류 판별기. */
  isNonRecoverableError?: (error: unknown) => boolean;
  /** 같은 문서의 기존 행. V3로 보류된 필드는 사용자가 확정한 기존 값을 우선 복원한다. */
  previousRows?: {
    adrRows?: readonly unknown[];
    suspectRows?: readonly unknown[];
    concomRows?: readonly unknown[];
    meta?: ReadonlyArray<{ k: string; v: string }>;
  };
  facts?: ClinicalFactsPayload; lockedKorItems?: readonly CausalityChecklistItem[];
  editQuestionItems?: readonly EditQuestionItem[];
  ruleEval?: PipelineRuleEval;
  repullQueries?: readonly string[];
  enableChunkMap?: boolean;
  /** 초장문 청크 사건표 호출의 최대 동시성(기본 1). */
  mapConcurrency?: number;
  /** 의견 단계에 원문을 통째로 보여 줄 상한. 부를 AI에 따라 `wholeSourceMaxCharsFor`로 정한다. */
  wholeSourceMaxChars?: number;
  detailDistill?: boolean;
  callAi: (
    prompt: string,
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion' | 'recheck' | 'opinionFix'; systemPrompt?: string; wholeSourceChars?: number; signal?: AbortSignal },
  ) => Promise<string>;
  fetchEvidence?: (
    rows: StepAExtraction,
    excludeKeys?: ReadonlySet<string>,
  ) => Promise<LiteratureItem[]> | LiteratureItem[];
  evaluateRules?: (rows: StepAExtraction) => Promise<PipelineRuleEval> | PipelineRuleEval;
}

export interface LongEmrPipelineOutput {
  ok: boolean;
  mode: 'fast' | 'decomposed';
  error?: string;
  rows: StepAExtraction;
  opinion: string;
  opinionWarnings?: string[];
  opinionEvents?: GradeRecheckEvent[];
  detail?: string;
  aiWho?: string;
  aiCtcae?: string;
  aiCtcaeReason?: string;
  aiPairs?: StepCAiPair[];
  timeline: TimelineEvent[];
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
  violations: VerificationViolation[];
  verification: VerificationResult[];
  repullContext: string;
  repullHits: EmrSpanSearchHit[];
  /** Step C 의견만 실패해 검증된 표를 유지하고 기존 의견·평가를 보존한 상태. */
  opinionMissing?: boolean;
  opinionError?: string;
  /** 평가자가 적은 값을 남긴 칸에서 AI가 다르게 적은 값(사용자 확인용). */
  numericHold?: NumericHoldInfo;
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
    requestScope: 'review',
  });
  let mapCalls = 0;
  let extractCalls = 0;
  let repairCalls = 0;
  let opinionCalls = 0;
  let timeline: TimelineEvent[] = [];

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

  const sentText = concatEmrSpans(spans);
  const wholeSource = sentText.length <= (input.wholeSourceMaxChars ?? WHOLE_SOURCE_MAX_CHARS);
  const wholeSourceChars = wholeSource ? sentText.length : 0;
  const sendMap = (prompt: string, signal?: AbortSignal) => input.callAi(prompt, { stage: 'map', wholeSourceChars, signal });
  if (mode === 'decomposed' && input.enableChunkMap !== false) {
    try {
      timeline = await collectEventTimeline({
        sentText,
        wholeSource,
        callMap: sendMap,
        extractJson: extractJsonFromReply,
        onCall: () => { mapCalls += 1; },
        concurrency: input.mapConcurrency,
      });
    } catch (error) {
      return emptyFailure(error instanceof Error ? error.message : String(error), mode, compiledRules, allSpans, allAnnotations, doc, { timeline, mapCalls, extractCalls, repairCalls, opinionCalls });
    }
  }

  const confirmedAnswers = input.confirmedAnswers?.trim() || undefined;
  const extractionScopeText = resolveStepAExtractionScope(compiledRules, input.writingSettings);
  const stepAReviewInstruction = input.reviewInstruction?.trim() || undefined;
  const buildExtractionPrompt = () => buildStepAPrompt({
    spans,
    extractionScope: input.writingSettings?.extractionScope,
    extractionScopeText,
    timeline: formatTimeline(timeline),
    pageIndexPaths: pageIndexPaths(doc.pageIndex, spans),
    confirmedAnswers,
    reviewInstruction: stepAReviewInstruction,
    includeClinicalReasoning: !wholeSource,
  });

  const askStepA = async (prompt: string): Promise<StepAExtraction | null> => {
    extractCalls += 1;
    const reply = await input.callAi(prompt, { stage: 'extract' });
    return extractJsonFromReply<Record<string, unknown>>(reply) ? normalizeStepAExtraction(extractJsonFromReply(reply), spans) : null;
  };

  let rows: StepAExtraction | null = null;
  try {
    rows = await askStepA(buildExtractionPrompt());
  } catch (error) {
    return emptyFailure(error instanceof Error ? error.message : String(error), mode, compiledRules, allSpans, allAnnotations, doc, {
      timeline, mapCalls, extractCalls, repairCalls, opinionCalls,
    });
  }
  if (!rows) {
    return emptyFailure('Step A 추출 응답을 JSON으로 해석하지 못했습니다.', mode, compiledRules, allSpans, allAnnotations, doc, {
      timeline, mapCalls, extractCalls, repairCalls, opinionCalls,
    });
  }

  let stage = verifyExtractionStage(rows, spans, annotations, rawEmr, input.previousRows);
  // V1·V3를 이유로 행을 지우거나 AI에게 국소 수리를 다시 시키지 않는다.
  // 평가자가 적어 둔 칸만 기존 값으로 남기고, 평가자 값이 없던 칸은 AI 값을 그대로 둔다.
  const rowQuarantine = quarantineStructuredRows(rows, stage.violations, input.previousRows);
  rows = keepTableValues(ignoreUnrequestedClears(rowQuarantine.rows, input.reviewInstruction), input.previousRows);
  // 보류 후 남은 행으로 V1을 다시 확인한다. 평가자의 기존 행은 AI에게 보내지 않은 구간을 근거로 가질 수 있어 원문 전체에서 찾는다.
  const finalV1 = verifySpanConTextGuard({
    adrRows: rows.adrRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['adrRows'],
    suspectRows: rows.suspectRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['suspectRows'],
    concomRows: rows.concomRows as unknown as Parameters<typeof verifySpanConTextGuard>[0]['concomRows'],
    spans: allSpans,
    annotations: allAnnotations,
    citationsRequired: true,
  });
  if (finalV1.violations.length > 0 || stage.violations.some((item) => item.code === 'V1' && item.severity === 'warning')) {
    const violationKey = (item: VerificationViolation) =>
      `${item.code}|${item.severity}|${String(item.details?.kind ?? '')}|${item.rowKey ?? ''}|${item.spanId ?? ''}|${String(item.details?.rowSignature ?? item.details?.quote ?? '')}|${item.message}`;
    const priorV1Warnings = stage.violations.filter((item) => item.code === 'V1' && item.severity === 'warning');
    const finalV1Violations = Array.from(
      new Map([...finalV1.violations, ...priorV1Warnings].map((item) => [violationKey(item), item])).values(),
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
  const fallbackRule = buildFactsFromRows(rawEmr, rows, input.reportConfig, input.policy, input.editQuestionItems);
  const lockedKorItems = input.evaluator ? resolveEffectiveSinglePairKorItems(input.evaluator, rows) : input.lockedKorItems;
  const facts = applySinglePairSpecificTestLock(input.facts ?? fallbackRule.facts, lockedKorItems, rows);
  const authoritativeFacts = applySinglePairSpecificTestLock(
    input.facts ?? fallbackRule.authoritativeFacts,
    lockedKorItems,
    rows,
  );
  const [evidence, ruleEval] = await Promise.all([
    resolveStepBEvidence({
      rows,
      existingEvidence: input.evidence,
      queriedKeys: input.queriedLiteratureKeys,
      skipLiterature: input.skipLiterature,
      fetchEvidence: input.fetchEvidence,
    }),
    (async (): Promise<PipelineRuleEval> => {
      if (input.ruleEval) return input.ruleEval;
      if (!input.evaluateRules) return fallbackRule.ruleEval;
      return input.evaluateRules(rows);
    })(),
  ]);

  // Step B-2: 원문 스팬 온디맨드 재조회. 평가자가 제외한 문단은 뺀다(리뷰 요청 또는 추출 표의 핵심 용어 기준).
  const { blocks: repullBlocks, hits: repullHits } = await repullEmrSpansForRows({
    caseId,
    rawText: rawEmr,
    doc,
    rows,
    queries: input.repullQueries,
    primaryDept: input.primaryDept,
    referenceDate: input.referenceDate,
  });
  const citedFallback = wholeSource ? '' : collectStepACitedContext(rows, spans, new Set(repullHits.map((hit) => hit.span.spanId)));
  const repullContext = [...repullBlocks, ...(citedFallback ? [citedFallback] : [])].join('\n\n');

  // 규칙 등급을 미리 알려 주면 AI가 따라간다. 짧은 원문처럼 답을 받은 뒤에만 대조한다.
  const officialContext = buildStepBContext({ evidence });
  const validatedPatient = sanitizePatientForStepC(rows.patient, rawEmr, input.previousRows?.meta);
  const patientWarnings: VerificationViolation[] = validatedPatient.warnings.map((message) => ({
    code: 'V3' as const, severity: 'warning' as const, message,
  }));
  const stepCPrompt = buildStepCPrompt({
    rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
    patient: validatedPatient.patient,
    pairEvals: rows.pairEvals, officialContext,
    reportConfig: input.reportConfig,
    writingSettings: input.writingSettings,
    caseRules: input.caseRules,
    policy: input.policy,
    repullContext,
    sourceText: wholeSource ? sentText : undefined,
    timeline: formatTimeline(timeline),
    clinicalReasoning: wholeSource ? undefined : rows.clinicalReasoning,
    confirmedAnswers,
    reviewInstruction: input.reviewInstruction,
    detailDistill: input.detailDistill,
    userRefs: input.userRefs,
  });
  const hasValidatedRows = rows.adrRows.length > 0 || rows.suspectRows.length > 0 || rows.concomRows.length > 0;
  let opinion = '';
  let aiDetail = '';
  let aiWho = '';
  let aiCtcae: string | undefined;
  let aiCtcaeReason: string | undefined;
  let aiPairs: StepCAiPair[] = [];
  let opinionMissing = false;
  let opinionError = '';
  const askOpinionOnce = async (prompt: string) => {
    opinionCalls += 1;
    const reply = await input.callAi(prompt, { stage: 'opinion', wholeSourceChars });
    const parsed = parseStepCReply(reply);
    return parsed.opinion
      ? { ok: true as const, parsed }
      : { ok: false as const, error: 'AI 답에 검토의견이 없습니다.' };
  };
  try {
    const first = await askOpinionOnce(stepCPrompt);
    if (first.ok) {
      ({ opinion, detail: aiDetail, aiWho, aiCtcae, aiCtcaeReason, aiPairs } = first.parsed);
    } else if (hasValidatedRows) {
      const retry = await askOpinionOnce(appendStepCRetryNotice(stepCPrompt, first.error));
      if (retry.ok) {
        ({ opinion, detail: aiDetail, aiWho, aiCtcae, aiCtcaeReason, aiPairs } = retry.parsed);
      } else {
        opinionMissing = true;
        opinionError = retry.error;
      }
    } else {
      return emptyFailure(first.error, mode, compiledRules, allSpans, allAnnotations, doc, {
        timeline, mapCalls, extractCalls, repairCalls, opinionCalls,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (input.isNonRecoverableError?.(error) || !hasValidatedRows) {
      return emptyFailure(message, mode, compiledRules, allSpans, allAnnotations, doc, {
        timeline, mapCalls, extractCalls, repairCalls, opinionCalls,
      });
    }
    opinionMissing = true;
    opinionError = message;
  }
  const holdRows: NumericHoldRow[] = rowQuarantine.quarantined.map((record) => ({
    rowKind: record.rowKind,
    rowKey: record.rowKey,
    field: record.field,
    reason: record.reason ?? 'numeric',
    message: record.message ?? '',
  }));
  if (opinionMissing) {
    attachFallbackEvidenceSpans(doc, rows);
    return buildOpinionMissingOutput({
      mode, rows, existingOpinion: input.existingOpinion, facts, authoritativeFacts,
      ruleEval, policy: input.policy,
      opinionError, stageResults: stage.results, holdRows, timeline,
      mapCalls, extractCalls, repairCalls, opinionCalls, spans: allSpans, annotations: allAnnotations,
      doc, compiledRules, evidence, repullContext, repullHits,
    });
  }
  const meddraDictionary = await collectMeddraDictionaryForRows([
    ...rows.adrRows, ...rows.suspectRows, ...rows.concomRows,
  ]);
  // 문항과 등급이 어긋난 답은 검증 전에 그 등급만 다시 묻는다.
  let recheckCalls = 0;
  let recheckOpinionWarnings: string[] | undefined;
  let recheckOpinionEvents: GradeRecheckEvent[] | undefined;
  const cited = citedParagraphs(spans, timeline);
  ({ pairs: aiPairs, who: aiWho = '', opinion, opinionWarnings: recheckOpinionWarnings, opinionEvents: recheckOpinionEvents } = await recheckGrades({
    // 다른 단계처럼 상한을 넘는 글은 통째로 보내지 않는다. 그때는 묻지 않고 첫 답을 둔다.
    source: (cited || sentText).length <= (input.wholeSourceMaxChars ?? WHOLE_SOURCE_MAX_CHARS) ? sentText : '',
    cited,
    pairs: aiPairs,
    who: aiWho,
    opinion,
    rows,
    evaluator: input.evaluator ?? fallbackRule.caseLike,
    ask: async (prompt, kind) => {
      recheckCalls += 1;
      return input.callAi(prompt, { stage: kind === 'opinion' ? 'opinionFix' : 'recheck' }).catch(() => null);
    },
  }));
  const verifyOpinionStage = (
    candidateOpinion: string,
    candidateAiWho: string,
    candidateDetail = aiDetail,
    candidatePairs: readonly StepCAiPair[] = aiPairs,
  ) => {
    const v3 = verifyNumericFormulationGuard({
      rawText: rawEmr,
      confirmed: input.previousRows,
      externalEvidenceTexts: externalEvidenceTextsFrom(evidence, input.userRefs),
      // 평가자가 제외한 문단의 값이라도 원문에 있으면 틀린 수치가 아니다.
      spans: allSpans,
      opinion: candidateOpinion,
      detail: candidateDetail || undefined,
      knownDrugs: deriveKnownDrugs([
        ...rows.suspectRows.map((row) => ({ drug: String((row as unknown as Record<string, unknown>).drug ?? '') })),
        ...rows.concomRows.map((row) => ({ drug: String((row as unknown as Record<string, unknown>).drug ?? '') })),
      ]),
    });
    const v4 = verifyParity({
      adrRows: rows.adrRows as unknown as Parameters<typeof verifyParity>[0]['adrRows'],
      suspectRows: rows.suspectRows as unknown as Parameters<typeof verifyParity>[0]['suspectRows'],
      concomRows: rows.concomRows as unknown as Parameters<typeof verifyParity>[0]['concomRows'],
      opinion: candidateOpinion,
    });
    const effectiveAiWho = resolveSinglePairAiWho(candidateAiWho, candidatePairs);
    const opinionPairs = (candidatePairs ?? []).map((pair) => (
      !pair.who && candidatePairs?.length === 1 && effectiveAiWho ? { ...pair, who: effectiveAiWho } : pair
    ));
    const singlePair = isSinglePairCase({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, pairEvals: opinionPairs });
    const singlePairAiKorItems = singlePair && opinionPairs.length === 1 ? opinionPairs[0].korItems : undefined;
    const altCauseAnswered = fallbackRule.sources.concom === 'user_answer' || fallbackRule.sources.nonDrug === 'user_answer';
    const verifiedLocks = input.evaluator
      ? resolveEffectiveSinglePairKorItems(input.evaluator, { ...rows, pairEvals: opinionPairs })
      : lockedKorItems;
    const pairAuthFacts = input.facts
      ? authoritativeFacts
      : resolvePipelineAuthoritativeFacts({
          caseLike: fallbackRule.caseLike,
          pairs: opinionPairs,
          lockedKorItems: verifiedLocks,
          fallbackAuthoritativeFacts: authoritativeFacts,
        });
    const v5 = verifyTier1GuidelineAudit({
      facts,
      authoritativeFacts: pairAuthFacts,
      aiKorItems: singlePairAiKorItems,
      suspectRows: rows.suspectRows,
      aiPairs: opinionPairs,
      pairKey: singlePair && opinionPairs.length === 1 ? pairKey(opinionPairs[0].term, opinionPairs[0].drug) : undefined,
      lockedKorItems: singlePair ? verifiedLocks : undefined,
      alternativeCauseAnswered: altCauseAnswered,
      ruleWho: ruleEval.who,
      aiWho: effectiveAiWho || undefined,
      opinion: candidateOpinion,
      policy: input.policy,
    });
    const v6 = verifyLiteratureCitationAudit({
      opinion: candidateOpinion,
      evidence,
      userRefs: input.userRefs,
      adrRows: rows.adrRows,
      suspectRows: rows.suspectRows,
      concomRows: rows.concomRows,
      meddraDictionary,
    });
    // 기존 V1~V6 결과 목록 길이를 유지하고, 의견 단계 V3 위반은 violations에 합산한다.
    const results: VerificationResult[] = [v4, v5, v6];
    return { v3, v4, v5, v6, results, violations: [...v3.violations, ...results.flatMap((result) => result.violations)] };
  };
  let opinionStage = verifyOpinionStage(opinion, aiWho);
  const fatalC = opinionStage.violations.filter((item) => item.severity === 'error');
  const repairable = selectOpinionRepairInput(fatalC);
  if (repairable.length > 0) {
    // V4·V6만 같은 승인 게이트로 최대 1회 국소 수리한다. 수리 답이 바꾼 등급은 받지 않는다.
    const repaired = await runTargetedRepair<{ opinion: string; detail: string }>({
      input: {
        stage: 'C',
        violations: repairable,
        baselineViolations: fatalC,
        rows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
        spans,
        opinion,
        detail: aiDetail || undefined,
        reasoning: rows.clinicalReasoning,
        ruleBlock: compiledRules.promptBlock,
        evidenceContext: evidence.length ? officialContext : undefined,
        userRefsBlock: buildUserRefsPromptBlock(input.userRefs) || undefined,
      },
      initial: { opinion, detail: aiDetail },
      repair: async (prompt) => {
        repairCalls += 1;
        const reply = await input.callAi(prompt, { stage: 'repair' });
        const parsed = parseStepCReply(reply, aiPairs, aiDetail, { opinion, aiWho });
        return { opinion: parsed.opinion, detail: parsed.detail };
      },
      verify: (candidate) => verifyOpinionStage(candidate.opinion, aiWho, candidate.detail).violations,
    });
    if (repaired.attempted) {
      opinion = repaired.result.opinion;
      aiDetail = repaired.result.detail;
      opinionStage = verifyOpinionStage(opinion, aiWho, aiDetail, aiPairs);
    }
  }
  // V5 교차검증과 수리가 끝난 최종 의견에만 결정론적 평가 도구 명칭 생략 규칙을 적용한다.
  if (opinion) opinion = applyDeterministicOpinionToolRules(opinion, compiledRules);
  const numericHold: NumericHoldInfo | undefined = holdRows.length > 0
    ? {
        rows: holdRows,
        sanitized: {
          adrRows: rows.adrRows,
          suspectRows: rows.suspectRows,
          concomRows: rows.concomRows,
        },
      }
    : undefined;
  const results: VerificationResult[] = stage.results.map((result) => {
    if (result.code !== 'V3' || opinionStage.v3.violations.length === 0) return result;
    const violations = [...result.violations, ...opinionStage.v3.violations];
    return { ...result, violations, ok: violations.every((item) => item.severity !== 'error') };
  });
  if (!results.some((result) => result.code === 'V3')) results.push(opinionStage.v3);
  results.push(...opinionStage.results);
  const violations = [...results.flatMap((result) => result.violations), ...patientWarnings];
  // 화면에서 원문을 열어 볼 근거다. 앱이 고른 구간을 AI에게 확인된 근거로 보내지 않도록 모든 호출이 끝난 뒤에 붙인다.
  attachFallbackEvidenceSpans(doc, rows);
  return {
    ok: violations.every((item) => item.severity !== 'error'),
    mode,
    rows,
    opinion,
    ...(recheckOpinionWarnings?.length ? { opinionWarnings: recheckOpinionWarnings } : {}),
    ...(recheckOpinionEvents?.length ? { opinionEvents: recheckOpinionEvents } : {}),
    detail: aiDetail,
    aiWho,
    ...(aiCtcae ? { aiCtcae } : {}),
    ...(aiCtcaeReason ? { aiCtcaeReason } : {}),
    aiPairs,
    timeline,
    mapCalls,
    extractCalls,
    repairCalls,
    opinionCalls,
    llmCalls: mapCalls + extractCalls + repairCalls + opinionCalls + recheckCalls,
    spans: allSpans,
    annotations: allAnnotations,
    pageIndex: doc.pageIndex,
    compiledRules,
    evidence,
    ruleEval,
    violations,
    verification: results,
    repullContext,
    repullHits,
    ...(numericHold ? { numericHold } : {}),
  };
}
