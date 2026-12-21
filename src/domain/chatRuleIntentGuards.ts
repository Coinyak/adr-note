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

const REQUEST_ENDING_RE =
  /(?:줘|주세요|주십시오|주실래요|줄래요|줄래|주라|하라|해라|하세요|하십시오|바랍니다|바래요|부탁해요|부탁합니다)\s*[.!?]?\s*$/;
const INTERROGATIVE_CUE_RE =
  /(?:어떤|무슨|뭐가|뭐야|뭔가|무엇|왜|어째서|어떻게|어떻(?:게|다|지|면|나|습니까|죠|까)|장단점|문제점|좋을까|나을까|괜찮을까|될까|할까|있을까|없을까|인가요|인가|인지|하는지|한지|됐는지|되는지|필요한지|가능한지|차이|비교|의견|생각|추천|효과|영향|주의할\s*점|궁금|고민|상담|조언|어때|어떨까|좋을\s*것\s*같|나을\s*것\s*같|괜찮을\s*것\s*같)/;
const INTERROGATIVE_ENDING_RE = /(?:까|나요|는가|은가|나|니|는지|은지|을지|ㄹ지|죠|어때|어떨까|있을까|없을까)\s*[?？.!]?\s*$/;

/** 질문·상담·가상 검토 요청은 규칙 저장 명령이 아니다. */
export function isChatRuleQuestionOrConsultation(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (REQUEST_ENDING_RE.test(normalized)) return false;
  if (/[?？]/.test(normalized)) return true;
  if (INTERROGATIVE_CUE_RE.test(normalized)) return true;
  return INTERROGATIVE_ENDING_RE.test(normalized);
}

const SAVE_ACTION_NEGATION_RE =
  /(?:저장|추가|등록|적용|반영|설정|변경)(?:을|를|은|는|도|만)?\s*(?:하지(?:는|도)?\s*(?:마|말|않)|하지마|말지|말고|말아|안\s*(?:돼|되|해|할)|필요\s*없|금지)|(?:바꾸|고치|넣)지\s*(?:마|말|않)|(?:취소|그만|보류)(?:해|해줘|해주세요)?\s*[.!]?$/;

/** 저장·적용·추가를 부정하거나 취소하는 발화는 설정을 바꾸지 않는다. */
export function isChatRuleSaveNegation(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  return SAVE_ACTION_NEGATION_RE.test(normalized);
}

const QUOTED_SPAN_RE = /“([^”]*)”|"([^"\n]*)"|‘([^’]*)’|'([^'\n]*)'/g;
const QUOTED_RULE_COMMAND_RE =
  /(?:(?:앞으로|모든\s*(?:보고서|문서|사례)|공통)[^.]*(?:존댓말|반말|문체|규칙|지침|스타일|작성|써|적용|추가|저장|하지\s*마|말고))|(?:(?:존댓말|반말|문체|규칙|지침|스타일)[^.]{0,20}(?:작성해|써줘|쓰지\s*마|하지\s*마|적용해|추가해|저장해|해줘))/;

/** 따옴표 안에 인용된 규칙 명령은 실제 저장 지시로 처리하지 않는다. */
export function hasQuotedChatRuleDirective(text: string): boolean {
  const quoted: string[] = [];
  for (const match of text.matchAll(QUOTED_SPAN_RE)) {
    quoted.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? '');
  }
  if (!quoted.some((inner) => QUOTED_RULE_COMMAND_RE.test(inner))) return false;
  const outside = text.replace(QUOTED_SPAN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!outside) return true;
  return !/(?:앞으로|모든\s*(?:보고서|문서|사례))[^.]*(?:작성해|써|적용해|추가해|저장해|해줘|하지\s*마|말고)/.test(outside);
}

/** 대기 중인 공통 규칙 저장 제안을 취소하는 짧은 발화인지 판정한다. */
export function isRuleConfirmCancelCommand(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 80) return false;
  if (isChatRuleSaveNegation(normalized)) return true;
  return (
    /^(?:아니(?:야|에요|에|오)?|취소|그만|보류|됐어|안\s*돼|하지\s*마|저장\s*마|멈춰|취소해|취소해줘)[.!?~]*$/.test(normalized) ||
    /(?:저장|추가|등록|적용|반영)\s*(?:하지\s*마|하지\s*말|하지마|말아|보류|취소)/.test(normalized)
  );
}
