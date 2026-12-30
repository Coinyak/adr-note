import type { AdrCase, ChatMessage, ChatScope, LlmConfig, PathBCase, PolicyMode, ProviderStatus, ReportConfig, UserRefItem, WritingSettings } from '../../types/adr';
import type { EmrSpanSearchHit } from '../../types/emrIndex';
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
import { repullEmrContextForChat } from './emrRepull';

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
  repullHits: EmrSpanSearchHit[];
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
  writingSettings?: WritingSettings;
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
        ? buildQuestionSystemPrompt(historyBlock, activeRules, activeReportRules, args.reportConfig, args.policy, args.writingSettings)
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
            writingSettings: args.writingSettings,
          });
  const rulePlan = analyzeRuleApplicationPlan({
    reportConfig: args.reportConfig,
    caseRules: args.caseReportRules,
    policy: args.policy,
    writingSettings: args.writingSettings,
    // 실제로 조립한 프롬프트와 같은 범위로 기록해야 '전달한 규칙 보기'가 전달 내역과 일치한다.
    requestScope: args.intent !== 'report' || args.readOnlyRequest || args.caseContextQuestion
      ? 'question'
      : args.effectiveScope === 'ask' ? 'write' : args.effectiveScope,
  });
  // 일반 대화 프롬프트에는 규칙을 넣지 않으므로 전달 기록에도 남기지 않는다.
  const ruleBlock = args.intent === 'casual' ? '' : buildRuleApplicationPrompt(rulePlan);
  const ruleContext = [args.contextPrompt, ruleBlock].filter(Boolean).join('\n\n');
  const finish = (
    sourceResult: ChatPromptResult['sourceResult'],
    meddraContext: string,
    repull: { block: string; hits: EmrSpanSearchHit[] } = { block: '', hits: [] },
  ): ChatPromptResult => ({
    sourceResult,
    clinicalRequest: args.intent === 'report' && !args.readOnlyRequest,
    systemPrompt: [basePrompt, args.contextPrompt, sourceResult?.prompt, meddraContext, repull.block, ...(args.passiveRagBlocks ?? []), reasoningEffortHint(args.llmConfig, args.providerStatuses, args.hasImages)].filter(Boolean).join('\n\n'),
    ruleContextSnapshot: ruleContext,
    repullHits: repull.hits,
  });
  const { meddraTopic, refersToEarlierLookup } = decideMeddraSource(args.text, args.currentMessages);
  const sourceRequest = (args.intent === 'question' || args.readOnlyRequest) && args.medicalTerms.medical;
  const needsMeddraContext = meddraTopic;
  const shouldRepull = (args.intent === 'report' || args.caseContextQuestion) && args.targetCaseSnap.rawEmr.length > 8_000;
  const loadRepull = async (): Promise<{ block: string; hits: EmrSpanSearchHit[] }> => {
    if (!shouldRepull) return { block: '', hits: [] };
    try {
      const repull = await repullEmrContextForChat({
        caseId: args.targetCaseSnap.id,
        text: args.text,
        rawText: args.targetCaseSnap.rawEmr,
        primaryDept: args.targetCaseSnap.dept,
        referenceDate: args.targetCaseSnap.dateSort,
      });
      return { block: repull?.contextBlock ?? '', hits: repull?.hits ?? [] };
    } catch {
      return { block: '', hits: [] };
    }
  };
  if (!sourceRequest && !needsMeddraContext && !shouldRepull) return finish(null, '');
  if (!sourceRequest && !needsMeddraContext) {
    return (async () => {
      const repull = await loadRepull();
      if (args.signal.aborted || !args.shouldContinue()) return null;
      return finish(null, '', repull);
    })();
  }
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
    const repull = await loadRepull();
    if (args.signal.aborted || !args.shouldContinue()) return null;
    return finish(sourceResult, meddraContext, repull);
  })();
}
