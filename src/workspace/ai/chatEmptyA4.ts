import type { AdrCase, ChatChoiceId, ChatMessage, ChatSendOptions, ChatThread } from '../../types/adr';
import type { ChatThreadCommitMeta } from '../useChatThreads';
import { buildEmptyA4ProofreadChoice, extractChatEmrCandidate } from '../../domain/chatActions';
import { applyEmrIndexStamp, stampForRawEmr } from '../emrIndexSync';

export interface PendingChoicePayload {
  attachmentLabels: string[];
  imagesBase64: string[];
  attachedTexts: string[];
  emrCandidateText?: string;
  caseId?: string;
}

export type EmptyA4EditPrep =
  | { handled: true }
  | { handled: false; editSnapshotOverride?: AdrCase };

/** Checks whether an `adopt_emr_write` / `adopt_emr_edit` choice card can safely act on the current case. */
export function validateEmrAdoptChoice(args: {
  optionId: ChatChoiceId;
  owner: ChatThread;
  activeCaseId: string;
  payload?: PendingChoicePayload;
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): boolean {
  const { optionId, owner, activeCaseId, payload, appendReplyToThread, showToast } = args;
  if (optionId !== 'adopt_emr_edit' && optionId !== 'adopt_emr_write') return true;
  const originCaseId = payload?.caseId || owner.caseId;
  if (originCaseId && originCaseId !== activeCaseId) {
    appendReplyToThread(owner.id, owner.messages, {
      id: `a_${crypto.randomUUID()}`,
      sender: 'ai',
      text: '이 선택 카드는 다른 보고서에서 생성되어 현재 문서에 반영할 수 없습니다. 원래 문서로 돌아가 다시 선택해 주세요.',
      meta: '문서 불일치',
    });
    showToast('다른 보고서에서 만든 선택 카드라 반영하지 않았습니다.');
    return false;
  }
  if (!payload?.emrCandidateText?.trim()) {
    appendReplyToThread(owner.id, owner.messages, {
      id: `a_${crypto.randomUUID()}`,
      sender: 'ai',
      text: '앱이 다시 시작되어 선택 카드의 원래 채팅 EMR 내용을 찾을 수 없습니다. 원문을 다시 붙여넣어 요청해 주세요.',
      meta: '후보 만료',
    });
    showToast('채팅 EMR 원문을 찾을 수 없어 반영하지 못했습니다. 다시 붙여넣어 주세요.');
    return false;
  }
  return true;
}

/** Blocks `adopt_emr_write` when A4 was manually edited after the choice card appeared. */
export function guardConcurrentEmrAdoptWrite(args: {
  options?: ChatSendOptions;
  targetCaseId: string;
  targetCaseSnap: AdrCase;
  threadId: string;
  afterUser: ChatMessage[];
  getCaseById: (id: string) => AdrCase | undefined;
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): boolean {
  const { options, targetCaseId, targetCaseSnap, threadId, afterUser, getCaseById, appendReplyToThread, showToast } = args;
  if (options?.choiceId !== 'adopt_emr_write' || !options.emrCandidateText?.trim()) return false;
  const live = getCaseById(targetCaseId) || targetCaseSnap;
  if (!live.detail.trim() && !live.rawEmr.trim()) return false;
  appendReplyToThread(threadId, afterUser, {
    id: `a_${crypto.randomUUID()}`,
    sender: 'ai',
    text: 'A4에 이미 작성된 내용이 있어 채팅에 붙여넣은 내용으로 덮어쓰지 않았습니다. 기존 본문을 그대로 두었으니, 채팅 내용을 반영하려면 A4 본문을 비우거나 직접 붙여넣어 주세요.',
    meta: '동시 편집 보호',
  });
  showToast('A4에 이미 내용이 있어 채팅 내용을 덮어쓰지 않았습니다.');
  return true;
}

export function prepareEmptyA4EditProofread(args: {
  targetCaseId: string;
  targetCaseSnap: AdrCase;
  requestText: string;
  attachedTexts: string[];
  attachments: string[];
  imagesBase64: string[];
  options?: ChatSendOptions;
  pendingChoicePayloadsRef: {
    current: Map<string, PendingChoicePayload>;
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
              caseId: targetCaseId,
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
          const rawCandidate = targetCaseSnap.rawEmr.trim() ? targetCaseSnap.rawEmr : adoptedText;
          const rawStamp = stampForRawEmr(targetCaseId, rawCandidate, {
            primaryDept: targetCaseSnap.dept,
            referenceDate: targetCaseSnap.dateSort,
          });
          const nextCase = applyEmrIndexStamp({
            ...targetCaseSnap,
            isBlank: false,
            detail: adoptedText,
            originalDetail: targetCaseSnap.originalDetail ?? adoptedText,
            rawEmr: rawCandidate,
            rawEmrLocked: true,
          }, rawStamp);
          editSnapshotOverride = nextCase;
          updateCaseById(
            targetCaseId,
            (prev) =>
              prev.detail.trim() || prev.rawEmr.trim()
                ? prev
                : applyEmrIndexStamp({
                    ...prev,
                    isBlank: false,
                    detail: adoptedText,
                    originalDetail: prev.originalDetail ?? adoptedText,
                    rawEmr: prev.rawEmr.trim() ? prev.rawEmr : adoptedText,
                    rawEmrLocked: true,
                  }, rawStamp),
            true,
          );
        }
  return { handled: false, editSnapshotOverride };
}
