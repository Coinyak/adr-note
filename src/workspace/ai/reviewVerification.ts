import type { AdrCase, EditQuestionItem } from '../../types/adr';
import type { EmrSpanSearchHit } from '../../types/emrIndex';
import type { VerificationViolation } from '../../domain/verification/types';
import { conflictTargetSignature, reconcileOpinionCausality, type OpinionCausalityConflict } from '../../domain/evalChecklistOpinion';

export interface ReviewVerificationQuestion {
  question: string;
  reason?: string;
}

/** 리뷰가 만든 V1~V6 검증 결과와 Step B/C·Re-pull 요약을 UI 카드로 전달한다. */
export interface ReviewVerificationSummary {
  caseId: string;
  source: 'decomposed' | 'single';
  violations: VerificationViolation[];
  questions: ReviewVerificationQuestion[];
  repullHits: EmrSpanSearchHit[];
  blockedRowKeys: string[];
  causalityConflicts: OpinionCausalityConflict[];
  opinionMissing?: boolean;
  opinionError?: string;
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
      // 인용을 원문에서 찾지 못한 행. 투약 여부·부정을 짐작한 안내에는 스팬이 없다.
      .filter((item) => item.code === 'V1' && Boolean(item.spanId))
      .map((item) => item.rowKey?.trim() || '')
      .filter(Boolean),
  ));
}

/** 카드 표시와 동기화 클릭 처리가 동일한 기준(적용 후 되돌린 항목 재노출 포함)으로 충돌 목록을 계산한다. */
export function resolveDisplayedCausalityConflicts(
  rawConflicts: readonly OpinionCausalityConflict[],
  curCase?: Pick<AdrCase, 'opinion' | 'evalSummary'>,
): OpinionCausalityConflict[] {
  if (!curCase || !rawConflicts.length) return [...rawConflicts];
  const live = reconcileOpinionCausality(curCase.opinion, curCase.evalSummary, { apply: false }).conflicts;
  const used = new Set<number>();
  const consume = (predicate: (candidate: OpinionCausalityConflict) => boolean): OpinionCausalityConflict | undefined => {
    const idx = live.findIndex((candidate, i) => !used.has(i) && predicate(candidate));
    if (idx < 0) return undefined;
    used.add(idx);
    return live[idx];
  };
  const sameSentence = (candidate: OpinionCausalityConflict, item: OpinionCausalityConflict) =>
    candidate.pairKey === item.pairKey
    && candidate.field === item.field
    && candidate.sentence === item.sentence
    && candidate.found === item.found
    && candidate.expected === item.expected;

  const resolved: Array<OpinionCausalityConflict | undefined> = new Array(rawConflicts.length);
  // Pass 1a: Exact signature matches reserve their own live slots first (both unresolved and applied).
  for (let i = 0; i < rawConflicts.length; i += 1) {
    const item = rawConflicts[i];
    const sig = conflictTargetSignature(item);
    const match = consume((candidate) => conflictTargetSignature(candidate) === sig);
    if (match) resolved[i] = { ...match, applied: false };
  }
  // Pass 1b: Remaining unresolved items claim matching sentences whose offsets shifted.
  for (let i = 0; i < rawConflicts.length; i += 1) {
    if (resolved[i] || rawConflicts[i].applied) continue;
    const item = rawConflicts[i];
    const match = consume((candidate) => sameSentence(candidate, item));
    if (match) resolved[i] = { ...match, applied: false };
  }
  // Pass 2: Remaining applied items only reopen when an unclaimed live conflict matches the exact sentence.
  // Never steal an unrelated sentence that happens to share only pairKey and field.
  for (let i = 0; i < rawConflicts.length; i += 1) {
    if (resolved[i] || !rawConflicts[i].applied) continue;
    const item = rawConflicts[i];
    const match = consume((candidate) => sameSentence(candidate, item));
    resolved[i] = match ? { ...match, applied: false } : item;
  }
  return [
    ...resolved.filter((entry): entry is OpinionCausalityConflict => Boolean(entry)),
    ...live.filter((_, i) => !used.has(i)),
  ];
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
  questions?: readonly unknown[];
  verificationQuestions?: readonly EditQuestionItem[];
  repullHits?: readonly EmrSpanSearchHit[];
  causalityConflicts?: readonly OpinionCausalityConflict[];
  opinionMissing?: boolean;
  opinionError?: string;
}): ReviewVerificationSummary {
  return {
    caseId: params.caseId,
    source: params.source,
    violations: [...params.violations],
    questions: normalizeVerificationQuestions(params.questions, params.verificationQuestions),
    repullHits: [...(params.repullHits ?? [])],
    blockedRowKeys: collectBlockedRowKeys(params.violations),
    causalityConflicts: [...(params.causalityConflicts ?? [])],
    ...(params.opinionMissing ? { opinionMissing: true } : {}),
    ...(params.opinionError ? { opinionError: params.opinionError } : {}),
  };
}


