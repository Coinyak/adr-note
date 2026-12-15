import type {
  ChatAppliedChangeContext,
  ChatContextAction,
  ChatStructuredContext,
  ChatThread,
} from '../../types/adr';

/**
 * A prior applied change is only visible to the same document and conversation
 * branch. Edited requests start a new branch, so they never inherit it.
 */
export function visibleChatAppliedChange(
  change: ChatAppliedChangeContext | null | undefined,
  params: { caseId: string; threadId?: string; edited?: boolean },
): ChatAppliedChangeContext | undefined {
  if (!change || change.caseId !== params.caseId || params.edited) return undefined;
  if (change.threadId && change.threadId !== params.threadId) return undefined;
  return change;
}

export interface ChatContextPlan {
  primaryAction: ChatContextAction;
  secondaryActions: ChatContextAction[];
  editScope: 'none' | 'selection' | 'document' | 'proposal';
  usesSelection: boolean;
  usesAppliedChange: boolean;
  referencesPreviousTurn: boolean;
  referencedDrug?: string;
  excludedDrugs: string[];
  excludedConditions: string[];
  answerMode: 'answer' | 'edit' | 'review' | 'action';
  mentionedDrugs: string[];
  mentionedConditions: string[];
}

type ContextSignal = RegExp;

/**
 * These patterns describe grammatical roles in follow-up requests, not the nine
 * acceptance examples. Exact phrases stay in tests only.
 */
const REASONING_SIGNAL: ContextSignal =
  /(?:왜|근거|이유|어떻게.*판단|판단.*근거|왜.*등급|왜.*평가)/;
const PREVIOUS_REFERENCE_SIGNAL: ContextSignal =
  /(?:아까|직전|앞서|이전|방금|마지막|조금\s*전|그\s*전에)/;
const CHANGE_REFERENCE_SIGNAL: ContextSignal =
  /(?:수정|변경|적용|제안|작업|처리)/;
const DRUG_TOPIC_SIGNAL: ContextSignal = /(?:약|약물|의약품|성분|투약)/;
const CONDITION_TOPIC_SIGNAL: ContextSignal =
  /(?:조건|질환|기저|병력|원인|감별|상황|전제)/;
const EXCLUSION_SIGNAL: ContextSignal =
  /(?:빼|제외|제외해|고려하지|반영하지|말고|없다고|아니라고)/;
const ALTERNATIVE_SIGNAL: ContextSignal =
  /(?:다른|다른\s*약|대안|대체|그럼|가능성|원인.*가능)/;
const STYLE_ONLY_SIGNAL: ContextSignal =
  /(?:내용|사실|의미|판정|등급).{0,18}(?:그대로|유지|바꾸지|변경하지)|(?:문체|표현|읽기\s*편|가독성|다듬|정리).{0,18}(?:만|만 해|만해)/;
const HUMANIZE_SIGNAL: ContextSignal =
  /(?:AI|인공지능|기계|자연스럽지|어색|사람|사람이\s*쓴|AI가\s*쓴|AI처럼)/i;
const SELECTION_SIGNAL: ContextSignal =
  /(?:드래그|선택|선택한|선택\s*영역|부분만|이\s*부분|여기만|이\s*문장)/;
const REQUEST_ACTION_SIGNAL: ContextSignal =
  /(?:적용|반영|수정|다시|확인|분석|설명|정리|검토|비교|요약|봐\s*줘|봐줘|줘|처리|돌려|취소|빼|제외)/;

const ORDINAL_INDEXES: ReadonlyArray<readonly [number, RegExp]> = [
  [0, /(?:첫째|첫\s*번째|1\s*(?:번째|번))/],
  [1, /(?:둘째|두\s*번째|2\s*(?:번째|번))/],
  [2, /(?:셋째|세\s*번째|3\s*(?:번째|번))/],
  [3, /(?:넷째|네\s*번째|4\s*(?:번째|번))/],
  [4, /(?:다섯째|다섯\s*번째|5\s*(?:번째|번))/],
];

function normalized(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function hasOrdinalApply(text: string): boolean {
  return ORDINAL_INDEXES.some(([, pattern]) => pattern.test(text));
}

function hasUndoCue(text: string): boolean {
  const undo = /(?:되돌|취소|원래|롤백|복구|undo|돌려)/i;
  return undo.test(text) && PREVIOUS_REFERENCE_SIGNAL.test(text);
}

function classify(text: string, context: ChatStructuredContext): ChatContextAction {
  const t = normalized(text);
  if (hasUndoCue(t) && context.lastAppliedChange) return 'undo_last_change';
  if (hasOrdinalApply(t) && /(?:적용|반영)/.test(t)) return 'apply_ordinal';
  if (context.selection?.text.trim() && SELECTION_SIGNAL.test(t) && REQUEST_ACTION_SIGNAL.test(t)) {
    return 'selected_scope';
  }
  if (REASONING_SIGNAL.test(t) && !CHANGE_REFERENCE_SIGNAL.test(t)) return 'explain_reasoning';
  if (
    PREVIOUS_REFERENCE_SIGNAL.test(t) &&
    DRUG_TOPIC_SIGNAL.test(t) &&
    EXCLUSION_SIGNAL.test(t) &&
    !CONDITION_TOPIC_SIGNAL.test(t)
  ) return 'previous_drug';
  if (PREVIOUS_REFERENCE_SIGNAL.test(t) && CONDITION_TOPIC_SIGNAL.test(t) && EXCLUSION_SIGNAL.test(t)) {
    return 'exclude_condition';
  }
  if (ALTERNATIVE_SIGNAL.test(t) && DRUG_TOPIC_SIGNAL.test(t)) return 'alternative_drug';
  if (HUMANIZE_SIGNAL.test(t) && /(?:문장|글|표현|문체)/.test(t)) return 'humanize';
  if (STYLE_ONLY_SIGNAL.test(t)) return 'style_only';
  return 'general';
}

function planChatContextFromStructuredState(
  text: string,
  context: ChatStructuredContext,
): ChatContextPlan | null {
  if (!context.selection?.text.trim() && !context.lastAppliedChange) return null;
  const t = normalized(text);
  const previousRef = PREVIOUS_REFERENCE_SIGNAL.test(t);
  const undo = /(?:되돌|취소|원래|롤백|복구|undo|돌려)/i.test(t);
  const selectionOnly = SELECTION_SIGNAL.test(t) && REQUEST_ACTION_SIGNAL.test(t);
  if (context.selection?.text.trim() && selectionOnly) {
    return {
      primaryAction: 'selected_scope', secondaryActions: [], editScope: 'selection',
      usesSelection: true, usesAppliedChange: false, referencesPreviousTurn: previousRef,
      excludedDrugs: [], excludedConditions: [], answerMode: 'edit',
      mentionedDrugs: context.mentionedDrugs, mentionedConditions: context.mentionedConditions,
    };
  }
  if (context.lastAppliedChange && previousRef && undo) {
    return {
      primaryAction: 'undo_last_change', secondaryActions: [], editScope: 'proposal',
      usesSelection: false, usesAppliedChange: true, referencesPreviousTurn: true,
      excludedDrugs: [], excludedConditions: [], answerMode: 'action',
      mentionedDrugs: context.mentionedDrugs, mentionedConditions: context.mentionedConditions,
    };
  }
  return null;
}

/** 문장에 흔히 섞이는 영단어를 약물명으로 오인하지 않기 위한 최소 목록. */
const LATIN_NON_DRUG_WORDS = new Set([
  'the', 'this', 'that', 'these', 'those', 'and', 'but', 'for', 'from', 'with', 'without',
  'summary', 'please', 'report', 'patient', 'data', 'result', 'results', 'question', 'answer',
  'note', 'notes', 'test', 'tests', 'drug', 'drugs', 'dose', 'doses', 'hello', 'hi', 'okay',
  'check', 'review', 'edit', 'detail', 'details', 'opinion', 'meddra', 'adverse', 'reaction',
  'reactions', 'case', 'clinical', 'history', 'today', 'yesterday', 'yes', 'no', 'good', 'bad',
  'certain', 'probable', 'possible', 'unlikely', 'conditional', 'unassessable', 'naranjo',
  'who', 'umc', 'ctcae', 'sae', 'llt', 'pt', 'kpic', 'emr', 'adr', 'json', 'ai',
]);

const LATIN_DRUG_SUFFIX_RE =
  /(?:mab|nib|mycin|micin|cillin|cycline|prazole|tidine|sartan|pril|olol|dipine|statin|azepam|azolam|oxetine|triptan|gliptin|gliflozin|parin|vir|platin|rubicin|taxel|salazine|sulfone)$/i;

function isLikelyLatinDrug(value: string): boolean {
  const token = value.trim();
  if (token.length < 3 || token.length > 40) return false;
  const words = token.split(/\s+/);
  if (words.length > 3) return false;
  const head = words[0];
  if (LATIN_NON_DRUG_WORDS.has(head.toLowerCase())) return false;
  if (LATIN_DRUG_SUFFIX_RE.test(head.replace(/[),.;\]]+$/, ''))) return true;
  // 용량·횟수 단위가 붙거나 제품명처럼 대문자로 시작하는 단어만 후보로 본다.
  if (/\d/.test(token) || /\b(?:mg|mcg|g|ml|iu|tab|cap|정|캡슐|주)\b/i.test(token)) return true;
  return /^[A-Z][a-z]+(?:[A-Z][a-z]+)?$/.test(head);
}

function mentionedEntities(messages: ChatThread['messages'] = [], current: string): {
  drugs: string[];
  conditions: string[];
} {
  const text = [current, ...messages.map((message) => message.text)].join('\n');
  const drugs = new Set<string>();
  const conditions = new Set<string>();
  const pushDrug = (raw: string) => {
    const value = raw.replace(/^[\s:：]+|[\s,.;:]+$/g, '').trim();
    if (value.length >= 2 && value.length <= 40) drugs.add(value);
  };
  for (const match of text.matchAll(/(?:합성약|가상약)\s*([A-Za-z0-9-]{1,})/g)) {
    pushDrug(`합성약 ${match[1].trim()}`.trim());
  }
  for (const match of text.matchAll(/(?:약물|성분|약)\s*[:：]\s*([가-힣A-Za-z0-9 -]{2,24})/g)) {
    pushDrug(match[1]);
  }
  for (const match of text.matchAll(/\b([A-Za-z][A-Za-z0-9-]{2,})\b/g)) {
    if (isLikelyLatinDrug(match[1])) pushDrug(match[1]);
  }
  const conditionPatterns = [
    /(?:신장기능|간기능|고혈압|저혈압|신부전|간부전|당뇨|천식|알레르기|기저질환|조건)[^.\n]{0,24}/g,
  ];
  for (const pattern of conditionPatterns) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0].trim();
      if (value.length >= 2 && value.length <= 48) conditions.add(value);
    }
  }
  return { drugs: [...drugs], conditions: [...conditions] };
}

function previousDrug(context: ChatStructuredContext): string | undefined {
  const drugs = context.mentionedDrugs.filter(Boolean);
  return drugs.length > 1 ? drugs[drugs.length - 2] : drugs[0];
}

export function planChatContext(params: {
  text: string;
  context: ChatStructuredContext;
  messages?: ChatThread['messages'];
}): ChatContextPlan {
  const { text, context, messages = [] } = params;
  const structuredPlan = planChatContextFromStructuredState(text, context);
  if (structuredPlan && structuredPlan.primaryAction !== 'selected_scope') return structuredPlan;
  const primaryAction = structuredPlan?.primaryAction ?? classify(text, context);
  const mentions = mentionedEntities(messages, text);
  const mentionedDrugs = Array.from(new Set([...context.mentionedDrugs, ...mentions.drugs]));
  const mentionedConditions = Array.from(new Set([...context.mentionedConditions, ...mentions.conditions]));
  const enrichedContext: ChatStructuredContext = {
    ...context,
    mentionedDrugs,
    mentionedConditions,
  };
  const changeIntent = Boolean(context.lastAppliedChange && PREVIOUS_REFERENCE_SIGNAL.test(text));
  const usesSelection = primaryAction === 'selected_scope';
  const usesAppliedChange =
    primaryAction === 'undo_last_change' || primaryAction === 'apply_ordinal' || changeIntent;
  const secondaryActions: ChatContextAction[] = [];
  if (primaryAction === 'humanize' && !usesSelection && enrichedContext.selection?.text) {
    secondaryActions.push('selected_scope');
  }
  if (primaryAction === 'explain_reasoning' && enrichedContext.lastAppliedChange) {
    secondaryActions.push('undo_last_change');
  }
  const previous = previousDrug(enrichedContext);
  return {
    primaryAction,
    secondaryActions,
    editScope:
      primaryAction === 'apply_ordinal' || primaryAction === 'undo_last_change'
        ? 'proposal'
        : primaryAction === 'selected_scope'
          ? 'selection'
          : primaryAction === 'style_only' || primaryAction === 'humanize'
            ? 'selection'
            : 'none',
    usesSelection,
    usesAppliedChange,
    referencesPreviousTurn: PREVIOUS_REFERENCE_SIGNAL.test(text),
    ...(previous ? { referencedDrug: previous } : {}),
    excludedDrugs: primaryAction === 'previous_drug' && previous ? [previous] : [],
    excludedConditions:
      primaryAction === 'exclude_condition' && enrichedContext.mentionedConditions.length > 0
        ? [enrichedContext.mentionedConditions[enrichedContext.mentionedConditions.length - 1]]
        : [],
    mentionedDrugs,
    mentionedConditions,
    answerMode:
      primaryAction === 'explain_reasoning' || primaryAction === 'alternative_drug'
        ? 'answer'
        : primaryAction === 'apply_ordinal' || primaryAction === 'undo_last_change'
          ? 'action'
          : primaryAction === 'selected_scope' || primaryAction === 'style_only' || primaryAction === 'humanize'
            ? 'edit'
            : primaryAction === 'general'
              ? 'answer'
              : 'answer',
  };
}

export function formatChatContextBlock(context: ChatStructuredContext, plan: ChatContextPlan): string {  const selection = context.selection
    ? [
        `선택 영역(${context.selection.source}): ${context.selection.text}`,
        `선택 위치: ${context.selection.start ?? '?'}~${context.selection.end ?? '?'}`,
      ].join('\n')
    : '선택 영역: 없음';
  const applied = context.lastAppliedChange
    ? [
        `직전 AI 수정: ${context.lastAppliedChange.label}`,
        `변경 전: ${context.lastAppliedChange.summaryBefore}`,
        `변경 후: ${context.lastAppliedChange.summaryAfter}`,
        `되돌리기 가능: ${context.lastAppliedChange.undoAvailable ? '예' : '아니오'}`,
      ].join('\n')
    : '직전 AI 수정: 없음';
  const doc = context.document
    ? `현재 문서: ${context.document.title || '(제목 없음)'} · 단계 ${context.document.stage} · 본문 ${context.document.detailLength}자 · 의심약 ${context.document.suspectCount} · 이상반응 ${context.document.adrCount} · 병용약 ${context.document.concomCount}${context.document.reviewStale ? ' · 리뷰 후 변경됨' : ''}`
    : '현재 문서: 제공되지 않음';
  return [
    '[구조화된 대화 맥락]',
    `주요 의도: ${plan.primaryAction}`,
    `편집 범위: ${plan.editScope}`,
    `이전 대화 참조: ${plan.referencesPreviousTurn ? '예' : '아니오'}`,
    selection,
    `직전 언급 약물: ${context.mentionedDrugs.length ? context.mentionedDrugs.join(', ') : '없음'}`,
    `직전 언급 조건: ${context.mentionedConditions.length ? context.mentionedConditions.join(', ') : '없음'}`,
    applied,
    doc,
    '[맥락 사용 원칙]',
    '- 사용자가 선택한 영역만 다시 보라는 요청이면 그 범위를 우선하고, 문서 전체를 다시 쓰지 않는다.',
    '- 이전 약물·조건을 참조하면 위에 나열된 대화에서 실제로 언급된 후보만 사용한다. 원문에 없는 약이나 사실을 만들지 않는다.',
    '- 되돌리기 요청은 직전 AI 수정 기록이 있고 되돌리기 가능할 때만 실행하며, 대상이 달라졌으면 적용하지 않고 이유를 말한다.',
    '- 문체만 다듬으라는 요청에서는 약물·용량·날짜·인과성 등급·불확실성을 바꾸지 않는다.',
  ].join('\n');
}

/** Attach the structured context to prompts that return before common assembly. */
export function withChatContext(
  base: string,
  context: ChatStructuredContext,
  plan: ChatContextPlan,
): string {
  return [base, formatChatContextBlock(context, plan)].filter(Boolean).join('\n\n');
}

export function formatChatHistoryWithContext(history: string, context: ChatStructuredContext, plan: ChatContextPlan): string {
  return [history, formatChatContextBlock(context, plan)].filter(Boolean).join('\n\n');
}
