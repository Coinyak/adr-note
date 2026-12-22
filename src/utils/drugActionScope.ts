type MentionsTarget = (text: string) => boolean;

const ACTION_CLAUSE_BOUND_RE = /[.!?。\n,;]/;
const ACTION_SCOPE_BREAK_RE =
  /[.!?。\n,;]|(?:했고|였고|이고|하고|했다가|였다가|하다가|발생해|발생하여|되어|되어서|해서|하여|다가|고서|면서|후|뒤|때|면|며|중|지만|으나)\s+/g;
/** 약 이름 대신 쓰는 일반 명사. 비교약·병용약처럼 다른 약을 가리키는 말은 넣지 않는다. */
const GENERIC_DRUG_NOUN_RE =
  /^(?:복용|투약|투여|처방|복용량|투여량|용량|용법|복약|(?:의심|원인|해당|관련|유발|동|본|이|그|상기|위)?(?:약|약물|약제|의약품|제제))$/;
const ACTOR_NOUN_RE = /^(?:환자|본인|보호자|주치의|담당의|의사|의료진|약사|간호사)$/;
const TOPIC_OR_OBJECT_PARTICLE_RE = /(?:만을|만|을|를|은|는|이|가|의|도|께서)$/;
/** 조치의 목적어가 될 수 없는 시점·장소·방법 표현. */
const ADJUNCT_TOKEN_RE =
  /(?:후|뒤|이후|즉시|바로|당장|시|때|경우|중|에도|부터|까지|에서|에게|에|으로|로|실제로|결국|최종적|다시|스스로|자의|임의|자진|모두|전부|함께|동시|완전히|우선|일단|조기|금일|당일|익일)$/;
/** '발진이 심해 바로 중단'처럼 앞 서술어가 끝난 자리. 그 앞의 명사는 조치의 목적어가 아니다. */
const CONNECTIVE_PREDICATE_RE =
  /(?:해|하여|되어|돼|(?:있|없|같|싶|아|어|려|쳐|겨|져|워|여|해|와|나)서|(?:있|없|같|싶)어|[하되지나]고|며|면서|지만|으나|는데|하자|되자)$/;
const DOSE_TOKEN_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|%|units?|정|캡슐|tab|tabs|cap|caps|inj|iv|po|sc|im|er|sr|xr|cr|dr|la))$/i;
const TIME_TOKEN_RE = /^\d+(?:[.,]\d+)?(?:일|시간|주|개월|년|월|째|회|번)?(?:째)?$/;
const LIST_STATE_RE = /(?:유지|계속|지속|복용|투여|투약|호전|회복|발생|발진|중단|중지|[다음함됨고며])$/;
const CONTINUED_USE_RE =
  /(?:계속|지속)(?:적으로|해서|하여)?\s*(?:복용|투여|투약|사용)|(?:복용|투여|투약|사용)(?:을|를)?\s*(?:계속|지속|유지)|유지(?=\s*(?:$|함|했|하|중|됨|되))/g;
const COMPLETED_ACTION_RE =
  /^(?:을|를)?\s*(?:하였|했|함|됨|되었|됐|시행|한\s*(?:후|뒤|이후)|하고|후|뒤|이후)/;

function tokensOf(text: string): string[] {
  return text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
}

function dropDoseTokens(tokens: string[]): string[] {
  const rest = [...tokens];
  while (rest.length > 0 && (DOSE_TOKEN_RE.test(rest[rest.length - 1]) || TIME_TOKEN_RE.test(rest[rest.length - 1]))) {
    rest.pop();
  }
  return rest;
}

export interface ActionClause {
  sourceStart: number;
  actionStart: number;
  actionEnd: number;
  clause: string;
}

/** 조치 표현이 들어 있는 절을 찾는다. 정규식이 함께 잡은 앞 공백과 잘린 명사는 조치 위치에서 뺀다. */
export function actionClauseAround(source: string, matchStart: number, matchEnd: number): ActionClause {
  let start = matchStart;
  while (start < matchEnd && /\s/.test(source[start])) start += 1;
  // '원인약제 중단'에서 '약제'만 조치 표현에 잡히면 단어가 잘리므로 명사 전체를 앞쪽 목적어로 돌린다.
  if (start > 0 && /[가-힣]/.test(source[start - 1])) {
    const noun = /^(?:약물|약제|투여|복용)\s*/.exec(source.slice(start, matchEnd));
    if (noun && start + noun[0].length < matchEnd) start += noun[0].length;
  }
  let clauseStart = start;
  while (clauseStart > 0 && !ACTION_CLAUSE_BOUND_RE.test(source[clauseStart - 1])) clauseStart -= 1;
  let clauseEnd = matchEnd;
  while (clauseEnd < source.length && !ACTION_CLAUSE_BOUND_RE.test(source[clauseEnd])) clauseEnd += 1;
  return {
    sourceStart: clauseStart,
    actionStart: start - clauseStart,
    actionEnd: matchEnd - clauseStart,
    clause: source.slice(clauseStart, clauseEnd),
  };
}

/** 조치 표현 바로 앞에서 같은 서술어에 걸리는 부분만 남긴다. */
export function actionScopeBefore(text: string): string {
  let lastBreak = 0;
  for (const match of text.matchAll(ACTION_SCOPE_BREAK_RE)) {
    lastBreak = (match.index ?? 0) + match[0].length;
  }
  return text.slice(lastBreak);
}

/** 조치 절의 문법적 목적어가 대상 약이 아닌 다른 약·대상이면 true. 부사어·행위자는 목적어로 보지 않는다. */
export function hasCompetingActionObject(scopeBefore: string, mentionsTarget: MentionsTarget): boolean {
  const text = scopeBefore.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const exclusion = /(?:이외|외|빼고|제외하고?|대신|말고)(?:에|는)?\s+/.exec(text);
  if (exclusion) {
    if (mentionsTarget(text.slice(0, exclusion.index))) return true;
    if (mentionsTarget(text.slice(exclusion.index + exclusion[0].length))) return false;
  }
  if (mentionsTarget(text)) return false;
  const tokens = tokensOf(text);
  while (tokens.length > 0) {
    const last = tokens[tokens.length - 1];
    if (CONNECTIVE_PREDICATE_RE.test(last)) return false;
    if (DOSE_TOKEN_RE.test(last) || TIME_TOKEN_RE.test(last) || ADJUNCT_TOKEN_RE.test(last)) {
      tokens.pop();
      continue;
    }
    const word = last.replace(/[()[\]]/g, '');
    const noun = word.replace(TOPIC_OR_OBJECT_PARTICLE_RE, '');
    if (!noun || ACTOR_NOUN_RE.test(word) || ACTOR_NOUN_RE.test(noun)) {
      tokens.pop();
      continue;
    }
    return !GENERIC_DRUG_NOUN_RE.test(noun);
  }
  return false;
}

/** 'A를 B로 교체'에서 대상 약이 새로 쓰기 시작한 B인지 확인한다. */
export function isSwitchDestination(action: string, scopeBefore: string, mentionsTarget: MentionsTarget): boolean {
  if (!/(?:변경|교체|전환)$/.test(action.trim())) return false;
  const destination = /(?:^|(?:을|를|에서)\s+)((?:(?!(?:을|를|에서)\s).)+?(?:으로|로))\s*$/.exec(scopeBefore);
  if (!destination) return false;
  return mentionsTarget(destination[1]) && !mentionsTarget(scopeBefore.slice(0, destination.index));
}

/** '합성약 A, 합성약 B 모두 중단'처럼 쉼표로 나열한 목적어에 대상 약이 있는지 확인한다. */
export function isListedActionObject(
  source: string,
  clauseStart: number,
  scopeBefore: string,
  endsWithTarget: MentionsTarget,
): boolean {
  if (source[clauseStart - 1] !== ',' || /(?:은|는)$/.test(scopeBefore.trim())) return false;
  let sentenceStart = clauseStart - 1;
  while (sentenceStart > 0 && !/[.!?。\n;]/.test(source[sentenceStart - 1])) sentenceStart -= 1;
  const items = source.slice(sentenceStart, clauseStart - 1).split(',').reverse();
  for (const item of items) {
    const tokens = dropDoseTokens(tokensOf(item));
    if (tokens.length === 0) return false;
    const phrase = tokens.join(' ');
    if (endsWithTarget(phrase)) return true;
    if (tokens.length > 3 || LIST_STATE_RE.test(phrase)) return false;
  }
  return false;
}

/** 조치를 권유·지시만 하고 대상 약을 계속 쓴 문장인지 확인한다. 이미 끝낸 조치는 뒤의 재투여와 구분한다. */
export function targetUseContinued(
  source: string,
  actionEnd: number,
  mentionsTarget: MentionsTarget,
): boolean {
  const sentence = source.slice(actionEnd).split(/[.!?。\n;]/)[0] ?? '';
  if (COMPLETED_ACTION_RE.test(sentence)) return false;
  for (const match of sentence.matchAll(CONTINUED_USE_RE)) {
    const scope = actionScopeBefore(sentence.slice(0, match.index ?? 0));
    if (!hasCompetingActionObject(scope, mentionsTarget)) return true;
  }
  return false;
}
