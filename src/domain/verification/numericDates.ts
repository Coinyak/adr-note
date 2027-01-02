/**
 * 날짜는 산술로만 확인한다. 어느 약·사건의 날짜인지는 AI가 해석하고,
 * 앱은 원문의 날짜와 간격을 더하고 빼서 나올 수 없는 날짜·기간만 찾는다.
 */
const DAY_MS = 86_400_000;
const ISO_DATE_RE = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
const INTERVAL_RE = /(\d+)\s*(일|주|개월|달|days?\b|weeks?\b|months?\b)(?!\s*\d+\s*회)/gi;
const IDENTIFIER_BEFORE_RE = /(?:[가-힣A-Za-z]*번호|[가-힣A-Za-z]*코드|\b(?:MRN|PID|PMID|MedDRA|LLT|PT|ID|Code)\b|\bNo\.?(?![A-Za-z0-9])|\b[A-Za-z]{2,}\s*#)\s*[:：=#(\[\-|]?\s*$/i;
// 날짜를 넓게 읽는다. '1/2정'도 1월 2일로 읽히지만, 뒤에 오는 낱말로 가르면 '4/21 알로푸리놀'을 알약 수로 보고 날짜를 놓친다.
const DATE_RE = new RegExp([
  '(?<y1>\\d{4})[-/.](?<m1>\\d{1,2})[-/.](?<d1>\\d{1,2})(?!\\d)',
  '(?:(?<y2>\\d{4}|\\d{2})\\s*년\\s*)?(?<!\\d)(?<m2>\\d{1,2})\\s*월\\s*(?<d2>\\d{1,2})\\s*일',
  '(?<![\\d/.])(?<m3>\\d{1,2})/(?<d3>\\d{1,2})(?:/(?<y3>\\d{4}))?(?![\\d/.])',
  '(?<![A-Za-z0-9])(?<y4>(?:19|20)\\d{2})(?<m4>0[1-9]|1[0-2])(?<d4>0[1-9]|[12]\\d|3[01])(?![A-Za-z0-9])',
  '(?<![A-Za-z0-9/.-])(?<y5>\\d{2})(?<sep5>[-/.])(?<m5>\\d{1,2})\\k<sep5>(?<d5>\\d{1,2})(?![A-Za-z0-9/-])(?!\\.\\d)',
].join('|'), 'g');
/** 두 자리 월-일. 정상범위 '12-16'과 모양이 같아 쓰는 곳에서 문맥을 함께 본다. */
export const TWO_DIGIT_MONTH_DAY_SOURCE = String.raw`(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])`;
const NATIVE_DAYS: Record<string, number> = { 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 일주일: 7, 열흘: 10, 보름: 15 };
const OUTPUT_INTERVAL_RE = /(\d+)\s*(일|주)\s*(?:간|후|뒤|만에|째)/g;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

export function expandTwoDigitYear(yy: number): number {
  return yy <= 49 ? 2000 + yy : 1900 + yy;
}

function isIdentifierNumericContext(text: string, start: number): boolean {
  const windowStart = Math.max(0, start - 32);
  const before = text.slice(windowStart, start);
  const clause = before.split(/[\r\n,;]/).pop() ?? '';
  return IDENTIFIER_BEFORE_RE.test(clause);
}

/** 글이 '3일'·'2주' 같은 기간으로 시작하면 그 길이, 아니면 0. */
export function intervalLengthAt(text: string): number {
  const [match] = text.matchAll(INTERVAL_RE);
  return match?.index === 0 ? match[0].length : 0;
}

export function normalizeDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

export function normalizedDatesIn(text: string): string[] {
  return Array.from(text.matchAll(ISO_DATE_RE), (m) => normalizeDate(m[1], m[2], m[3]));
}

/** 세로 열 머리글이나 라벨 셀이 등록번호·식별 코드 계열인지 판별한다. */
export function isIdentifierLabel(text: string): boolean {
  return IDENTIFIER_BEFORE_RE.test(text.trim());
}

/** 원문의 날짜 표기. 연도가 없으면 '12-21', 있으면 '2026-12-21'로 돌려준다. */
export function dateMarkersIn(text: string): Array<{ start: number; end: number; date: string; compact: boolean }> {
  return Array.from(text.matchAll(DATE_RE)).flatMap((match) => {
    const groups = match.groups ?? {};
    const compact = Boolean(groups.y4);
    if (compact && isIdentifierNumericContext(text, match.index ?? 0)) return [];
    const month = Number(groups.m1 ?? groups.m2 ?? groups.m3 ?? groups.m4 ?? groups.m5);
    const day = Number(groups.d1 ?? groups.d2 ?? groups.d3 ?? groups.d4 ?? groups.d5);
    const rawYear = groups.y1 ?? groups.y2 ?? groups.y3 ?? groups.y4 ?? groups.y5;
    const year = rawYear ? (rawYear.length === 2 ? String(expandTwoDigitYear(Number(rawYear))) : rawYear) : '';
    if (year ? !isValidCalendarDate(Number(year), month, day) : (month < 1 || month > 12 || day < 1 || day > 31)) return [];
    const monthDay = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const start = match.index ?? 0;
    return [{ start, end: start + match[0].length, date: year ? `${year}-${monthDay}` : monthDay, compact }];
  });
}

interface DateBlock {
  /** 1970년부터 센 날짜. */
  days: Set<number>;
  /** 원문에 적힌 간격(일). '3일째'는 이틀 뒤이기도 하고, 한 달은 28~31일이다. */
  offsets: Set<number>;
}

export interface SourceDates {
  blocks: DateBlock[];
  /** 문서 어디에도 연도가 없을 때의 월-일. */
  monthDays: Set<string>;
}

export const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);

function offsetsIn(text: string): Set<number> {
  const dates = dateMarkersIn(text);
  const offsets = new Set<number>();
  for (const match of text.matchAll(INTERVAL_RE)) {
    // '12월 3일'의 '3일'은 간격이 아니다.
    if (dates.some((date) => match.index < date.end && date.start < match.index + match[0].length)) continue;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const [low, high] = /^(?:주|week)/.test(unit) ? [amount * 7, amount * 7]
      : /^(?:일|day)/.test(unit) ? [amount - 1, amount] : [amount * 28, amount * 31];
    for (let days = low; days <= Math.min(high, low + 366); days += 1) offsets.add(days);
  }
  // '하루 3번'의 하루는 간격이 아니다.
  if (/다음\s*날|익일|이튿날|전날|하루\s*(?:뒤|후|만에|전)|next\s+day/i.test(text)) offsets.add(1);
  // '사흘째'는 이틀 뒤이기도 하다.
  for (const [word, days] of Object.entries(NATIVE_DAYS)) if (text.includes(word)) offsets.add(days).add(days - 1);
  return offsets;
}

export function readSourceDates(source: string): SourceDates {
  const keys = dateMarkersIn(source).map(({ date }) => date);
  const years = [...new Set(keys.filter((key) => key.length === 10).map((key) => key.slice(0, 4)))];
  const blocks = source.split(/\n\s*\n/).map((text) => ({
    days: new Set(dateMarkersIn(text)
      .flatMap(({ date }) => (date.length === 10 ? [date] : years.map((year) => `${year}-${date}`)).map(dayNumber))
      .filter(Number.isFinite)),
    offsets: offsetsIn(text),
  }));
  return { blocks, monthDays: new Set(years.length > 0 ? [] : keys) };
}

/** 원문에 있거나, 같은 문단의 날짜에 원문의 간격을 두 번까지 더하고 빼서 나오는 날짜인지 본다. */
export function isReachableDate(iso: string, source: SourceDates): boolean {
  if (source.monthDays.has(iso.slice(5))) return true;
  const target = dayNumber(iso);
  return source.blocks.some(({ days, offsets }) => [...days].some((day) => {
    const gap = target - day;
    const hasOffset = (value: number) => value === 0 || offsets.has(Math.abs(value));
    return hasOffset(gap) || [...offsets].some((offset) => hasOffset(gap - offset) || hasOffset(gap + offset));
  }));
}

/** 원문의 어떤 간격이나 두 날짜의 차이와도 맞지 않는 기간. '약 3주'처럼 어림한 표현을 고려해 주 단위는 사흘까지 봐준다. */
export function unmatchedIntervals(text: string, source: SourceDates): string[] {
  const days = [...new Set(source.blocks.flatMap((block) => [...block.days]))];
  const offsets = source.blocks.flatMap((block) => [...block.offsets]);
  return [...new Set(Array.from(text.matchAll(OUTPUT_INTERVAL_RE)).filter((match) => {
    const tolerance = match[2] === '주' ? 3 : 1;
    const wanted = Number(match[1]) * (match[2] === '주' ? 7 : 1);
    const near = (value: number) => Math.abs(Math.abs(value) - wanted) <= tolerance;
    return !offsets.some(near) && !days.some((first) => days.some((second) => near(first - second)));
  }).map((match) => match[0]))];
}

const MONTH_NAMES = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2000, index, 1)).toLocaleString('en', { month: 'short', timeZone: 'UTC' }));

/**
 * 원문에 이 날짜의 월과 일이 나란히 적혀 있는지 본다. 표기는 가리지 않는다.
 * 네 자리 연도가 붙어 있으면 그 연도와 비교하고, 없으면 원문에 나온 연도이거나 원문의 다른 날짜와 반년 이내인지 본다(12월에 시작해 `1/5`로 이어지는 기록).
 */
export function isWrittenDate(iso: string, source: string): boolean {
  const markers = dateMarkersIn(source);
  if (markers.some((marker) => marker.date === iso)) return true;
  const [year, month, day] = iso.split('-');
  const dated = markers.filter(({ date }) => date.length === 10).map(({ date }) => dayNumber(date));
  const plausibleYear = dated.length === 0 || new RegExp(`(?<!\\d)${year}(?!\\d)`).test(source) || dated.some((other) => Math.abs(other - dayNumber(iso)) <= 183);
  const m = `0?${Number(month)}`;
  const d = `0?${Number(day)}`;
  const name = `${MONTH_NAMES[Number(month) - 1]}[a-z]*\\.?`;
  const written = new RegExp(`(?<!\\d)(?:${m}[ \\t]*(?:[-/.]|월)[ \\t]*${d}|${name}[ \\t]*${d}|${d}[ \\t]*${name})(?!\\d)`, 'gi');
  return Array.from(source.matchAll(written)).some((match) => {
    const before = source.slice(0, match.index).match(/(?<!\\d)(\d{4}|\d{2})[ \t]*(?:[-/.]|년)[ \t]*$/)?.[1];
    const after = source.slice(match.index + match[0].length).match(/^(?:[-/.]|,?[ \t]+)(\d{4})(?!\d)/)?.[1];
    const full = [before, after].filter((found) => found?.length === 4);
    if (full.length > 0) return full.every((found) => found === year);
    if (before?.length === 2) return String(expandTwoDigitYear(Number(before))) === year;
    return plausibleYear;
  });
}
