import { extractAnalytePairs } from '../domain/verification/numericGuard';

/**
 * 문체 변환·일괄 치환에서 인용문·수치·단위·날짜·의약품명 같은 사실 토큰을 보호하는 공용 도우미.
 * 로컬 검토의견 후처리(`ruleEngine`)와 표현만 다듬기(`opinionStyle`)가 같은 기준을 쓴다.
 */
export const PROTECTED_SPAN_PATTERNS: readonly RegExp[] = [
  /“[^”]*”/g,
  /"[^"\n]*"/g,
  /‘[^’]*’/g,
  /`[^`]*`/g,
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|kg|mL|ml|µL|uL|μL|dL|dl|IU|mmHg|bpm|g|L)(?:\/(?:kg|m2|dL|L|hr|day|min|µL|uL|μL))?(?![A-Za-z])/g,
  /\b\d+(?:\.\d+)?\s*\/\s*(?:µL|uL|μL|dL|mL|L|kg|m2|min|hr|day)(?![A-Za-z])/g,
  /\d+(?:\.\d+)?\s*%/g,
  /\b\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?\b/g,
];

export interface ProtectedTextMask {
  masked: string;
  store: (match: string) => string;
  restore: (value: string) => string;
}

/** 인용문·단위·지정 용어를 토큰으로 가려 변환 뒤 원문 그대로 복원한다. */
export function maskProtectedText(
  text: string,
  extraTerms: readonly string[] = [],
  patterns: readonly RegExp[] = PROTECTED_SPAN_PATTERNS,
): ProtectedTextMask {
  const tokens: string[] = [];
  const store = (match: string) => {
    const token = `\uE100${tokens.length}\uE101`;
    tokens.push(match);
    return token;
  };
  let masked = text;
  // 의약품명처럼 긴 보호 대상은 단위 패턴보다 먼저 통째로 보존한다.
  const terms = Array.from(new Set(extraTerms.map((term) => term.trim()).filter((term) => term.length >= 2)))
    .sort((a, b) => b.length - a.length);
  for (const term of terms) {
    if (!masked.includes(term)) continue;
    masked = masked.split(term).join(store(term));
  }
  for (const pattern of patterns) {
    masked = masked.replace(pattern, (match) => store(match));
  }
  // 인용문 안에 먼저 가린 약명이 있을 수 있다. 안쪽 토큰은 항상 먼저 만들어지므로 재귀는 끝난다.
  const restore = (value: string): string =>
    value.replace(/\uE100(\d+)\uE101/g, (_, idx) => restore(tokens[Number(idx)] ?? ''));
  return { masked, store, restore };
}

export interface ProtectedFactTokens {
  measures: string[];
  quotes: string[];
  dates: string[];
}

/** 표현만 다듬기 전후에 그대로 남아야 하는 수치·단위·날짜·인용문을 추출한다. */
export function extractProtectedFactTokens(text: string): ProtectedFactTokens {
  const normalize = (token: string) => token.replace(/\s+/g, '');
  const measures = Array.from(text.matchAll(
    /(?:\b\d+(?:\.\d+)?\s*(?:%|점)|(?:\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|kg|mL|ml|µL|uL|μL|dL|dl|IU|mmHg|bpm|g|L)(?:\/(?:kg|m2|dL|L|hr|day|min|µL|uL|μL))?(?![A-Za-z]))|(?:\b\d+(?:\.\d+)?\s*\/\s*(?:µL|uL|μL|dL|mL|L|kg|m2|min|hr|day)(?![A-Za-z])))/g,
  )).map((match) => normalize(match[0]));
  const dates = Array.from(text.matchAll(
    /(?:\b\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?\b|\d{4}\s*년(?:\s*\d{1,2}\s*월)?(?:\s*\d{1,2}\s*일)?)/g,
  )).map((match) => normalize(match[0]));
  const quotes: string[] = [];
  for (const match of text.matchAll(/“[^”]*”|"[^"\n]*"|‘[^’]*’/g)) {
    const inner = match[0].slice(1, -1).replace(/\s+/g, ' ').trim();
    if (inner.length >= 2) quotes.push(inner);
  }
  return {
    measures: Array.from(new Set(measures)),
    quotes: Array.from(new Set(quotes)),
    dates: Array.from(new Set(dates)),
  };
}

/**
 * 문체만 바꾼 전후에서 수치·단위·날짜·인용문·검사 수치가 바뀌거나 새로 생기지 않았는지 검사한다.
 */
export function styleFactViolationMessages(before: string, after: string): string[] {
  const violations: string[] = [];
  const beforeFacts = extractProtectedFactTokens(before);
  const afterFacts = extractProtectedFactTokens(after);
  const afterCompact = after.replace(/\s+/g, '');
  for (const measure of beforeFacts.measures) {
    if (!afterCompact.includes(measure)) {
      violations.push(`기존 수치·단위 표현(${measure})이 변경되었습니다.`);
    }
  }
  for (const measure of afterFacts.measures) {
    if (!beforeFacts.measures.includes(measure)) {
      violations.push(`기존 의견에 없던 수치·단위 표현(${measure})이 새로 생겼습니다.`);
    }
  }
  for (const date of beforeFacts.dates) {
    if (!afterCompact.includes(date)) {
      violations.push(`기존 날짜 표현(${date})이 변경되었습니다.`);
    }
  }
  for (const date of afterFacts.dates) {
    if (!beforeFacts.dates.includes(date)) {
      violations.push(`기존 의견에 없던 날짜 표현(${date})이 새로 생겼습니다.`);
    }
  }
  const afterSpaces = after.replace(/\s+/g, ' ');
  for (const quote of beforeFacts.quotes) {
    if (!afterSpaces.includes(quote)) {
      violations.push(`기존 인용문("${quote.slice(0, 24)}${quote.length > 24 ? '…' : ''}")이 변경되었습니다.`);
    }
  }
  for (const quote of afterFacts.quotes) {
    if (!beforeFacts.quotes.includes(quote)) {
      violations.push(`기존 의견에 없던 인용문("${quote.slice(0, 24)}${quote.length > 24 ? '…' : ''}")이 새로 생겼습니다.`);
    }
  }
  const beforeAnalytes = extractAnalytePairs(before);
  for (const [analyte, values] of extractAnalytePairs(after)) {
    const allowed = beforeAnalytes.get(analyte) ?? new Set<string>();
    for (const value of values) {
      if (!allowed.has(value)) {
        violations.push(`기존 의견에 없던 검사 수치(${analyte} ${value})가 새로 생겼거나 바뀌었습니다.`);
      }
    }
  }
  return violations;
}
