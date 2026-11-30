import type { AdrCase, CustomRule } from '../types/adr';

export interface LocalChatAction {
  reply: string;
  meta: string;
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

function ruleListReply(rules: CustomRule[]): string {
  const active = rules.filter((rule) => rule.enabled);
  if (active.length === 0) {
    return '현재 활성 작성 규칙이 없어요. 공통 규칙을 추가하려면 “앞으로 모든 보고서에서 …”라고 말해 주세요.';
  }
  const inactiveCount = rules.length - active.length;
  const lines = active.map((rule, index) => `${index + 1}. ${rule.text}`);
  return [
    `현재 활성 작성 규칙은 ${active.length}건이에요.`,
    ...(inactiveCount > 0 ? [`비활성 규칙 ${inactiveCount}건은 제외했어요.`] : []),
    '',
    ...lines,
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
): LocalChatAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  if (asksForBlankFields(normalized)) {
    return { reply: blankFieldsReply(curCase), meta: '빈칸 확인' };
  }
  if (asksForActiveRules(normalized)) {
    return { reply: ruleListReply(rules), meta: '작성 규칙' };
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
