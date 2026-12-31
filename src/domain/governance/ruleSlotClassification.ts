export type LayoutValue = 'prose' | 'list';
export type ToneValue = 'concise' | 'polite';
export type LanguageValue = 'en' | 'ko';

const TONE_POLITE_RE = /(?:존댓말|정중|높임|습니다체|합니다체|해요체)/;
const TONE_CONCISE_RE = /(?:간결체|보고체|평서체|한다체|반말|개조식)/;
const TONE_ANY_RE = /(?:존댓말|정중|높임|습니다체|합니다체|해요체|간결체|보고체|평서체|한다체|반말|개조식)/;

const LAYOUT_PROSE_RE = /(?:줄글|문단형?|문단(?:식|으로|로)?|서술형|산문|prose)/i;
const LAYOUT_LIST_RE = /(?:개조식|불릿|목록|글머리|줄\s*바꿈|줄바꿈|리스트|timeline|시간순)/i;
const LAYOUT_ANY_RE = /(?:줄글|문단형?|문단(?:식|으로|로)?|서술형|산문|prose|개조식|불릿|목록|글머리|줄\s*바꿈|줄바꿈|리스트|timeline|시간순)/i;
export const TARGET_RE = /(?:검토\s*의견|의견|상세\s*내용|본문|초안|detail|opinion)/gi;
const TARGET_DETAIL_RE = /(?:상세|본문|초안|detail)/i;
export const RULE_CLAUSE_SPLIT_RE = /(?:[.;\n]+|,\s*|\s+(?:그리고|및|또는)\s+|(?:하고|쓰고|이며|이고|하되|이되|하며)\s+)/;
const CLAUSE_SPLIT_RE = RULE_CLAUSE_SPLIT_RE;

const ENGLISH_LANGUAGE_RE = /(?:영어로|영문으로|in\s+english)/gi;
const KOREAN_LANGUAGE_RE = /(?:한국어로|국문으로|한글로|in\s+korean)/gi;
const LANGUAGE_ANY_RE = /(?:영어로|영문으로|in\s+english|한국어로|국문으로|한글로|in\s+korean)/i;

const NEGATION_AFTER_RE =
  /^(?:[^.\n]{0,16}?)(?:쓰지\s*(?:마|말|않)|쓰지마|사용하지\s*(?:마|말|않)|하지\s*(?:마|말|않)|하지마|말고|금지|말라|않는다|않도록|않아야|빼고|제외|없이|생략)/;

function matchesOf(text: string, re: RegExp): Array<{ index: number; length: number }> {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const global = new RegExp(re.source, flags);
  return Array.from(text.matchAll(global)).map((match) => ({
    index: match.index ?? 0,
    length: match[0].length,
  }));
}

function isKeywordNegated(text: string, index: number, length: number, sameKindRe: RegExp): boolean {
  let rest = text.slice(index + length);
  const next = rest.search(sameKindRe);
  if (next >= 0) rest = rest.slice(0, next);
  rest = rest.slice(0, 24);
  const sentenceEnd = rest.search(/[.?!\n]/);
  if (sentenceEnd >= 0) rest = rest.slice(0, sentenceEnd);
  return NEGATION_AFTER_RE.test(rest);
}

/** 부정된 문체 지시는 반대 값으로 뒤집지 않고 긍정된 값만 판정한다. */
export function classifyToneDirective(clean: string): ToneValue | undefined {
  const polite = matchesOf(clean, TONE_POLITE_RE).filter(
    (match) => !isKeywordNegated(clean, match.index, match.length, TONE_ANY_RE),
  );
  const concise = matchesOf(clean, TONE_CONCISE_RE).filter(
    (match) => !isKeywordNegated(clean, match.index, match.length, TONE_ANY_RE),
  );
  if (polite.length > 0 && concise.length > 0) return 'polite';
  if (concise.length > 0) return 'concise';
  if (polite.length > 0) return 'polite';
  return undefined;
}

/** `정중한 문단형`·`제외한 문단`의 `한`은 앞말의 끝이므로 세지 않는다. */
const ONE_PARAGRAPH_RE = /(?<![가-힣])한\s*문단/;
const SHORTER_RE = /(?:\d+\s*(?:문장|자|줄)\s*(?:이내|이하|내외|로\s*(?:줄|제한))|짧게|분량(?:을|은|를)?\s*(?:줄|축소)|길이(?:를|는)?\s*(?:줄|축소))/;
const LONGER_RE = /(?:\d+\s*(?:문장|자|줄)\s*(?:이상|넘게|초과)|상세(?:하게|히|한|도)|자세(?:하게|히|한|도)|길게|풍부(?:하게|히)?|늘려|줄\s*바꿔|충분(?:한|히)?\s*(?:설명|분량|서술|길이|문장))/;
const WHOLE_LENGTH_RE = /(?:분량|문장|글자|줄\s*(?:수|이내|이하)|(?:간결|짧게|핵심만)\s*(?:요약|정리)|간결하게\s*요약|짧게\s*작성|상세(?:하게|히)|자세(?:하게|히)|길게\s*(?:쓰|서술|작성))/;
const CONCISE_NAMES_TONE = `체|\\s*(?:${TONE_CONCISE_RE.source})`;
const CONCISE_MODIFIES_OTHER = `(?:하(?:고|며|면서도?)\\s+[가-힣]+)?[한운](?![가-힣]|\\s*(?:요약|정리|${TARGET_RE.source}))`;
const BREVITY_RE = new RegExp(`간결(?!${CONCISE_NAMES_TONE}|${CONCISE_MODIFIES_OTHER})`, 'i');

/**
 * 분량을 줄이라는 지시인지 본다. `간결체`·`간결 보고체`의 `간결`은 문체 이름이다.
 * `간결한 어미`·`간결하고 명확한 문체`처럼 뒤의 말을 꾸미면, 요약·검토의견 같은 글 자체를 꾸밀 때만 분량이다.
 */
export function asksForShorter(text: string): boolean {
  return SHORTER_RE.test(text) || ONE_PARAGRAPH_RE.test(text) || BREVITY_RE.test(text);
}

export function asksForLonger(text: string): boolean {
  return LONGER_RE.test(text);
}

/**
 * 분량 지시로 읽은 규칙 가운데 글 전체의 분량을 정한 것만 고른다.
 * `간결하게 쓴다` 같은 방향만으로 가림을 판정하면 `12문장 이내로 쓴다`처럼 함께 지킬 수 있는 규칙이 빠진다.
 */
export function setsWholeLength(text: string): boolean {
  return WHOLE_LENGTH_RE.test(text) || ONE_PARAGRAPH_RE.test(text);
}

function inferLayoutDirective(text: string): LayoutValue | undefined {
  const proseMatches = matchesOf(text, LAYOUT_PROSE_RE);
  const listMatches = matchesOf(text, LAYOUT_LIST_RE);
  if (proseMatches.length === 0 && listMatches.length === 0) return undefined;
  const proseAllowed = proseMatches.some(
    (match) => !isKeywordNegated(text, match.index, match.length, LAYOUT_ANY_RE),
  );
  const listAllowed = listMatches.some(
    (match) => !isKeywordNegated(text, match.index, match.length, LAYOUT_ANY_RE),
  );
  if (proseAllowed && !listAllowed) return 'prose';
  if (listAllowed && !proseAllowed) return 'list';
  if (listAllowed && proseAllowed) return 'list';
  return undefined;
}

function clauseKinds(clause: string): Set<'detail' | 'opinion'> {
  const kinds = new Set<'detail' | 'opinion'>();
  for (const match of clause.matchAll(new RegExp(TARGET_RE.source, 'gi'))) {
    kinds.add(TARGET_DETAIL_RE.test(match[0]) ? 'detail' : 'opinion');
  }
  return kinds;
}

/** 절마다 금지한 서식과 그 대상을 찾는다. 대상을 적지 않으면 상세내용과 검토의견 모두에 적용한다. */
export function classifyLayoutProhibitions(clean: string): Array<{ target: 'detail' | 'opinion'; layout: LayoutValue }> {
  return clean.split(CLAUSE_SPLIT_RE).filter(Boolean).flatMap((clause) => {
    const kinds = clauseKinds(clause);
    const targets = kinds.size > 0 ? [...kinds] : (['detail', 'opinion'] as const);
    return ([['list', LAYOUT_LIST_RE], ['prose', LAYOUT_PROSE_RE]] as const)
      .filter(([, re]) => matchesOf(clause, re).some((match) => isKeywordNegated(clause, match.index, match.length, LAYOUT_ANY_RE)))
      .flatMap(([layout]) => targets.map((target) => ({ target, layout })));
  });
}

/**
 * 상세내용과 검토의견 서식을 서로 다른 대상으로 분리해 판정한다.
 * 한 문장 안에서 두 대상을 요청한 경우 대상별 절의 서식만 각각 적용한다.
 */
export function classifyLayoutTargets(clean: string): { detail?: LayoutValue; opinion?: LayoutValue } {
  const overall = inferLayoutDirective(clean);
  if (!overall) return {};
  const hasTarget = new RegExp(TARGET_RE.source, 'i').test(clean);
  if (!hasTarget) {
    if (/^글\s*구성/.test(clean)) return { detail: overall };
    return { detail: overall, opinion: overall };
  }
  const assigned = new Map<'detail' | 'opinion', LayoutValue>();
  const mentioned = new Set<'detail' | 'opinion'>();
  for (const clause of clean.split(CLAUSE_SPLIT_RE).map((item) => item.trim()).filter(Boolean)) {
    const kinds = clauseKinds(clause);
    for (const kind of kinds) mentioned.add(kind);
    if (kinds.size === 0) continue;
    if (kinds.size === 2) {
      const orderedKinds: Array<'detail' | 'opinion'> = [];
      for (const match of clause.matchAll(new RegExp(TARGET_RE.source, 'gi'))) {
        const kind = TARGET_DETAIL_RE.test(match[0]) ? 'detail' : 'opinion';
        if (!orderedKinds.includes(kind)) orderedKinds.push(kind);
      }
      const orderedLayouts = [
        ...matchesOf(clause, LAYOUT_PROSE_RE).map((match) => ({ ...match, layout: 'prose' as const })),
        ...matchesOf(clause, LAYOUT_LIST_RE).map((match) => ({ ...match, layout: 'list' as const })),
      ]
        .filter((match) => !isKeywordNegated(clause, match.index, match.length, LAYOUT_ANY_RE))
        .sort((a, b) => a.index - b.index);
      if (orderedLayouts.length >= 2 && orderedLayouts[0].layout !== orderedLayouts[1].layout) {
        orderedKinds.forEach((kind, index) => {
          assigned.set(kind, orderedLayouts[Math.min(index, orderedLayouts.length - 1)].layout);
        });
        continue;
      }
    }
    const layout = inferLayoutDirective(clause);
    if (!layout) continue;
    for (const kind of kinds) assigned.set(kind, layout);
  }
  if (/^글\s*구성/.test(clean)) mentioned.add('detail');
  const prohibited = new Set(classifyLayoutProhibitions(clean).map((item) => item.target));
  for (const kind of mentioned) {
    if (!assigned.has(kind) && !prohibited.has(kind)) assigned.set(kind, overall);
  }
  return {
    ...(assigned.get('detail') ? { detail: assigned.get('detail') } : {}),
    ...(assigned.get('opinion') ? { opinion: assigned.get('opinion') } : {}),
  };
}

/** 언어 지시도 부정된 값을 반대 언어로 해석하지 않는다. */
export function classifyLanguageDirective(clean: string): LanguageValue | undefined {
  const english = matchesOf(clean, ENGLISH_LANGUAGE_RE).filter(
    (match) => !isKeywordNegated(clean, match.index, match.length, LANGUAGE_ANY_RE),
  );
  const korean = matchesOf(clean, KOREAN_LANGUAGE_RE).filter(
    (match) => !isKeywordNegated(clean, match.index, match.length, LANGUAGE_ANY_RE),
  );
  if (english.length > 0) return 'en';
  if (korean.length > 0) return 'ko';
  return undefined;
}
