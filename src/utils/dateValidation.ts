import { dateMarkersIn } from '../domain/verification/numericDates';
export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Literal template placeholders such as YYYY, YYYY-MM and YYYY-MM-DD. */
export function isDatePlaceholderValue(val?: string | null): boolean {
  return /^Y{4}(?:[-/.]M{2})?(?:[-/.]D{2})?$/i.test((val ?? '').trim());
}

const KOREAN_FULL_DATE_RE = /^(\d{4})\s*년\s*(\d{1,2})\s*월(?:\s*(?:초|중순|말)|(?:\s*(\d{1,2})\s*일))?$/;
const KOREAN_PARTIAL_DATE_RE = /^(\d{1,2})\s*월(?:\s*(?:초|중순|말|(\d{1,2})\s*일))?$/;
const MONTH_DAY_RE = /^(\d{1,2})[./-](\d{1,2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** 윤년 여부를 모르는 연도 없는 날짜는 2월 29일까지 허용하고 2월 31일은 거부한다. */
function isValidMonthDay(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export interface ParsedKoreanDate {
  year?: number;
  month: number;
  day?: number;
  /** `6월 초`처럼 일자가 없는 표기까지 포함해 월 단위 정밀도를 뜻한다. */
  precision: 7 | 10;
}

/** `2025년 6월`, `2025년 6월 3일`, `6월`, `6월 중순` 같은 한글 날짜 표기를 해석한다. */
export function parseKoreanDateValue(val: string): ParsedKoreanDate | null {
  const trimmed = (val ?? '').normalize('NFKC').trim();
  const full = trimmed.match(KOREAN_FULL_DATE_RE);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = full[3] ? Number(full[3]) : undefined;
    if (year < 1 || month < 1 || month > 12) return null;
    if (day !== undefined && !isValidMonthDay(year, month, day)) return null;
    return { year, month, ...(day !== undefined ? { day } : {}), precision: day !== undefined ? 10 : 7 };
  }
  const partial = trimmed.match(KOREAN_PARTIAL_DATE_RE);
  if (partial) {
    const month = Number(partial[1]);
    const day = partial[2] ? Number(partial[2]) : undefined;
    if (month < 1 || month > 12) return null;
    if (day !== undefined && !isValidMonthDay(2000, month, day)) return null;
    return { month, ...(day !== undefined ? { day } : {}), precision: day !== undefined ? 10 : 7 };
  }
  return null;
}

/** 한글 날짜를 비교·표시용 ISO 접두(`YYYY`/`YYYY-MM`/`YYYY-MM-DD`)로 바꾼다. */
export function normalizeKoreanDateToIso(val: string): string | null {
  const parsed = parseKoreanDateValue(val);
  if (!parsed) return null;
  if (!parsed.year) return null;
  const month = String(parsed.month).padStart(2, '0');
  if (parsed.day === undefined) return `${parsed.year}-${month}`;
  return `${parsed.year}-${month}-${String(parsed.day).padStart(2, '0')}`;
}

export function isValidIsoDate(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return true;
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * 붙여 쓴 `20261204`와 두 자리 연도로 적은 `26.12.04`를 `2026-12-04`로 바꾼다. 원문의 날짜를 읽는 공용 판독기와 같은 뜻으로 읽는다.
 * 앞의 두 자리가 월일 수도 있는 `03/05/26`, 달력에 없는 날짜, `26년 12월 4일`은 그대로 둔다.
 */
export function hyphenateCompactDate(val: string): string {
  const text = val.trim();
  const iso = text.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  if (isValidIsoDate(iso)) return iso;
  const [mark] = dateMarkersIn(text);
  const whole = mark?.date.length === 10 && mark.start === 0 && mark.end === text.length && !text.includes('년');
  const yearFirst = Number(text.slice(0, 2)) > 12 && Number.isNaN(Number(text[2]));
  return whole && yearFirst ? mark.date : val;
}

export function isValidIsoDateTime(val: string): boolean {
  const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return false;
  if (!isValidIsoDate(`${m[1]}-${m[2]}-${m[3]}`)) return false;
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

export function isValidDrugDate(val: string): boolean {
  const trimmed = val.trim();
  const yearOnly = trimmed.match(/^(\d{4})$/);
  if (yearOnly) return Number(yearOnly[1]) >= 1;
  const month = trimmed.match(/^(\d{4})-(\d{2})$/);
  if (month) return Number(month[2]) >= 1 && Number(month[2]) <= 12;
  if (KOREAN_FULL_DATE_RE.test(trimmed)) {
    const parsed = parseKoreanDateValue(trimmed);
    return Boolean(parsed && parsed.year !== undefined);
  }
  return isValidIsoDate(trimmed) || isValidIsoDateTime(trimmed);
}

/**
 * Recognizes yearless partial date expressions (e.g., "6월", "6월 초", "6월 15일", "06-15", "6/15")
 * so tables preserve raw text with a year-confirmation notice instead of flagging them as format errors.
 * `2월 31일`처럼 달력에 없는 날짜는 연도가 없어도 거부한다.
 */
export function isYearlessPartialDate(val: string): boolean {
  const trimmed = (val ?? '').trim();
  if (!trimmed || isValidDrugDate(trimmed)) return false;
  const koMonth = trimmed.match(KOREAN_PARTIAL_DATE_RE);
  if (koMonth) {
    const month = Number(koMonth[1]);
    const day = koMonth[2] ? Number(koMonth[2]) : null;
    return month >= 1 && month <= 12 && (day === null || isValidMonthDay(2000, month, day));
  }
  const md = trimmed.match(MONTH_DAY_RE);
  if (md) {
    const month = Number(md[1]);
    const day = Number(md[2]);
    return isValidMonthDay(2000, month, day);
  }
  return false;
}

interface ComparableDate {
  iso: string;
  precision: 4 | 7 | 10 | 16;
  yearless: boolean;
}

function toComparableDate(raw: string): ComparableDate | null {
  const value = (raw ?? '').normalize('NFKC').trim();
  if (!value) return null;
  const korean = parseKoreanDateValue(value);
  if (korean) {
    const month = String(korean.month).padStart(2, '0');
    if (!korean.year) {
      const iso = korean.day !== undefined ? `0000-${month}-${String(korean.day).padStart(2, '0')}` : `0000-${month}`;
      return { iso, precision: korean.precision, yearless: true };
    }
    const iso = korean.day !== undefined
      ? `${korean.year}-${month}-${String(korean.day).padStart(2, '0')}`
      : `${korean.year}-${month}`;
    return { iso, precision: korean.precision, yearless: false };
  }
  if (!isValidDrugDate(value)) return null;
  if (/^\d{4}$/.test(value)) return { iso: value, precision: 4, yearless: false };
  if (/^\d{4}-\d{2}$/.test(value)) return { iso: value, precision: 7, yearless: false };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { iso: value, precision: 10, yearless: false };
  const dateTimeMatch = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2})?$/);
  if (dateTimeMatch) {
    return { iso: `${dateTimeMatch[1]} ${dateTimeMatch[2]}`, precision: 16, yearless: false };
  }
  return null;
}

/**
 * Compares two valid partial dates only up to the precision they share.
 * Returns -1 when a < b, 0 when equal at that precision, 1 when a > b,
 * and null when either value is empty, unsupported, or one side has no year.
 */
export function comparePartialDates(a: string, b: string): number | null {
  const left = toComparableDate(a);
  const right = toComparableDate(b);
  if (!left || !right) return null;
  // 연도 없는 표기는 같은 연도 여부가 불명이므로 선후관계를 확정하지 않는다.
  if (left.yearless || right.yearless) return null;
  const precision = Math.min(left.precision, right.precision);
  const l = left.iso.slice(0, precision);
  const r = right.iso.slice(0, precision);
  return l < r ? -1 : l > r ? 1 : 0;
}

export function isEndBeforeStart(start: string, end: string): boolean {
  return comparePartialDates(end, start) === -1;
}

export function isAfterToday(value: string, todayIso: string): boolean {
  return comparePartialDates(value, todayIso) === 1;
}

/** Adds one date-format warning. Yearless partial dates are asked about once in `yearQuestion`. */
export function appendDateIssueWarning(
  warnings: string[],
  label: string,
  fieldName: string,
  raw: string,
): void {
  if (!raw.trim() || isDatePlaceholderValue(raw) || isValidDrugDate(raw)) return;
  if (isYearlessPartialDate(raw)) return;
  warnings.push(`${label} ${fieldName}("${raw}") 형식이 유효하지 않습니다.`);
}
