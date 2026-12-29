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
import type { MeddraSourceSegment } from '../../types/meddra';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import { reasoningEffortNote } from '../../utils/chatPrompt';
import { collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { resolveOriginText } from '../../utils/a4Origin';
import { choosePipelineMode } from '../../utils/promptStages';
import { createWholeSourceLimit } from './wholeSourceLimit';
import { mergeLiteratureItems } from './reviewLiterature';
import { buildSingleReviewPrompt, caseForReviewPrompt } from './singleReviewPrompt';
import { decomposedReviewCall } from './decomposedReviewExecution';
import { legacyReviewCall, reviewPatientNames } from './singleReviewExecution';
import { createGradeAsk } from './gradeRecheck';
import type { ReviewVerificationSummary } from './reviewVerification';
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
  /** Step B 문헌 조회 결과가 여전히 최신 요청인지 확인해 무효화된 결과 오염을 막는다. */
  isLatestEvidenceResult?: (result: EvidenceFetchResult) => boolean;
}

export type ReviewAiCallResult = AdrJsonRetryResult & {
  verification?: ReviewVerificationSummary;
  meddraExtraction?: { rawTerms: unknown[]; segments?: MeddraSourceSegment[] };
  /** 제외한 문단을 본문에서 고쳐 써서 함께 보낸 줄. */
  rewrittenExcluded?: string[];
  /** 분해 리뷰 Step B에서 새로 조회한 문헌 결과. */
  literatureFetch?: EvidenceFetchResult;
  /** Step A 표 추출·검증은 유지하고 Step C 검토의견만 실패했을 때의 사유. */
  opinionError?: string;
};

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
  const gradeAsk = createGradeAsk(opts);
  const single = async (session?: PreparedChatSession) => ({ ...await legacyReviewCall(opts, sent, session, gradeAsk), rewrittenExcluded: rewritten });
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
    let decomposed = await decomposedReviewCall(opts, session, limit, (err) => { lastDecomposedError = err; }, onLiteratureFetch, gradeAsk);
    const retrySmall = !decomposed && !opts.signal.aborted && limit.shouldRetrySmall(lastDecomposedError);
    limit.useSmall(); // 마지막 단일 요청은 나눌 수 없으므로 전환을 막지 않는다.
    if (retrySmall) decomposed = await decomposedReviewCall(opts, session, limit, undefined, onLiteratureFetch, gradeAsk);
    if (decomposed) return decomposed.literatureFetch || !carriedFetch ? decomposed : { ...decomposed, literatureFetch: carriedFetch };
    if (opts.signal.aborted) {
      return { live: { ok: false, offlinePreview: false, error: '사용자가 작업을 중단했습니다.' }, parsed: null };
    }
    if (session) return { ...await single(session), ...(carriedFetch ? { literatureFetch: carriedFetch } : {}) };
  }
  return single();
}
