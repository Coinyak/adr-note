const WHO_EN_GRADES = ['Certain', 'Probable', 'Possible', 'Unlikely', 'Conditional', 'Unassessable'] as const;
export type WhoGradeKey = (typeof WHO_EN_GRADES)[number];
const WHO_GRADE_SOURCE = WHO_EN_GRADES.join('|');
const WHO_KO_LOOKUP: ReadonlyArray<[string, WhoGradeKey]> = [
  ['상당히 확실함', 'Probable'],
  ['가능성 적음', 'Unlikely'],
  ['평가곤란', 'Conditional'],
  ['평가불가', 'Unassessable'],
  ['확실함', 'Certain'],
  ['가능함', 'Possible'],
  ['조건부', 'Conditional'],
];

export function koreanWhoKey(content: string): string | null {
  const normalized = content.normalize('NFKC').replace(/\s+/g, ' ').trim();
  for (const [label, key] of WHO_KO_LOOKUP) {
    if (normalized === label) return key;
  }
  return null;
}

export interface ParenPart {
  content: string;
  contentStart: number;
  contentEnd: number;
}

export interface WhoMention {
  start: number;
  end: number;
  grade: string;
  gradeStart: number;
  gradeEnd: number;
  paren?: ParenPart;
}

export function extractWhoMentions(text: string): WhoMention[] {
  const mentions: WhoMention[] = [];
  const push = (match: RegExpExecArray, gradeGroup: number, parenGroup: number) => {
    const full = match[0];
    const start = match.index ?? 0;
    const grade = match[gradeGroup];
    const gradeOffset = full.indexOf(grade);
    if (gradeOffset < 0) return;
    const gradeStart = start + gradeOffset;
    const gradeEnd = gradeStart + grade.length;
    const parenRaw = match[parenGroup];
    let paren: ParenPart | undefined;
    if (parenRaw) {
      const parenOffset = full.indexOf(parenRaw, gradeOffset + grade.length);
      const parenAbs = start + parenOffset;
      const open = parenRaw.indexOf('(');
      const close = parenRaw.lastIndexOf(')');
      if (parenOffset >= 0 && open >= 0 && close > open) {
        paren = {
          content: text.slice(parenAbs + open + 1, parenAbs + close),
          contentStart: parenAbs + open + 1,
          contentEnd: parenAbs + close,
        };
      }
    }
    mentions.push({ start, end: start + full.length, grade, gradeStart, gradeEnd, ...(paren ? { paren } : {}) });
  };
  const prefixed = new RegExp(
    `\\bWHO[-\\s]?UMC\\s*(?:기준상?|등급|판정|:|은|는)?\\s*['"‘“]?(${WHO_GRADE_SOURCE})(\\s*\\([^)'"’”]+\\))?['"’”]?`,
    'gi',
  );
  for (const match of text.matchAll(prefixed)) push(match, 1, 2);
  const bare = new RegExp(
    `(?<![A-Za-z])(${WHO_GRADE_SOURCE})(\\s*\\([^)'"’”]+\\))?['"’”]?(?=\\s*(?:로|으로|등급|평가|판정|소견|입니다|이다|이며|이고|[.,;!?]|$))`,
    'gi',
  );
  for (const match of text.matchAll(bare)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (mentions.some((item) => start < item.end && end > item.start) || belongsToOtherScale(text, start)) continue;
    push(match, 1, 2);
  }
  return mentions.sort((left, right) => left.start - right.start);
}

/**
 * 평가표와 대조할 언급을 고른다. 평가표와 같은 값이 한 번이라도 적혀 있으면 그것을 쓰고, 없으면 마지막 언급을 쓴다.
 * 과거·비교·가정인지 문장 뜻을 추측하지 않는다. 다른 값도 함께 적혀 있으면 otherValuesNotice로 확인 안내를 남긴다.
 */
export function comparedMention<T>(mentions: readonly T[], matches: (mention: T) => boolean): T | undefined {
  return mentions.find(matches) ?? mentions[mentions.length - 1];
}

/** 평가표와 같은 값 외에 다른 등급·점수도 적혀 있을 때의 참고 안내. 어느 쪽이 결론인지는 판단하지 않는다. */
export function otherValuesNotice(label: string, values: readonly string[], expected: string): string | null {
  const others = values.filter((value) => value.toLowerCase() !== expected.toLowerCase());
  return others.length > 0 && others.length < values.length
    ? `검토의견에 평가표(${label} ${expected})와 다른 값(${[...new Set(others)].join(', ')})도 적혀 있습니다. 결론이 맞는지 참고하세요.`
    : null;
}

const WHO_KO_TOKEN_SOURCE = WHO_KO_LOOKUP.map(([label]) => label.replace(/\s+/g, '\\s*')).join('|');
const WHO_EN_TOKEN_SOURCE = WHO_EN_GRADES.map((grade) =>
  grade === 'Conditional'
    ? 'Conditional(?:\\s*\\/\\s*Unclassified)?'
    : grade === 'Unassessable'
      ? 'Unassessable(?:\\s*\\/\\s*Unclassifiable)?'
      : grade,
).join('|');
const OTHER_SCALE_ANCHOR_RE = /(?:\bNaranjo\b|나란조|한국형(?:\s*v?2\.0)?|\bK-?ADR\b|\bCTCAE\b)/gi;
const WHO_SCALE_ANCHOR_RE = /\bWHO[-\s]?UMC\b/gi;
const GENERIC_CAUSALITY_ANCHOR_RE = /인과성\s*등급/g;
const HYPOTHETICAL_PREFIX_RE = /(?:만약|가정|\bif\b|(?:이면|라면|다면)(?:\s|$|,))/i;
const ANCHOR_GRADE_CONNECTOR_RE =
  /^(?:\s*(?:기준(?:상|으로|으로는|에\s*따라|에서|에서는)?(?![가-힣])|등급(?:은|는|이|가)?(?![가-힣])|판정(?:은|는|이|가)?(?![가-힣])|평가(?:상|상으로는|은|는)?(?![가-힣])|척도(?:상|은|는)?(?![가-힣])|(?:상|은|는|이|가|으로|로)(?![가-힣])|[:：]|['"‘’“”「」『』()\[\]]))*\s*/;
const GRADE_AT_START_RE = new RegExp(`^(?:(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|(${WHO_KO_TOKEN_SOURCE}))`, 'i');
const PAIRED_GRADE_AFTER_RE = new RegExp(
  `^['"‘’“”「」『』\\]]*\\s*\\(\\s*(?:(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|(${WHO_KO_TOKEN_SOURCE}))\\s*\\)`,
  'i',
);
const CLOSING_DELIM_RE = /^['"‘’“”「」『』)\]]*/;
const AFFIRMATIVE_TAIL_RE =
  /^(?:\s*등급)?(?:\s*(?:이다|입니다|임|이며|이고)|\s*(?:으로|로)\s*(?:평가|판단|판정|분류|사료|간주|결론)(?:한다|합니다|된다|됩니다|함|됨|했다|했습니다|하였다|하였습니다|되었다|되었습니다|하며|되며|하고|되고)|\s*에\s*해당(?:한다|합니다|함|된다|됩니다|됨))?\s*(?:$|[,.)])/;
const SCALE_BOUNDARY_SLASH_TAIL_RE = /^(?:\s*등급)?\s*\/\s*$/;
const CONFLICTING_WHO_IN_CLAUSE_RE = new RegExp(
  `(?<![A-Za-z])(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|(?:^|[,/·~-]\\s*|(?:또는|및|내지)\\s+|\\(\\s*)(${WHO_KO_TOKEN_SOURCE})(?=$|[\\s,.)/·]|(?:으로|로|등급|중|및|또는|이나|나|이|가|은|는)(?![가-힣]))`,
  'gi',
);

function hasConflictingWhoGrade(rest: string, key: WhoGradeKey): boolean {
  for (const match of rest.matchAll(CONFLICTING_WHO_IN_CLAUSE_RE)) {
    const otherKey = normalizeWhoGradeToken(match[1] ?? match[2]);
    if (otherKey && otherKey !== key) return true;
  }
  return false;
}

function normalizeWhoGradeToken(token: string): WhoGradeKey | null {
  const clean = token.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const enMatch = clean.match(new RegExp(`^(${WHO_GRADE_SOURCE})\\b`, 'i'));
  if (enMatch) {
    const title = enMatch[1][0].toUpperCase() + enMatch[1].slice(1).toLowerCase();
    return WHO_EN_GRADES.find((grade) => grade === title) ?? null;
  }
  return koreanWhoKey(clean) as WhoGradeKey | null;
}

/**
 * 의견 문장에서 명시적으로 WHO-UMC에 귀속된 단일 긍정 결론 등급만 보수적으로 추출한다.
 * 부정·가정·비교·불확실한 자연어 문맥은 개별 정규식으로 추측하지 않고 null로 남긴다.
 */
export function extractExplicitOpinionWhoKey(opinion?: string): WhoGradeKey | null {
  const normalized = (opinion ?? '').normalize('NFKC');
  if (!normalized.trim()) return null;
  const affirmed = new Set<WhoGradeKey>();
  for (const sentence of normalized.split(/[.!?。]+(?=\s|$)|\n+/)) {
    if (!sentence.trim()) continue;
    const otherAnchors = [...sentence.matchAll(new RegExp(OTHER_SCALE_ANCHOR_RE.source, OTHER_SCALE_ANCHOR_RE.flags))]
      .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
    const anchors: Array<{ start: number; end: number }> = [
      ...[...sentence.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))]
        .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length })),
      ...[...sentence.matchAll(new RegExp(GENERIC_CAUSALITY_ANCHOR_RE.source, GENERIC_CAUSALITY_ANCHOR_RE.flags))]
        .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }))
        .filter((anchor) => !otherAnchors.some((other) => other.start < anchor.start)),
    ];
    for (const anchor of anchors) {
      if (HYPOTHETICAL_PREFIX_RE.test(sentence.slice(0, anchor.start).trim())) continue;
      const nextOtherStart = otherAnchors.find((other) => other.start > anchor.end)?.start ?? sentence.length;
      const semicolonAt = sentence.indexOf(';', anchor.end);
      const limit = semicolonAt >= 0 && semicolonAt < nextOtherStart ? semicolonAt : nextOtherStart;
      const hasScaleBoundary = limit < sentence.length;
      let rest = sentence.slice(anchor.end, limit);
      const conn = rest.match(ANCHOR_GRADE_CONNECTOR_RE);
      if (conn) rest = rest.slice(conn[0].length);
      const gradeMatch = rest.match(GRADE_AT_START_RE);
      if (!gradeMatch) continue;
      const key = normalizeWhoGradeToken(gradeMatch[1] ?? gradeMatch[2]);
      rest = rest.slice(gradeMatch[0].length);
      const paired = rest.match(PAIRED_GRADE_AFTER_RE);
      if (paired) {
        const pairedKey = normalizeWhoGradeToken(paired[1] ?? paired[2]);
        if (!pairedKey || pairedKey !== key) continue;
        rest = rest.slice(paired[0].length);
      }
      rest = rest.replace(CLOSING_DELIM_RE, '');
      if (key && hasConflictingWhoGrade(rest, key)) continue;
      if (key && (AFFIRMATIVE_TAIL_RE.test(rest) || (hasScaleBoundary && SCALE_BOUNDARY_SLASH_TAIL_RE.test(rest)))) {
        affirmed.add(key);
      }
    }
  }
  return affirmed.size === 1 ? [...affirmed][0] : null;
}

const SCALE_SCORE_RE = /^(?:점수(?:는|은)?)?\s*[:：]?\s*-?\d+(?:\.\d+)?\s*점/;

/**
 * 척도 이름 없이 적힌 등급이 `Naranjo 7점으로 Probable`처럼 다른 척도의 이름과 점수에 바로 붙은 것인지 본다.
 * 사이에 다른 말이 있으면 새 결론일 수 있어 WHO-UMC 등급으로 두고, 두 척도를 묶어 한 등급으로 적은 것도 그대로 둔다.
 */
function belongsToOtherScale(text: string, at: number): boolean {
  const sentence = text.slice(0, at).split(/[.!?。]+(?=\s)|\n+/).pop() ?? '';
  const other = [...sentence.matchAll(OTHER_SCALE_ANCHOR_RE)].pop();
  if (!other || /CTCAE/i.test(other[0])) return false;
  const rest = sentence.slice(other.index + other[0].length)
    .replace(ANCHOR_GRADE_CONNECTOR_RE, '').replace(SCALE_SCORE_RE, '').replace(ANCHOR_GRADE_CONNECTOR_RE, '');
  if (rest) return false;
  const who = [...sentence.slice(0, other.index).matchAll(WHO_SCALE_ANCHOR_RE)].pop();
  return !who || new RegExp(`${WHO_EN_TOKEN_SOURCE}|${WHO_KO_TOKEN_SOURCE}`, 'i').test(sentence.slice(who.index + who[0].length, other.index));
}

export function sentenceAround(text: string, start: number, end: number): string {
  const from = text.slice(0, start).search(/[^.!?。\n;]*$/);
  const to = text.slice(end).search(/[.!?。\n;]|$/) + end;
  return text.slice(from, /[.!?。]/.test(text[to] ?? '') ? to + 1 : to).trim();
}
