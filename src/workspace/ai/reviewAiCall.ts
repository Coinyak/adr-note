import type {
  AdrCase,
  EditQuestionItem,
  LiteratureItem,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
  WritingSettings,
} from '../../types/adr';
import type { EmrIndexDocument, EmrSpanSearchHit } from '../../types/emrIndex';
import type { MeddraSourceSegment } from '../../types/meddra';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { ignoreUnrequestedClears } from '../../utils/clearedCells';
import { needsDetailDistill } from '../../utils/detailDistill';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { resolveOriginText } from '../../utils/a4Origin';
import { choosePipelineMode, WHOLE_SOURCE_MAX_CHARS } from '../../utils/promptStages';
import { createWholeSourceLimit, linkAbortSignal } from './wholeSourceLimit';
import { loadEmrIndexSafe, indexEmrSafe } from '../../services/tauri/emr';
import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../../services/tauri/clinical';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
import { deriveClinicalFacts } from '../../domain/temporalFacts';
import { formatCausalityScaleSummary } from '../../domain/evalChecklistOpinion';
import {
  runCrossVerification,
  type VerificationResult,
  type VerificationViolation,
} from '../../domain/verification/crossVerify';
import { runLongEmrPipeline, type LongEmrPipelineOutput } from './longEmrPipeline';
import {
  buildFactsFromRows,
  dropV1BlockedRows, applySinglePairSpecificTestLock,
  type PipelineRuleEval,
  type StepAExtraction,
} from './longEmrPipelineSupport';
import {
  attachReplyEvidenceSpans,
  buildParsedReview,
  sanitizeNumericParsedReview,
  type ParsedReview,
} from './reviewReplySpans';
import { repullEmrSpansForRows } from './emrRepull';
import { mergeLiteratureItems } from './reviewLiterature';
import { buildSingleReviewPrompt, caseForReviewPrompt } from './singleReviewPrompt';
import { collectMeddraDictionaryForRows } from './meddraVerificationSnapshot';
import { buildMeddraReviewSources, parseReviewMeddraTermsFromReply } from '../meddraReviewExtraction';
import { attachFallbackEvidenceSpans } from './evidenceSpanFallback';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from '../../domain/verification/numericGuard';
import { keepTableValues } from '../../domain/verification/previousRows';
import {
  buildReviewVerificationSummary,
  type ReviewVerificationSummary,
} from './reviewVerification';
import type {
  AdrJsonRetryOptions,
  AdrJsonRetryResult,
  LiveChatResult,
  PreparedChatSession,
  SendChatRequestOptions,
} from '../usePhiGate';
export interface ReviewAiCallOptions {
  working: AdrCase;
  userPrompt: string;
  history?: string;
  reportConfig: ReportConfig;
  writingSettings?: WritingSettings;
  caseRules: readonly string[];
  policy: PolicyMode;
  skipLiterature?: boolean;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  evidence: LiteratureItem[];
  queriedLiteratureKeys?: ReadonlySet<string>;
  confirmedAnswers: EditQuestionItem[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  signal: AbortSignal;
  reportProgress: (message: string) => void;
  onAttempt: (attempt: LlmAttemptInfo) => void;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  sendChatRequest?: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
  prepareChatSession?: (
    opts: SendChatRequestOptions,
  ) => Promise<PreparedChatSession | null> | PreparedChatSession | null;
  fetchEvidenceForCase?: (
    target: AdrCase,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
    excludeKeys?: Set<string>,
  ) => Promise<EvidenceFetchResult>;
}

export type ReviewAiCallResult = AdrJsonRetryResult & {
  verification?: ReviewVerificationSummary;
  meddraExtraction?: { rawTerms: unknown[]; segments?: MeddraSourceSegment[] };
  /** 제외한 문단을 본문에서 고쳐 써서 함께 보낸 줄. */
  rewrittenExcluded?: string[];
  /** 분해 리뷰 Step B에서 새로 조회한 문헌 결과. */
  literatureFetch?: EvidenceFetchResult;
};

/** AI에게 보내는 평가자의 표. 전송 승인 화면과 환자 이름 검색이 같은 글을 본다. */
const tableTextOf = (c: AdrCase) => [c.suspectRows, c.concomRows, c.adrRows].flatMap((rows) => (rows.length > 0 ? [JSON.stringify(rows)] : [])).join('\n');
const reviewPatientNames = (opts: ReviewAiCallOptions) =>
  collectPatientNames(opts.working, `${opts.userPrompt}\n${opts.working.detail || opts.working.rawEmr}\n${tableTextOf(opts.working)}`);

async function evaluateRowsForReview(
  opts: ReviewAiCallOptions,
  rows: StepAExtraction,
  allowRemote = true,
): Promise<{ facts: ClinicalFactsPayload; ruleEval: PipelineRuleEval }> {
  const rawText = opts.working.rawEmr.trim() ? opts.working.rawEmr : opts.working.detail;
  const provisional: AdrCase = {
    ...opts.working,
    isBlank: false,
    rawEmr: rawText,
    detail: opts.working.detail || rawText,
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    evidence: opts.evidence.length ? opts.evidence : opts.working.evidence,
  };
  const fallback = buildFactsFromRows(provisional.detail, rows, opts.reportConfig, opts.policy);
  const facts = applySinglePairSpecificTestLock(deriveClinicalFacts(provisional) ?? fallback.facts, opts.working.evalSummary.korItems, rows);
  const existingLocked = {
    korItems: opts.working.evalSummary.korItems,
    naranjoItems: opts.working.evalSummary.naranjoItems,
  };
  const remote = allowRemote
    ? await evaluateCausalitySafe(facts, opts.policy, existingLocked).catch(() => null)
    : null;
  if (!remote) {
    const local = evaluateFactsLocalFallback(facts, opts.policy, provisional, existingLocked);
    return {
      facts,
      ruleEval: {
        who: local.who,
        kor: local.kor,
        naranjo: local.naranjo,
        ctcae: local.ctcae,
        emrBox: local.emrBox,
        dataSufficiency: local.dataSufficiency,
      },
    };
  }
  return {
    facts,
    ruleEval: {
      who: remote.whoGrade,
      kor: formatCausalityScaleSummary(remote.korScore, remote.korGrade),
      naranjo: formatCausalityScaleSummary(remote.naranjoScore, remote.naranjoGrade),
      ctcae: remote.ctcaeSummary,
      emrBox: remote.emrLabelAdvice,
      dataSufficiency: remote.dataSufficiency,
    },
  };
}

function pruneV1BlockedRows(parsed: ParsedReview, violations: readonly VerificationViolation[]): ParsedReview {
  const source = parsed.data;
  const cleaned = dropV1BlockedRows({
    adrRows: (source.adrRows ?? []) as StepAExtraction['adrRows'],
    suspectRows: (source.suspectRows ?? []) as StepAExtraction['suspectRows'],
    concomRows: (source.concomRows ?? []) as StepAExtraction['concomRows'],
  }, violations);
  if (!source.adrRows && !source.suspectRows && !source.concomRows) return parsed;
  return {
    ...parsed,
    data: {
      ...source,
      ...(source.adrRows ? { adrRows: cleaned.adrRows as NonNullable<typeof source.adrRows> } : {}),
      ...(source.suspectRows ? { suspectRows: cleaned.suspectRows as NonNullable<typeof source.suspectRows> } : {}),
      ...(source.concomRows ? { concomRows: cleaned.concomRows as NonNullable<typeof source.concomRows> } : {}),
    },
  };
}

async function loadVerificationDoc(opts: ReviewAiCallOptions, rawText: string): Promise<EmrIndexDocument | null> {
  if (!rawText.trim()) return null;
  const existing = await loadEmrIndexSafe(opts.working.id);
  if (existing && existing.source.rawText === rawText) return existing;
  return indexEmrSafe(opts.working.id, rawText, {
    sourceId: existing?.source.sourceId,
    primaryDept: opts.working.dept,
    referenceDate: opts.working.dateSort,
  });
}

async function collectRepullHits(
  opts: ReviewAiCallOptions,
  doc: EmrIndexDocument | null,
  rawText: string,
  rows: StepAExtraction,
): Promise<EmrSpanSearchHit[]> {
  if (!doc || !rawText.trim()) return [];
  return (await repullEmrSpansForRows({
    caseId: opts.working.id,
    rawText,
    doc,
    rows,
    primaryDept: opts.working.dept,
    referenceDate: opts.working.dateSort,
  })).hits;
}

async function verifySingleReview(
  opts: ReviewAiCallOptions,
  parsed: ParsedReview,
): Promise<{ parsed: ParsedReview; verification: ReviewVerificationSummary }> {
  const rawText = opts.working.rawEmr.trim() ? opts.working.rawEmr : opts.working.detail;
  const doc = await loadVerificationDoc(opts, rawText);
  for (const name of ['adrRows', 'suspectRows', 'concomRows'] as const) {
    if (parsed.data[name]) Object.assign(parsed.data, { [name]: alignEvidenceRefs<object>(parsed.data[name], doc?.spans ?? []) });
  }
  const previousRows = {
    adrRows: opts.working.adrRows,
    suspectRows: opts.working.suspectRows,
    concomRows: opts.working.concomRows,
  };
  // 파생 계산과 규칙 평가 전에 V3로 확인된 필드만 먼저 보류한다.
  // 적용 전 AI 후보(표·검토의견·상세내용/정리본)를 모두 기존 원문과 대조한다.
  const evidence = opts.evidence.length ? opts.evidence : opts.working.evidence;
  const externalEvidenceTexts = externalEvidenceTextsFrom(evidence, opts.userRefs);
  const preliminaryNumeric = verifyNumericFormulationGuard({
    rawText, confirmed: opts.working, externalEvidenceTexts, spans: doc?.spans,
    opinion: parsed.data.opinion, detail: parsed.data.detail, revisedDetail: parsed.data.revisedDetail,
    adrRows: parsed.data.adrRows as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['adrRows'],
    suspectRows: parsed.data.suspectRows as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['suspectRows'],
    concomRows: parsed.data.concomRows as unknown as Parameters<typeof verifyNumericFormulationGuard>[0]['concomRows'],
  });
  const numericChecked = sanitizeNumericParsedReview(parsed, preliminaryNumeric.violations, previousRows);
  // 규칙 평가와 검증이 보고서에 남을 표와 같은 표를 보게 한다.
  const preSanitized = { ...numericChecked, data: keepTableValues(numericChecked.data, previousRows) };
  const rows: StepAExtraction = {
    adrRows: (preSanitized.data.adrRows ?? []) as StepAExtraction['adrRows'],
    suspectRows: (preSanitized.data.suspectRows ?? []) as StepAExtraction['suspectRows'],
    concomRows: (preSanitized.data.concomRows ?? []) as StepAExtraction['concomRows'],
    pairEvals: preSanitized.data.causality?.pairs?.map(({ term, drug }) => ({ term, drug })),
    questions: preSanitized.data.questionItems ?? [],
  };
  // 단문 검증은 곧 이어지는 규칙 평가 호출을 가로채지 않도록 로컬 공식 규칙으로 계산한다.
  const { facts, ruleEval } = await evaluateRowsForReview(opts, rows, false);
  const meddraDictionary = await collectMeddraDictionaryForRows([
    ...rows.adrRows, ...rows.suspectRows, ...rows.concomRows,
  ]);
  const verification = runCrossVerification({
    caseData: rawText ? { ...opts.working, rawEmr: rawText } : opts.working,
    parsedRows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
    spans: doc?.spans,
    annotations: doc?.annotations,
    opinion: parsed.data.opinion ?? opts.working.opinion,
    detail: opts.working.detail,
    evidence,
    externalEvidenceTexts,
    meddraDictionary,
    facts,
    ruleEval: { who: ruleEval.who },
    aiEval: parsed.data.causality?.who ? { who: parsed.data.causality.who } : undefined,
    policy: opts.policy,
  });
  // 보류된 필드의 위반은 행을 정리한 뒤에도 검증 요약에 남겨 사용자가 확인할 수 있게 한다.
  const verificationViolations = verification.violations.filter((item) =>
    !(item.code === 'V3' && item.details?.kind === 'detail'));
  const mergedViolations = Array.from(new Map(
    [...preliminaryNumeric.violations, ...verificationViolations].map((item) => [
      `${item.code}|${item.severity}|${item.rowKey ?? ''}|${JSON.stringify(item.details ?? {})}|${item.message}`,
      item,
    ]),
  ).values());
  const pruned = pruneV1BlockedRows(preSanitized, mergedViolations);
  const sanitized = sanitizeNumericParsedReview(pruned, mergedViolations, previousRows);
  attachFallbackEvidenceSpans(doc, sanitized.data);
  const repullHits = await collectRepullHits(opts, doc, rawText, rows);
  const summary = buildReviewVerificationSummary({
    caseId: opts.working.id,
    source: 'single',
    violations: mergedViolations,
    comparisonCards: verification.cards,
    questions: rows.questions,
    verificationQuestions: verification.questions,
    repullHits,
  });
  return { parsed: sanitized, verification: summary };
}

async function callLegacySessionRetry(
  opts: ReviewAiCallOptions,
  session: PreparedChatSession,
  systemPrompt: string,
  userPrompt: string,
): Promise<AdrJsonRetryResult> {
  const reasoningEffort = stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review');
  const effortHint = reasoningEffortNote(opts.llmConfig.reasoningEffort);
  const first = await session.send({
    systemPrompt,
    userPrompt,
    reasoningEffort,
    injectStreamReviewBrief: true,
    effortHint,
  });
  if (!first.ok || opts.signal.aborted) return { live: first, parsed: null };
  const p1 = parseAdrUpdateResponse(first.data.reply);
  if (p1.ok) return { live: first, parsed: p1 };
  opts.reportProgress('보고서 응답 형식을 다시 요청하는 중');
  const retry = await session.send({
    systemPrompt: `${systemPrompt}\n\n[형식 재요청]\n직전 응답에 올바른 \`\`\`adr-update JSON 블록이 누락되었거나 파싱에 실패했습니다. 반드시 유효한 JSON만 \`\`\`adr-update 코드블록으로 포함하세요.`,
    userPrompt,
    reasoningEffort,
    injectStreamReviewBrief: true,
    effortHint,
  });
  if (!retry.ok && 'phiCancelled' in retry && retry.phiCancelled) return { live: retry, parsed: null };
  if (opts.signal.aborted) return { live: retry, parsed: null };
  if (retry.ok) return { live: retry, parsed: parseAdrUpdateResponse(retry.data.reply) };
  return { live: first, parsed: p1 };
}

async function legacyReviewCall(
  opts: ReviewAiCallOptions,
  sent: AdrCase,
  session?: PreparedChatSession | null,
): Promise<ReviewAiCallResult> {
  const systemPrompt = buildSingleReviewPrompt(opts, sent);
  const result: AdrJsonRetryResult = session
    ? await callLegacySessionRetry(opts, session, systemPrompt, opts.userPrompt)
    : await opts.callAiWithAdrJsonRetry({
        actionLabel: 'AI 리뷰',
        caseId: opts.working.id,
        systemPrompt,
        userPrompt: opts.userPrompt,
        patientNames: reviewPatientNames(opts),
        structuredMaskTerms: collectStructuredPhiTerms(opts.working),
        signal: opts.signal,
        onProgress: opts.reportProgress,
        reasoningEffort: stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review'),
        injectStreamReviewBrief: true,
        effortHint: reasoningEffortNote(opts.llmConfig.reasoningEffort),
        onAttempt: opts.onAttempt,
      });
  if (!result.live.ok || !result.parsed?.ok) return result;
  attachReplyEvidenceSpans(result.parsed, result.live.data.reply);
  const checked = await verifySingleReview(opts, { ...result.parsed, data: ignoreUnrequestedClears(result.parsed.data, opts.userPrompt) });
  const rawMeddraTerms = parseReviewMeddraTermsFromReply(result.live.data.reply);
  return {
    ...result,
    parsed: checked.parsed,
    verification: checked.verification,
    ...(rawMeddraTerms ? { meddraExtraction: { rawTerms: rawMeddraTerms, ...buildMeddraReviewSources(sent) } } : {}),
  };
}

async function decomposedReviewCall(
  opts: ReviewAiCallOptions,
  session: PreparedChatSession | null,
  limit: ReturnType<typeof createWholeSourceLimit>,
  onError?: (error: string) => void,
  onLiteratureFetch?: (result: EvidenceFetchResult) => void,
): Promise<ReviewAiCallResult | null> {
  const send = opts.sendChatRequest;
  if (!session && !send) return null;
  let lastOk: LiveChatResult | null = null;
  let cancelled = false;
  let offline = false;
  let lastError = '';
  const patientNames = reviewPatientNames(opts);
  const structuredMaskTerms = collectStructuredPhiTerms(opts.working);
  // 각 단계 호출의 승인·추론 설정을 공유하되, 응답은 원문 그대로 파이프라인에 넘긴다.
  const callAi = async (
    prompt: string,
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion'; systemPrompt?: string; wholeSourceChars?: number; signal?: AbortSignal },
  ): Promise<string> => {
    limit.sending(meta.wholeSourceChars ?? 0);
    const leaveMap = limit.trackMap(meta.stage === 'map');
    const linked = linkAbortSignal(opts.signal, meta.signal);
    const systemPrompt = meta.systemPrompt ?? '당신은 ADR Note의 임상약물감시 분해 리뷰 보조다. 제공된 지시와 JSON 형식만 따른다.';
    const reasoningEffort = stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review');
    const effortHint = reasoningEffortNote(opts.llmConfig.reasoningEffort);
    let result: LiveChatResult | null;
    try {
      result = session
        ? await session.send({
            systemPrompt,
            userPrompt: prompt,
            reasoningEffort,
            injectStreamReviewBrief: false,
            effortHint,
          })
        : await send!({
            actionLabel: `AI 리뷰 · ${meta.stage}`,
            caseId: opts.working.id,
            systemPrompt,
            userPrompt: prompt,
            patientNames,
            imagesBase64: [],
            structuredMaskTerms,
            signal: linked.signal,
            onProgress: opts.reportProgress,
            reasoningEffort,
            injectStreamReviewBrief: false,
            effortHint,
            onAttempt: opts.onAttempt,
          });
    } finally { linked.cleanup(); leaveMap(); }
    if (meta.signal?.aborted) throw new Error('병렬 사건표 요청이 중단되었습니다.');
    if (!result) {
      cancelled = true;
      lastError = '사용자가 외부 전송을 취소했습니다.';
      throw new Error(lastError);
    }
    if (result.ok) {
      lastOk = result;
      return result.data.reply;
    }
    if ('phiCancelled' in result && result.phiCancelled) {
      cancelled = true;
      lastError = result.error;
      throw new Error(lastError);
    }
    if (result.offlinePreview) offline = true;
    else { lastError = result.error; onError?.(lastError); }
    throw new Error(lastError || 'AI 분해 리뷰 호출 실패');
  };
  const fetchCase = opts.fetchEvidenceForCase;
  let stepBFetch: EvidenceFetchResult | undefined;
  const fetchEvidence = fetchCase
    ? async (rows: StepAExtraction, excludeKeys?: ReadonlySet<string>) => {
        const provisional: AdrCase = {
          ...opts.working,
          adrRows: rows.adrRows,
          suspectRows: rows.suspectRows,
          concomRows: rows.concomRows,
        };
        const exclude = excludeKeys?.size ? new Set(excludeKeys) : undefined;
        const fetched = await fetchCase(provisional, opts.signal, opts.reportProgress, exclude);
        stepBFetch = fetched;
        onLiteratureFetch?.(fetched);
        return fetched.items;
      }
    : undefined;

  let output: LongEmrPipelineOutput;
  try {
    const existingDoc = await loadEmrIndexSafe(opts.working.id);
    output = await runLongEmrPipeline({
      rawEmr: opts.working.rawEmr,
      caseId: opts.working.id,
      reportConfig: opts.reportConfig,
      writingSettings: opts.writingSettings,
      caseRules: opts.caseRules,
      policy: opts.policy, lockedKorItems: opts.working.evalSummary.korItems,
      detailDistill: needsDetailDistill(opts.working),
      wholeSourceMaxChars: limit.chars(),
      mapConcurrency: limit.chars() > WHOLE_SOURCE_MAX_CHARS ? 2 : 1,
      doc: existingDoc,
      primaryDept: opts.working.dept,
      referenceDate: opts.working.dateSort,
      confirmedAnswers: opts.confirmedAnswers
        .map((item) => [item.question, item.selectedOption ?? item.selectedOptions?.join(', ')].filter(Boolean).join(': '))
        .join('\n') || undefined,
      reviewInstruction: opts.userPrompt,
      skipLiterature: opts.skipLiterature,
      evidence: opts.evidence,
      queriedLiteratureKeys: opts.queriedLiteratureKeys,
      userRefs: opts.userRefs,
      previousRows: {
        adrRows: opts.working.adrRows,
        suspectRows: opts.working.suspectRows,
        concomRows: opts.working.concomRows,
        meta: opts.working.meta,
      },
      fetchEvidence,
      evaluateRules: async (rows) => (await evaluateRowsForReview(opts, rows)).ruleEval,
      callAi,
    });
  } catch (error) {
    if (opts.signal.aborted) {
      return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
    }
    if (cancelled) {
      return { live: { ok: false, offlinePreview: false, error: lastError, phiCancelled: true }, parsed: null };
    }
    if (offline) return null;
    lastError = error instanceof Error ? error.message : String(error);
    onError?.(lastError);
    return null;
  }
  if (opts.signal.aborted) {
    return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
  }
  if (cancelled) {
    return { live: { ok: false, offlinePreview: false, error: lastError, phiCancelled: true }, parsed: null };
  }
  if (offline || output.error || !lastOk) { if (output.error) onError?.(output.error); return null; }
  const parsed = buildParsedReview(output);
  if (!parsed) return null;
  const v2 = output.verification.find((item) => item.code === 'V2') as
    | (VerificationResult & { questions?: EditQuestionItem[] })
    | undefined;
  const verification = buildReviewVerificationSummary({
    caseId: opts.working.id,
    source: 'decomposed',
    violations: output.violations,
    comparisonCards: output.comparisonCards,
    questions: output.rows.questions,
    verificationQuestions: v2?.questions,
    repullHits: output.repullHits,
  });
  const meddraExtraction = {
    rawTerms: output.rows.meddraTerms ?? [],
    segments: output.spans.map((span) => ({
      id: span.spanId,
      quote: span.rawExcerpt,
      sourceLabel: '원시 EMR',
    })),
  };
  return { live: lastOk, parsed, verification, meddraExtraction, ...(stepBFetch ? { literatureFetch: stepBFetch } : {}) };
}

/**
 * 리뷰 AI 호출 어댑터. 8K 이하 또는 분해 실패 시 기존 단일 프롬프트 경로를 쓰고,
 * 초장문 EMR은 청크 Map → Step A/B/C → V1~V6 분해 파이프라인을 실제 리뷰에 연결한다.
 * 분해 경로는 한 번의 PHI 승인 세션을 모든 단계와 폴백에서 재사용한다.
 */
export async function callReviewAi(requestOpts: ReviewAiCallOptions): Promise<ReviewAiCallResult> {
  // 요청 시점 사본을 고정해 단문·분해·분해 실패 대체 경로가 같은 참고자료·문헌·규칙을 쓰게 한다.
  const limit = createWholeSourceLimit(requestOpts.llmConfig, requestOpts.providerStatuses);
  const opts: ReviewAiCallOptions = {
    ...requestOpts,
    onAttempt: limit.guard(requestOpts.onAttempt),
    // 원문이 빈 예전 보고서는 화면처럼 보존된 쓰기 원문을 원문으로 쓴다. 다른 글로 다시 인덱싱하면 제외한 문단이 풀린다.
    working: { ...requestOpts.working, rawEmr: resolveOriginText(requestOpts.working, 2) },
    caseRules: [...requestOpts.caseRules],
    userRefs: requestOpts.userRefs.map((item) => ({ ...item })),
    evidence: [...requestOpts.evidence],
  };
  const stopped = (error: string): ReviewAiCallResult => ({ live: { ok: false, offlinePreview: false, error }, parsed: null });
  const prepared = await caseForReviewPrompt(opts.working).catch(() => null);
  if (!prepared) return stopped('제외한 문단을 확인하지 못해 보내지 않음. 다시 시도해 주세요');
  if (opts.signal.aborted) return stopped('사용자가 작업을 중단했습니다.');
  const { sent, rewritten } = prepared;
  const single = async (session?: PreparedChatSession) => ({ ...await legacyReviewCall(opts, sent, session), rewrittenExcluded: rewritten });
  if (choosePipelineMode(opts.working.rawEmr) === 'decomposed') {
    let session: PreparedChatSession | null = null;
    if (opts.prepareChatSession) {
      session = await opts.prepareChatSession({
        actionLabel: 'AI 리뷰',
        caseId: opts.working.id,
        // 이 승인 하나로 모든 단계와 단일 프롬프트 대체 경로를 보낸다.
        systemPrompt: buildSingleReviewPrompt(opts, sent),
        userPrompt: opts.userPrompt,
        patientNames: reviewPatientNames(opts),
        imagesBase64: [],
        structuredMaskTerms: collectStructuredPhiTerms(opts.working),
        signal: opts.signal,
        onProgress: opts.reportProgress,
        reasoningEffort: stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review'),
        injectStreamReviewBrief: false,
        effortHint: reasoningEffortNote(opts.llmConfig.reasoningEffort),
        onAttempt: opts.onAttempt,
      });
      if (!session) {
        return opts.signal.aborted
          ? { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null }
          : {
              live: { ok: false, offlinePreview: false, phiCancelled: true, error: '사용자가 외부 전송을 취소했습니다.' },
              parsed: null,
            };
      }
    }
    let lastDecomposedError = '';
    let carriedFetch: EvidenceFetchResult | undefined;
    const queriedKeys = new Set(opts.queriedLiteratureKeys ?? []);
    const onLiteratureFetch = (fetched: EvidenceFetchResult) => {
      carriedFetch = fetched;
      if (fetched.items.length > 0) opts.evidence = mergeLiteratureItems(opts.evidence, fetched.items);
      for (const key of fetched.queriedKeys) queriedKeys.add(key);
      opts.queriedLiteratureKeys = queriedKeys;
    };
    let decomposed = await decomposedReviewCall(opts, session, limit, (err) => { lastDecomposedError = err; }, onLiteratureFetch);
    const retrySmall = !decomposed && !opts.signal.aborted && limit.shouldRetrySmall(lastDecomposedError);
    limit.useSmall(); // 마지막 단일 요청은 나눌 수 없으므로 전환을 막지 않는다.
    if (retrySmall) decomposed = await decomposedReviewCall(opts, session, limit, undefined, onLiteratureFetch);
    if (decomposed) return decomposed.literatureFetch || !carriedFetch ? decomposed : { ...decomposed, literatureFetch: carriedFetch };
    if (opts.signal.aborted) {
      return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
    }
    if (session) return { ...await single(session), ...(carriedFetch ? { literatureFetch: carriedFetch } : {}) };
  }
  return single();
}
