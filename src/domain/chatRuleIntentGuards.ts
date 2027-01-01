export type InProgressScopeNarrow = {
  action: 'skip_literature';
  label: string;
};

const SCOPE_NARROW_TARGET_RE = /(?:문헌|논문|pubmed|europe\s*pmc|근거\s*조회|문헌\s*조회|문헌\s*검색|레퍼런스)/i;
const SCOPE_NARROW_EXCLUDE_RE = /(?:빼|제외|건너뛰|스킵|skip|중단|그만|없이|안\s*해도|생략|하지\s*마|하지마|말고)/i;
const SCOPE_NARROW_QUESTION_RE = /(?:뭐야|찾아\s*줘|조회해\s*줘|검색해\s*줘|포함해)/;

/**
 * Recognizes a short mid-flight instruction that narrows active work scope (e.g., skipping literature).
 */
export function parseInProgressScopeNarrow(text: string): InProgressScopeNarrow | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 120) return null;
  if (SCOPE_NARROW_QUESTION_RE.test(normalized)) return null;
  if (SCOPE_NARROW_TARGET_RE.test(normalized) && SCOPE_NARROW_EXCLUDE_RE.test(normalized)) {
    return { action: 'skip_literature', label: '문헌 조회 제외' };
  }
  return null;
}

const QUOTED_SPAN_RE = /“[^”]*”|"[^"\n]*"|‘[^’]*’|'[^'\n]*'/g;
export function withoutRuleQuotes(text: string): string {
  return text.replace(QUOTED_SPAN_RE, ' ');
}

/** '써줄래?'처럼 물음표로 끝나는 부탁은 질문이 아니다. */
const POLITE_REQUEST_ENDING_RE = /(?:줄래요?|주실래요|주시겠어요)\s*[?？]\s*$/;

/**
 * 물음표로 물은 말만 질문으로 본다. 물음표 없는 질문은 문장으로 추측하지 않는다.
 * 규칙으로 오인되면 카드의 '답변받기'로 되돌린다. 인용한 문구의 물음표는 제외한다.
 */
export function isRuleQuestion(text: string): boolean {
  return /[?？]/.test(withoutRuleQuotes(text).replace(POLITE_REQUEST_ENDING_RE, ''));
}

/** 저장·등록이나 규칙·설정 자체를 거부·취소하는 말. */
const RULE_SAVE_REFUSAL_RE =
  /(?:저장|등록|규칙|지침|설정)(?:으로|에)?[은는을를도]?\s*(?:(?:추가|적용|반영|변경)[은는을를도]?\s*)?(?:하지(?:는|도)?\s*(?:마|말|않)|취소)/;
const SHORT_CANCEL_RE =
  /^(?:아니(?:야|에요|오)?|취소(?:해|해줘|해주세요)?|그만|보류|됐어|안\s*돼|하지\s*마|멈춰)[.!?~]*$/;

export function isRuleSaveRefusal(text: string): boolean {
  // 취소하면 어떻게 되는지 물은 말은 취소가 아니다.
  return RULE_SAVE_REFUSAL_RE.test(text) && !isRuleQuestion(text);
}

/** 대기 중인 공통 규칙 저장 카드를 취소하는 말. */
export function isRuleConfirmCancelCommand(text: string): boolean {
  return SHORT_CANCEL_RE.test(text.trim()) || isRuleSaveRefusal(text);
}

/** '방금 공통 규칙 저장을 취소해줘'처럼 규칙 저장을 직접 가리킨 취소. 문서 제안 되돌리기보다 먼저 처리한다. */
export function isExplicitRuleConfirmCancel(text: string): boolean {
  return /(?:규칙|지침|설정)/.test(text) && isRuleSaveRefusal(text);
}
