import type { AdrCase } from '../types/adr';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { applyWritingDraftWithClarifications } from './writingDraft';

type ParsedChatReportSuccess = Extract<ParseAdrUpdateResult, { ok: true }>;

/** Applies a write-scope chat report update (title and detail) without mutating clinical review fields. */
export function prepareChatReport(
  source: AdrCase,
  parsed: ParsedChatReportSuccess,
) {
  const { data } = parsed;
  const appliedFields: string[] = [];
  let working = source;
  if (data.title) {
    working = { ...working, title: data.title, isBlank: false };
    appliedFields.push('제목');
  }
  if (data.detail) {
    working = applyWritingDraftWithClarifications(working, data.detail);
    appliedFields.push('상세내용');
  }
  return {
    working: { ...working, pendingProposals: [...(working.pendingProposals || [])] },
    appliedFields,
  };
}

/**
 * Compares targeted fields (`title`, `detail`) against the request-time snapshot
 * so late AI writes keep user edits and report any skipped conflicting fields.
 */
export function applyChatReportWithConflictGuard(
  current: AdrCase,
  baseline: Pick<AdrCase, 'title' | 'detail'>,
  parsed: ParsedChatReportSuccess,
) {
  const conflictedFields: string[] = [];
  const nextData = { ...parsed.data };
  if (nextData.title && current.title !== baseline.title) {
    conflictedFields.push('제목');
    delete nextData.title;
  }
  if (nextData.detail && current.detail !== baseline.detail) {
    conflictedFields.push('상세내용');
    delete nextData.detail;
  }
  if (!nextData.title && !nextData.detail) {
    return { working: current, appliedFields: [] as string[], conflictedFields };
  }
  const report = prepareChatReport(current, { ...parsed, data: nextData });
  return {
    working: { ...report.working, writingNotes: current.writingNotes },
    appliedFields: report.appliedFields,
    conflictedFields,
  };
}

/**
 * Reconciles the intended write fields against the actual committed case after
 * `updateCaseById` runs, so user edits arriving between `getCaseById` and the
 * updater execution are never reported as applied.
 */
export function reconcileCommittedChatWrite(params: {
  committed: AdrCase | undefined;
  baseline: Pick<AdrCase, 'title' | 'detail'>;
  parsed: ParsedChatReportSuccess;
  fallbackApplied: readonly string[];
  fallbackConflicted: readonly string[];
}): {
  appliedFields: string[];
  conflictedFields: string[];
} {
  const { committed, baseline, parsed, fallbackApplied, fallbackConflicted } = params;
  if (!committed) {
    return {
      appliedFields: [...fallbackApplied],
      conflictedFields: [...fallbackConflicted],
    };
  }
  const appliedFields: string[] = [];
  const conflictedFields: string[] = [];
  const classifyField = (
    label: '제목' | '상세내용',
    wanted: string | undefined,
    committedValue: string,
    baselineValue: string,
  ) => {
    if (!wanted) return;
    if (fallbackConflicted.includes(label)) {
      conflictedFields.push(label);
      return;
    }
    if (!fallbackApplied.includes(label)) return;
    if (committedValue !== wanted && committedValue !== baselineValue) {
      conflictedFields.push(label);
      return;
    }
    appliedFields.push(label);
  };
  classifyField('제목', parsed.data.title, committed.title, baseline.title);
  classifyField('상세내용', parsed.data.detail, committed.detail, baseline.detail);
  return { appliedFields, conflictedFields };
}

function formatConflictModelQuote(cleanReply: string): string {
  const trimmed = cleanReply.trim();
  if (!trimmed) return '';
  const quoted = trimmed
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
  return `\n\n**[모델 원문 응답 (직접 수정 충돌 항목 미반영)]**\n${quoted}`;
}

/** Formats consistent toast and assistant reply text for final write outcomes. */
export function formatChatWriteOutcome(params: {
  appliedFields: readonly string[];
  conflictedFields: readonly string[];
  cleanReply: string;
  providerUsed: string;
  modelUsed?: string;
  phiMasked?: boolean;
}): { toast?: string; text: string; meta: string } {
  const { appliedFields, conflictedFields, cleanReply, providerUsed, modelUsed, phiMasked } = params;
  const suffix = cleanReply ? `\n\n${cleanReply}` : '';
  const baseMeta = `${providerUsed}${modelUsed ? ` (${modelUsed})` : ''}${phiMasked ? ' · PHI 보호됨' : ''}`;
  if (appliedFields.length > 0 && conflictedFields.length > 0) {
    return {
      toast: `A4 보고서(${appliedFields.join(', ')})에 반영했고, 직접 수정한 ${conflictedFields.join(', ')} 항목은 유지했습니다.`,
      text: `${appliedFields.join(', ')} 항목을 보고서에 반영했습니다. 직접 수정한 ${conflictedFields.join(', ')} 항목은 덮어쓰지 않고 유지해 미반영했습니다.${formatConflictModelQuote(cleanReply)}`,
      meta: `${baseMeta} · 일부 수정 유지`,
    };
  }
  if (appliedFields.length > 0) {
    return {
      toast: `A4 보고서(${appliedFields.join(', ')})에 반영했습니다.`,
      text: `${appliedFields.join(', ')} 항목을 보고서에 반영했습니다.${suffix}`,
      meta: baseMeta,
    };
  }
  if (conflictedFields.length > 0) {
    return {
      toast: `직접 수정한 ${conflictedFields.join(', ')} 항목이 있어 AI 결과를 문서에 반영하지 않았습니다.`,
      text: `요청 처리 중 직접 수정하신 ${conflictedFields.join(', ')} 항목을 보존하기 위해 AI 결과를 문서에 반영하지 않았습니다.${formatConflictModelQuote(cleanReply)}`,
      meta: `${baseMeta} · 수정 충돌 미반영`,
    };
  }
  return {
    text: cleanReply || '응답을 확인했습니다.',
    meta: baseMeta,
  };
}
