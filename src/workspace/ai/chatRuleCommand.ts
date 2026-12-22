import type { AdrCase, ChatMessage, ChatScope, ReportConfig } from '../../types/adr';
import type { ChatRuleCommand } from '../../domain/chatActions';

export interface ChatRuleCommandResult {
  activeReportConfig: ReportConfig;
  activeCaseReportRules: string[];
  remainingRequest?: string;
}

const DRAFT_ONLY_REMAINING_RE = /(?:초안|본문|보고서)\s*(?:을|를)?\s*(?:만들|작성|써|생성)/;
const REVIEW_OR_EDIT_TERM_RE = /(?:리뷰|인과성|WHO|Naranjo|CTCAE|검토|평가|첨삭|교정|다듬)/i;

/**
 * When a composite rule command in Step 3 (`review` scope) ends with a pure draft-writing
 * request ("...쓰고 초안 만들어줘"), run that remaining request as `write` so pre-review
 * confirmation modals do not block generating the requested draft.
 */
export function resolveRuleRemainingScope(remainingRequest: string | undefined, currentScope: ChatScope): ChatScope {
  if (!remainingRequest || currentScope !== 'review') return currentScope;
  if (DRAFT_ONLY_REMAINING_RE.test(remainingRequest) && !REVIEW_OR_EDIT_TERM_RE.test(remainingRequest)) {
    return 'write';
  }
  return currentScope;
}

/** Applies report-scoped or global rule commands and returns the live same-turn rule state. */
export function applyChatRuleCommand(args: {
  ruleCommand: ChatRuleCommand;
  sourceText: string;
  targetCaseSnap: AdrCase;
  activeReportConfig: ReportConfig;
  activeCaseReportRules: string[];
  reportScopedRulesRef: { current: Record<string, string[]> };
  setReportScopedRules: (caseId: string, rules: string[]) => void;
  updateReportConfig: (next: ReportConfig) => void;
  threadId: string;
  afterUser: ChatMessage[];
  appendReplyToThread: (threadId: string, base: ChatMessage[], reply: ChatMessage) => void;
  showToast: (message: string) => void;
}): ChatRuleCommandResult {
  const {
    ruleCommand, targetCaseSnap, reportScopedRulesRef, setReportScopedRules,
    updateReportConfig, threadId, afterUser, appendReplyToThread, showToast,
  } = args;
  let activeReportConfig = args.activeReportConfig;
  let activeCaseReportRules = args.activeCaseReportRules;
    if (ruleCommand?.scope === 'report') {
      const nextCaseRules = activeCaseReportRules.includes(ruleCommand.text)
        ? activeCaseReportRules
        : [...activeCaseReportRules, ruleCommand.text];
      activeCaseReportRules = nextCaseRules;
      reportScopedRulesRef.current = {
        ...reportScopedRulesRef.current,
        [targetCaseSnap.id]: nextCaseRules,
      };
      setReportScopedRules(targetCaseSnap.id, nextCaseRules);
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: `이 보고서에 한해 다음 작성부터 적용할게요. 공통 작성 규칙은 그대로 두었어요.\n> ${ruleCommand.text}`,
        meta: '이번 보고서 규칙',
        ...(ruleCommand.remainingRequest ? {} : {
          choicePrompt: {
            question: '규칙으로 쓰려던 말이 아니라면 취소할 수 있어요.',
            originalRequest: '',
            attachmentLabels: [],
            options: [{ id: 'rule_answer' as const, label: '규칙 취소하고 답변받기' }],
          },
          ruleConfirm: { caseId: targetCaseSnap.id, text: ruleCommand.text, sourceText: args.sourceText, status: 'applied' as const },
        }),
      });
      showToast('이 보고서에만 임시 규칙을 적용했습니다.');
      return { activeReportConfig, activeCaseReportRules, ...(ruleCommand.remainingRequest ? { remainingRequest: ruleCommand.remainingRequest } : {}) };
    }
    if (ruleCommand?.scope === 'global') {
      const existingRule = activeReportConfig.customRules.find((r) => r.text.trim() === ruleCommand.text);
      const nextCustomRules = existingRule
        ? activeReportConfig.customRules.map((r) => (r.id === existingRule.id ? { ...r, enabled: true } : r))
        : [{ id: `cr_${Date.now()}`, text: ruleCommand.text, enabled: true }, ...activeReportConfig.customRules];
      const nextCfg: ReportConfig = {
        ...activeReportConfig,
        customRules: nextCustomRules,
      };
      activeReportConfig = nextCfg;
      updateReportConfig(nextCfg);
      if (ruleCommand.reportText) {
        const nextReportRules = activeCaseReportRules.includes(ruleCommand.reportText)
          ? activeCaseReportRules
          : [...activeCaseReportRules, ruleCommand.reportText];
        activeCaseReportRules = nextReportRules;
        reportScopedRulesRef.current = {
          ...reportScopedRulesRef.current,
          [targetCaseSnap.id]: nextReportRules,
        };
        setReportScopedRules(targetCaseSnap.id, nextReportRules);
      }
      const compoundNote = ruleCommand.reportText
        ? `\n> 이번 보고서에만: ${ruleCommand.reportText}`
        : '';
      appendReplyToThread(threadId, afterUser, {
        id: `a_${crypto.randomUUID()}`,
        sender: 'ai',
        text: `작성 규칙에 추가했습니다. 저장된 규칙은 총 ${nextCfg.customRules.filter((r) => r.enabled).length}건이고, 아래 [규칙] 버튼으로 확인·수정할 수 있습니다.\n> ${ruleCommand.text}${compoundNote}`,
        meta: '규칙',
      });
      showToast(
        ruleCommand.reportText
          ? '공통 작성 규칙과 이번 보고서 임시 규칙을 함께 저장했습니다.'
          : '작성 규칙에 추가했습니다.',
      );
      return { activeReportConfig, activeCaseReportRules, ...(ruleCommand.remainingRequest ? { remainingRequest: ruleCommand.remainingRequest } : {}) };
    }
  return { activeReportConfig, activeCaseReportRules };
}
