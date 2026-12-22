/** 날짜 키. 연도가 없는 표기('12/21', '12월 21일')는 'date:12-21', 있으면 'date:2026-12-21'이다. */
export type DayKey = 'today' | 'yesterday' | 'tomorrow' | `date:${string}` | '';

export interface DayMarker {
  start: number;
  end: number;
  key: DayKey;
}

const RELATIVE_DAY_KEYS: Record<string, DayKey> = {
  오늘: 'today', 금일: 'today', 당일: 'today',
  어제: 'yesterday', 전일: 'yesterday', 작일: 'yesterday',
  내일: 'tomorrow', 명일: 'tomorrow',
};
// 'M/D'는 '1/2정', '10/20mg', '3/4회' 같은 분수·복합 함량·혈압과 겹치므로 단위가 붙거나 더 긴 수의 일부이면 날짜로 보지 않는다.
const DAY_MARKER_RE = new RegExp([
  '(?<relative>오늘|금일|당일|어제|전일|작일|내일|명일)',
  '(?<y1>\\d{4})[-/.](?<m1>\\d{1,2})[-/.](?<d1>\\d{1,2})(?!\\d)',
  '(?:(?<y2>\\d{4})\\s*년\\s*)?(?<!\\d)(?<m2>\\d{1,2})\\s*월\\s*(?<d2>\\d{1,2})\\s*일',
  '(?<![\\d/.])(?<!(?:BP|혈압)\\s*[:=]?\\s*)(?<m3>\\d{1,2})/(?<d3>\\d{1,2})(?![\\d/.]|\\s*(?:정|알|캡슐|포|병|회|배|T\\b|C\\b|tabs?\\b|caps?\\b|mg|mcg|ug|µg|μg|g\\b|ml|mmhg|iu|%))',
].join('|'), 'gi');
const DAY_RANGE_JOIN_RE = /^\s*(?:~|-|–|부터|에서)\s*$/;

function dateKey(year: string | undefined, month: string, day: string): DayKey {
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const monthDay = `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return year ? `date:${year}-${monthDay}` : `date:${monthDay}`;
}

export function dayMarkersIn(text: string): DayMarker[] {
  const markers: DayMarker[] = [];
  for (const match of text.matchAll(DAY_MARKER_RE)) {
    const groups = match.groups ?? {};
    const key = groups.relative
      ? (RELATIVE_DAY_KEYS[groups.relative] ?? '')
      : dateKey(groups.y1 ?? groups.y2, groups.m1 ?? groups.m2 ?? groups.m3, groups.d1 ?? groups.d2 ?? groups.d3);
    const start = match.index ?? 0;
    if (key) markers.push({ start, end: start + match[0].length, key });
  }
  return markers;
}

function sentenceStartBefore(text: string, position: number): number {
  for (let index = position - 1; index >= 0; index -= 1) {
    const ch = text[index];
    if (ch === '\n' || ch === '!' || ch === '?' || ch === '。' || ch === '{' || ch === '}') return index + 1;
    if (ch === '.') {
      const prev = text[index - 1] ?? '';
      const next = text[index + 1] ?? '';
      if (!(/\d/.test(prev) && /\d/.test(next))) return index + 1;
    }
  }
  return 0;
}

/** 같은 문장에서 수치 앞에 명시된 기준일. '12/20~12/25'처럼 이어진 기간은 양 끝을 모두 돌려준다. */
export function dayKeysAt(text: string, position: number, markers: readonly DayMarker[] = dayMarkersIn(text)): DayKey[] {
  const boundary = sentenceStartBefore(text, position);
  const preceding = markers.filter((marker) => marker.end <= position && marker.start >= boundary);
  const last = preceding[preceding.length - 1];
  if (!last) return [''];
  const previous = preceding[preceding.length - 2];
  if (previous && DAY_RANGE_JOIN_RE.test(text.slice(previous.end, last.start))) return [previous.key, last.key];
  return [last.key];
}

/** 연도 표기 유무만 다른 같은 날짜를 원문에 있는 키로 맞춘다. 연도가 둘 이상이면 임의로 고르지 않는다. */
export function resolveDayKey(day: DayKey, sourceDays: ReadonlySet<DayKey>): DayKey {
  if (!day.startsWith('date:') || sourceDays.has(day)) return day;
  const monthDay = day.slice(-5);
  const hasYear = day.length > 'date:MM-DD'.length;
  const candidates = [...sourceDays].filter((key) => (
    key.startsWith('date:') && key.slice(-5) === monthDay && (key.length > 'date:MM-DD'.length) !== hasYear
  ));
  return candidates.length === 1 ? candidates[0] : day;
}
