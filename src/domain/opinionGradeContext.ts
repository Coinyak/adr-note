const WHO_GRADE_SOURCE = 'Certain|Probable|Possible|Unlikely|Conditional|Unassessable';
const WHO_KO_LOOKUP: ReadonlyArray<[string, string]> = [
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
    if (mentions.some((item) => start < item.end && end > item.start)) continue;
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

export type WhoGradeKey = 'Certain' | 'Probable' | 'Possible' | 'Unlikely' | 'Conditional' | 'Unassessable';

const EXPLICIT_WHO_GRADE_KEYS = new Set<string>([
  'Certain', 'Probable', 'Possible', 'Unlikely', 'Conditional', 'Unassessable',
]);
const WHO_GRADE_TOKEN_SOURCE =
  '(?:Conditional(?:\\s*\\/\\s*Unclassified)?|Unassessable(?:\\s*\\/\\s*Unclassifiable)?|Certain|Probable|Possible|Unlikely|상당히\\s*확실함|가능성\\s*적음|평가곤란|평가불가|확실함|가능함|조건부)';
const OTHER_SCALE_ANCHOR_RE = /(?:\bNaranjo\b|나란조|한국형(?:\s*v?2\.0)?|\bK-?ADR\b|\bCTCAE\b)/gi;
const WHO_SCALE_ANCHOR_RE = /\bWHO[-\s]?UMC\b/gi;
const GENERIC_CAUSALITY_ANCHOR_RE = /인과성\s*등급/g;
const ANCHOR_GRADE_CONNECTOR_RE =
  /^(?:\s*(?:기준(?:상|으로|으로는|에\s*따라|에서|에서는)?(?![가-힣])|등급(?:은|는|이|가)?(?![가-힣])|판정(?:은|는|이|가)?(?![가-힣])|평가(?:상|상으로는|은|는)?(?![가-힣])|척도(?:상|은|는)?(?![가-힣])|(?:상|은|는|이|가|으로|로)(?![가-힣])|[:：]|['"‘’“”「」『』()\[\]]))*\s*/;
const LEADING_NEGATION_RE = /^(?:(?:not|neither)\s+|아닌\s+)/i;
const OPENING_QUOTE_RE = /^['"‘’“”「」『』(\[]*\s*/;
const GRADE_AT_START_RE = new RegExp(
  `^(?:((?:Conditional(?:\\s*\\/\\s*Unclassified)?|Unassessable(?:\\s*\\/\\s*Unclassifiable)?|Certain|Probable|Possible|Unlikely))(?![A-Za-z])|(상당히\\s*확실함|가능성\\s*적음|평가곤란|평가불가|확실함|가능함|조건부))`,
  'i',
);
const PAIRED_GRADE_AFTER_RE = new RegExp(`^['"‘’“”「」『』\\]]*\\s*\\(\\s*${WHO_GRADE_TOKEN_SOURCE}\\s*\\)`, 'i');
const TRAILING_REJECTION_RE =
  /^(?:['"‘’“”「」『』)\]]*\s*)(?:(?:은|는|이|가|으로|로|에|에는)?\s*(?:아니(?:라|며|고|므로|다|ㄴ|ㅁ|었|라고)|보기\s*(?:어렵|어려워|힘들)|평가하기\s*어렵|판단하기\s*어렵|해당하지\s*않|해당\s*없|배제|제외|보다는|보다|대신)|(?:\s+is)?\s+(?:not\b|ruled\s+out\b|excluded\b|rejected\b))/i;
const CHAIN_CONNECTOR_RE =
  /^(?:['"‘’“”「」『』)\]]*\s*)(?:(?:(?:은|는|이|가|으로|로|에|에는)?\s*(?:아니(?:라|며|고)|보다는|보다|대신(?:에)?|배제(?:하고|하며)?|제외(?:하고|하며)?|또는|혹은|및|그리고)|(?:,\s*)?\b(?:and|or|but|rather\s+than|instead\s+of|rather|not)\b|[,/·~]))/i;
const NEXT_NEGATING_CONNECTOR_RE = /\b(?:rather\s+than|instead\s+of|not)\b/i;

function normalizeWhoGradeToken(token: string): WhoGradeKey | null {
  const clean = token.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const enMatch = clean.match(/^(Certain|Probable|Possible|Unlikely|Conditional|Unassessable)\b/i);
  if (enMatch) {
    const title = enMatch[1][0].toUpperCase() + enMatch[1].slice(1).toLowerCase();
    return EXPLICIT_WHO_GRADE_KEYS.has(title) ? title as WhoGradeKey : null;
  }
  return koreanWhoKey(clean) as WhoGradeKey | null;
}

/**
 * 의견 문장에서 명시적으로 WHO-UMC에 귀속된 긍정 결론 등급만 추출한다.
 * 다른 척도(Naranjo·한국형·CTCAE) 등급, 단독 영문 등급, 부정·대조된 등급, 다중 비교 등급은 제외한다.
 */
export function extractExplicitOpinionWhoKey(opinion?: string): WhoGradeKey | null {
  const normalized = (opinion ?? '').normalize('NFKC');
  if (!normalized.trim()) return null;
  const affirmed = new Set<WhoGradeKey>();
  const sentences = normalized.split(/[.!?。]+(?=\s|$)|\n+/);
  for (const sentence of sentences) {
    if (!sentence.trim()) continue;
    const otherAnchors = [...sentence.matchAll(new RegExp(OTHER_SCALE_ANCHOR_RE.source, OTHER_SCALE_ANCHOR_RE.flags))]
      .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
    const anchors: Array<{ start: number; end: number }> = [];
    for (const m of sentence.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))) {
      anchors.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    }
    for (const m of sentence.matchAll(new RegExp(GENERIC_CAUSALITY_ANCHOR_RE.source, GENERIC_CAUSALITY_ANCHOR_RE.flags))) {
      const start = m.index ?? 0;
      if (otherAnchors.some((other) => other.start < start)) continue;
      anchors.push({ start, end: start + m[0].length });
    }
    for (const anchor of anchors) {
      const nextOtherStart = otherAnchors.find((other) => other.start > anchor.end)?.start ?? sentence.length;
      const semicolonAt = sentence.indexOf(';', anchor.end);
      const limit = semicolonAt >= 0 && semicolonAt < nextOtherStart ? semicolonAt : nextOtherStart;
      let rest = sentence.slice(anchor.end, limit);
      const conn = rest.match(ANCHOR_GRADE_CONNECTOR_RE);
      if (conn) rest = rest.slice(conn[0].length);
      let nextNegated = false;
      for (let step = 0; step < 6; step += 1) {
        const negMatch = rest.match(LEADING_NEGATION_RE);
        if (negMatch) {
          nextNegated = true;
          rest = rest.slice(negMatch[0].length);
        }
        const quoteMatch = rest.match(OPENING_QUOTE_RE);
        if (quoteMatch) rest = rest.slice(quoteMatch[0].length);
        const gradeMatch = rest.match(GRADE_AT_START_RE);
        if (!gradeMatch) break;
        const key = normalizeWhoGradeToken(gradeMatch[1] ?? gradeMatch[2]);
        rest = rest.slice(gradeMatch[0].length);
        const paired = rest.match(PAIRED_GRADE_AFTER_RE);
        if (paired) rest = rest.slice(paired[0].length);
        const isRejected = nextNegated || TRAILING_REJECTION_RE.test(rest);
        if (key && !isRejected) affirmed.add(key);
        const chain = rest.match(CHAIN_CONNECTOR_RE);
        if (!chain) break;
        nextNegated = NEXT_NEGATING_CONNECTOR_RE.test(chain[0]);
        rest = rest.slice(chain[0].length);
      }
    }
  }
  return affirmed.size === 1 ? [...affirmed][0] : null;
}

export function sentenceAround(text: string, start: number, end: number): string {
  const from = text.slice(0, start).search(/[^.!?。\n;]*$/);
  const to = text.slice(end).search(/[.!?。\n;]|$/) + end;
  return text.slice(from, /[.!?。]/.test(text[to] ?? '') ? to + 1 : to).trim();
}
