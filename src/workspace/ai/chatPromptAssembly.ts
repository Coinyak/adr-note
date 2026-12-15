import type { AdrCase, ChatMessage, ChatScope, LlmConfig, PathBCase, PolicyMode, ProviderStatus, ReportConfig, UserRefItem } from '../../types/adr';
import {
  buildCasualSystemPrompt,
  buildQuestionSystemPrompt,
  buildReportSystemPrompt,
} from '../../utils/chatPrompt';
import { prepareMedicalSources, type MedicalSource } from '../../utils/medicalSources';
import { getMeddraPromptContext } from './meddraPromptContext';
import { decideMeddraSource } from '../../domain/meddraChatBoundary';
import { analyzeRuleApplicationPlan, buildRuleApplicationPrompt } from '../../utils/ruleApplication';
import { reasoningEffortHint } from './effortHint';

interface ChatMedicalTerms {
  drug?: string;
  reaction?: string;
  medical: boolean;
}

export interface ChatPromptResult {
  clinicalRequest: boolean;
  systemPrompt: string;
  ruleContextSnapshot: string;
  sourceResult: { sources: MedicalSource[]; prompt: string } | null;
}

/** Builds the chat system prompt with rule context, literature sources, and MedDRA context. */
export function assembleChatPrompt(args: {
  text: string;
  intent: 'casual' | 'question' | 'report';
  readOnlyRequest: boolean;
  caseContextQuestion: boolean;
  effectiveScope: ChatScope;
  reportConfig: ReportConfig;
  policy: PolicyMode;
  caseReportRules: string[];
  targetCaseSnap: AdrCase;
  currentMessages: readonly ChatMessage[];
  medicalTerms: ChatMedicalTerms;
  userRefs: UserRefItem[];
  pathBCases: PathBCase[];
  fetchLiteratureSafe: Parameters<typeof prepareMedicalSources>[1];
  signal: AbortSignal;
  llmConfig: LlmConfig;
  providerStatuses: ProviderStatus[];
  hasImages: boolean;
  contextPrompt: string;
  historyBlock?: string;
  passiveRagBlocks?: string[];
  shouldContinue: () => boolean;
}): ChatPromptResult | null | Promise<ChatPromptResult | null> {
  const historyBlock = args.historyBlock ?? args.currentMessages
    .map((m) => `${m.sender === 'user' ? '사용자' : 'AI'}: ${m.text}`)
    .join('\n');
  const activeRules = args.reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
  const activeReportRules = args.caseReportRules.map((r) => `- ${r}`).join('\n');
  const basePrompt =
    args.intent === 'casual'
      ? buildCasualSystemPrompt(historyBlock)
      : args.intent === 'question' && !args.caseContextQuestion
        ? buildQuestionSystemPrompt(historyBlock, activeRules, activeReportRules, args.reportConfig, args.policy)
        : buildReportSystemPrompt({
            history: historyBlock,
            scope: args.effectiveScope === 'ask' ? 'write' : args.effectiveScope,
            reportConfig: args.reportConfig,
            userRefs: args.userRefs,
            pathBCases: args.pathBCases,
            curCase: args.targetCaseSnap,
            readOnly: args.readOnlyRequest || args.caseContextQuestion,
            reportRules: args.caseReportRules,
            policy: args.policy,
          });
  const rulePlan = analyzeRuleApplicationPlan({
    reportConfig: args.reportConfig,
    caseRules: args.caseReportRules,
    policy: args.policy,
  });
  const ruleBlock = buildRuleApplicationPrompt(rulePlan);
  const ruleContext = [args.contextPrompt, ruleBlock].filter(Boolean).join('\n\n');
  const finish = (
    sourceResult: ChatPromptResult['sourceResult'],
    meddraContext: string,
  ): ChatPromptResult => ({
    sourceResult,
    clinicalRequest: args.intent === 'report' && !args.readOnlyRequest,
    systemPrompt: [basePrompt, args.contextPrompt, sourceResult?.prompt, meddraContext, ...(args.passiveRagBlocks ?? []), reasoningEffortHint(args.llmConfig, args.providerStatuses, args.hasImages)].filter(Boolean).join('\n\n'),
    ruleContextSnapshot: ruleContext,
  });
  const { meddraTopic, refersToEarlierLookup } = decideMeddraSource(args.text, args.currentMessages);
  const sourceRequest = (args.intent === 'question' || args.readOnlyRequest) && args.medicalTerms.medical;
  const needsMeddraContext = meddraTopic;
  if (!sourceRequest && !needsMeddraContext) return finish(null, '');
  return (async () => {
    const sourceResult = sourceRequest
      ? await prepareMedicalSources(args.medicalTerms, args.fetchLiteratureSafe, args.signal)
      : null;
    if (args.signal.aborted || !args.shouldContinue()) return null;
    const meddraContext = needsMeddraContext
      ? await getMeddraPromptContext({
          text: args.text,
          curCase: args.targetCaseSnap,
          messages: args.currentMessages,
          earlier: refersToEarlierLookup,
          signal: args.signal,
        })
      : '';
    if (args.signal.aborted || !args.shouldContinue()) return null;
    return finish(sourceResult, meddraContext);
  })();
}
