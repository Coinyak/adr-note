import { normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from './clarification';
import { type sendLlmChatSafe } from '../services/tauri/ai';
import { applyA4WritingDraft } from '../utils/a4Writing';
import type { AdrCase, WritingSettings } from '../types/adr';

import { buildA4WritingSystemPrompt, buildWritingExtractWithSource, type WritingDraftResult } from '../utils/a4Writing';
import type { ParseAdrUpdateResult } from '../domain/adrUpdate';
import { collectPatientNames } from '../utils/phiMask';

export interface WritingDraftRequest {
  actionLabel: string;
  systemPrompt: string;
  userPrompt: string;
  patientNames: string[];
  signal: AbortSignal;
}
type WritingDraftCall = (request: WritingDraftRequest) => Promise<{
  live: Awaited<ReturnType<typeof sendLlmChatSafe>>;
  parsed: ParseAdrUpdateResult | null;
}>;

export interface WritingDraftContext {
  reportConfig?: import('../types/adr').ReportConfig;
  caseRules?: readonly string[];
  policy?: import('../types/adr').PolicyMode;
}

export async function generateWritingDraft(body: string, memo: string, settings: WritingSettings, snapshot: AdrCase, signal: AbortSignal, call: WritingDraftCall, context?: WritingDraftContext): Promise<WritingDraftResult> {
  const extract = buildWritingExtractWithSource(body, snapshot, settings);
  // 본문에서 직접 발췌한 경우에만 중복 입력을 생략하고, rawEmr 폴백 시에는 현재 본문 편집 내용도 함께 전달한다.
  const userPrompt = [
    extract ? `[EMR 발췌·정리 원본]\n${extract.text}` : '',
    body.trim() && extract?.source !== 'body' ? `[현재 A4 본문]\n${body.trim()}` : '',
    memo.trim() ? `[추가 메모]\n${memo.trim()}` : '',
  ].filter(Boolean).join('\n\n');
  const { live, parsed } = await call({
    actionLabel: 'A4 AI 작성',
    systemPrompt: buildA4WritingSystemPrompt(settings, {
      reportConfig: context?.reportConfig,
      caseRules: context?.caseRules,
      policy: context?.policy,
      patientNames: collectPatientNames(snapshot, `${userPrompt}\n${settings.instructions}`),
    }),
    userPrompt,
    patientNames: collectPatientNames(snapshot, `${userPrompt}\n${settings.instructions}`),
    signal,
  });
  if (!live.ok) return {
    ok: false,
    message: live.offlinePreview
      ? '웹 미리보기 모드입니다. 데스크톱 앱에서 AI를 연결하면 초안을 만들 수 있습니다.'
      : live.error,
  };
  const text = parsed?.ok ? parsed.data.detail?.trim() : '';
  return text ? { ok: true, text } : { ok: false, message: 'AI 응답에서 본문 초안을 읽지 못했습니다. 다시 만들어 주세요.' };
}

export function applyWritingDraftWithClarifications(current: import('../types/adr').AdrCase, text: string): import('../types/adr').AdrCase {
  const questions = reconcileClarificationsForDocumentChange(normalizeClarificationQuestions(current.editQuestionItems, current.editQuestions), current.originalDetail ?? current.detail, text).questions;
  return { ...applyA4WritingDraft(current, text), editQuestions: current.editQuestions, editQuestionItems: questions, clarificationCoverage: undefined, clarificationEnding: undefined };
}

/** A4 본문에 직접 붙여넣은 원문은 AI 작성·정리본 적용 전에 rawEmr로 자동 보존한다. */
export function preservePastedEmr(current: AdrCase, pastedText: string): AdrCase {
  if (current.rawEmr.trim() || !pastedText.trim()) return current;
  return { ...current, rawEmr: pastedText };
}
