import type {
  AdrCase,
  ChatSendOptions,
  ChatScope,
  ChatStructuredContext,
  ChatThread,
} from '../../types/adr';
import { planChatHistory, type ChatHistoryPlan } from '../chatHistory';
import { resolveChatIntent, type ChatIntent } from './chatIntent';
import { visibleChatAppliedChange } from './chatContext';
import type { ChatAppliedChangeContext } from '../../types/adr';

export interface PreparedChatRequest {
  historyPlan: ChatHistoryPlan;
  intent: ChatIntent;
  structuredContext: ChatStructuredContext;
}

/**
 * Resolve the request's history branch and structured context before the large
 * send workflow starts. Only the retained branch may contribute entities, and a
 * previous applied change must belong to the same document and conversation.
 */
export function prepareChatRequestContext(params: {
  text: string;
  options?: ChatSendOptions;
  chatScope: ChatScope;
  curCase: AdrCase;
  activeThreadId: string;
  selectedThread?: ChatThread;
  fallbackAppliedChange?: ChatAppliedChangeContext | null;
}): PreparedChatRequest {
  const { text, options, chatScope, curCase, activeThreadId, selectedThread, fallbackAppliedChange } = params;
  const historyPlan = planChatHistory(selectedThread, curCase.id, options?.editedMessageId);
  const visibleHistoryMessages = historyPlan.kind === 'invalid-edit' ? [] : historyPlan.messages;
  const scope = {
    caseId: curCase.id,
    threadId: activeThreadId,
    edited: Boolean(options?.editedMessageId),
  };
  const requestedAppliedChange = options?.structuredContext?.lastAppliedChange;
  const visibleAppliedChange =
    visibleChatAppliedChange(requestedAppliedChange, scope) ??
    visibleChatAppliedChange(fallbackAppliedChange, scope);
  const visibleOptions = {
    ...(options ?? {}),
    structuredContext: {
      ...(options?.structuredContext ?? { mentionedDrugs: [], mentionedConditions: [] }),
      ...(visibleAppliedChange
        ? { lastAppliedChange: visibleAppliedChange }
        : { lastAppliedChange: undefined }),
    },
  };
  const intent = resolveChatIntent({
    text,
    options: visibleOptions,
    chatScope,
    detail: curCase.detail,
    opinion: curCase.opinion,
    messages: visibleHistoryMessages,
  });
  return {
    historyPlan,
    intent,
    structuredContext: intent.structuredContext,
  };
}
