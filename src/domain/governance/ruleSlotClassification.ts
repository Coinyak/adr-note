export type LayoutValue = 'prose' | 'list';
export type ToneValue = 'concise' | 'polite';
export type LanguageValue = 'en' | 'ko';

const TONE_POLITE_RE = /(?:존댓말|정중|높임|습니다체|합니다체)/;
const TONE_CONCISE_RE = /(?:간결체|보고체|평서체|한다체|반말|개조식)/;
const TONE_ANY_RE = /(?:존댓말|정중|높임|습니다체|합니다체|간결체|보고체|평서체|한다체|반말|개조식)/;

const LAYOUT_PROSE_RE = /(?:줄글|문단형?|문단(?:식|으로|로)?|서술형|산문|prose)/i;
const LAYOUT_LIST_RE = /(?:개조식|불릿|목록|글머리|줄\s*바꿈|줄바꿈|리스트|timeline|시간순)/i;
const LAYOUT_ANY_RE = /(?:줄글|문단형?|문단(?:식|으로|로)?|서술형|산문|prose|개조식|불릿|목록|글머리|줄\s*바꿈|줄바꿈|리스트|timeline|시간순)/i;
const TARGET_RE = /(?:검토\s*의견|의견|상세\s*내용|본문|초안|detail|opinion)/gi;
const TARGET_DETAIL_RE = /(?:상세|본문|초안|detail)/i;
const CLAUSE_SPLIT_RE = /(?:[.;\n]+|,\s*|\s+(?:그리고|및|또는)\s+|(?:하고|쓰고|이며|이고|하되|이되|하며)\s+)/;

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

/**
 * 상세내용만 가리킨 절을 뺀 규칙. 검토의견만 볼 수 있는 결과 판정에 쓴다. 뺄 절이 없으면 원래 글을 그대로 돌려준다.
 * 대상을 적지 않은 절은 앞 절의 대상을 이어받는다.
 */
export function withoutDetailOnlyClauses(text: string): string {
  const clauses = text.split(CLAUSE_SPLIT_RE).filter((clause) => clause.trim());
  let kinds = new Set<'detail' | 'opinion'>();
  const kept = clauses.filter((clause) => {
    const named = clauseKinds(clause);
    if (named.size > 0) kinds = named;
    return kinds.size !== 1 || !kinds.has('detail');
  });
  return kept.length === clauses.length ? text : kept.join('. ');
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
