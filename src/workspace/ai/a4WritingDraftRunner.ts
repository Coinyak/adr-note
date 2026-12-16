import type { AdrCase, LlmConfig, ReportConfig, WritingSettings } from '../../types/adr';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { WritingDraftResult } from '../../utils/a4Writing';
import { collectStructuredPhiTerms } from '../../utils/phiMask';
import { stageReasoningEffort } from '../../utils/stageEffort';
import { generateWritingDraft } from '../writingDraft';
import type { AdrJsonRetryOptions, AdrJsonRetryResult } from '../usePhiGate';
import type { MascotWork } from './useMascotWorkState';

export interface A4WritingDraftRunnerOptions {
  body: string;
  memo: string;
  signal: AbortSignal;
  snapshot: AdrCase;
  requestedCaseId: string;
  currentCaseId: () => string;
  writingSettings: WritingSettings;
  latestSettingsRef: { current: { writingSettings?: WritingSettings; reportConfig?: ReportConfig; policy?: string } };
  reportConfig: ReportConfig;
  caseRules: readonly string[];
  llmConfig: LlmConfig;
  callAiWithAdrJsonRetry: (opts: AdrJsonRetryOptions) => Promise<AdrJsonRetryResult>;
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress: (controller: AbortController, message: string) => void;
}

/** A4 AI 작성의 취소·문서 전환 가드와 PHI·단계 추론 설정을 한 경로로 묶는다. */
export async function runA4WritingDraft(options: A4WritingDraftRunnerOptions): Promise<WritingDraftResult> {
  const { body, memo, signal, snapshot, requestedCaseId } = options;
  const currentSettings = options.latestSettingsRef.current.writingSettings ?? options.writingSettings;
  const workController = new AbortController();
  const onExternalAbort = () => workController.abort();
  signal.addEventListener('abort', onExternalAbort, { once: true });
  if (signal.aborted) workController.abort();
  const stopWork = options.startMascotWork({
    caseId: requestedCaseId,
    activity: 'draft',
    origin: 'a4_writing',
    controller: workController,
  });
  try {
    const res = await options.trackBackgroundWork(() =>
      generateWritingDraft(body, memo, currentSettings, snapshot, workController.signal, (request) =>
        options.callAiWithAdrJsonRetry({
          ...request,
          caseId: requestedCaseId,
          structuredMaskTerms: collectStructuredPhiTerms(snapshot),
          reasoningEffort: stageReasoningEffort(options.llmConfig.reasoningEffort, 'write'),
          injectStreamReviewBrief: true,
          onAttempt: (attempt) => options.updateMascotWorkBanner(workController, attempt),
          onProgress: (message) => options.showReviewProgress(workController, message),
        }),
        {
          reportConfig: options.reportConfig,
          caseRules: options.caseRules,
          policy: options.latestSettingsRef.current.policy === 'strict' ? 'strict' : 'clinical',
        },
      ),
    );
    if (workController.signal.aborted && !signal.aborted) {
      return { ok: false, message: '작업을 중단했습니다.' };
    }
    if (options.currentCaseId() !== requestedCaseId) {
      return { ok: false, message: '다른 문서로 전환되어 초안 생성을 반영하지 않았습니다.' };
    }
    return res;
  } finally {
    signal.removeEventListener('abort', onExternalAbort);
    stopWork();
  }
}
