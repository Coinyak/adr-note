import { hasExplicitEdgeQuestion, isMeddraLookupRequest, looksLikeLongClinicalPaste, planLocalChat } from '../../domain/chatActions';
import { combineLookups } from '../../domain/chatLocalQuery';
import type { AdrCase, ChatScope, ChatSendOptions, ReportConfig } from '../../types/adr';
import { classifyChatIntent } from '../../utils/chatPrompt';
import { allowsDocumentMutationForScope, analyzeChatWriteScope, isWriteForbiddenForScope, type ChatWriteScope } from '../../domain/chatRequest';
import type { ChatIntent } from './chatIntent';
import { resolveChatMeddraFollowUp } from './chatMeddraRouting';

type ModelRoute =
  | { kind: 'execute'; intent: 'report'; readOnlyRequest: false; caseContextQuestion: false }
  | { kind: 'answer'; intent: 'question' | 'casual'; readOnlyRequest: true; caseContextQuestion: boolean };

interface ChatExecutionDecision {
  writeScope: ChatWriteScope;
  forbidden: boolean;
  readOnlyRequest: boolean;
  paste: boolean;
  purpose: ReturnType<typeof classifyChatIntent>;
  explicit: boolean;
  execute: boolean;
}

export function evaluateChatExecution(params: {
  text: string;
  scope?: ChatScope;
  forceLongPasteWrite?: boolean;
  medicalQuestion?: boolean;
  hasHistory?: boolean;
  hasAttachments?: boolean;
  partial?: boolean;
  readOnlyRequest?: boolean;
  adopted?: boolean;
  clarificationJudgment?: boolean;
}): ChatExecutionDecision {
  const {
    text,
    scope,
    forceLongPasteWrite = false,
    medicalQuestion = false,
    hasHistory = false,
    hasAttachments = false,
    partial = false,
    readOnlyRequest: readOnlyOverride = false,
    adopted = false,
    clarificationJudgment = false,
  } = params;
  const writeScope = analyzeChatWriteScope(text);
  const forbidden = isWriteForbiddenForScope(writeScope, scope);
  const readOnlyRequest = Boolean(readOnlyOverride || scope === 'ask' || forbidden);
  const paste = looksLikeLongClinicalPaste(text);
  const purpose = classifyChatIntent(text, [], { hasHistory });
  const explicit = allowsDocumentMutationForScope(writeScope, scope);
  const execute = !readOnlyRequest && !partial && Boolean(
    adopted ||
    forceLongPasteWrite ||
    explicit ||
    clarificationJudgment ||
    (paste && purpose === 'report' && !medicalQuestion) ||
    (hasAttachments && !medicalQuestion && !hasExplicitEdgeQuestion(text)),
  );
  return { writeScope, forbidden, readOnlyRequest, paste, purpose, explicit, execute };
}

/** Scope limits permission. A document mention, the length of a request, and
 * a model response containing adr-update can never confer it. */
function modelRoute(
  text: string, request: ChatIntent, options: ChatSendOptions | undefined,
  hasHistory: boolean, hasAttachments: boolean, partial: boolean,
): ModelRoute {
  const { forceLongPasteWrite, refersToCase, medicalQuestion, effectiveScope } = request;
  const adopted = options?.choiceId === 'adopt_emr_write' || options?.choiceId === 'adopt_emr_edit';
  const decision = evaluateChatExecution({
    text,
    scope: effectiveScope,
    forceLongPasteWrite,
    medicalQuestion,
    hasHistory,
    hasAttachments,
    partial,
    readOnlyRequest: request.readOnlyRequest,
    adopted,
    clarificationJudgment: Boolean(options?.clarificationJudgment),
  });
  if (decision.execute) return { kind: 'execute', intent: 'report', readOnlyRequest: false, caseContextQuestion: false };
  const caseContextQuestion = refersToCase ||
    decision.writeScope.prohibited.some((target) => target !== 'rules') ||
    (decision.paste && !medicalQuestion) ||
    hasAttachments;
  const casual = decision.purpose === 'casual' && !caseContextQuestion && !medicalQuestion &&
    !request.explicitChatOnly && !partial;
  return { kind: 'answer', intent: casual ? 'casual' : 'question', readOnlyRequest: true, caseContextQuestion };
}

/** Plan once after the rule step. Local results either finish the request,
 * accompany a lookup, or become evidence for the complete original question. */
export function planChatRequest(args: Parameters<typeof resolveChatMeddraFollowUp>[0] & {
  request: ChatIntent;
  options?: ChatSendOptions;
  report: AdrCase;
  config: ReportConfig;
  caseRules: string[];
}) {
  const { text, request, options, report, config, caseRules, messages, hasAttachments } = args;
  const local = !hasAttachments && !options?.clarificationJudgment
    ? planLocalChat(text, config.customRules, report, caseRules)
    : { results: [], complete: false };
  const action = combineLookups(local.results);
  const direct = !hasAttachments && isMeddraLookupRequest(text);
  if (local.complete && action && !direct) return { kind: 'local' as const, action };
  const followUp = action || direct ? null : resolveChatMeddraFollowUp(args);
  if (followUp?.kind === 'explain') return followUp;
  if (direct || followUp?.kind === 'lookup') {
    const fallback = {
      kind: 'answer' as const, intent: 'question' as const, readOnlyRequest: true as const,
      caseContextQuestion: request.refersToCase, passiveRagBlocks: [],
    };
    return { kind: 'meddra' as const, followUp, action, fallback };
  }
  return {
    ...modelRoute(text, request, options, messages.length > 0, hasAttachments, Boolean(action)),
    passiveRagBlocks: local.results.map(({ meta, reply }) => `[로컬 조회 · ${meta}]\n${reply}`),
  };
}
