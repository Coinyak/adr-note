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

export interface ClauseContext {
  clause: string;
  before: string;
  after: string;
  sentence: string;
}

const SENTENCE_BOUND_RE = /[.!?。\n;]/;
const CLAUSE_DELIM_RE =
  /[,，;]|(?:했으나|였으나|으나|지만|는데|하며|되며|이며|면서|하고|되고|했다가|였다가|(?:되|하|이|았|었|했|였)나(?=\s)|그러나|하지만|반면)\s*/g;
const PAST_TIME_SOURCE = '과거|기존|이전|당시|초기|종전|예전|previously|formerly|past|initial(?:ly)?';
/** 시점 표현이 증상·노출이 아니라 등급 평가를 바로 꾸미는 경우('과거에는 Probable', '기존 보고서의 Probable'). */
const PAST_EVALUATION_BEFORE_RE = new RegExp(
  `(?:${PAST_TIME_SOURCE})(?:에는|에|엔|의|은|는)?\\s*(?:(?:타원|외부|인과성|평가|판정|등급|결과|의견|보고서?|리뷰|검토|assessment|evaluation)(?:에서는|에서|에는|에|상|은|는|의|을|를|시)?\\s*)*(?:was\\s*)?$`,
  'i',
);
/** '이전에는 … 평가했다'처럼 절 전체가 과거 평가인 경우. 관형절('이전에는 없던 증상')은 제외한다. */
const PAST_CLAUSE_ADVERB_RE = /(?:과거|기존|이전|당시|초기|종전|예전)(?:에는|엔)(?!\s*(?:없|알려|발생|보이|나타))/;
const PAST_PREDICATE_RE = /(?:했|하였|였|되었|됐|보았|봤)/;
/** '대안으로 Probable'·'7점은 참고치'처럼 등급에 바로 붙은 참고 표시. '대안 원인이 없어 Probable'은 결론이다. */
const REFERENCE_BEFORE_RE = /(?:참고치|참고\s*값|대안|예시|비교\s*(?:값|치|평가)?|reference)(?:으로|로|상|에서는|은|는)?\s*[:：(]?\s*(?:WHO[-\s]?UMC|한국형|Naranjo)?\s*$/i;
const REFERENCE_AFTER_RE = /^\s*(?:\([^)]*\)\s*)?(?:은|는|이|가|로|으로)?\s*(?:단순\s*|비교용\s*)?(?:참고치|참고\s*값|참고용|대안|예시|비교\s*(?:값|치|용)|reference)/i;
const CURRENT_CONTEXT_RE =
  /(?:현재|최근|금번|이번|최종|결론|now|currently|\bfinal\b|\bcurrent\b)/i;
const REJECTION_AFTER_RE =
  /(?:근거(?:는|가|도)?\s*(?:부족|없|약|미흡)|볼\s*수\s*없|평가할\s*수\s*없|어렵|못\s*하|배제|제외|불가(?!피)|아님|아니(?:라|고|며|지|다|야)?|보다|대신|rather\s+than|instead\s+of|\bvs\.?\b|\bversus\b)/i;
const HYPOTHETICAL_RE = /(?:만약|가정|이라면|라면|였다면|했을\s*면|할\s*경우|would\s+be)/i;

export function localContext(text: string, start: number, end: number): ClauseContext {
  let sentenceStart = start;
  while (sentenceStart > 0 && !SENTENCE_BOUND_RE.test(text[sentenceStart - 1])) sentenceStart -= 1;
  let sentenceEnd = end;
  while (sentenceEnd < text.length && !SENTENCE_BOUND_RE.test(text[sentenceEnd])) sentenceEnd += 1;
  const sentenceDisplayEnd = sentenceEnd < text.length && /[.!?。]/.test(text[sentenceEnd])
    ? sentenceEnd + 1
    : sentenceEnd;
  const sentence = text.slice(sentenceStart, sentenceDisplayEnd).trim();
  let clauseStart = sentenceStart;
  let clauseEnd = sentenceEnd;
  for (const match of text.slice(sentenceStart, sentenceEnd).matchAll(CLAUSE_DELIM_RE)) {
    const absStart = sentenceStart + (match.index ?? 0);
    const absEnd = absStart + match[0].length;
    if (absEnd <= start) clauseStart = absEnd;
    else if (absStart >= end) {
      clauseEnd = absStart;
      break;
    }
  }
  return {
    clause: text.slice(clauseStart, clauseEnd),
    before: text.slice(clauseStart, start),
    after: text.slice(end, clauseEnd),
    sentence,
  };
}

/** 최종 결론이 아닌 과거·참고·비교·가정·부정된 평가 언급인지 판별한다. */
export function isNonFinalMention(text: string, start: number, end: number): boolean {
  const ctx = localContext(text, start, end);
  if (HYPOTHETICAL_RE.test(ctx.clause)) return true;
  if (!CURRENT_CONTEXT_RE.test(ctx.clause)) {
    if (PAST_EVALUATION_BEFORE_RE.test(ctx.before)) return true;
    if (PAST_CLAUSE_ADVERB_RE.test(ctx.before) && PAST_PREDICATE_RE.test(ctx.after)) return true;
    if (REFERENCE_BEFORE_RE.test(ctx.before) || REFERENCE_AFTER_RE.test(ctx.after)) return true;
  }
  return REJECTION_AFTER_RE.test(ctx.after);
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

/** 문장에서 과거·비교·대안을 제외한 최종 WHO-UMC 결론 등급만 반환한다. */
export function finalWhoConclusion(text: string): string | null {
  const mentions = extractWhoMentions(text || '');
  const finalMention = [...mentions]
    .reverse()
    .find((mention) => !isNonFinalMention(text, mention.start, mention.end));
  return finalMention?.grade ?? null;
}
