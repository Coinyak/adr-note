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

const QUOTED_SPAN_RE = /“([^”]*)”|"([^"\n]*)"|‘([^’]*)’|'([^'\n]*)'/g;
const REQUEST_ENDING_RE =
  /(?:줘|주세요|주십시오|주실래요|줄래요|줄래|주라|하라|해라|하세요|하십시오|바랍니다|바래요|부탁해요|부탁합니다)\s*[.!?]?\s*$/;
const INTERROGATIVE_CUE_RE =
  /(?:뭐가|뭐야|뭔가|왜|어째서|어떻게|어떻(?:게|다|지|면|나|습니까|죠|까)|좋을까|나을까|괜찮을까|될까|할까|있을까|없을까|인가요|궁금|고민|상담|조언|어때|어떨까|좋을\s*것\s*같|나을\s*것\s*같|괜찮을\s*것\s*같)/;
/** 질문에도 규칙 내용에도 쓰는 말. 문장이 작성 지시로 끝나지 않을 때만 질문 단서로 본다. */
const AMBIGUOUS_CUE_RE =
  /(?:어떤|무슨|무엇|장단점|문제점|인가|인지|하는지|한지|됐는지|되는지|필요한지|가능한지|차이|비교|의견|생각|추천|효과|영향|주의할\s*점)/;
const SECTION_NAME_RE = /(?:검토|종합|평가|전문가)\s*의견(?:란|서)?/g;
const DIRECTIVE_ENDING_RE =
  /(?:(?<!생각|추천|비교|설명|필요)해|하라|할\s*것|쓸\s*것|말\s*것|한다|쓴다|않는다|하기|쓰기|써|작성|적용|추가|저장|등록|사용|유지|금지|통일|생략|제외|표기|기재|정리|요약|[가-힣]게|이내로?|이하로?|[문체말식]로)\s*[.!]?\s*$/;
/** 규칙 자체가 적절한지 묻는 말. '알려줘'로 끝나도 저장 명령이 아니다. */
const RULE_EVALUATION_REQUEST_RE =
  /(?:어떨지|어떤지|나은지|나을지|좋은지|좋을지|괜찮은지|괜찮을지|(?:장단점|문제점?|단점|장점)(?:을|를|이|가|은|는)?\s*(?:있는지|뭔지|무엇인지)?|(?:추가|등록|저장|적용|변경|설정)(?:하는|할)?\s*방법(?:을|이)?)\s*(?:좀\s*)?(?:알려|설명|말해|가르쳐|조언|봐|검토)/;
/** '간결체로 바꾸면 왜 충돌나는지 알려주세요'처럼 규칙을 넣었을 때의 결과를 묻는 말. */
const RULE_CONSEQUENCE_QUESTION_RE =
  /(?:넣으|바꾸|(?:추가|적용|변경|저장|등록)하|(?:로|을|를)\s*하)면\s[^.?？]*(?:왜|어떤|무슨|어떻게)[^.?？]*(?:알려|설명|말해|가르쳐|조언)/;
const INTERROGATIVE_ENDING_RE = /(?:까|나요|는가|은가|나|니|는지|은지|을지|ㄹ지|죠|어때|어떨까|있을까|없을까)\s*[?？.!]?\s*$/;

/** 질문·상담·가상 검토 요청은 규칙 저장 명령이 아니다. */
export function isChatRuleQuestionOrConsultation(text: string): boolean {
  // 출력할 문구로 인용한 "확인했나요?"의 물음표는 바깥 지시의 의도가 아니다.
  const normalized = text.replace(QUOTED_SPAN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (RULE_EVALUATION_REQUEST_RE.test(normalized) || RULE_CONSEQUENCE_QUESTION_RE.test(normalized)) return true;
  // '추가할까요? 조언해 주세요'처럼 앞 문장이 질문이면 뒤의 요청은 답을 달라는 말이다.
  if (/[?？]\s*\S/.test(normalized)) return true;
  if (REQUEST_ENDING_RE.test(normalized)) return false;
  if (/[?？]/.test(normalized)) return true;
  const withoutSectionNames = normalized.replace(SECTION_NAME_RE, '');
  if (INTERROGATIVE_CUE_RE.test(withoutSectionNames)) return true;
  if (DIRECTIVE_ENDING_RE.test(normalized)) return false;
  if (AMBIGUOUS_CUE_RE.test(withoutSectionNames)) return true;
  return INTERROGATIVE_ENDING_RE.test(normalized);
}

const SAVE_ACTION_NEGATION_RE =
  /(?:저장|추가|등록|적용|반영|설정|변경)(?:을|를|은|는|도|만)?\s*(?:하지(?:는|도)?\s*(?:마|말|않)|하지마|말지|말고|말아|안\s*(?:돼|되|해|할)|필요\s*없|금지)|(?:바꾸|고치|넣)지\s*(?:마|말|않)|(?:취소|그만|보류)(?:해|해줘|해주세요)?\s*[.!]?$/;

/** '모든 보고서에서 글머리 번호는 추가하지 마'처럼 보고서에 무엇을 넣지 말라는 규칙 내용. */
const CONTENT_PROHIBITION_RE =
  /(?:보고서|문서|검토\s*의견|상세\s*내용|본문)[^.]*[가-힣A-Za-z](?:은|는|을|를)\s*(?:추가|적용|반영|변경|바꾸|고치|넣)(?:을|를|은|는|도|만)?\s*(?:하지\s*(?:마|말|않)|하지마|지\s*(?:마|말|않))/;
const RULE_OBJECT_RE = /(?:(?:이|그|위|방금)\s*(?:내용|것|건|방식)|규칙|지침|설정|스타일|저장|등록|존댓말|반말|간결체|보고체|문체)/;

function isContentProhibition(normalized: string): boolean {
  return CONTENT_PROHIBITION_RE.test(normalized) && !RULE_OBJECT_RE.test(normalized);
}

/** 저장·적용·추가를 부정하거나 취소하는 발화는 설정을 바꾸지 않는다. */
export function isChatRuleSaveNegation(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  if (isContentProhibition(normalized)) return false;
  return SAVE_ACTION_NEGATION_RE.test(normalized);
}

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
  if (isContentProhibition(normalized)) return false;
  if (isChatRuleSaveNegation(normalized)) return true;
  return (
    /^(?:아니(?:야|에요|에|오)?|취소|그만|보류|됐어|안\s*돼|하지\s*마|저장\s*마|멈춰|취소해|취소해줘)[.!?~]*$/.test(normalized) ||
    /(?:저장|등록|적용)\s*(?:하지\s*마|하지\s*말|하지마|말아|보류|취소)/.test(normalized)
  );
}

/** '방금 공통 규칙 저장을 취소해줘'처럼 규칙 저장을 직접 가리킨 취소. 문서 제안 되돌리기보다 먼저 처리한다. */
export function isExplicitRuleConfirmCancel(text: string): boolean {
  return /(?:규칙|지침|설정)/.test(text) && isRuleConfirmCancelCommand(text);
}
