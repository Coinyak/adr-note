import { dayMarkersIn } from './numericDayContext';

/**
 * 날짜는 산술로만 확인한다. 어느 약·사건의 날짜인지는 AI가 해석하고,
 * 앱은 원문의 날짜와 간격을 더하고 빼서 나올 수 없는 날짜·기간만 찾는다.
 */
const DAY_MS = 86_400_000;
const ISO_DATE_RE = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
const INTERVAL_RE = /(\d+)\s*(일|주|개월|달|days?\b|weeks?\b|months?\b)(?!\s*\d+\s*회)/gi;
const OUTPUT_INTERVAL_RE = /(\d+)\s*(일|주)\s*(?:간|후|뒤|만에|째)/g;

export function normalizeDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

export function normalizedDatesIn(text: string): string[] {
  return Array.from(text.matchAll(ISO_DATE_RE), (m) => normalizeDate(m[1], m[2], m[3]));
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

const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);

function offsetsIn(text: string): Set<number> {
  const dates = dayMarkersIn(text);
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
  if (/다음\s*날|익일|이튿날|전날|next\s+day/i.test(text)) offsets.add(1);
  return offsets;
}

export function readSourceDates(source: string): SourceDates {
  const keys = dayMarkersIn(source).filter(({ key }) => key.startsWith('date:')).map(({ key }) => key.slice(5));
  const years = [...new Set(keys.filter((key) => key.length === 10).map((key) => key.slice(0, 4)))];
  const blocks = source.split(/\n\s*\n/).map((text) => ({
    days: new Set(dayMarkersIn(text).filter(({ key }) => key.startsWith('date:')).flatMap(({ key }) => {
      const date = key.slice(5);
      return (date.length === 10 ? [date] : years.map((year) => `${year}-${date}`)).map(dayNumber);
    }).filter(Number.isFinite)),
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
