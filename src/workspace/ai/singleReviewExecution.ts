import { pairKey } from '../pairEvaluation';
import { resolveEffectiveSinglePairKorItems } from '../whoChoice';
import type { AdrCase } from '../../types/adr';
import type { EmrIndexDocument, EmrSpanSearchHit } from '../../types/emrIndex';
import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import { ignoreUnrequestedClears } from '../../utils/clearedCells';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { loadEmrIndexSafe, indexEmrSafe } from '../../services/tauri/emr';
import { evaluateCausalitySafe, type ClinicalFactsPayload } from '../../services/tauri/clinical';
import { evaluateFactsLocalFallback } from '../../domain/evalChecklist';
import { isSinglePairCase } from '../../domain/causalityScoring';
import type { ClinicalFactSources } from '../../domain/clinicalFactAuthority';
import { deriveCaseFactsWithSources } from '../scopedFactAuthority';
import { resolveSinglePairAiWho } from './stepCVerification';
import { recheckSingleReview } from './gradeRecheckReview';
import type { GradeAsk } from './gradeRecheck';
import { resolveRemoteCausalityScale } from '../pairScale';
import { runCrossVerification } from '../../domain/verification/crossVerify';
import {
  buildFactsFromRows,
  applySinglePairSpecificTestLock,
  resolvePipelineAuthoritativeFacts,
  type PipelineRuleEval,
  type StepAExtraction,
} from './longEmrPipelineSupport';
import {
  attachReplyEvidenceSpans,
  sanitizeNumericParsedReview,
  type ParsedReview,
} from './reviewReplySpans';
import { repullEmrSpansForRows } from './emrRepull';
import { buildSingleReviewPrompt } from './singleReviewPrompt';
import { collectMeddraDictionaryForRows } from './meddraVerificationSnapshot';
import { buildMeddraReviewSources, parseReviewMeddraTermsFromReply } from '../meddraReviewExtraction';
import { attachFallbackEvidenceSpans } from './evidenceSpanFallback';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { externalEvidenceTextsFrom, verifyNumericFormulationGuard } from '../../domain/verification/numericGuard';
import { keepTableValues } from '../../domain/verification/previousRows';
import { compileRules } from '../../domain/governance/ruleCompiler';
import { applyDeterministicOpinionToolRules } from '../../domain/governance/toolMentionPolicy';
import { buildReviewVerificationSummary, type ReviewVerificationSummary } from './reviewVerification';
import type { AdrJsonRetryResult, PreparedChatSession } from '../usePhiGate';
import type { ReviewAiCallOptions, ReviewAiCallResult } from './reviewAiCall';

/** AI에게 보내는 평가자의 표. 전송 승인 화면과 환자 이름 검색이 같은 글을 본다. */
const tableTextOf = (c: AdrCase) =>
  [c.suspectRows, c.concomRows, c.adrRows]
    .flatMap((rows) => (rows.length > 0 ? [JSON.stringify(rows)] : []))
    .join('\n');

export const reviewPatientNames = (opts: ReviewAiCallOptions) =>
  collectPatientNames(opts.working, `${opts.userPrompt}\n${opts.working.detail || opts.working.rawEmr}\n${tableTextOf(opts.working)}`);

export async function evaluateRowsForReview(
  opts: ReviewAiCallOptions,
  rows: StepAExtraction,
  allowRemote = true,
): Promise<{
  facts: ClinicalFactsPayload;
  authoritativeFacts: ClinicalFactsPayload;
  sources: ClinicalFactSources;
  ruleEval: PipelineRuleEval;
}> {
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
  const fallback = buildFactsFromRows(provisional.detail, rows, opts.reportConfig, opts.policy, opts.working.editQuestionItems);
  const bundle = deriveCaseFactsWithSources(provisional);
  const effectiveKorItems = resolveEffectiveSinglePairKorItems(opts.working, rows);
  const facts = applySinglePairSpecificTestLock(bundle?.facts ?? fallback.facts, effectiveKorItems, rows);
  const authoritativeFacts = applySinglePairSpecificTestLock(
    bundle?.authoritativeFacts ?? fallback.authoritativeFacts,
    effectiveKorItems,
    rows,
  );
  const sources = bundle?.sources ?? fallback.sources;
  const existingLocked = {
    korItems: effectiveKorItems,
    naranjoItems: opts.working.evalSummary.naranjoItems,
  };
  const remote = allowRemote
    ? await evaluateCausalitySafe(facts, opts.policy, existingLocked).catch(() => null)
    : null;
  if (!remote) {
    const local = evaluateFactsLocalFallback(facts, opts.policy, provisional, existingLocked);
    return {
      facts,
      authoritativeFacts,
      sources,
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
    authoritativeFacts,
    sources,
    ruleEval: {
      who: remote.whoGrade,
      kor: resolveRemoteCausalityScale({
        kind: 'kor',
        remoteItems: remote.korItems,
        remoteScore: remote.korScore,
        remoteGrade: remote.korGrade,
        facts,
        targetCase: provisional,
        existingLocked: existingLocked.korItems,
      }).summary,
      naranjo: resolveRemoteCausalityScale({
        kind: 'naranjo',
        remoteItems: remote.naranjoItems,
        remoteScore: remote.naranjoScore,
        remoteGrade: remote.naranjoGrade,
        facts,
        targetCase: provisional,
        existingLocked: existingLocked.naranjoItems,
      }).summary,
      ctcae: remote.ctcaeSummary,
      emrBox: remote.emrLabelAdvice,
      dataSufficiency: remote.dataSufficiency,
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
    rawText,
    confirmed: opts.working,
    externalEvidenceTexts,
    spans: doc?.spans,
    opinion: parsed.data.opinion,
    detail: parsed.data.detail,
    revisedDetail: parsed.data.revisedDetail,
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
  const { facts, authoritativeFacts, sources, ruleEval } = await evaluateRowsForReview(opts, rows, false);
  const meddraDictionary = await collectMeddraDictionaryForRows([
    ...rows.adrRows, ...rows.suspectRows, ...rows.concomRows,
  ]);
  const opinionForVerify = parsed.data.opinion ?? opts.working.opinion;
  const aiPairs = preSanitized.data.causality?.pairs;
  const effectiveAiWho = resolveSinglePairAiWho(parsed.data.causality?.who, aiPairs);
  const singlePair = isSinglePairCase({ adrRows: rows.adrRows, suspectRows: rows.suspectRows, pairEvals: aiPairs });
  const singlePairAiKorItems = singlePair && aiPairs?.length === 1 ? aiPairs[0].korItems : undefined;
  const alternativeCauseAnswered = sources.concom === 'user_answer' || sources.nonDrug === 'user_answer';
  const effectiveKorItems = resolveEffectiveSinglePairKorItems(opts.working, { ...rows, pairEvals: aiPairs });
  const pairAuthFacts = resolvePipelineAuthoritativeFacts({
    caseLike: {
      ...opts.working,
      rawEmr: rawText,
      detail: opts.working.detail || rawText,
      adrRows: rows.adrRows,
      suspectRows: rows.suspectRows,
      concomRows: rows.concomRows,
    },
    pairs: aiPairs,
    lockedKorItems: effectiveKorItems,
    fallbackAuthoritativeFacts: authoritativeFacts,
  });
  const verification = runCrossVerification({
    caseData: rawText ? { ...opts.working, rawEmr: rawText } : opts.working,
    parsedRows: { adrRows: rows.adrRows, suspectRows: rows.suspectRows, concomRows: rows.concomRows },
    spans: doc?.spans,
    annotations: doc?.annotations,
    opinion: opinionForVerify,
    detail: opts.working.detail,
    evidence,
    externalEvidenceTexts,
    userRefs: opts.userRefs,
    meddraDictionary,
    facts,
    authoritativeFacts: pairAuthFacts,
    aiKorItems: singlePairAiKorItems,
    aiPairs,
    pairKey: singlePair && aiPairs?.length === 1 ? pairKey(aiPairs[0].term, aiPairs[0].drug) : undefined,
    lockedKorItems: singlePair ? effectiveKorItems : undefined,
    alternativeCauseAnswered,
    ruleEval: { who: ruleEval.who },
    aiEval: effectiveAiWho ? { who: effectiveAiWho } : undefined,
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
  const sanitized = sanitizeNumericParsedReview(preSanitized, mergedViolations, previousRows);
  if (sanitized.data.opinion) {
    const compiled = compileRules({
      reportConfig: opts.reportConfig,
      caseRules: opts.caseRules,
      policy: opts.policy,
      writingSettings: opts.writingSettings,
      requestScope: 'review',
    });
    sanitized.data.opinion = applyDeterministicOpinionToolRules(sanitized.data.opinion, compiled);
  }
  attachFallbackEvidenceSpans(doc, sanitized.data);
  const repullHits = await collectRepullHits(opts, doc, rawText, rows);
  const summary = buildReviewVerificationSummary({
    caseId: opts.working.id,
    source: 'single',
    violations: mergedViolations,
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

/** 단일 프롬프트 리뷰 및 분해 실패 대체 경로 실행. */
export async function legacyReviewCall(
  opts: ReviewAiCallOptions,
  sent: AdrCase,
  session?: PreparedChatSession | null,
  gradeAsk?: (session: PreparedChatSession | null | undefined) => GradeAsk | undefined,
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
  const { session: ownSession, ...reply } = result as AdrJsonRetryResult;
  if (!reply.live.ok || !reply.parsed?.ok) return reply;
  attachReplyEvidenceSpans(reply.parsed, reply.live.data.reply);
  // 검증이 최종 등급을 보도록 검증 전에 다시 묻는다.
  const rechecked = await recheckSingleReview(
    opts, sent, { ...reply.parsed, data: ignoreUnrequestedClears(reply.parsed.data, opts.userPrompt) }, gradeAsk?.(session ?? ownSession),
  );
  const checked = await verifySingleReview(opts, rechecked);
  const rawMeddraTerms = parseReviewMeddraTermsFromReply(reply.live.data.reply);
  return {
    ...reply,
    parsed: checked.parsed,
    verification: checked.verification,
    ...(rawMeddraTerms ? { meddraExtraction: { rawTerms: rawMeddraTerms, ...buildMeddraReviewSources(sent) } } : {}),
  };
}
