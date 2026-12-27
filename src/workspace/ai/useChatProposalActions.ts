import { useRef, useState } from 'react';
import type {
  AdrCase,
  ChatMessage,
  ChatProposalCardItem,
  ChatThread,
} from '../../types/adr';
import { parseProposalFollowup } from '../../domain/chatActions';
import {
  applyProposalTarget,
  markProposalCardApplied,
  summarizeChatProposalChange,
  type ChatProposalUndo,
} from '../chatProposals';
import type { ChatThreadCommitMeta } from '../useChatThreads';

interface UseChatProposalActionsOptions {
  curCase: AdrCase;
  curCaseIdRef: { current: string };
  getCaseById: (id: string) => AdrCase | undefined;
  updateCaseById: (
    id: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo?: boolean,
  ) => void;
  createCheckpoint?: (
    targetId: string,
    reason: 'ai_detail_apply',
    label: string,
  ) => string | undefined;
  chatThreadsRef: { current: ChatThread[] };
  activeThreadIdRef: { current: string };
  messages: ChatMessage[];
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[], meta?: ChatThreadCommitMeta) => void;
  showToast: (message: string) => void;
}

/**
 * Handles conversational proposal application, numbered follow-up selection,
 * card-based application, and single-step undo with drift detection.
 */
export function useChatProposalActions({
  curCase,
  curCaseIdRef,
  getCaseById,
  updateCaseById,
  createCheckpoint,
  chatThreadsRef,
  activeThreadIdRef,
  messages,
  commitMessagesToThread,
  showToast,
}: UseChatProposalActionsOptions) {
  const lastChatProposalUndoRef = useRef<ChatProposalUndo | null>(null);
  const [lastAppliedChange, setLastAppliedChange] = useState<{
    actionId: string;
    caseId: string;
    threadId?: string;
    label: string;
    summaryBefore: string;
    summaryAfter: string;
    undoAvailable: boolean;
    targetFields: string[];
    appliedAt: string;
  } | null>(null);

  const applyAndCommitProposal = (
    targetCase: AdrCase,
    threadId: string,
    baseMessages: ChatMessage[],
    target: { kind: 'fix' | 'structured'; id: string; label?: string },
    targetIdToMark: string | undefined,
    toastMessage: string,
  ) => {
    const result = applyProposalTarget(targetCase, target);
    if (!result.ok) {
      const nextMsgs =
        result.alreadyApplied && targetIdToMark
          ? markProposalCardApplied(baseMessages, targetIdToMark, true)
          : baseMessages;
      commitMessagesToThread(threadId, [
        ...nextMsgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: result.message, meta: '제안 조작' },
      ]);
      return;
    }
    lastChatProposalUndoRef.current = result.undo;
    const changeSummary = summarizeChatProposalChange(
      result.undo.before,
      { ...targetCase, ...result.next },
      Object.keys(result.undo.before),
    );
    setLastAppliedChange({
      actionId: result.undo.targetId || `action_${Date.now()}`,
      caseId: targetCase.id,
      threadId,
      label: result.label,
      summaryBefore: changeSummary.summaryBefore,
      summaryAfter: changeSummary.summaryAfter,
      undoAvailable: true,
      targetFields: changeSummary.targetFields,
      appliedAt: new Date().toISOString(),
    });
    createCheckpoint?.(targetCase.id, 'ai_detail_apply', `채팅 제안 적용 전 · ${result.label}`);
    updateCaseById(targetCase.id, (current) => ({
      ...result.next,
      checkpoints: current.checkpoints,
      writingNotes: current.writingNotes ?? result.next.writingNotes,
    }), true);
    const updatedMsgs = targetIdToMark
      ? markProposalCardApplied(baseMessages, targetIdToMark, true)
      : baseMessages;
    commitMessagesToThread(threadId, [
      ...updatedMsgs,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: `‘${result.label}’ 한 건을 적용했어요.${result.warning ? ` 확인 필요: ${result.warning}` : ''} 방금 바꾼 항목은 [되돌리기] 또는 “아까 건 다시 되돌려”로 취소할 수 있어요.`,
        meta: '제안 적용',
        undoAction: { caseId: targetCase.id, label: result.label },
      },
    ]);
    showToast(toastMessage.replace('{label}', result.label));
  };

  const revertLastChatProposal = (
    threadId: string,
    targetCase: AdrCase,
    baseMessages: ChatMessage[],
    undoButtonMessageId?: string,
  ) => {
    const reply = (message: string, meta = '제안 조작', msgs = baseMessages) => {
      commitMessagesToThread(threadId, [
        ...msgs,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta },
      ]);
    };
    const undo = lastChatProposalUndoRef.current;
    if (!undo || undo.caseId !== targetCase.id) {
      reply('되돌릴 대화형 제안 적용 기록이 없어요. 오른쪽 제안 카드의 되돌리기 버튼을 사용해 주세요.');
      return;
    }
    const changedAfterApply = Object.entries(undo.expected).some(
      ([field, expected]) =>
        JSON.stringify(targetCase[field as keyof AdrCase]) !== JSON.stringify(expected),
    );
    if (changedAfterApply) {
      lastChatProposalUndoRef.current = null;
      reply('적용 뒤 해당 항목이 바뀌어 자동으로 되돌리지 않았어요. 현재 값을 확인하고 오른쪽 제안 카드에서 직접 되돌려 주세요.');
      return;
    }
    updateCaseById(targetCase.id, (prev) => ({ ...prev, ...undo.before }), true);
    lastChatProposalUndoRef.current = null;
    setLastAppliedChange((current) => current ? { ...current, undoAvailable: false } : current);
    let updatedMsgs = undo.targetId
      ? markProposalCardApplied(baseMessages, undo.targetId, false)
      : baseMessages;
    updatedMsgs = updatedMsgs.map((msg) =>
      msg.undoAction && (undoButtonMessageId ? msg.id === undoButtonMessageId : true)
        ? { ...msg, undoAction: { ...msg.undoAction, reverted: true } }
        : msg,
    );
    reply(`방금 적용한 ‘${undo.label}’ 한 건을 되돌렸어요.`, '제안 되돌리기', updatedMsgs);
    showToast('방금 적용한 제안 한 건을 되돌렸습니다.');
  };

  const handleApplyProposalCard = (messageId: string, card: ChatProposalCardItem) => {
    const threadId = activeThreadIdRef.current;
    const thread = chatThreadsRef.current.find((t) => t.id === threadId);
    const currentMsgs = thread?.messages ?? messages;
    if (!currentMsgs.some((msg) => msg.id === messageId)) return;
    const targetCase = getCaseById(curCaseIdRef.current) || curCase;
    if (thread?.caseId && thread.caseId !== targetCase.id) {
      showToast('다른 문서가 열려 있어 해당 문서로 전환한 뒤 적용해 주세요.');
      return;
    }
    applyAndCommitProposal(
      targetCase,
      threadId,
      currentMsgs,
      { kind: card.targetKind, id: card.targetId, label: card.title },
      card.targetId,
      '제안({label})을 적용했습니다.',
    );
  };

  const handleUndoChatProposal = (messageId: string) => {
    const threadId = activeThreadIdRef.current;
    const currentMsgs = chatThreadsRef.current.find((t) => t.id === threadId)?.messages ?? messages;
    const targetCase = getCaseById(curCaseIdRef.current) || curCase;
    revertLastChatProposal(threadId, targetCase, currentMsgs, messageId);
  };

  const handleProposalFollowup = (
    targetCase: AdrCase,
    threadId: string,
    afterUser: ChatMessage[],
    text: string,
  ): boolean => {
    const action = parseProposalFollowup(text);
    if (!action) return false;

    const reply = (message: string) => {
      commitMessagesToThread(threadId, [
        ...afterUser,
        { id: `a_${Date.now()}`, sender: 'ai', text: message, meta: '제안 조작' },
      ]);
    };

    if (action.kind === 'undo') {
      revertLastChatProposal(threadId, targetCase, afterUser);
      return true;
    }

    const latestPinnedMsg = [...afterUser]
      .reverse()
      .find((msg) => msg.sender === 'ai' && (msg.proposalCards?.length ?? 0) > 0);
    if (latestPinnedMsg?.proposalCards?.length) {
      const pinnedCard = latestPinnedMsg.proposalCards[action.index];
      if (!pinnedCard) {
        reply(`생성된 제안 카드는 ${latestPinnedMsg.proposalCards.length}건이에요. 번호를 다시 확인해 주세요.`);
        return true;
      }
      applyAndCommitProposal(
        targetCase,
        threadId,
        afterUser,
        { kind: pinnedCard.targetKind, id: pinnedCard.targetId, label: pinnedCard.title },
        pinnedCard.targetId,
        '대화에서 선택한 제안 한 건을 적용했습니다.',
      );
      return true;
    }

    type Candidate =
      | { kind: 'fix'; id: string; label: string }
      | { kind: 'structured'; id: string; label: string };
    const fixes = targetCase.fixes.filter((fix) => !fix.applied && !fix.dictAdded);
    const proposals = (targetCase.pendingProposals || []).filter(
      (proposal) => !proposal.applied && !proposal.rejected,
    );
    const candidates: Candidate[] = [
      ...fixes.map((fix) => ({ kind: 'fix' as const, id: fix.id, label: `${fix.orig} → ${fix.sugg}` })),
      ...proposals.map((proposal) => ({ kind: 'structured' as const, id: proposal.id, label: proposal.label })),
    ];
    const candidate = candidates[action.index];
    if (!candidate) {
      reply(`현재 적용할 수 있는 제안은 ${candidates.length}건이에요. 번호를 다시 확인해 주세요.`);
      return true;
    }
    applyAndCommitProposal(
      targetCase,
      threadId,
      afterUser,
      candidate,
      undefined,
      candidate.kind === 'fix'
        ? '대화에서 선택한 제안 한 건을 적용했습니다.'
        : '대화에서 선택한 구조화 제안 한 건을 적용했습니다.',
    );
    return true;
  };

  return {
    handleApplyProposalCard,
    handleUndoChatProposal,
    handleProposalFollowup,
    lastAppliedChange,
  };
}
