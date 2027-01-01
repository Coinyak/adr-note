import type { AdrCase, PolicyMode, ReportConfig, WritingSettings } from '../../types/adr';
import type { OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';
import type { GradeRecheckEvent } from './gradeRecheck';
import { applyReviewCausalityGuardrails, applyReviewOpinionFallback } from './reviewCausalityGuard';
import type { ReviewVerificationSummary } from './reviewVerification';
import { REWRITTEN_EXCLUDED_SENT } from './singleReviewPrompt';

type PairEval = NonNullable<AdrCase['evalSummary']['pairEvals']>[number];

/**
 * 검증 요약에서 저장·표시용 리뷰 안내에 남길 항목만 고른다.
 */
export function collectReviewVerificationWarnings(params: {
  verification?: ReviewVerificationSummary;
  rewrittenExcluded?: readonly string[];
  opinionError?: string;
}): string[] {
  const warnings: string[] = [];
  if (params.rewrittenExcluded?.length) warnings.push(REWRITTEN_EXCLUDED_SENT);
  params.verification?.violations.forEach((item) => {
    if (
      (item.severity === 'warning' && item.code === 'V1')
      || (item.severity === 'error' && item.code === 'V3')
      || (params.opinionError && (item.code === 'V4' || item.code === 'V5') && (item.severity === 'warning' || item.severity === 'error'))
    ) {
      warnings.push(item.message);
    }
  });
  return warnings;
}

export interface FinalizeReviewPostCausalityParams {
  working: AdrCase;
  aiPairsBeforeRules: PairEval[];
  guardrailWarnings: Set<string>;
  newAiReview: boolean;
  opinionMissing: boolean;
  aiFormatError: boolean;
  aiOfflinePreview: boolean;
  aiConnError: string;
  aiOpinionError: string;
  aiCaseWho?: string;
  recheckEvents?: readonly GradeRecheckEvent[];
  reportConfig: ReportConfig;
  caseRules: readonly string[];
  writingSettings?: WritingSettings;
  policy: PolicyMode;
}

/**
 * 규칙 평가 뒤 가드레일(AI vs 최종 등급, 의견·평가표 충돌)과 빈 의견 처리를 앱과 동일한 순서로 실행한다.
 */
export function finalizeReviewPostCausality(params: FinalizeReviewPostCausalityParams): {
  working: AdrCase;
  conflicts: OpinionCausalityConflict[];
  changedCountDelta: number;
} {
  let working = params.working;
  let conflicts: OpinionCausalityConflict[] = [];
  if (!params.aiOpinionError) {
    const preserveExistingOpinion =
      params.opinionMissing || params.aiFormatError || params.aiOfflinePreview || Boolean(params.aiConnError);
    ({ working, conflicts } = applyReviewCausalityGuardrails(
      working,
      params.aiPairsBeforeRules,
      params.guardrailWarnings,
      {
        preserveOpinion: preserveExistingOpinion,
        aiCaseWho: params.aiCaseWho,
        recheckEvents: params.recheckEvents,
      },
    ));
  }
  const opinionFallback = applyReviewOpinionFallback({
    working,
    newAiReview: params.newAiReview,
    opinionMissing: params.opinionMissing,
    aiOpinionError: params.aiOpinionError,
    reportConfig: params.reportConfig,
    caseRules: params.caseRules,
    writingSettings: params.writingSettings,
    policy: params.policy,
    guardrailWarnings: params.guardrailWarnings,
    recheckEvents: params.recheckEvents,
  });
  return {
    working: opinionFallback.working,
    conflicts,
    changedCountDelta: opinionFallback.changed ? 1 : 0,
  };
}
