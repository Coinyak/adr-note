import { useRef, useState } from 'react';
import type { ChatMessage, ChatThread } from '../types/adr';

export type ChatThreadCommitMeta = {
  parentThreadId?: string;
  sourceMessageId?: string;
  title?: string;
  appendedMessages?: ChatMessage[];
};

const MAX_PERSISTED_THREADS = 20;
const MAX_ARCHIVED_THREADS = 100;

/** Owns conversation history and keeps async responses attached to their originating thread. */
export function useChatThreads(caseId: string, persist: (threads: ChatThread[]) => void) {
  const [chatThreads, setChatThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(() => `thread_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const chatThreadsRef = useRef(chatThreads);
  chatThreadsRef.current = chatThreads;
  // Retain deletions for this mounted session so any number of late callbacks stay inert.
  const deletedThreadIds = useRef(new Set<string>());
  // Keep threads displaced by the 20-thread cap so delayed replies keep follow-ups and lineage.
  const archivedThreadsRef = useRef(new Map<string, ChatThread>());
  const pendingChoicePayloadsRef = useRef(new Map<string, {
    attachmentLabels: string[];
    imagesBase64: string[];
    attachedTexts: string[];
  }>());

  const loadThreads = (threads: ChatThread[]) => {
    for (const thread of threads) archivedThreadsRef.current.delete(thread.id);
    chatThreadsRef.current = threads;
    setChatThreads(threads);
  };

  const activateThread = (id: string, nextMessages: ChatMessage[]) => {
    activeThreadIdRef.current = id;
    setActiveThreadId(id);
    setMessages(nextMessages);
  };

  const commitMessagesToThread = (threadId: string, nextMessages: ChatMessage[], meta: ChatThreadCommitMeta = {}) => {
    if (deletedThreadIds.current.has(threadId)) return;
    const previous = chatThreadsRef.current.find((t) => t.id === threadId) ?? archivedThreadsRef.current.get(threadId);
    let resolvedMessages = nextMessages;
    if (meta.appendedMessages?.length && previous) {
      const seenIds = new Set(previous.messages.map((m) => m.id));
      const additions = meta.appendedMessages.filter((m) => !seenIds.has(m.id));
      resolvedMessages = [...previous.messages, ...additions];
    }
    if (activeThreadIdRef.current === threadId) setMessages(resolvedMessages);
    if (resolvedMessages.length === 0) return;
    archivedThreadsRef.current.delete(threadId);
    const firstUser = resolvedMessages.find((m) => m.sender === 'user');
    const derivedTitle = (firstUser?.text || '대화').replace(/^\[[^\]]+\]\s*/, '').slice(0, 34) || '대화';
    const title = meta.title || (previous?.parentThreadId ? previous.title : derivedTitle);
    const updatedAt = new Date().toISOString().slice(0, 10);
    const rest = chatThreadsRef.current.filter((t) => t.id !== threadId);
    const nextThread: ChatThread = {
      id: threadId,
      caseId: previous ? previous.caseId : caseId,
      ...(previous?.parentThreadId ? { parentThreadId: previous.parentThreadId } : {}),
      ...(previous?.sourceMessageId ? { sourceMessageId: previous.sourceMessageId } : {}),
      ...(meta.parentThreadId ? { parentThreadId: meta.parentThreadId } : {}),
      ...(meta.sourceMessageId ? { sourceMessageId: meta.sourceMessageId } : {}),
      title,
      updatedAt,
      messages: resolvedMessages,
    };
    const combined = [nextThread, ...rest];
    const next = combined.slice(0, MAX_PERSISTED_THREADS);
    for (const evicted of combined.slice(MAX_PERSISTED_THREADS)) {
      archivedThreadsRef.current.delete(evicted.id);
      archivedThreadsRef.current.set(evicted.id, evicted);
    }
    while (archivedThreadsRef.current.size > MAX_ARCHIVED_THREADS) {
      const oldestKey = archivedThreadsRef.current.keys().next().value;
      if (oldestKey === undefined) break;
      archivedThreadsRef.current.delete(oldestKey);
    }
    loadThreads(next);
    persist(next);
  };

  const handleNewThread = () => activateThread(`thread_${crypto.randomUUID()}`, []);
  const handleSelectThread = (id: string) => {
    const found = chatThreadsRef.current.find((t) => t.id === id);
    if (found) activateThread(found.id, found.messages);
  };
  const handleDeleteThread = (id: string) => {
    deletedThreadIds.current.add(id);
    const deletedThread =
      chatThreadsRef.current.find((thread) => thread.id === id) ?? archivedThreadsRef.current.get(id);
    archivedThreadsRef.current.delete(id);
    deletedThread?.messages.forEach((message) => pendingChoicePayloadsRef.current.delete(message.id));
    const next = chatThreadsRef.current.filter((t) => t.id !== id);
    loadThreads(next);
    persist(next);
    if (activeThreadIdRef.current === id) handleNewThread();
  };

  return { chatThreads, activeThreadId, activeThreadIdRef, chatThreadsRef, messages,
    pendingChoicePayloadsRef, loadThreads, activateThread, commitMessagesToThread,
    handleNewThread, handleSelectThread, handleDeleteThread };
}
