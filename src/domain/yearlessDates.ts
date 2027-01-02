import type { AdrCase, AdrRow, ConcomRow, EditQuestionItem, SuspectRow } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { isValidIsoDate, isYearlessPartialDate, parseKoreanDateValue } from '../utils/dateValidation';
import { dateMarkersIn, dayNumber, expandTwoDigitYear, normalizeDate } from './verification/numericDates';

/**
 * 연도가 없는 날짜의 연도를 기록의 다른 날짜와 보고 기준일에서 계산한다.
 * 글의 뜻은 읽지 않는다. 한 해로 좁혀지지 않으면 월일만 남겨 평가자에게 묻는다.
 */
const HALF_YEAR = 183;
const MONTH = 31;
const MONTH_DAY_RE = /^(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})$/;

/** settled: 기록에 적혔거나 기록의 날짜로 한 해뿐. estimated: 고른 근거가 약해 알려야 함. unknown: 월일만 남김. */
export type YearBasis = 'settled' | 'estimated' | 'unknown';
export interface DatedValue { value: string; basis: YearBasis }

interface FullMark { start: number; end: number; date: string }
/** 연도까지 적힌 날짜. 공용 판독기가 월일만 읽는 `2024년 5/10`을 더한다. `25년간`은 기간이라 읽지 않는다. */
function fullMarksIn(source: string): FullMark[] {
  const marks: FullMark[] = dateMarkersIn(source).filter(({ date }) => date.length === 10);
  for (const match of source.matchAll(/(?<!\d)(\d{4}|\d{2})[ \t]*년[ \t]*(\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    const year = match[1].length === 2 ? expandTwoDigitYear(Number(match[1])) : match[1];
    const date = normalizeDate(String(year), match[2], match[3]);
    if (isValidIsoDate(date)) marks.push({ start: match.index, end: match.index + match[0].length, date });
  }
  return marks.sort((a, b) => a.start - b.start);
}

export function reportDateOf(c: Pick<AdrCase, 'meta' | 'dateSort'>): string {
  const written = c.meta.find((field) => field.k === '보고일')?.v ?? '';
  return dateMarkersIn(written).find(({ date }) => date.length === 10)?.date ?? c.dateSort.slice(0, 10);
}

export function createYearReader(source: string, reportDate: string, todayIso: string) {
  const fullMarks = fullMarksIn(source);
  const monthDayMarks = dateMarkersIn(source).filter(({ date }) => date.length !== 10);
  const recorded = [...new Set(fullMarks.map(({ date }) => date))];
  const recordedDays = recorded.map(dayNumber);
  const reportDay = dayNumber(reportDate);
  const baseYears = [...recorded, reportDate].map((date) => Number(date.slice(0, 4)));
  const years = [...new Set(baseYears.flatMap((year) => [year - 1, year, year + 1]))].sort((a, b) => b - a);

  /** 오늘을 넘지 않고, 기록의 날짜나 보고 기준일에서 반년 안에 드는 해. 최근 해부터. */
  const candidates = (monthDay: string) => years.flatMap((year) => {
    const date = `${year}-${monthDay}`;
    if (!isValidIsoDate(date) || date > todayIso) return [];
    const day = dayNumber(date);
    const recordGap = Math.min(...recordedDays.map((other) => Math.abs(other - day)), Infinity);
    const reportGap = Math.abs(reportDay - day);
    return Math.min(recordGap, reportGap) <= HALF_YEAR ? [{ date, recordGap, reportGap }] : [];
  });
  const latestBeforeReport = (monthDay: string) => years.map((year) => `${year}-${monthDay}`)
    .find((date) => isValidIsoDate(date) && date <= reportDate && date <= todayIso);

  /** 이 월일이 연도 없이 적힌 자리. */
  const placesOf = (month: string, day: string, monthDay: string) => [
    ...monthDayMarks.filter(({ date }) => date === monthDay).map(({ start }) => start),
    ...Array.from(source.matchAll(new RegExp(`(?<![\\d./-])0?${Number(month)}[-/.]0?${Number(day)}(?!\\d)`, 'g')), (match) => match.index),
  ].filter((place) => !fullMarks.some(({ start, end }) => start <= place && place < end));
  /** 바로 앞이나 뒤에 적힌 날짜와 한 달 안에 드는 해. `2026-06-01 입원` 아래의 `06-02`가 그렇다. */
  const besideDates = (places: readonly number[], monthDay: string) => [...new Set(places.flatMap((place) => {
    const next = fullMarks.findIndex(({ start }) => start > place);
    const beside = next < 0 ? fullMarks.slice(-1) : fullMarks.slice(Math.max(0, next - 1), next + 1);
    return beside.flatMap(({ date }) => [-1, 0, 1].map((shift) => `${Number(date.slice(0, 4)) + shift}-${monthDay}`)
      .filter((found) => isValidIsoDate(found) && found <= todayIso && Math.abs(dayNumber(found) - dayNumber(date)) <= MONTH));
  }))];
  /** `2021`, `'21`, `21년 3월`. 뒤에 월이 없는 `21년`은 기간일 수 있어 읽지 않는다. */
  const isYearWritten = (year: string) => new RegExp(`(?<!\\d)(?:(?:${year}|['’]${year.slice(2)})(?!\\d)|${year.slice(2)}[ \\t]*년[ \\t]*\\d{1,2}[ \\t]*월)`).test(source);

  const read = (raw: string): DatedValue => {
    const match = raw.match(MONTH_DAY_RE);
    if (!match) return { value: raw, basis: 'settled' };
    const [, given, month, day] = match;
    const monthDay = `${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const date = given ? `${given}-${monthDay}` : '';
    const written = recorded.filter((item) => item.endsWith(monthDay));
    const places = placesOf(month, day, monthDay);
    // 원문에 없는 월일은 AI가 기간을 더해 계산한 날짜일 수 있어 그대로 둔다. 원문에 없는 날짜는 검증기가 따로 알린다.
    if (date && (places.length === 0 || written.includes(date))) return { value: date, basis: 'settled' };
    if (!date && places.length === 0 && written.length === 1) return { value: written[0], basis: 'settled' };

    const found = candidates(monthDay);
    const beside = besideDates(places, monthDay);
    const only = found.length === 1 ? found[0] : undefined;
    const fromRecord = beside.length === 1 ? beside[0] : only && only.recordGap <= HALF_YEAR ? only.date : undefined;
    const unknown: DatedValue = { value: `${Number(month)}/${Number(day)}`, basis: 'unknown' };
    // 전체 날짜가 하나도 없어도 `2021년 복용. 3/2 발진`처럼 적힌 해를 AI가 읽었으면 그 해를 지킨다.
    if (date && (recorded.length > 0 || (date <= todayIso && isYearWritten(given)))) {
      // AI가 '작년' 같은 말을 읽고 적은 해일 수 있다. 계산과 어긋나도 다른 해로 바꾸지 않고, 기록에 없는 해면 묻는다.
      if (date === fromRecord) return { value: date, basis: 'settled' };
      const grounded = date <= todayIso && (isYearWritten(given) || found.some((item) => item.date === date));
      return grounded ? { value: date, basis: 'estimated' } : unknown;
    }
    // 과거력의 날짜 옆에 이번 일이 적혀 있을 수 있다. 보고 기준일이 다른 해를 가리키면 정하지 않는다.
    const agrees = (value: string) => found.every((item) => item.reportGap > HALF_YEAR || item.date === value);
    if (fromRecord && agrees(fromRecord)) return { value: fromRecord, basis: 'settled' };
    const close = found.filter(({ recordGap }) => recordGap <= MONTH);
    const picked = only ?? (close.length === 1 && agrees(close[0].date) ? close[0] : undefined);
    if (picked) return { value: picked.date, basis: 'estimated' };
    const latest = recorded.length === 0 && found.length === 0 ? latestBeforeReport(monthDay) : undefined;
    return latest ? { value: latest, basis: 'estimated' } : unknown;
  };
  return { read, candidates, latestBeforeReport };
}

const yearReaderOf = (c: AdrCase, todayIso: string) => createYearReader([c.rawEmr, c.detail].join('\n'), reportDateOf(c), todayIso);

type DateField = 'startDate' | 'endDate';
export interface DateCell { table: 'adrRows' | 'suspectRows' | 'concomRows'; index: number; field: DateField; name: string; label: string; value: string }

/** 표의 날짜 칸. 연도를 물을 때 기준이 되는 발현일이 먼저 온다. */
function dateCells(c: AdrCase): DateCell[] {
  const cells = (table: DateCell['table'], rows: readonly (AdrRow | SuspectRow | ConcomRow)[]) => rows.flatMap((row, index) => {
    const name = (('term' in row ? row.term : row.drug) ?? '').trim();
    return (['startDate', 'endDate'] as const).map((field): DateCell => ({
      table, index, field, name, value: (row[field] ?? '').trim(),
      label: `${name} ${field === 'endDate' ? '종료일' : table === 'adrRows' ? '발현일' : '시작일'}`,
    }));
  });
  // 예전 저장 문서에는 표나 날짜 칸이 없을 수 있다.
  return [...cells('adrRows', c.adrRows ?? []), ...cells('suspectRows', c.suspectRows ?? []), ...cells('concomRows', c.concomRows ?? [])]
    .filter((cell) => !isPlaceholderText(cell.name) && cell.value);
}

/** AI가 낸 날짜에 연도를 붙인다. 기록으로 정해지지 않는 해는 평가자가 표에 적어 둔 같은 월일의 해를 따른다. */
export function createDateNormalizer(c: AdrCase, todayIso: string): (raw: string) => string {
  const { read } = yearReaderOf(c, todayIso);
  const entered = dateCells(c).map(({ value }) => value).filter((value) => isValidIsoDate(value) && value <= todayIso);
  return (raw) => {
    const result = read(raw);
    if (result.basis === 'settled') return result.value;
    const [month, day] = raw.split(/[-/.]/).slice(-2);
    const same = [...new Set(entered.filter((value) => value.endsWith(`-${month.padStart(2, '0')}-${day.padStart(2, '0')}`)))];
    return same.length === 1 ? same[0] : result.value;
  };
}

const KEY = 'date-partial:';
const cellKey = ({ table, index, name, field }: DateCell) =>
  `${{ adrRows: 'adr', suspectRows: 'suspect', concomRows: 'concom' }[table]}:${index}:${name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')}:${field}:`;
/** 질문이 다루는 칸에 처음 적혀 있던 값. 질문이 다루지 않으면 null이다. */
const askedValue = (question: EditQuestionItem, cell: DateCell): string | null => {
  if (!question.key?.startsWith(KEY)) return null;
  const part = question.key.slice(KEY.length).split('||').find((item) => item.startsWith(cellKey(cell)));
  return part === undefined ? null : part.slice(cellKey(cell).length);
};
const isClosed = (q: EditQuestionItem) => q.status === 'unknown' || q.status === 'not_applicable' || q.status === 'answered';

/** 연도를 아직 확인하지 않은 칸을 질문 하나로 묶는다. */
export function yearQuestion(c: AdrCase, todayIso: string, isSettled: (cell: DateCell) => boolean): { key: string; cells: DateCell[]; years: string[] } | null {
  const closed = (c.editQuestionItems ?? []).filter(isClosed);
  const cells = dateCells(c).filter((cell) => isYearlessPartialDate(cell.value)
    && !isSettled(cell) && !closed.some((q) => askedValue(q, cell) !== null));
  if (cells.length === 0) return null;
  const parsed = parseMonthDay(cells[0].value);
  const reader = yearReaderOf(c, todayIso);
  const dates = parsed ? [reader.latestBeforeReport(parsed), ...reader.candidates(parsed).map(({ date }) => date)] : [];
  const years = [...new Set(dates.flatMap((date) => (date ? [date.slice(0, 4)] : [])))].slice(0, 3);
  return { key: KEY + cells.map((cell) => cellKey(cell) + cell.value).join('||'), cells, years };
}

function parseMonthDay(value: string): string | null {
  const korean = parseKoreanDateValue(value);
  const [month, day] = korean ? [korean.month, korean.day ?? 1] : (value.match(MONTH_DAY_RE)?.slice(2).map(Number) ?? []);
  return month && day ? `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null;
}

function withYear(value: string, year: number): string {
  return parseKoreanDateValue(value) ? `${year}년 ${value}` : `${year}-${parseMonthDay(value)}`;
}

/** 연도 질문에 쓴 답의 해. `2021`, `2021년`, `21년`, `'21`을 읽고, 읽지 못하면 null이다. */
function answeredYear(answer: string): number | null {
  const match = answer.trim().match(/^(?:(\d{4})(?!\d)|['’](\d{2})(?!\d)|(\d{2})[ \t]*년)/);
  if (!match) return null;
  return match[1] ? Number(match[1]) : expandTwoDigitYear(Number(match[2] ?? match[3]));
}

/** 연도 질문인데 답에서 해를 읽지 못했는지. 이때 질문을 닫으면 빈 연도가 남은 채 다시 묻지 않게 된다. */
export const isUnreadYearAnswer = (question: EditQuestionItem | undefined, answer: string): boolean =>
  Boolean(question?.key?.startsWith(KEY)) && answeredYear(answer) === null;

/**
 * 연도 질문의 답을 그 질문이 다룬 모든 칸에 넣는다. 첫 칸이 그 해이고 나머지는 첫 칸과 가장 가까운 해다.
 * 그사이 직접 고친 칸과 달력에 없는 날짜가 되는 칸은 건드리지 않는다.
 */
export function applyYearAnswer(c: AdrCase, question: EditQuestionItem | undefined, answer: string): AdrCase {
  const year = answeredYear(answer);
  if (!question || !year) return c;
  const cells = dateCells(c).filter((cell) => askedValue(question, cell) === cell.value);
  if (cells.length === 0) return c;
  const next = { ...c, adrRows: [...c.adrRows], suspectRows: [...c.suspectRows], concomRows: [...c.concomRows] };
  let base: number | undefined;
  for (const { table, index, field, value } of cells) {
    const monthDay = parseMonthDay(value);
    const gap = (candidate: number) => Math.abs(dayNumber(`${candidate}-${monthDay}`) - (base ?? 0));
    const options = (base === undefined ? [year] : [year, year - 1, year + 1]).filter((candidate) => isValidIsoDate(`${candidate}-${monthDay}`));
    if (options.length === 0) continue;
    const nearest = options.reduce((best, candidate) => (gap(candidate) < gap(best) ? candidate : best));
    base ??= dayNumber(`${nearest}-${monthDay}`);
    const rows = next[table] as Array<AdrRow | SuspectRow | ConcomRow>;
    rows[index] = { ...rows[index], [field]: withYear(value, nearest) };
  }
  return base === undefined ? c : next;
}

const YEAR_NOTICE_ID = 'year_estimate';
/**
 * 추정한 연도를 확인 목록에 한 줄로 알린다. 리뷰 전부터 표에 있었는데 추정이라고 알린 적이 없는 날짜는
 * 평가자가 정한 것이므로 뺀다. 같은 내용을 이미 확인했으면 그 상태를 지킨다.
 */
export function withYearNotice(reviewed: AdrCase, before: AdrCase, todayIso: string): AdrCase {
  const { read } = yearReaderOf(reviewed, todayIso);
  const told = before.evalSummary.doubts.find(({ id }) => id === YEAR_NOTICE_ID);
  const decided = new Set(dateCells(before).map(({ value }) => value).filter((value) => !told?.text.includes(value)));
  const labels = new Map<string, string>();
  for (const { value, label } of dateCells(reviewed)) {
    const result = read(value);
    if (result.basis === 'estimated' && result.value === value && !decided.has(value) && !labels.has(value)) labels.set(value, label);
  }
  const others = reviewed.evalSummary.doubts.filter(({ id }) => id !== YEAR_NOTICE_ID);
  if (labels.size === 0 && others.length === reviewed.evalSummary.doubts.length) return reviewed;
  const text = `원문에 연도가 없어 추정한 날짜입니다: ${[...labels].map(([date, label]) => `${label} ${date}`).join(', ')}`;
  const notice = { id: YEAR_NOTICE_ID, text, resolved: told?.text === text && told.resolved };
  return { ...reviewed, evalSummary: { ...reviewed.evalSummary, doubts: labels.size > 0 ? [...others, notice] : others } };
}
