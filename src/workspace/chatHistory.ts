import type { ChatMessage, ChatThread } from '../types/adr';
import { messagesBeforeEditedRequest } from '../domain/chatActions';

export type ChatHistoryPlan =
  | { kind: 'invalid-edit' }
  | { kind: 'edited'; messages: ChatMessage[]; parentThreadId: string }
  | { kind: 'new'; messages: ChatMessage[] }
  | { kind: 'existing'; messages: ChatMessage[] };

/** Isolate a request from other reports and fork edited requests before their old reply. */
export function planChatHistory(thread: ChatThread | undefined, caseId: string, editedMessageId?: string): ChatHistoryPlan {
  if (editedMessageId) {
    const prefix = thread ? messagesBeforeEditedRequest(thread.messages, editedMessageId) : null;
    if (!thread || thread.caseId !== caseId || prefix === null) return { kind: 'invalid-edit' };
    return { kind: 'edited', messages: prefix, parentThreadId: thread.id };
  }
  if (thread && thread.caseId !== caseId) return { kind: 'new', messages: [] };
  return { kind: 'existing', messages: thread?.messages ?? [] };
}
