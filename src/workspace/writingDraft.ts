import { normalizeClarificationQuestions, reconcileClarificationsForDocumentChange } from './clarification';
import { applyA4WritingDraft } from '../utils/a4Writing';
import type { AdrCase, WritingSettings } from '../types/adr';
import type { sendLlmChatSafe } from '../services/tauriBridge';
import { buildA4WritingSystemPrompt, buildWritingExtract, type WritingDraftResult } from '../utils/a4Writing';
import type { ParseAdrUpdateResult } from '../utils/adrUpdate';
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

export async function generateWritingDraft(body: string, memo: string, settings: WritingSettings, snapshot: AdrCase, signal: AbortSignal, call: WritingDraftCall): Promise<WritingDraftResult> {
  const extract = buildWritingExtract(body, snapshot, settings);
  // 결정론적 발췌본이 있으면 그 압축본을 입력으로 보내 토큰과 추론 부담을 줄인다.
  const userPrompt = [
    extract ? `[EMR 발췌·정리 원본]\n${extract}` : '',
    !extract && body.trim() ? `[현재 A4 본문]\n${body.trim()}` : '',
    memo.trim() ? `[추가 메모]\n${memo.trim()}` : '',
  ].filter(Boolean).join('\n\n');
  const { live, parsed } = await call({
    actionLabel: 'A4 AI 작성',
    systemPrompt: buildA4WritingSystemPrompt(settings),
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
