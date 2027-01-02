import type { ChatStructuredContext } from '../../types/adr';
import { formatChatContextBlock, withChatContext } from './chatContext';
import type { planChatContext } from './chatContext';

type ContextPlan = ReturnType<typeof planChatContext>;

/** Builds structured-context prompt blocks, skipping report context for general pharmacology questions. */
export function buildStructuredContextPrompts(args: {
  fullUserPrompt: string;
  structuredContext: ChatStructuredContext;
  contextPlan: ContextPlan;
  intent: 'casual' | 'question' | 'report';
  caseContextQuestion: boolean;
}) {
  const { fullUserPrompt, structuredContext, contextPlan, intent, caseContextQuestion } = args;
  const includeStructuredContext = intent === 'report' || caseContextQuestion;
  const contextPrompt = includeStructuredContext
    ? formatChatContextBlock(structuredContext, contextPlan)
    : '';
  const contextualUserPrompt = includeStructuredContext
    ? withChatContext(fullUserPrompt, structuredContext, contextPlan)
    : fullUserPrompt;
  return { contextPrompt, contextualUserPrompt };
}
