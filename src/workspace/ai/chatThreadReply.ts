import type { ChatMessage, ChatThread } from '../../types/adr';
import type { ChatThreadCommitMeta } from '../useChatThreads';

/** Appends a reply to the latest thread messages while keeping the passed base as fallback. */
export function createThreadReplyAppender(deps: {
  chatThreadsRef: { current: ChatThread[] };
  commitMessagesToThread: (
    threadId: string,
    nextMessages: ChatMessage[],
    meta?: ChatThreadCommitMeta,
  ) => void;
}) {
  return (targetThreadId: string, fallbackBase: ChatMessage[], replyMessage: ChatMessage) => {
    const latest = deps.chatThreadsRef.current.find((thread) => thread.id === targetThreadId)?.messages
      ?? fallbackBase;
    deps.commitMessagesToThread(targetThreadId, [...latest, replyMessage], {
      appendedMessages: [replyMessage],
    });
  };
}
