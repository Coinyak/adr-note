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
 * 과거·비교·가정인지 문장 뜻을 추측하지 않는다. 다른 값도 함께 적혀 있으면 호출부가 확인 안내를 남긴다.
 */
export function comparedMention<T>(mentions: readonly T[], matches: (mention: T) => boolean): T | undefined {
  return mentions.find(matches) ?? mentions[mentions.length - 1];
}

/** 평가표와 같은 등급 외에 다른 등급도 적혀 있을 때의 참고 안내. 어느 쪽이 결론인지는 판단하지 않는다. */
export function otherGradesNotice(text: string, expected: string): string | null {
  const grades = [...new Set(extractWhoMentions(text).map((mention) => mention.grade))];
  const others = grades.filter((grade) => grade.toLowerCase() !== expected.toLowerCase());
  return others.length > 0 && others.length < grades.length
    ? `검토의견에 평가표(${expected})와 다른 등급(${others.join(', ')})도 적혀 있습니다. 결론이 맞는지 참고하세요.`
    : null;
}

export function sentenceAround(text: string, start: number, end: number): string {
  const from = text.slice(0, start).search(/[^.!?。\n;]*$/);
  const to = text.slice(end).search(/[.!?。\n;]|$/) + end;
  return text.slice(from, /[.!?。]/.test(text[to] ?? '') ? to + 1 : to).trim();
}
