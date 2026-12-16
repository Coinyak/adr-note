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
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import { parseAdrUpdateResponse } from '../../domain/adrUpdate';
import { buildReportSystemPrompt, reasoningEffortNote } from '../../utils/chatPrompt';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { choosePipelineMode } from '../../utils/promptStages';
import { reasoningEffortHint } from './effortHint';
import { runLongEmrPipeline, type LongEmrPipelineOutput } from './longEmrPipeline';
import type {
  AdrJsonRetryOptions,
  AdrJsonRetryResult,
  LiveChatResult,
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
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  evidence: LiteratureItem[];
  confirmedAnswers: EditQuestionItem[];
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  signal: AbortSignal;
  reportProgress: (message: string) => void;
  onAttempt: (attempt: LlmAttemptInfo) => void;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  sendChatRequest?: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
}

type ParsedReview = Extract<ReturnType<typeof parseAdrUpdateResponse>, { ok: true }>;

function attachEvidenceSpans(
  parsedRows: Array<{ evidenceSpans?: unknown }> | undefined,
  rawRows: ReadonlyArray<{ evidenceSpans?: unknown; term?: string; drug?: string }> | undefined,
): void {
  if (!parsedRows?.length || !rawRows?.length) return;
  const used = new Set<number>();
  for (const [index, row] of parsedRows.entries()) {
    const key = String((row as { term?: string; drug?: string }).term ?? (row as { drug?: string }).drug ?? '').trim();
    let match = rawRows.findIndex((raw, rawIndex) =>
      !used.has(rawIndex) && String(raw.term ?? raw.drug ?? '').trim() === key,
    );
    if (match < 0 && index < rawRows.length && !used.has(index)) match = index;
    if (match < 0) continue;
    used.add(match);
    const spans = rawRows[match].evidenceSpans;
    if (Array.isArray(spans) && spans.length > 0) row.evidenceSpans = spans;
  }
}

function blockInvalidSpanRows(output: LongEmrPipelineOutput): {
  adrRows: LongEmrPipelineOutput['rows']['adrRows'];
  suspectRows: LongEmrPipelineOutput['rows']['suspectRows'];
  concomRows: LongEmrPipelineOutput['rows']['concomRows'];
} {
  const errors = output.violations.filter((item) => item.code === 'V1' && item.severity === 'error');
  if (errors.length === 0) {
    return {
      adrRows: output.rows.adrRows,
      suspectRows: output.rows.suspectRows,
      concomRows: output.rows.concomRows,
    };
  }
  const blocks = (row: { evidenceSpans?: Array<{ spanId?: string }> }, key: string) =>
    errors.some((item) => item.rowKey === key && (
      !item.spanId || !row.evidenceSpans?.length || row.evidenceSpans.some((ref) => ref.spanId === item.spanId)
    ));
  return {
    adrRows: output.rows.adrRows.filter((row) => !blocks(row, String(row.term ?? '').trim())),
    suspectRows: output.rows.suspectRows.filter((row) => !blocks(row, String(row.drug ?? '').trim())),
    concomRows: output.rows.concomRows.filter((row) => !blocks(row, String(row.drug ?? '').trim())),
  };
}

function buildParsedReview(output: LongEmrPipelineOutput): ParsedReview | null {
  const rows = blockInvalidSpanRows(output);
  const payload = {
    ...(output.rows.patient ? { patient: output.rows.patient } : {}),
    adrRows: rows.adrRows,
    suspectRows: rows.suspectRows,
    concomRows: rows.concomRows,
    ...(output.opinion ? { opinion: output.opinion } : {}),
    ...(output.ruleEval ? {
      causality: {
        who: output.ruleEval.who,
        kor: output.ruleEval.kor,
        naranjo: output.ruleEval.naranjo,
        ctcae: output.ruleEval.ctcae,
        emrBox: output.ruleEval.emrBox,
      },
    } : {}),
  };
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(payload)}\n\`\`\``);
  if (!parsed.ok) return null;
  attachEvidenceSpans(parsed.data.adrRows, rows.adrRows);
  attachEvidenceSpans(parsed.data.suspectRows, rows.suspectRows);
  attachEvidenceSpans(parsed.data.concomRows, rows.concomRows);
  return parsed;
}

function legacyReviewCall(opts: ReviewAiCallOptions): Promise<AdrJsonRetryResult> {
  const sys = buildReportSystemPrompt({
    history: opts.history?.trim() || '',
    scope: 'review',
    reportConfig: opts.reportConfig,
    userRefs: opts.userRefs,
    pathBCases: opts.pathBCases,
    curCase: opts.working,
    reportRules: [...opts.caseRules],
    evidence: opts.evidence,
    confirmedAnswers: opts.confirmedAnswers,
    policy: opts.policy,
    writingSettings: opts.writingSettings,
  });
  const effortNote = reasoningEffortHint(opts.llmConfig, opts.providerStatuses);
  return opts.callAiWithAdrJsonRetry({
    actionLabel: 'AI 리뷰',
    caseId: opts.working.id,
    systemPrompt: effortNote ? `${sys}\n\n${effortNote}` : sys,
    userPrompt: opts.userPrompt,
    patientNames: collectPatientNames(opts.working, `${opts.userPrompt}\n${opts.working.detail || opts.working.rawEmr}`),
    structuredMaskTerms: collectStructuredPhiTerms(opts.working),
    signal: opts.signal,
    onProgress: opts.reportProgress,
    reasoningEffort: stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review'),
    injectStreamReviewBrief: true,
    effortHint: reasoningEffortNote(opts.llmConfig.reasoningEffort),
    onAttempt: opts.onAttempt,
  });
}

async function decomposedReviewCall(opts: ReviewAiCallOptions): Promise<AdrJsonRetryResult | null> {
  const send = opts.sendChatRequest;
  if (!send) return null;
  let lastOk: LiveChatResult | null = null;
  let cancelled = false;
  let offline = false;
  let lastError = '';
  // 각 단계 호출의 승인·추론 설정을 공유하되, 응답은 원문 그대로 파이프라인에 넘긴다.
  const callAi = async (
    prompt: string,
    meta: { stage: 'map' | 'extract' | 'repair' | 'opinion'; systemPrompt?: string },
  ): Promise<string> => {
    const result = await send({
      actionLabel: `AI 리뷰 · ${meta.stage}`,
      caseId: opts.working.id,
      systemPrompt: meta.systemPrompt ?? '당신은 ADR Note의 임상약물감시 분해 리뷰 보조다. 제공된 지시와 JSON 형식만 따른다.',
      userPrompt: prompt,
      patientNames: collectPatientNames(opts.working, `${opts.working.detail || opts.working.rawEmr}`),
      imagesBase64: [],
      structuredMaskTerms: collectStructuredPhiTerms(opts.working),
      signal: opts.signal,
      onProgress: opts.reportProgress,
      reasoningEffort: stageReasoningEffort(opts.llmConfig.reasoningEffort, 'review'),
      injectStreamReviewBrief: false,
      effortHint: reasoningEffortNote(opts.llmConfig.reasoningEffort),
      onAttempt: opts.onAttempt,
    });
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
    else lastError = result.error;
    throw new Error(lastError || 'AI 분해 리뷰 호출 실패');
  };

  let output: LongEmrPipelineOutput;
  try {
    output = await runLongEmrPipeline({
      rawEmr: opts.working.rawEmr,
      caseId: opts.working.id,
      reportConfig: opts.reportConfig,
      writingSettings: opts.writingSettings,
      caseRules: opts.caseRules,
      policy: opts.policy,
      primaryDept: opts.working.dept,
      referenceDate: opts.working.dateSort,
      confirmedAnswers: opts.confirmedAnswers
        .map((item) => [item.question, item.selectedOption ?? item.selectedOptions?.join(', ')].filter(Boolean).join(': '))
        .join('\n') || undefined,
      evidence: opts.evidence,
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
    return null;
  }
  if (opts.signal.aborted) {
    return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
  }
  if (cancelled) {
    return { live: { ok: false, offlinePreview: false, error: lastError, phiCancelled: true }, parsed: null };
  }
  if (offline || output.error || !lastOk) return null;
  const parsed = buildParsedReview(output);
  if (!parsed) return null;
  return { live: lastOk, parsed };
}

/**
 * 리뷰 AI 호출 어댑터. 8K 이하 또는 분해 실패 시 기존 단일 프롬프트 경로를 쓰고,
 * 초장문 EMR은 청크 Map → Step A/B/C → V1~V6 분해 파이프라인을 실제 리뷰에 연결한다.
 */
export async function callReviewAi(opts: ReviewAiCallOptions): Promise<AdrJsonRetryResult> {
  if (choosePipelineMode(opts.working.rawEmr) === 'decomposed') {
    const decomposed = await decomposedReviewCall(opts);
    if (decomposed) return decomposed;
    if (opts.signal.aborted) {
      return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
    }
  }
  return legacyReviewCall(opts);
}
