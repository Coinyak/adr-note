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
  medicalTerms: { medical: boolean };
  refersToCase: boolean;
  readOnlyRequest: boolean;
  caseContextQuestion: boolean;
}) {
  const { fullUserPrompt, structuredContext, contextPlan, intent, medicalTerms, refersToCase, readOnlyRequest, caseContextQuestion } = args;
  // The same structured selection/change context that accompanies report
  // requests must reach proofreading and review branches too; they return
  // before the common prompt assembly below. 일반 약리 질문에는 현재 문서
  // 제목·선택 영역 같은 보고서 맥락을 주입하지 않는다.
  // 순수 일반 약리 질문에는 현재 문서 제목·선택 영역을 주입하지 않는다.
  // 선택 범위·직전 수정을 가리키는 후속 지시와 보고서 작업은 기존대로 포함한다.
  const generalPharmacologyQuestion =
    intent === 'question' && medicalTerms.medical && !refersToCase;
  const includeStructuredContext =
    !generalPharmacologyQuestion ||
    readOnlyRequest ||
    caseContextQuestion ||
    contextPlan.usesSelection ||
    contextPlan.usesAppliedChange;
  const contextPrompt = includeStructuredContext
    ? formatChatContextBlock(structuredContext, contextPlan)
    : '';
  const contextualUserPrompt = includeStructuredContext
    ? withChatContext(fullUserPrompt, structuredContext, contextPlan)
    : fullUserPrompt;
  return { contextPrompt, contextualUserPrompt };
}
