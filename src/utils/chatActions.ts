import type { AdrCase, ChatChoicePrompt, ChatMessage, CustomRule } from '../types/adr';

export interface LocalChatAction {
  reply: string;
  meta: string;
}

const VAGUE_CLEANUP_TARGET = /(?:이거|이걸|이\s*건|이\s*내용|이\s*자료|이\s*사례|이\s*문서|이\s*보고서)/;
const CLEANUP_ACTION = /(?:정리|요약|초안|다듬|작성)/;
const EXPLICIT_CHAT_OR_DOCUMENT_TARGET =
  /(?:채팅(?:에서|에만|으로)|대화(?:에서|에만|로)|세\s*줄|두\s*줄|한\s*줄|시간\s*순|목록으로|표로|본문(?:으로|에)|보고서\s*본문|첨삭|리뷰|빈칸|규칙)/;

/** Creates one local clarification card when a short cleanup request has no clear destination. */
export function buildAmbiguousChatChoice(text: string, attachmentLabels: string[] = []): ChatChoicePrompt | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 80) return null;
  if (!VAGUE_CLEANUP_TARGET.test(normalized) || !CLEANUP_ACTION.test(normalized)) return null;
  if (EXPLICIT_CHAT_OR_DOCUMENT_TARGET.test(normalized)) return null;

  const reference = attachmentLabels.length > 0 ? '현재 보고서와 첨부 내용' : '현재 보고서 내용';
  return {
    question: '어디에 쓸 내용으로 정리할까요?',
    originalRequest: normalized,
    attachmentLabels: [...attachmentLabels],
    options: [
      {
        id: 'summary',
        label: '채팅에서 세 줄로 요약',
        request: `${reference}을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.`,
      },
      {
        id: 'draft',
        label: '현재 보고서의 본문 초안 제안',
        request: '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.',
      },
      { id: 'custom', label: '직접 입력' },
    ],
  };
}

/** Returns the exact conversation prefix a re-request is allowed to see. */
export function messagesBeforeEditedRequest(messages: ChatMessage[], messageId: string): ChatMessage[] | null {
  const index = messages.findIndex((message) => message.id === messageId && message.sender === 'user');
  return index < 0 ? null : messages.slice(0, index);
}

export function isChatOnlyRequest(text: string): boolean {
  return /(?:채팅(?:에서|에만|으로)|대화(?:에서|에만)|문서(?:와|와?\s*규칙|는|를)[^.\n]{0,20}수정하지\s*마)/.test(text);
}

function isBlank(value: string | undefined): boolean {
  const trimmed = (value ?? '').trim();
  return !trimmed || /^Y{4}-MM-DD$/i.test(trimmed);
}

function asksForInformation(text: string): boolean {
  return /(뭐|무엇|알려|보여|목록|확인|조회|찾아|있어|있나|어때)/.test(text);
}

function asksForActiveRules(text: string): boolean {
  const namesAppRuleContext = /(작성|저장된|설정된|현재)\s*(?:작성\s*)?(?:규칙|지침|스타일|가이드)/.test(text);
  const startsWithRuleQuestion = /^\s*(?:작성\s*)?(?:규칙|지침|스타일|가이드)\s*(?:목록|이|은|을|좀)?\s*(?:뭐|무엇|알려|보여|확인|조회|찾아)/.test(text);
  const requestsChange = /(추가해|저장해|등록해|삭제해|바꿔|변경해|적용해|넣어|설정해|작성해)/.test(text);
  return (namesAppRuleContext || startsWithRuleQuestion) && asksForInformation(text) && !requestsChange;
}

function asksForBlankFields(text: string): boolean {
  return /(빈\s*칸|빈칸|비어\s*있|누락|빠진\s*(값|항목|칸))/.test(text) && asksForInformation(text);
}

function ruleListReply(rules: CustomRule[], reportRules: string[] = []): string {
  const active = rules.filter((rule) => rule.enabled);
  const cleanReportRules = reportRules.map((rule) => rule.trim()).filter(Boolean);
  const reportBlock =
    cleanReportRules.length > 0
      ? [
          '',
          `이 보고서에만 적용 중인 임시 규칙 (${cleanReportRules.length}건):`,
          ...cleanReportRules.map((rule, index) => `- (${index + 1}) ${rule}`),
        ]
      : [];

  if (active.length === 0) {
    if (cleanReportRules.length > 0) {
      return [
        '공통 활성 작성 규칙은 없고, 이 보고서에만 적용 중인 임시 규칙이 있어요.',
        ...reportBlock,
        '',
        '모든 보고서에도 적용하려면 “앞으로 모든 보고서에도 그렇게 해줘”라고 말해 주세요.',
      ].join('\n');
    }
    return '현재 활성 작성 규칙이 없어요. 공통 규칙을 추가하려면 “앞으로 모든 보고서에서 …”라고 말해 주세요.';
  }
  const inactiveCount = rules.length - active.length;
  const lines = active.map((rule, index) => `${index + 1}. ${rule.text}`);
  return [
    `현재 활성 작성 규칙은 ${active.length}건이에요.`,
    ...(inactiveCount > 0 ? [`비활성 규칙 ${inactiveCount}건은 제외했어요.`] : []),
    '',
    ...lines,
    ...reportBlock,
  ].join('\n');
}

type BlankField = {
  row: string;
  field: string;
};

function collectBlankFields(curCase: AdrCase): BlankField[] {
  const blanks: BlankField[] = [];
  const add = (row: string, field: string, value: string | undefined) => {
    if (isBlank(value)) blanks.push({ row, field });
  };

  for (const [index, row] of curCase.adrRows.entries()) {
    const label = `이상반응 ${index + 1} (${row.term.trim() || '이름 없음'})`;
    add(label, '발현일', row.startDate);
    add(label, '종료일', row.endDate);
    add(label, '결과', row.outcome);
    add(label, '중대성', row.sae);
    add(label, '조치', row.action);
  }

  for (const [index, row] of curCase.suspectRows.entries()) {
    const label = `의심약 ${index + 1} (${row.drug.trim() || '이름 없음'})`;
    add(label, '용량', row.dose);
    add(label, '횟수', row.freq);
    add(label, '간격', row.interval);
    add(label, '투여 시작일', row.startDate);
    add(label, '투여 종료일', row.endDate);
    add(label, '투여 목적', row.indication);
    add(label, '투여 조치', row.action);
    add(label, '재투여 여부', row.rechallenge);
  }

  for (const [index, row] of curCase.concomRows.entries()) {
    const label = `병용약 ${index + 1} (${row.drug.trim() || '이름 없음'})`;
    add(label, '용량', row.dose);
    add(label, '횟수', row.freq);
    add(label, '간격', row.interval);
    add(label, '투여 시작일', row.startDate);
    add(label, '투여 종료일', row.endDate);
    add(label, '투여 목적', row.indication);
    add(label, '투여 조치', row.action);
  }

  return blanks;
}

function blankFieldsReply(curCase: AdrCase): string {
  const hasTableRows = curCase.adrRows.length > 0 || curCase.suspectRows.length > 0 || curCase.concomRows.length > 0;
  if (!hasTableRows) {
    return '현재 보고서에는 이상반응·의심약·병용약 표 행이 없어서 확인할 빈칸이 없어요.';
  }

  const blanks = collectBlankFields(curCase);
  if (blanks.length === 0) {
    return '현재 표의 발현일·종료일·결과·중대성·용량·투여 목적·조치 등에서 빈칸을 찾지 못했어요. 기록되지 않은 선택 항목은 없을 수 있으니 원문과 대조해 주세요.';
  }

  return [
    `현재 표에서 확인된 빈칸은 ${blanks.length}개예요.`,
    '',
    ...blanks.map(({ row, field }) => `- ${row}: ${field}`),
    '',
    '일부 종료일은 치료 중이라 비어 있을 수 있어요.',
  ].join('\n');
}

/**
 * Handles read-only questions with data that already exists in the app.
 * Call this before rule-save and LLM routing so a lookup never mutates settings.
 */
export function resolveLocalChatAction(
  text: string,
  rules: CustomRule[],
  curCase: AdrCase,
  reportRules: string[] = [],
): LocalChatAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  if (asksForBlankFields(normalized)) {
    return { reply: blankFieldsReply(curCase), meta: '빈칸 확인' };
  }
  if (asksForActiveRules(normalized)) {
    return { reply: ruleListReply(rules, reportRules), meta: '작성 규칙' };
  }
  return null;
}

export type ChatRuleCommand =
  | { scope: 'report'; text: string }
  | { scope: 'global'; text: string; promotedFromReport?: boolean };

const KEEP_RULES_UNCHANGED_RE =
  /(?:규칙|지침|스타일|가이드)[^.\n]{0,20}(?:그대로|유지|수정하지\s*마|바꾸지\s*마|건드리지\s*마)/;
const REPORT_ONLY_SCOPE_RE =
  /(?:이번|이)\s*(?:문서|보고서|사례|건)(?:만|에만|에서만|에\s*한해|에\s*한해서)/;
const REPORT_ONLY_PREFIX_RE =
  /^\s*(?:이번|이)\s*(?:문서|보고서|사례|건)(?:만|에만|에서만|에\s*한해|에\s*한해서)\s*/;
const REPORT_STYLE_CUE_RE =
  /(?:존댓말|반말|평서체|보고체|개조식|서술형|짧게|간결|자세하게|자세히|길게|상세하게|문체|어조|말투|스타일|규칙|지침|가이드|하지\s*마|하지마|쓰지\s*마|쓰지마|말고|말라|금지|제외|빼고\s*(?:작성|써)|생략해|언급하지)/;
const GLOBAL_SCOPE_RE =
  /(?:앞으로|이제\s*부터|다음\s*부터|이후로는|앞으론|항상|모든\s*(?:문서|보고서))/;
const PROMOTE_REF_RE =
  /(?:그렇게|똑같이|동일하게|방금\s*(?:규칙|것|거|내용|설정)|이\s*(?:규칙|기준|방식)|그\s*(?:규칙|방식)|위\s*(?:규칙|내용))/;
const PROMOTE_VERB_RE =
  /(?:해\s*줘|해줘|해주세요|적용|반영|추가|저장|등록|써\s*줘|써줘|작성)/;
const GLOBAL_RULE_INTENT_RE =
  /(?:규칙|지침|스타일|가이드)|(?:앞으로|이제\s*부터|다음\s*부터|이후로는|앞으론|항상|무조건|절대)[^\n]{0,80}(?:하지\s*마|하지마|쓰지|말고|말라|금지|제외|빼|생략|언급|사용|표기|작성|간결|요약|존댓|문체|반영|적용|추가|넣어|고쳐|바꿔|해줘|해주세요)|(?:존댓말|하지\s*마|하지마|빼고\s*작성|생략해|언급하지)/;

/**
 * Classifies whether a short chat directive sets a report-only temporary rule,
 * promotes the previous report-only rule to global rules, or adds a new global rule.
 */
export function parseChatRuleCommand(
  text: string,
  lastReportRule?: string | null,
): ChatRuleCommand | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.length > 600 || (trimmed.match(/\n/g)?.length ?? 0) > 5) return null;

  const normalized = trimmed.replace(/\s+/g, ' ');
  if (KEEP_RULES_UNCHANGED_RE.test(normalized) || asksForActiveRules(normalized)) {
    return null;
  }

  if (REPORT_ONLY_SCOPE_RE.test(normalized)) {
    if (!REPORT_STYLE_CUE_RE.test(normalized)) return null;
    const stripped = trimmed.replace(REPORT_ONLY_PREFIX_RE, '').trim();
    return { scope: 'report', text: stripped.length >= 2 ? stripped : trimmed };
  }

  const cleanLastReportRule = (lastReportRule ?? '').trim();
  if (
    cleanLastReportRule &&
    GLOBAL_SCOPE_RE.test(normalized) &&
    PROMOTE_REF_RE.test(normalized) &&
    PROMOTE_VERB_RE.test(normalized)
  ) {
    return { scope: 'global', text: cleanLastReportRule, promotedFromReport: true };
  }

  if (GLOBAL_RULE_INTENT_RE.test(normalized)) {
    return { scope: 'global', text: trimmed };
  }

  return null;
}
export type ProposalFollowupAction =
  | { kind: 'apply'; index: number }
  | { kind: 'undo' };

const ORDINAL_PATTERNS: ReadonlyArray<readonly [number, RegExp]> = [
  [0, /(?:첫째|첫\s*번째|1\s*(?:번째|번))/],
  [1, /(?:둘째|두\s*번째|2\s*(?:번째|번))/],
  [2, /(?:셋째|세\s*번째|3\s*(?:번째|번))/],
  [3, /(?:넷째|네\s*번째|4\s*(?:번째|번))/],
  [4, /(?:다섯째|다섯\s*번째|5\s*(?:번째|번))/],
];

/** Recognizes a chat command that targets an existing visible proposal. */
export function parseProposalFollowup(text: string): ProposalFollowupAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const undoFirst = /(?:아까|방금|직전|마지막|조금\s*전)[^.\n]{0,30}(?:되돌|취소|원래)/;
  const undoLast = /(?:되돌|취소|원래)[^.\n]{0,30}(?:아까|방금|직전|마지막|조금\s*전)/;
  if (undoFirst.test(normalized) || undoLast.test(normalized)) {
    return { kind: 'undo' };
  }

  if (!/(적용|반영)/.test(normalized) || /(모두|전부|한꺼번에)/.test(normalized)) {
    return null;
  }
  const ordinal = ORDINAL_PATTERNS.find(([, pattern]) => pattern.test(normalized));
  return ordinal ? { kind: 'apply', index: ordinal[0] } : null;
}
