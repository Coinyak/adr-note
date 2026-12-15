import type { AdrCase, ChatMessage, ChatSendOptions } from '../../types/adr';
import type { ChatThreadCommitMeta } from '../useChatThreads';
import { buildEmptyA4ProofreadChoice, extractChatEmrCandidate } from '../../domain/chatActions';

export type EmptyA4EditPrep =
  | { handled: true }
  | { handled: false; editSnapshotOverride?: AdrCase };

export function prepareEmptyA4EditProofread(args: {
  targetCaseId: string;
  targetCaseSnap: AdrCase;
  requestText: string;
  attachedTexts: string[];
  attachments: string[];
  imagesBase64: string[];
  options?: ChatSendOptions;
  pendingChoicePayloadsRef: {
    current: Map<string, { attachmentLabels: string[]; imagesBase64: string[]; attachedTexts: string[]; emrCandidateText?: string }>;
  };
  threadId: string;
  afterUser: ChatMessage[];
  commitMeta: ChatThreadCommitMeta;
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[], meta?: ChatThreadCommitMeta) => void;
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (id: string, updater: (prev: AdrCase) => AdrCase, pushUndo?: boolean) => void;
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): EmptyA4EditPrep {
  const {
    targetCaseId, targetCaseSnap, requestText, attachedTexts, attachments, imagesBase64, options,
    pendingChoicePayloadsRef, threadId, afterUser, commitMeta, commitMessagesToThread,
    getCaseById, updateCaseById, appendReplyToThread, showToast,
  } = args;
  let editSnapshotOverride: AdrCase | undefined;
        const emptyTarget = !targetCaseSnap.detail.trim() && !targetCaseSnap.rawEmr.trim();
        if (emptyTarget && !options?.choiceMessageId) {
          const emptyChoice = buildEmptyA4ProofreadChoice(requestText, attachedTexts, attachments);
          const candidateText = extractChatEmrCandidate(requestText, attachedTexts);
          if (emptyChoice && candidateText) {
            const choiceMessageId = `choice_${crypto.randomUUID()}`;
            pendingChoicePayloadsRef.current.set(choiceMessageId, {
              attachmentLabels: [...attachments],
              imagesBase64: [...imagesBase64],
              attachedTexts: [...attachedTexts],
              emrCandidateText: candidateText,
            });
            const choiceMessage: ChatMessage = {
              id: choiceMessageId,
              sender: 'ai',
              text: emptyChoice.question,
              meta: '선택 필요',
              choicePrompt: emptyChoice,
            };
            commitMessagesToThread(
              threadId,
              [...afterUser, choiceMessage],
              { ...commitMeta, appendedMessages: [choiceMessage] },
            );
            return { handled: true };
          }
        }
        if (options?.choiceId === 'adopt_emr_edit' && options.emrCandidateText?.trim()) {
          const adoptedText = options.emrCandidateText.trim();
          // 선택 카드를 띄운 뒤 사용자가 A4를 먼저 편집했을 수 있다. 그 경우 채팅 내용으로
          // 덮어쓰지 않고, 원래 채팅 내용은 대화에 남긴 채 현재 A4를 기준으로 계속한다.
          const liveBeforeAdopt = getCaseById(targetCaseId) || targetCaseSnap;
          if (liveBeforeAdopt.detail.trim() || liveBeforeAdopt.rawEmr.trim()) {
            appendReplyToThread(threadId, afterUser, {
              id: `a_${crypto.randomUUID()}`,
              sender: 'ai',
              text: 'A4에 이미 작성된 내용이 있어 채팅에 붙여넣은 내용으로 덮어쓰지 않았습니다. 기존 본문을 그대로 두었으니, 채팅 내용을 반영하려면 A4 본문을 비우거나 직접 붙여넣어 주세요.',
              meta: '동시 편집 보호',
            });
            showToast('A4에 이미 내용이 있어 채팅 내용을 덮어쓰지 않았습니다.');
            return { handled: true };
          }
          editSnapshotOverride = {
            ...targetCaseSnap,
            isBlank: false,
            detail: adoptedText,
            originalDetail: targetCaseSnap.originalDetail ?? adoptedText,
            rawEmr: targetCaseSnap.rawEmr.trim() ? targetCaseSnap.rawEmr : adoptedText,
          };
          updateCaseById(
            targetCaseId,
            (prev) =>
              prev.detail.trim() || prev.rawEmr.trim()
                ? prev
                : {
                    ...prev,
                    isBlank: false,
                    detail: adoptedText,
                    originalDetail: prev.originalDetail ?? adoptedText,
                    rawEmr: prev.rawEmr.trim() ? prev.rawEmr : adoptedText,
                  },
            true,
          );
        }
  return { handled: false, editSnapshotOverride };
}
