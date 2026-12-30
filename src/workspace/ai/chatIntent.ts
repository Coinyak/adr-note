import { analyzeChatWriteScope, isWriteForbiddenForScope, refersToReport } from '../../domain/chatRequest';
import type { ChatScope, ChatSendOptions, ChatStructuredContext, ChatThread } from '../../types/adr';
import {
  hasExplicitEdgeQuestion,
  isMeddraLookupRequest,
  looksLikeLongClinicalPaste,
} from '../../domain/chatActions';
import { collectMedicalSourceTerms, isMedicalQuestion } from '../../utils/medicalSources';
import { planChatContext, type ChatContextPlan } from './chatContext';

export interface ChatIntent {
  effectiveScope: ChatScope;
  isAskScope: boolean;
  medicalTerms: ReturnType<typeof collectMedicalSourceTerms>;
  medicalQuestion: boolean;
  refersToCase: boolean;
  explicitChatOnly: boolean;
  forceLongPasteWrite: boolean;
  readOnlyRequest: boolean;
  contextPlan: ChatContextPlan;
  structuredContext: ChatStructuredContext;
}

export function resolveChatIntent(params: {
  text: string;
  options?: ChatSendOptions;
  chatScope: ChatScope;
  detail: string;
  opinion?: string;
  messages?: ChatThread['messages'];
}): ChatIntent {
  const { text, options, chatScope, detail, messages = [] } = params;
  const contextPlan = planChatContext({
    text,
    context: options?.structuredContext ?? { mentionedDrugs: [], mentionedConditions: [] },
    messages,
  });
  const structuredContext: ChatStructuredContext = {
    ...(options?.structuredContext ?? {}),
    mentionedDrugs: contextPlan.mentionedDrugs,
    mentionedConditions: contextPlan.mentionedConditions,
  };
  const effectiveScope: ChatScope =
    options?.choiceId === 'draft' || options?.choiceId === 'adopt_emr_write'
      ? 'write'
      : options?.choiceId === 'adopt_emr_edit'
        ? 'edit'
        : chatScope;
  const isAskScope = effectiveScope === 'ask';
  const writeScope = analyzeChatWriteScope(text);
  const refersToCase = options?.includeReport === true || refersToReport(text, [detail, params.opinion ?? '']) ||
    writeScope.prohibited.some((target) => target !== 'rules') ||
    Boolean(structuredContext.selection?.text.trim()) || contextPlan.usesAppliedChange;
  const explicitChatOnly =
    options?.choiceId === 'summary' || options?.choiceId === 'draft' || options?.choiceId === 'rule_answer' ||
    isWriteForbiddenForScope(writeScope, effectiveScope);
  const forceLongPasteWrite =
    !isAskScope &&
    !explicitChatOnly &&
    !isMeddraLookupRequest(text) &&
    !hasExplicitEdgeQuestion(text) &&
    effectiveScope === 'write' &&
    !detail.trim() &&
    looksLikeLongClinicalPaste(text);
  return {
    effectiveScope,
    isAskScope,
    medicalTerms: collectMedicalSourceTerms(text),
    medicalQuestion: isMedicalQuestion(text),
    refersToCase,
    explicitChatOnly,
    forceLongPasteWrite,
    readOnlyRequest: isAskScope || explicitChatOnly,
    contextPlan,
    structuredContext,
  };
}
