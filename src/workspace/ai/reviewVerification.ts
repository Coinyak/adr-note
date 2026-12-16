import type { EditQuestionItem } from '../../types/adr';
import type { EmrCurationState, EmrSpanSearchHit } from '../../types/emrIndex';
import type { ComparisonCard, VerificationViolation } from '../../domain/verification/types';
import type { OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';

export interface ReviewVerificationQuestion {
  question: string;
  reason?: string;
}

/** 리뷰가 만든 V1~V6 검증 결과와 Step B/C·Re-pull 요약을 UI 카드로 전달한다. */
export interface ReviewVerificationSummary {
  caseId: string;
  source: 'decomposed' | 'single';
  violations: VerificationViolation[];
  comparisonCards: ComparisonCard[];
  questions: ReviewVerificationQuestion[];
  repullHits: EmrSpanSearchHit[];
  blockedRowKeys: string[];
  causalityConflicts: OpinionCausalityConflict[];
}

export function normalizeVerificationQuestions(
  raw: readonly unknown[] = [],
  extra: readonly EditQuestionItem[] = [],
): ReviewVerificationQuestion[] {
  const out: ReviewVerificationQuestion[] = [];
  const seen = new Set<string>();
  const push = (question: string, reason?: string) => {
    const clean = question.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({ question: clean, ...(reason?.trim() ? { reason: reason.trim() } : {}) });
  };
  for (const item of raw) {
    if (typeof item === 'string') {
      push(item);
      continue;
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      push(
        String(record.question ?? record.text ?? ''),
        typeof record.reason === 'string' ? record.reason : undefined,
      );
    }
  }
  for (const item of extra) push(item.question, item.reason);
  return out;
}

export function collectBlockedRowKeys(violations: readonly VerificationViolation[]): string[] {
  return Array.from(new Set(
    violations
      .filter((item) => item.code === 'V1' && item.severity === 'error')
      .map((item) => item.rowKey?.trim() || '')
      .filter(Boolean),
  ));
}

export function withReviewCausalityConflicts(
  summary: ReviewVerificationSummary | undefined,
  caseId: string,
  conflicts: readonly OpinionCausalityConflict[],
): ReviewVerificationSummary | undefined {
  if (!summary && conflicts.length === 0) return undefined;
  return {
    ...(summary ?? {
      caseId,
      source: 'single' as const,
      violations: [],
      comparisonCards: [],
      questions: [],
      repullHits: [],
      blockedRowKeys: [],
      causalityConflicts: [],
    }),
    caseId,
    causalityConflicts: [...conflicts],
  };
}

export function buildReviewVerificationSummary(params: {
  caseId: string;
  source: 'decomposed' | 'single';
  violations: readonly VerificationViolation[];
  comparisonCards: readonly ComparisonCard[];
  questions?: readonly unknown[];
  verificationQuestions?: readonly EditQuestionItem[];
  repullHits?: readonly EmrSpanSearchHit[];
  causalityConflicts?: readonly OpinionCausalityConflict[];
}): ReviewVerificationSummary {
  return {
    caseId: params.caseId,
    source: params.source,
    violations: [...params.violations],
    comparisonCards: [...params.comparisonCards],
    questions: normalizeVerificationQuestions(params.questions, params.verificationQuestions),
    repullHits: [...(params.repullHits ?? [])],
    blockedRowKeys: collectBlockedRowKeys(params.violations),
    causalityConflicts: [...(params.causalityConflicts ?? [])],
  };
}

/** 리뷰 완료 후 스팬 큐레이션 상태를 문서 사본에 반영한다. */
export function syncCurationIntoDoc(
  curation: readonly EmrCurationState[],
  hit: EmrSpanSearchHit,
): EmrSpanSearchHit {
  const updated = curation.find((item) => item.spanId === hit.span.spanId);
  return updated ? { ...hit, pool: updated.pool } : hit;
}
