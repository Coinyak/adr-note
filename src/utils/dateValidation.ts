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

export function isValidDrugDate(val: string): boolean {
  const trimmed = val.trim();
  const yearOnly = trimmed.match(/^(\d{4})$/);
  if (yearOnly) return Number(yearOnly[1]) >= 1;
  const month = trimmed.match(/^(\d{4})-(\d{2})$/);
  if (month) return Number(month[2]) >= 1 && Number(month[2]) <= 12;
  return isValidIsoDate(trimmed);
}

/**
 * Recognizes yearless partial date expressions (e.g., "6월", "6월 초", "6월 15일", "06-15", "6/15")
 * so tables preserve raw text with a year-confirmation notice instead of flagging them as format errors.
 */
export function isYearlessPartialDate(val: string): boolean {
  const trimmed = (val ?? '').trim();
  if (!trimmed || isValidDrugDate(trimmed)) return false;
  const koMonth = trimmed.match(/^(\d{1,2})\s*월(?:\s*(?:초|중순|말|(\d{1,2})\s*일))?$/);
  if (koMonth) {
    const month = Number(koMonth[1]);
    const day = koMonth[2] ? Number(koMonth[2]) : null;
    return month >= 1 && month <= 12 && (day === null || (day >= 1 && day <= 31));
  }
  const md = trimmed.match(/^(\d{1,2})[./-](\d{1,2})$/);
  if (md) {
    const month = Number(md[1]);
    const day = Number(md[2]);
    return month >= 1 && month <= 12 && day >= 1 && day <= 31;
  }
  return false;
}

/**
 * Compares two valid partial dates only up to the precision they share.
 * Returns -1 when a < b, 0 when equal at that precision, 1 when a > b,
 * and null when either value is empty or not a supported date.
 */
export function comparePartialDates(a: string, b: string): number | null {
  const left = (a ?? '').trim();
  const right = (b ?? '').trim();
  if (!left || !right) return null;
  if (!isValidDrugDate(left) || !isValidDrugDate(right)) return null;
  const precision = Math.min(left.length, right.length);
  if (precision !== 4 && precision !== 7 && precision !== 10) return null;
  const l = left.slice(0, precision);
  const r = right.slice(0, precision);
  return l < r ? -1 : l > r ? 1 : 0;
}

export function isEndBeforeStart(start: string, end: string): boolean {
  return comparePartialDates(end, start) === -1;
}

export function isAfterToday(value: string, todayIso: string): boolean {
  return comparePartialDates(value, todayIso) === 1;
}
