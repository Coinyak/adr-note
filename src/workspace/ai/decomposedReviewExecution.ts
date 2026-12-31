import type { AdrCase, EditQuestionItem } from '../../types/adr';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { needsDetailDistill } from '../../utils/detailDistill';
import { collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { WHOLE_SOURCE_MAX_CHARS } from '../../utils/promptStages';
import { loadEmrIndexSafe } from '../../services/tauri/emr';
import type { VerificationResult } from '../../domain/verification/crossVerify';
import { runLongEmrPipeline, type LongEmrPipelineOutput } from './longEmrPipeline';
import type { StepAExtraction } from './longEmrPipelineSupport';
import { buildParsedReview } from './reviewReplySpans';
import { buildReviewVerificationSummary } from './reviewVerification';
import { createWholeSourceLimit, linkAbortSignal } from './wholeSourceLimit';
import type { GradeAsk } from './gradeRecheck';
import { evaluateRowsForReview, reviewPatientNames } from './singleReviewExecution';
import { resolveEffectiveSinglePairKorItems } from '../whoChoice';
import type { LiveChatResult, PreparedChatSession } from '../usePhiGate';
import type { ReviewAiCallOptions, ReviewAiCallResult } from './reviewAiCall';

/** 장문 EMR 분해 리뷰 파이프라인(청크 Map → Step A/B/C → V1~V6) 실행. */
export async function decomposedReviewCall(
  opts: ReviewAiCallOptions,
  session: PreparedChatSession | null,
  limit: ReturnType<typeof createWholeSourceLimit>,
  onError?: (error: string) => void,
  onLiteratureFetch?: (result: EvidenceFetchResult) => void,
  gradeAsk?: (session: PreparedChatSession | null | undefined) => GradeAsk | undefined,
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
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion' | 'recheck' | 'opinionFix'; systemPrompt?: string; wholeSourceChars?: number; signal?: AbortSignal },
  ): Promise<string> => {
    limit.sending(meta.wholeSourceChars ?? 0);
    // 다시 묻기의 실패는 리뷰의 취소·오프라인·오류 상태로 남기지 않는다.
    if (meta.stage === 'recheck' || meta.stage === 'opinionFix') {
      return (await gradeAsk?.(session)?.(prompt, meta.stage === 'recheck' ? 'grade' : 'opinion')) ?? '';
    }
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
        // 무효화된 이전 요청 결과는 Step C·queriedKeys·실패 목록·fallback 어느 경로에도 남기지 않는다.
        if (opts.isLatestEvidenceResult && !opts.isLatestEvidenceResult(fetched)) return [];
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
      policy: opts.policy,
      lockedKorItems: resolveEffectiveSinglePairKorItems(opts.working),
      editQuestionItems: opts.working.editQuestionItems,
      detailDistill: needsDetailDistill(opts.working),
      wholeSourceMaxChars: limit.chars(),
      mapConcurrency: limit.chars() > WHOLE_SOURCE_MAX_CHARS ? 2 : 1,
      doc: existingDoc,
      primaryDept: opts.working.dept,
      referenceDate: opts.working.dateSort,
      confirmedAnswers: opts.confirmedAnswers
        .filter((item) => (
          (item.status === 'answered' && Boolean(item.selectedOption || item.selectedOptions?.length))
          || item.status === 'unknown'
          || item.status === 'not_applicable'
        ))
        .map((item) => {
          const answer = item.status === 'unknown'
            ? '모름'
            : item.status === 'not_applicable'
              ? item.selectedOption || '해당 없음'
              : item.selectedOption ?? item.selectedOptions?.join(', ');
          return [item.question, answer].filter(Boolean).join(': ');
        })
        .join('\n') || undefined,
      reviewInstruction: opts.userPrompt,
      skipLiterature: opts.skipLiterature,
      evidence: opts.evidence,
      queriedLiteratureKeys: opts.queriedLiteratureKeys,
      userRefs: opts.userRefs,
      existingOpinion: opts.working.opinion,
      evaluator: opts.working,
      isNonRecoverableError: (error) => opts.signal.aborted || cancelled || offline
        || limit.shouldRetrySmall(error instanceof Error ? error.message : String(error)),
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
  if (offline || limit.refused() || output.error || !lastOk) { if (output.error) onError?.(output.error); return null; }
  const parsed = buildParsedReview(output);
  if (!parsed) return null;
  const v2 = output.verification.find((item) => item.code === 'V2') as
    | (VerificationResult & { questions?: EditQuestionItem[] })
    | undefined;
  const verification = buildReviewVerificationSummary({
    caseId: opts.working.id,
    source: 'decomposed',
    violations: output.violations,
    questions: output.rows.questions,
    verificationQuestions: v2?.questions,
    repullHits: output.repullHits,
    ...(output.opinionMissing ? { opinionMissing: true, opinionError: output.opinionError } : {}),
  });
  const meddraExtraction = {
    rawTerms: output.rows.meddraTerms ?? [],
    segments: output.spans.map((span) => ({
      id: span.spanId,
      quote: span.rawExcerpt,
      sourceLabel: '원시 EMR',
    })),
  };
  return {
    live: lastOk,
    parsed,
    verification,
    meddraExtraction,
    ...(output.opinionMissing ? { opinionError: output.opinionError || 'AI 검토의견 생성에 실패했습니다.' } : {}),
    ...(stepBFetch ? { literatureFetch: stepBFetch } : {}),
  };
}
