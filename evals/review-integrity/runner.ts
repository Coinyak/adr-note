import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../../src/data/seedCases';
import { parseAdrUpdateResponse } from '../../src/domain/adrUpdate';
import type { OpinionCausalityConflict } from '../../src/domain/evalChecklistOpinion';
import type { AdrCase, CausalityChecklistItem, ReportConfig } from '../../src/types/adr';
import { DEFAULT_REVIEW_REQUEST } from '../../src/utils/clearedCells';
import { splitDrugRoles } from '../../src/utils/drugRoleRows';
import { choosePipelineMode, FAST_PATH_MAX_CHARS } from '../../src/utils/promptStages';
import { extractJsonFromReply } from '../../src/workspace/ai/longEmrPipelineSupport';
import { callReviewAi, type ReviewAiCallOptions } from '../../src/workspace/ai/reviewAiCall';
import { collectReviewVerificationWarnings, finalizeReviewPostCausality } from '../../src/workspace/ai/reviewPostProcess';
import { applyCaseCausalityFromFacts } from '../../src/workspace/caseCausality';
import { applyParsedReview } from '../../src/workspace/reviewResult';
import { scoreReviewIntegrity, scoreReviewIntegrityStages } from './scorer';
import { classifyCallStage, extractRawAdrJsonObject } from './stageClassifier';
import type {
  EvalPairSnapshot,
  PartialReviewIntegrityOutput,
  PipelineStageKind,
  ReviewIntegrityCaseSpec,
  ReviewIntegrityOutput,
  ReviewIntegrityScoreResult,
  ReviewIntegrityStageResult,
} from './types';

export interface RunnerModelRequest {
  systemPrompt: string;
  userPrompt: string;
  reasoningEffort?: string;
  injectStreamReviewBrief?: boolean;
  callStage?: string;
}

/**
 * 단문 최초 응답이 지정 규격(ASCII `adr-update` 코드블록 + 복구 없는 유효 JSON 객체)을 준수했는지 확인한다.
 * `firstParseOk`(제품 파서의 fallback·문자열 복구 포함 파싱 성공 여부)와 분리해 기록한다.
 */
function hasStrictAdrUpdateFormat(rawReply: string): boolean {
  const match = rawReply.match(/```adr-update\s*([\s\S]*?)```/i);
  if (!match) return false;
  try {
    const parsed: unknown = JSON.parse(match[1].trim());
    return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

export type RunnerAskFn = (request: RunnerModelRequest) => Promise<string>;

export interface RecordedEvalCall {
  index: number;
  stageName: PipelineStageKind;
  stageSource: 'direct' | 'inferred';
  instructionVersion: string | null;
  instructionApplied: boolean | null;
  promptChars: number;
  replyChars: number;
  durationMs: number;
  rawReply: string;
  parseOk: boolean;
  parseError: string | null;
  adoptedValues: Record<string, unknown>;
  /** ask가 던진 호출의 오류 메시지. 성공한 호출은 null. */
  error: string | null;
}

export interface ReviewIntegrityRunResult {
  caseId: string;
  pipelineMode: 'fast' | 'decomposed';
  fallbackUsed: boolean;
  formatFailedFirstCall: boolean;
  firstRawReply: string | null;
  firstFormatOk: boolean | null;
  firstParseOk: boolean | null;
  retryRawReply: string | null;
  firstValidStructuredOutput: PartialReviewIntegrityOutput | null;
  instructionVersion: string | null;
  anyInstructionApplied: boolean | null;
  calls: RecordedEvalCall[];
  finalOutput: ReviewIntegrityOutput | null;
  firstFullOutput: PartialReviewIntegrityOutput | null;
  firstTableOutput: PartialReviewIntegrityOutput | null;
  firstJudgmentOutput: PartialReviewIntegrityOutput | null;
  finalScore: ReviewIntegrityScoreResult | null;
  stageComparison: ReviewIntegrityStageResult | null;
  tableStageComparison: ReviewIntegrityStageResult | null;
  judgmentStageComparison: ReviewIntegrityStageResult | null;
  warnings: string[];
  finalDisplayWarnings: string[];
  conflicts: OpinionCausalityConflict[];
  held: unknown[];
  violations: unknown[];
  techError: string | null;
}

export interface RunReviewIntegrityOptions {
  userPrompt?: string;
  reportConfig?: ReportConfig;
  instructionVersion?: string;
  /** systemPrompt와 userPrompt 양쪽 모두에서 반영 여부를 확인할 지침 문구. */
  instructionSnippet?: string;
  /** 테스트·합성 재현용 장문 패딩 생성기. 미지정 시 기본 외래 기록으로 8,001자 이상을 만든다. */
  longPadding?: (source: string) => string;
}

function defaultLongSource(source: string): string {
  const tail = `\n\n${source}`;
  const block = '2025-01-01 외래 정기 방문. 특이 호소 없음. 활력징후 정상.\n\n';
  const needed = Math.max(0, FAST_PATH_MAX_CHARS + 120 - tail.length);
  return `${block.repeat(Math.ceil(needed / block.length)).slice(0, needed)}${tail}`;
}

function asRows<T>(value: unknown): T[] | undefined {
  return Array.isArray(value) ? (value as T[]) : undefined;
}

function validateStageReply(stage: PipelineStageKind, rawReply: string): {
  parseOk: boolean;
  parseError: string | null;
  adoptedValues: Record<string, unknown>;
  parsedObject: Record<string, unknown> | null;
} {
  if (stage === 'single_primary' || stage === 'single_retry' || stage === 'single_fallback') {
    const parsed = parseAdrUpdateResponse(rawReply);
    if (!parsed.ok) {
      return { parseOk: false, parseError: parsed.reason || 'adr-update 파싱 실패', adoptedValues: {}, parsedObject: null };
    }
    const obj = extractRawAdrJsonObject(rawReply);
    return {
      parseOk: true,
      parseError: null,
      adoptedValues: {
        suspectCount: parsed.data.suspectRows?.length ?? 0,
        concomCount: parsed.data.concomRows?.length ?? 0,
        adrCount: parsed.data.adrRows?.length ?? 0,
        hasOpinion: typeof parsed.data.opinion === 'string',
        opinionLength: (parsed.data.opinion ?? '').length,
        who: parsed.data.causality?.who ?? null,
      },
      parsedObject: obj,
    };
  }
  const obj = extractJsonFromReply<Record<string, unknown>>(rawReply);
  if (!obj) {
    return { parseOk: false, parseError: `${stage} JSON 파싱 실패`, adoptedValues: {}, parsedObject: null };
  }
  if (stage === 'map') {
    const ok = Array.isArray(obj.timeline);
    return {
      parseOk: ok,
      parseError: ok ? null : 'timeline 배열 누락',
      adoptedValues: { timelineCount: Array.isArray(obj.timeline) ? obj.timeline.length : 0 },
      parsedObject: obj,
    };
  }
  if (stage === 'stepA_extract') {
    const ok = Array.isArray(obj.adrRows)
      || Array.isArray(obj.suspectRows)
      || Array.isArray(obj.concomRows)
      || Array.isArray(obj.drugRows)
      || Array.isArray(obj.drugs);
    const split = Array.isArray(obj.drugRows) ? splitDrugRoles(obj) : null;
    const suspectRows = Array.isArray(split?.suspectRows) ? split.suspectRows : (Array.isArray(obj.suspectRows) ? obj.suspectRows : []);
    const concomRows = Array.isArray(split?.concomRows) ? split.concomRows : (Array.isArray(obj.concomRows) ? obj.concomRows : []);
    return {
      parseOk: ok,
      parseError: ok ? null : '표 행 배열 누락',
      adoptedValues: {
        adrCount: Array.isArray(obj.adrRows) ? obj.adrRows.length : 0,
        suspectCount: suspectRows.length,
        concomCount: concomRows.length,
      },
      parsedObject: obj,
    };
  }
  if (stage === 'stepC_opinion' || stage === 'stepC_retry' || stage === 'repair') {
    const ok = typeof obj.opinion === 'string' || Array.isArray(obj.pairs) || typeof obj.who === 'string';
    return {
      parseOk: ok,
      parseError: ok ? null : 'opinion/pairs/who 필드 누락',
      adoptedValues: {
        hasOpinion: typeof obj.opinion === 'string',
        opinionLength: typeof obj.opinion === 'string' ? obj.opinion.length : null,
        who: typeof obj.who === 'string' ? obj.who : null,
        pairCount: Array.isArray(obj.pairs) ? obj.pairs.length : null,
      },
      parsedObject: obj,
    };
  }
  if (stage === 'recheck') {
    const ok = typeof obj.check === 'string' || typeof obj.who === 'string' || Array.isArray(obj.pairs);
    return { parseOk: ok, parseError: ok ? null : 'recheck JSON 필드 누락', adoptedValues: { who: obj.who ?? null }, parsedObject: obj };
  }
  if (stage === 'opinionFix') {
    const ok = Array.isArray(obj.sentences);
    return {
      parseOk: ok,
      parseError: ok ? null : 'sentences 배열 누락',
      adoptedValues: { sentenceCount: Array.isArray(obj.sentences) ? obj.sentences.length : 0 },
      parsedObject: obj,
    };
  }
  if (stage === 'opinionRecovery') {
    const ok = typeof obj.opinion === 'string' && obj.opinion.trim().length > 0;
    return {
      parseOk: ok,
      parseError: ok ? null : 'opinion 필드 누락 또는 공란',
      adoptedValues: {
        hasOpinion: typeof obj.opinion === 'string',
        opinionLength: typeof obj.opinion === 'string' ? obj.opinion.length : 0,
      },
      parsedObject: obj,
    };
  }
  return { parseOk: true, parseError: null, adoptedValues: {}, parsedObject: obj };
}

function toTableOutput(obj: Record<string, unknown>): PartialReviewIntegrityOutput {
  const split = Array.isArray(obj.drugRows) ? splitDrugRoles(obj) : null;
  const suspectRows = split && Array.isArray(split.suspectRows)
    ? asRows<AdrCase['suspectRows'][number]>(split.suspectRows)
    : (Array.isArray(obj.suspectRows) ? asRows<AdrCase['suspectRows'][number]>(obj.suspectRows) : undefined);
  const concomRows = split && Array.isArray(split.concomRows)
    ? asRows<AdrCase['concomRows'][number]>(split.concomRows)
    : (Array.isArray(obj.concomRows) ? asRows<AdrCase['concomRows'][number]>(obj.concomRows) : undefined);
  return {
    ...(Array.isArray(obj.adrRows) ? { adrRows: asRows<AdrCase['adrRows'][number]>(obj.adrRows) } : {}),
    ...(suspectRows !== undefined ? { suspectRows } : {}),
    ...(concomRows !== undefined ? { concomRows } : {}),
  };
}

function toJudgmentOutput(obj: Record<string, unknown>): PartialReviewIntegrityOutput {
  const causality = obj.causality && typeof obj.causality === 'object' ? (obj.causality as Record<string, unknown>) : null;
  const rawWho = typeof obj.who === 'string' ? obj.who : typeof causality?.who === 'string' ? causality.who : undefined;
  const rawPairs = Array.isArray(obj.pairs) ? obj.pairs : Array.isArray(causality?.pairs) ? causality.pairs : undefined;
  return {
    ...(typeof obj.opinion === 'string' ? { opinion: obj.opinion } : {}),
    evalSummary: {
      ...(rawWho !== undefined ? { who: rawWho } : {}),
      ...(rawPairs !== undefined ? { pairEvals: rawPairs as EvalPairSnapshot[] } : {}),
    },
  };
}

function toFullOutputFromSingle(rawReply: string): PartialReviewIntegrityOutput | null {
  const parsed = parseAdrUpdateResponse(rawReply);
  if (!parsed.ok) return null;
  const rawObj = extractRawAdrJsonObject(rawReply);
  const rawCausality = rawObj?.causality && typeof rawObj.causality === 'object'
    ? (rawObj.causality as Record<string, unknown>)
    : null;
  const pairSource = Array.isArray(rawCausality?.pairs) ? (rawCausality.pairs as EvalPairSnapshot[]) : undefined;
  return {
    ...(typeof rawObj?.opinion === 'string' ? { opinion: rawObj.opinion } : {}),
    ...(Array.isArray(rawObj?.suspectRows) || Array.isArray(rawObj?.drugRows) || Array.isArray(rawObj?.drugs)
      ? { suspectRows: parsed.data.suspectRows ?? [] }
      : {}),
    ...(Array.isArray(rawObj?.concomRows) || Array.isArray(rawObj?.drugRows) || Array.isArray(rawObj?.drugs)
      ? { concomRows: parsed.data.concomRows ?? [] }
      : {}),
    ...(Array.isArray(rawObj?.adrRows) ? { adrRows: parsed.data.adrRows ?? [] } : {}),
    evalSummary: {
      ...(typeof parsed.data.causality?.who === 'string' ? { who: parsed.data.causality.who } : {}),
      ...(pairSource !== undefined ? { pairEvals: pairSource } : {}),
    },
  };
}

function clonePairEvals(pairs: AdrCase['evalSummary']['pairEvals']): EvalPairSnapshot[] {
  return (pairs ?? []).map((pair) => ({
    ...pair,
    ...(pair.korItems ? { korItems: pair.korItems.map((item) => ({ ...item })) as CausalityChecklistItem[] } : {}),
    ...(pair.naranjoItems ? { naranjoItems: pair.naranjoItems.map((item) => ({ ...item })) as CausalityChecklistItem[] } : {}),
  }));
}

/**
 * 평가 전용 구조화 실행기. 실제 앱 리뷰 경로(`callReviewAi` -> `applyParsedReview` -> `applyCaseCausalityFromFacts`)를
 * 그대로 재사용하되, 모든 내부 호출 단계·지침 반영 여부·최종 `pairEvals` 스냅샷을 유실 없이 기록한다.
 */
export async function runReviewIntegrityEval(
  spec: ReviewIntegrityCaseSpec,
  ask: RunnerAskFn,
  options?: RunReviewIntegrityOptions,
): Promise<ReviewIntegrityRunResult> {
  const source = spec.variant === 'long' && spec.source.length <= FAST_PATH_MAX_CHARS
    ? (options?.longPadding ?? defaultLongSource)(spec.source)
    : spec.source;
  const pipelineMode = choosePipelineMode(source);
  const working: AdrCase = {
    ...createBlankCase(),
    id: `eval_${spec.id}`,
    isBlank: false,
    detail: source,
    rawEmr: spec.variant === 'long' ? source : '',
  };
  const reportConfig = options?.reportConfig ?? DEFAULT_REPORT_CONFIG;
  const userPrompt = options?.userPrompt ?? DEFAULT_REVIEW_REQUEST;
  const instructionVersion = options?.instructionVersion ?? null;
  const snippet = options?.instructionSnippet;

  const calls: RecordedEvalCall[] = [];
  let sawMapOrExtract = false;
  let sawStepC = false;
  let prevStepCFailed = false;
  let sawSinglePrimary = false;
  let firstFullOutput: PartialReviewIntegrityOutput | null = null;
  let firstTableOutput: PartialReviewIntegrityOutput | null = null;
  let firstJudgmentOutput: PartialReviewIntegrityOutput | null = null;
  let firstRawReply: string | null = null;
  let firstFormatOk: boolean | null = null;
  let firstParseOk: boolean | null = null;
  let retryRawReply: string | null = null;
  let firstValidStructuredOutput: PartialReviewIntegrityOutput | null = null;
  let formatFailedFirstCall = false;

  const invokeAndRecord = async (request: RunnerModelRequest, directStage?: PipelineStageKind) => {
    const started = performance.now();
    let rawReply = '';
    let failure: { cause: unknown; message: string } | null = null;
    try {
      rawReply = await ask(request);
    } catch (cause) {
      failure = { cause, message: cause instanceof Error ? cause.message : String(cause) };
    }
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const explicitStage = directStage ?? (request.callStage as PipelineStageKind | undefined);
    const stageName = explicitStage ?? classifyCallStage({
      systemPrompt: request.systemPrompt,
      userPrompt: request.userPrompt,
      rawReply,
      sawMapOrExtract,
      sawStepC,
      prevStepCFailed,
      sawSinglePrimary,
      variant: pipelineMode === 'fast' ? 'short' : 'long',
      callIndex: calls.length,
    });
    const stageSource: RecordedEvalCall['stageSource'] = explicitStage ? 'direct' : 'inferred';
    if (stageName === 'map' || stageName === 'stepA_extract') sawMapOrExtract = true;
    if (stageName === 'single_primary') sawSinglePrimary = true;

    const checked = failure
      ? { parseOk: false, parseError: null, adoptedValues: {}, parsedObject: null }
      : validateStageReply(stageName, rawReply);
    if (stageName === 'stepC_opinion') {
      sawStepC = true;
      prevStepCFailed = !checked.parseOk || !String(checked.parsedObject?.opinion ?? '').trim();
    } else if (stageName === 'stepC_retry') {
      prevStepCFailed = !checked.parseOk || !String(checked.parsedObject?.opinion ?? '').trim();
    }
    if (stageName === 'single_primary' && !failure) {
      if (firstRawReply === null) {
        firstRawReply = rawReply;
        firstFormatOk = hasStrictAdrUpdateFormat(rawReply);
        firstParseOk = checked.parseOk;
      }
      if (!checked.parseOk) formatFailedFirstCall = true;
    }
    if (stageName === 'single_retry' && !failure && retryRawReply === null) {
      retryRawReply = rawReply;
    }
    if (stageName === 'single_primary' || stageName === 'single_retry') {
      if (!firstFullOutput && checked.parseOk) {
        firstFullOutput = toFullOutputFromSingle(rawReply);
        firstValidStructuredOutput = firstFullOutput;
      }
    }
    if (stageName === 'stepA_extract' && !firstTableOutput && checked.parseOk && checked.parsedObject) {
      firstTableOutput = toTableOutput(checked.parsedObject);
    }
    if ((stageName === 'stepC_opinion' || stageName === 'stepC_retry') && !firstJudgmentOutput && checked.parseOk && checked.parsedObject) {
      firstJudgmentOutput = toJudgmentOutput(checked.parsedObject);
      if (!firstValidStructuredOutput) firstValidStructuredOutput = firstJudgmentOutput;
    }

    const instructionApplied = snippet
      ? (request.systemPrompt.includes(snippet) || request.userPrompt.includes(snippet))
      : null;

    calls.push({
      index: calls.length,
      stageName,
      stageSource,
      instructionVersion,
      instructionApplied,
      promptChars: request.systemPrompt.length + request.userPrompt.length,
      replyChars: rawReply.length,
      durationMs,
      rawReply,
      parseOk: checked.parseOk,
      parseError: checked.parseError,
      adoptedValues: checked.adoptedValues,
      error: failure?.message ?? null,
    });
    if (failure) throw failure.cause;

    return {
      ok: true as const,
      data: { reply: rawReply, providerUsed: 'eval', modelUsed: 'eval', phiMasked: false },
    };
  };

  const reviewOpts = {
    working,
    userPrompt,
    reportConfig,
    caseRules: [],
    policy: 'clinical',
    skipLiterature: true,
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig: { provider: 'openAiApi', model: 'eval', reasoningEffort: 'auto' },
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    prepareChatSession: async () => ({ send: invokeAndRecord }),
    callAiWithAdrJsonRetry: async (request: RunnerModelRequest) => {
      const primaryStage: PipelineStageKind = sawMapOrExtract ? 'single_fallback' : 'single_primary';
      const first = await invokeAndRecord(request, primaryStage);
      const parsed = parseAdrUpdateResponse(first.data.reply);
      if (parsed.ok) return { live: first, parsed, session: { send: invokeAndRecord } };
      const retry = await invokeAndRecord({
        ...request,
        systemPrompt: `${request.systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.`,
      }, 'single_retry');
      return { live: retry, parsed: parseAdrUpdateResponse(retry.data.reply), session: { send: invokeAndRecord } };
    },
  } as unknown as ReviewAiCallOptions;

  let review: Partial<Awaited<ReturnType<typeof callReviewAi>>> = {};
  try {
    review = await callReviewAi(reviewOpts);
  } catch (cause) {
    // ask 실패가 아닌 예외는 실행 오류로 위장하지 않는다.
    if (!calls.some((c) => c.error !== null)) throw cause;
  }
  const { parsed, verification, live, rewrittenExcluded, opinionError } = review;
  const fallbackUsed = calls.some((c) => c.stageName === 'single_fallback');
  const anyInstructionApplied = snippet ? calls.some((c) => c.instructionApplied === true) : null;

  if (!parsed?.ok) {
    return {
      caseId: spec.id,
      pipelineMode,
      fallbackUsed,
      formatFailedFirstCall,
      firstRawReply,
      firstFormatOk,
      firstParseOk,
      retryRawReply,
      firstValidStructuredOutput,
      instructionVersion,
      anyInstructionApplied,
      calls,
      finalOutput: null,
      firstFullOutput,
      firstTableOutput,
      firstJudgmentOutput,
      finalScore: null,
      stageComparison: null,
      tableStageComparison: null,
      judgmentStageComparison: null,
      warnings: [],
      finalDisplayWarnings: [],
      conflicts: [],
      held: [],
      violations: verification?.violations ?? [],
      techError: (live && !live.ok && 'error' in live ? live.error : null)
        || [...calls].reverse().find((c) => c.error !== null)?.error
        || '최종 응답 파싱 실패',
    };
  }

  const aiOpinionError = opinionError ?? '';
  const guardrailWarnings = new Set<string>();
  if (aiOpinionError) {
    guardrailWarnings.add(`검토의견 생성 실패로 검증된 표와 기존 의견·평가만 유지했습니다: ${aiOpinionError}`);
  }
  const applied = applyParsedReview({
    working,
    parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
    preserveOpinion: Boolean(aiOpinionError),
  });
  applied.guardrailWarnings.forEach((warning) => guardrailWarnings.add(warning));
  collectReviewVerificationWarnings({
    verification,
    rewrittenExcluded,
    opinionError: aiOpinionError,
  }).forEach((warning) => guardrailWarnings.add(warning));
  let postWorking = applied.working;
  let aiPairsBeforeRules: NonNullable<AdrCase['evalSummary']['pairEvals']> = [];
  if (!aiOpinionError) {
    aiPairsBeforeRules = applied.hasNewAiPairs ? postWorking.evalSummary.pairEvals || [] : [];
    postWorking = await applyCaseCausalityFromFacts(
      postWorking,
      'clinical',
      reportConfig,
      undefined,
      {
        recomputePairs: !applied.hasNewAiPairs,
        newAiReview: true,
        ...(applied.aiCaseWho ? { aiCaseWho: applied.aiCaseWho } : {}),
      },
    );
  }
  const postCausality = finalizeReviewPostCausality({
    working: postWorking,
    aiPairsBeforeRules,
    guardrailWarnings,
    newAiReview: true,
    opinionMissing: !applied.hasIncomingOpinion,
    aiFormatError: false,
    aiOfflinePreview: false,
    aiConnError: '',
    aiOpinionError,
    aiCaseWho: applied.aiCaseWho,
    recheckEvents: applied.recheckEvents,
    reportConfig,
    caseRules: [],
    policy: 'clinical',
  });
  const finalCase = postCausality.working;
  const finalDisplayWarnings = Array.from(guardrailWarnings);

  const finalOutput: ReviewIntegrityOutput = {
    opinion: finalCase.opinion ?? '',
    suspectRows: structuredClone(finalCase.suspectRows ?? []),
    concomRows: structuredClone(finalCase.concomRows ?? []),
    adrRows: structuredClone(finalCase.adrRows ?? []),
    evalSummary: {
      who: finalCase.evalSummary.who,
      kor: finalCase.evalSummary.kor,
      naranjo: finalCase.evalSummary.naranjo,
      pairEvals: clonePairEvals(finalCase.evalSummary.pairEvals),
    },
  };

  const finalScore = scoreReviewIntegrity(spec, finalOutput, { scope: 'full' });
  const stageComparison = pipelineMode === 'fast'
    ? scoreReviewIntegrityStages(spec, { first: firstFullOutput, final: finalOutput }, { scope: 'full' })
    : null;
  const tableStageComparison = pipelineMode === 'decomposed'
    ? scoreReviewIntegrityStages(spec, { first: firstTableOutput, final: finalOutput }, { scope: 'table_only' })
    : null;
  const judgmentStageComparison = pipelineMode === 'decomposed'
    ? scoreReviewIntegrityStages(spec, { first: firstJudgmentOutput, final: finalOutput }, { scope: 'judgment_only' })
    : null;

  return {
    caseId: spec.id,
    pipelineMode,
    fallbackUsed,
    formatFailedFirstCall,
    firstRawReply,
    firstFormatOk,
    firstParseOk,
    retryRawReply,
    firstValidStructuredOutput,
    instructionVersion,
    anyInstructionApplied,
    calls,
    finalOutput,
    firstFullOutput,
    firstTableOutput,
    firstJudgmentOutput,
    finalScore,
    stageComparison,
    tableStageComparison,
    judgmentStageComparison,
    warnings: applied.guardrailWarnings ?? [],
    finalDisplayWarnings,
    conflicts: postCausality.conflicts,
    held: applied.confirmProposals ?? [],
    violations: verification?.violations ?? [],
    techError: null,
  };
}
