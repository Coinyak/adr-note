import type { AdrCase } from '../../types/adr';
import { rewrittenExcludedLines, rowsWithoutExcludedQuotes, textWithoutExcluded } from '../../domain/emrIndex/excludedText';
import { loadEmrIndexOrThrow } from '../../services/tauri/emr';
import { buildReportSystemPrompt } from '../../utils/chatPrompt';
import { reasoningEffortHint } from './effortHint';
import type { ReviewAiCallOptions } from './reviewAiCall';

/** 저장되는 리뷰 대화에 적히므로 제외한 문단의 글은 옮겨 적지 않는다. */
export const REWRITTEN_EXCLUDED_SENT = '제외한 문단을 고친 것으로 보이는 문장이 본문에 남아 있어 함께 보냈습니다. 보내지 않으려면 본문에서 지우고 다시 리뷰하세요.';

/**
 * 단일 프롬프트로 리뷰를 보낼 때 쓰는, 평가자가 '보고서에서 제외'한 문단을 뺀 보고서 사본.
 * 원문과 본문, 표의 근거 인용에서 뺀다. 검증·규칙 계산·저장은 원래 보고서로 하며 저장된 본문은 바뀌지 않는다.
 * 본문에서 그 문단을 고쳐 쓴 줄은 추측으로 빼지 않고 `rewritten`으로 알린다. 저장된 제외를 읽지 못하면 던진다.
 */
export async function caseForReviewPrompt(working: AdrCase): Promise<{ sent: AdrCase; rewritten: string[] }> {
  const doc = await loadEmrIndexOrThrow(working.id);
  if (!doc?.curation.some((item) => item.pool === 'folded')) return { sent: working, rewritten: [] };
  const strip = (text: string) => (text.trim() ? textWithoutExcluded(text, doc) : text);
  const sent = {
    ...working,
    rawEmr: strip(working.rawEmr),
    detail: strip(working.detail),
    ...(working.originalDetail === undefined ? {} : { originalDetail: strip(working.originalDetail) }),
    adrRows: rowsWithoutExcludedQuotes(working.adrRows, doc),
    suspectRows: rowsWithoutExcludedQuotes(working.suspectRows, doc),
    concomRows: rowsWithoutExcludedQuotes(working.concomRows, doc),
  };
  return { sent, rewritten: rewrittenExcludedLines(working.detail, doc) };
}

/** 단일 프롬프트 경로가 보내는 전체 내용. 사용자가 넣은 자료가 모두 들어 있어 전송 확인 화면에도 그대로 쓴다. `sent`는 제외한 문단을 뺀 사본이다. */
export function buildSingleReviewPrompt(opts: ReviewAiCallOptions, sent: AdrCase): string {
  const sys = buildReportSystemPrompt({
    history: opts.history?.trim() || '',
    scope: 'review',
    reportConfig: opts.reportConfig,
    userRefs: opts.userRefs,
    pathBCases: opts.pathBCases,
    curCase: sent,
    reportRules: [...opts.caseRules],
    evidence: opts.evidence,
    confirmedAnswers: opts.confirmedAnswers,
    policy: opts.policy,
    writingSettings: opts.writingSettings,
  });
  const effortNote = reasoningEffortHint(opts.llmConfig, opts.providerStatuses);
  return effortNote ? `${sys}\n\n${effortNote}` : sys;
}
