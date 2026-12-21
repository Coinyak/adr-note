import type { AdrCase, ChatMessage } from '../../types/adr';
import type { LocalChatAction } from '../../domain/chatActions';
import type { MeddraFollowUp } from '../../domain/chatActions';
import { collectPatientNames, collectStructuredPhiTerms } from '../../utils/phiMask';
import type { LlmAttemptInfo } from '../../services/tauri/ai';
import type { LiveChatResult, SendChatRequestOptions } from '../usePhiGate';
import {
  buildMeddraAiExpansionPrompt,
  parseMeddraAiExpansion,
  resolveLocalMeddraChat,
} from '../meddraLookup';
import {
  parseMeddraInterpretation,
  resolveContextualMeddraChat,
} from '../meddraContextLookup';
import { classifyMeddraChatInput, extractMeddraTermsIgnoringLookupClauses } from '../../domain/meddraRequest';
import type { MascotWork } from './useMascotWorkState';

export interface ChatMeddraBranchArgs {
  text: string;
  targetCaseSnap: AdrCase;
  targetCaseId: string;
  threadId: string;
  afterUser: ChatMessage[];
  meddraFollowUp: MeddraFollowUp | null;
  localAction?: LocalChatAction | null;
  appendReplyToThread: (threadId: string, fallbackBase: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
  startMascotWork: (work: MascotWork) => () => void;
  updateMascotWorkBanner: (controller: AbortController, attempt: LlmAttemptInfo) => void;
  showReviewProgress: (controller: AbortController, message: string) => void;
  sendChatRequest: (opts: SendChatRequestOptions) => Promise<LiveChatResult | null>;
}

/**
 * Runs a MedDRA lookup request without touching the document: simple terms/codes use the
 * local path, contextual clinical text sends the full original and request to one low-effort
 * interpretation call with the existing PHI gate, then validates every row against local DB.
 */
export async function runChatMeddraBranch(args: ChatMeddraBranchArgs): Promise<void> {
  const {
    text, targetCaseSnap, targetCaseId, threadId, afterUser, meddraFollowUp, localAction,
    appendReplyToThread, showToast, startMascotWork, updateMascotWorkBanner, showReviewProgress, sendChatRequest,
  } = args;
  const controller = new AbortController();
  const stopMascotWork = startMascotWork({
    threadId,
    caseId: targetCaseId,
    activity: 'answer',
    stage: 'write',
    controller,
  });
  try {
    const meddraPatientNames = collectPatientNames(targetCaseSnap, text);
    const structuredMaskTerms = collectStructuredPhiTerms(targetCaseSnap);
    let phiCancelled = false;
    const followUpTerms = meddraFollowUp?.kind === 'lookup' ? meddraFollowUp.terms : undefined;
    const mode = classifyMeddraChatInput(text, targetCaseSnap, { terms: followUpTerms });

    const sendModel = async (systemPrompt: string, userPrompt: string, signal?: AbortSignal): Promise<string | null> => {
      const sent = await sendChatRequest({
        actionLabel: 'MedDRA 용어 해석',
        caseId: targetCaseId,
        systemPrompt,
        userPrompt,
        patientNames: meddraPatientNames,
        imagesBase64: [],
        structuredMaskTerms,
        signal: signal ?? controller.signal,
        reasoningEffort: 'low',
        injectStreamReviewBrief: false,
        onAttempt: (attempt) => updateMascotWorkBanner(controller, attempt),
        onProgress: (message) => showReviewProgress(controller, message),
      });
      if (!sent) {
        phiCancelled = true;
        return null;
      }
      if (!sent.ok) {
        if (!sent.offlinePreview && sent.phiCancelled) phiCancelled = true;
        return null;
      }
      return sent.data.reply;
    };

    const combinedTerms = localAction && !followUpTerms
      ? extractMeddraTermsIgnoringLookupClauses(text, targetCaseSnap)
      : null;
    const localTermOverride = followUpTerms
      ? { terms: followUpTerms, fromCurrentCase: false }
      : combinedTerms
        ? { terms: combinedTerms.terms, fromCurrentCase: combinedTerms.fromCurrentCase }
        : {};
    const meddraAction = mode === 'contextual'
      ? await resolveContextualMeddraChat(text, targetCaseSnap, {
          signal: controller.signal,
          extraContext: localAction ? [localAction.reply] : undefined,
          interpretContextWithAi: async ({ systemPrompt, userPrompt, signal }) => {
            const reply = await sendModel(systemPrompt, userPrompt, signal);
            return reply === null ? null : parseMeddraInterpretation(reply);
          },
        })
      : await resolveLocalMeddraChat(text, targetCaseSnap, {
          signal: controller.signal,
          ...localTermOverride,
          expandUnmatchedWithAi: async (items, status, signal) => {
            const { systemPrompt, userPrompt } = buildMeddraAiExpansionPrompt(items, status);
            const reply = await sendModel(systemPrompt, userPrompt, signal);
            return reply === null ? null : parseMeddraAiExpansion(reply);
          },
        });
    if (controller.signal.aborted) {
      showToast('작업을 중단했습니다.');
      return;
    }
    if (phiCancelled) {
      showToast('외부 AI 전송을 취소했습니다.');
    }
    const combinedTable = localAction && meddraAction.meddraTable
      ? {
          ...meddraAction.meddraTable,
          notes: [localAction.reply, ...(meddraAction.meddraTable.notes ?? [])],
        }
      : meddraAction.meddraTable;
    const combinedText = localAction
      ? `${localAction.reply}\n\n---\n\n${meddraAction.reply}`
      : meddraAction.reply;
    const combinedMeta = localAction ? `${localAction.meta} · ${meddraAction.meta}` : meddraAction.meta;
    appendReplyToThread(threadId, afterUser, {
      id: `meddra_${crypto.randomUUID()}`,
      sender: 'ai',
      text: combinedText,
      meta: combinedMeta,
      ...(meddraAction.meddra ? { meddraLookup: meddraAction.meddra } : {}),
      ...(combinedTable ? { meddraTable: combinedTable } : {}),
      ...(localAction?.fieldJumps?.length ? { fieldJumps: localAction.fieldJumps } : {}),
    });
  } finally {
    stopMascotWork();
  }
}
