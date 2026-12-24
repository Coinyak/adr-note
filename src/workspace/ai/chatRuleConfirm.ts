import type { AdrCase, ChatChoiceId, ChatMessage, ChatRuleConfirmPrompt, ChatScope, ChatSendOptions, ChatThread, ReportConfig } from '../../types/adr';
import { parseChatRuleCommand, type ChatRuleCommand } from '../../domain/chatActions';
import { isExplicitRuleConfirmCancel, isRuleConfirmCancelCommand } from '../../domain/chatRuleIntentGuards';
import { withdrawRule } from '../../domain/governance/ruleOrder';
import { applyChatRuleCommand, resolveRuleRemainingScope, writeCaseRules } from './chatRuleCommand';

type GlobalRuleCommand = Extract<ChatRuleCommand, { scope: 'global' }>;

const CANCEL_REPLY_TEXT = '공통 규칙을 저장하지 않고 취소했어요.';

/** 카드 하나의 처리 결과만 바꾼 메시지 목록. */
function settleRuleCard(
  messages: ChatMessage[], id: string, status: ChatRuleConfirmPrompt['status'], optionId: ChatChoiceId, request: string,
): ChatMessage[] {
  return messages.map((message) => (message.id === id && message.ruleConfirm && message.choicePrompt
    ? {
        ...message,
        ruleConfirm: { ...message.ruleConfirm, status },
        choicePrompt: { ...message.choicePrompt, resolvedOptionId: optionId, resolvedRequest: request },
      }
    : message));
}

/** 영구 공통 규칙 변경은 대상·범위·내용을 먼저 보여 주고 명시적 승인 뒤에만 저장한다. */
export function buildRuleConfirmMessage(ruleCommand: GlobalRuleCommand, caseId: string, sourceText: string): ChatMessage {
  const details = [
    '변경 대상: 공통 작성 규칙 (설정의 공통 작성 규칙)',
    '적용 범위: 모든 보고서',
    ...(ruleCommand.reportText ? [`이번 보고서에만: ${ruleCommand.reportText}`] : []),
    ...(ruleCommand.promotedFromReport ? ['현재 보고서의 임시 규칙을 공통 규칙으로 승격합니다.'] : []),
    `변경 내용: ${ruleCommand.text}`,
  ].join('\n');
  return {
    id: `rule_confirm_${crypto.randomUUID()}`,
    sender: 'ai',
    text: '공통 규칙을 저장할까요? 변경 대상·적용 범위·변경 내용을 확인한 뒤 저장해 주세요.',
    meta: '규칙 저장 확인',
    choicePrompt: {
      question: '공통 작성 규칙을 저장할까요?',
      originalRequest: details,
      attachmentLabels: [],
      options: [
        { id: 'rule_save', label: '공통 규칙 저장', request: '공통 규칙 저장' },
        { id: 'rule_answer', label: '저장하지 않고 답변받기' },
        { id: 'rule_cancel', label: '공통 규칙 저장 취소', request: '공통 규칙 저장 취소' },
      ],
    },
    ruleConfirm: {
      caseId,
      text: ruleCommand.text,
      sourceText,
      ...(ruleCommand.reportText ? { reportText: ruleCommand.reportText } : {}),
      ...(ruleCommand.promotedFromReport ? { promotedFromReport: true } : {}),
      ...(ruleCommand.remainingRequest ? { remainingRequest: ruleCommand.remainingRequest } : {}),
      status: 'pending',
    },
  };
}

export interface RuleCommandRouteResult {
  handled: boolean;
  activeReportConfig: ReportConfig;
  activeCaseReportRules: string[];
  remainingRequest?: string;
  effectiveScope: ChatScope;
}

export interface RuleCommandRouteArgs {
  text: string;
  allowParse: boolean;
  lastReportRule?: string;
  targetCaseSnap: AdrCase;
  targetCaseId: string;
  activeReportConfig: ReportConfig;
  activeCaseReportRules: string[];
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  updateReportConfig: (next: ReportConfig) => void;
  threadId: string;
  afterUser: ChatMessage[];
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  chatThreadsRef: { current: ChatThread[] };
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[]) => void;
  showToast: (message: string) => void;
  currentScope: ChatScope;
}

/** 채팅 입력의 규칙 명령을 처리한다. 공통 규칙은 즉시 저장하지 않고 확인 카드만 제시한다. */
export function routeChatRuleCommand(args: RuleCommandRouteArgs): RuleCommandRouteResult {
  const {
    targetCaseSnap, activeReportConfig, activeCaseReportRules, chatThreadsRef,
    commitMessagesToThread, appendReplyToThread, currentScope,
  } = args;
  const keep = {
    activeReportConfig,
    activeCaseReportRules,
    effectiveScope: currentScope,
  };
  if (!args.allowParse) return { handled: false, ...keep };
  if (
    isRuleConfirmCancelCommand(args.text) &&
    cancelPendingRuleConfirmFromText({
      text: args.text, chatThreadsRef, threadId: args.threadId, commitMessagesToThread,
      appendReplyToThread, showToast: args.showToast,
    })
  ) {
    return { handled: true, ...keep };
  }
  const ruleCommand = parseChatRuleCommand(args.text, args.lastReportRule);
  if (!ruleCommand) return { handled: false, ...keep };
  if (ruleCommand.scope === 'global') {
    appendReplyToThread(args.threadId, args.afterUser, buildRuleConfirmMessage(ruleCommand, args.targetCaseId, args.text));
    args.showToast('공통 규칙은 변경 내용을 확인한 뒤 저장됩니다.');
    return { handled: true, ...keep };
  }
  const result = applyChatRuleCommand({
    ruleCommand, sourceText: args.text, targetCaseSnap, activeReportConfig, activeCaseReportRules,
    reportScopedRulesRef: args.reportScopedRulesRef, setReportScopedRules: args.setReportScopedRules,
    updateReportConfig: args.updateReportConfig, threadId: args.threadId, afterUser: args.afterUser,
    appendReplyToThread, showToast: args.showToast,
  });
  if (!result.remainingRequest) {
    return {
      handled: true,
      activeReportConfig: result.activeReportConfig,
      activeCaseReportRules: result.activeCaseReportRules,
      effectiveScope: currentScope,
    };
  }
  return {
    handled: false,
    activeReportConfig: result.activeReportConfig,
    activeCaseReportRules: result.activeCaseReportRules,
    remainingRequest: result.remainingRequest,
    effectiveScope: resolveRuleRemainingScope(result.remainingRequest, currentScope),
  };
}

export function cancelPendingRuleConfirmFromText(args: {
  text: string;
  chatThreadsRef: { current: ChatThread[] };
  threadId: string;
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[]) => void;
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): boolean {
  if (!isRuleConfirmCancelCommand(args.text)) return false;
  const owner = args.chatThreadsRef.current.find((thread) => thread.id === args.threadId);
  const pending = [...(owner?.messages ?? [])].reverse().find((message) => message.ruleConfirm?.status === 'pending');
  if (!owner || !pending?.ruleConfirm) return false;
  const nextMessages = settleRuleCard(owner.messages, pending.id, 'cancelled', 'rule_cancel', '공통 규칙 저장 취소');
  args.commitMessagesToThread(owner.id, nextMessages);
  args.appendReplyToThread(owner.id, nextMessages, {
    id: `a_${crypto.randomUUID()}`,
    sender: 'ai',
    text: CANCEL_REPLY_TEXT,
    meta: '규칙 저장 취소',
  });
  args.showToast('공통 규칙 저장을 취소했습니다.');
  return true;
}

/** 규칙 저장을 직접 가리킨 취소만 문서 제안 되돌리기보다 먼저 처리한다. */
export function cancelExplicitRuleConfirm(args: Parameters<typeof cancelPendingRuleConfirmFromText>[0]): boolean {
  return isExplicitRuleConfirmCancel(args.text) && cancelPendingRuleConfirmFromText(args);
}

export interface ResolvedRuleConfirm {
  continuationRequest?: string;
  reportConfigForContinuation?: ReportConfig;
}

/** 카드를 만든 문서가 지금 열려 있고, 카드가 있는 대화도 그 문서의 것인지. */
function onCardCase(args: { curCaseId: string; owner: ChatThread }, prompt: ChatRuleConfirmPrompt): boolean {
  return args.curCaseId === prompt.caseId && (!args.owner.caseId || args.owner.caseId === prompt.caseId);
}

/** 확인 카드의 저장·취소 선택을 한 번만 반영한다. 문서가 바뀐 경우에는 저장하지 않는다. */
export function resolveRuleConfirmChoice(args: {
  owner: ChatThread;
  choiceMessage: ChatMessage;
  optionId: ChatChoiceId;
  request: string;
  resolvedIds: Set<string>;
  curCaseId: string;
  getCaseById: (id: string) => AdrCase | undefined;
  curCase: AdrCase;
  getLatestReportConfig: () => ReportConfig;
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  updateReportConfig: (next: ReportConfig) => void;
  commitMessagesToThread: (threadId: string, nextMessages: ChatMessage[]) => void;
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): ResolvedRuleConfirm | null {
  const prompt = args.choiceMessage.ruleConfirm;
  if (!prompt || prompt.status !== 'pending' || args.resolvedIds.has(args.choiceMessage.id)) return null;
  if (args.optionId !== 'rule_save' && args.optionId !== 'rule_cancel') return null;
  const approve = args.optionId === 'rule_save';
  if (approve && !onCardCase(args, prompt)) {
    args.showToast('보고서가 전환되어 공통 규칙을 저장하지 않았습니다. 원래 보고서에서 다시 승인해 주세요.');
    return null;
  }
  args.resolvedIds.add(args.choiceMessage.id);
  const nextMessages = settleRuleCard(
    args.owner.messages, args.choiceMessage.id, approve ? 'applied' : 'cancelled', args.optionId, args.request,
  );
  args.commitMessagesToThread(args.owner.id, nextMessages);
  if (!approve) {
    args.appendReplyToThread(args.owner.id, nextMessages, {
      id: `a_${crypto.randomUUID()}`,
      sender: 'ai',
      text: CANCEL_REPLY_TEXT,
      meta: '규칙 저장 취소',
    });
    args.showToast('공통 규칙 저장을 취소했습니다.');
    return {};
  }
  const targetCase = args.getCaseById(prompt.caseId) ?? args.curCase;
  const ruleCommand: GlobalRuleCommand = {
    scope: 'global',
    text: prompt.text,
    ...(prompt.reportText ? { reportText: prompt.reportText } : {}),
    ...(prompt.promotedFromReport ? { promotedFromReport: true } : {}),
    ...(prompt.remainingRequest ? { remainingRequest: prompt.remainingRequest } : {}),
  };
  const result = applyChatRuleCommand({
    ruleCommand,
    sourceText: prompt.sourceText,
    targetCaseSnap: targetCase,
    activeReportConfig: args.getLatestReportConfig(),
    activeCaseReportRules: args.reportScopedRulesRef.current[targetCase.id] ?? [],
    reportScopedRulesRef: args.reportScopedRulesRef,
    setReportScopedRules: args.setReportScopedRules,
    updateReportConfig: args.updateReportConfig,
    threadId: args.owner.id,
    afterUser: nextMessages,
    appendReplyToThread: args.appendReplyToThread,
    showToast: args.showToast,
  });
  return {
    ...(prompt.remainingRequest ? { continuationRequest: prompt.remainingRequest } : {}),
    reportConfigForContinuation: result.activeReportConfig,
  };
}

type RuleConfirmChoiceArgs = Parameters<typeof resolveRuleConfirmChoice>[0] & {
  continueChat: (request: string, options?: ChatSendOptions) => void;
};

/** 규칙으로 오인한 말이면 규칙을 남기지 않고 원래 말을 AI에 보낸다. */
function answerInsteadOfRule(args: RuleConfirmChoiceArgs, prompt: ChatRuleConfirmPrompt): void {
  const { id } = args.choiceMessage;
  if (args.resolvedIds.has(id)) return;
  if (!onCardCase(args, prompt)) {
    args.showToast('보고서가 전환되어 되돌리지 않았습니다. 원래 보고서에서 다시 선택해 주세요.');
    return;
  }
  args.resolvedIds.add(id);
  const isRule = (rule: string) => rule === prompt.text;
  const rules = args.reportScopedRulesRef.current[prompt.caseId] ?? [];
  if ((prompt.addedRule || prompt.previousRules) && rules.some(isRule)) {
    writeCaseRules(args, prompt.caseId, withdrawRule(rules, prompt.previousRules ?? [], isRule));
  }
  args.commitMessagesToThread(args.owner.id, settleRuleCard(args.owner.messages, id, 'cancelled', args.optionId, args.request));
  args.continueChat(prompt.sourceText, { choiceMessageId: id, choiceId: 'rule_answer' });
}

/** 확인 카드 메시지의 선택을 처리하고, 함께 요청된 후속 작업이 있으면 한 번만 이어서 실행한다. */
export function handleRuleConfirmChoice(args: RuleConfirmChoiceArgs): boolean {
  const prompt = args.choiceMessage.ruleConfirm;
  if (!prompt) return false;
  if (args.optionId === 'rule_answer') {
    answerInsteadOfRule(args, prompt);
    return true;
  }
  const resolved = resolveRuleConfirmChoice(args);
  if (resolved?.continuationRequest) {
    const config = resolved.reportConfigForContinuation;
    args.continueChat(resolved.continuationRequest, config ? { approvedRuleConfig: config } : undefined);
  }
  return true;
}
