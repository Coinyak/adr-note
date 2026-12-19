import { comparePartialDates, isValidDrugDate } from '../utils/dateValidation';
import { evidenceDrugToken } from './treatmentEvidence';

interface DateMention {
  iso: string;
  index: number;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function toIso(year: number, month: number, day?: number): string | null {
  if (year < 1 || month < 1 || month > 12) return null;
  if (day !== undefined && (day < 1 || day > 31)) return null;
  return day === undefined ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`;
}

/** 문장 안의 ISO·한글·월일 날짜를 찾아 ISO 부분 날짜로 바꾼다. */
export function extractDateMentions(text: string, referenceYear?: number): DateMention[] {
  const source = (text || '').normalize('NFKC');
  const hits: DateMention[] = [];
  const covered: Array<[number, number]> = [];
  const push = (match: RegExpMatchArray, iso: string | null) => {
    if (!iso || !isValidDrugDate(iso)) return;
    const index = match.index ?? 0;
    const end = index + match[0].length;
    if (covered.some(([start, stop]) => index < stop && end > start)) return;
    covered.push([index, end]);
    hits.push({ iso, index });
  };
  for (const match of source.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    push(match, toIso(Number(match[1]), Number(match[2]), Number(match[3])));
  }
  for (const match of source.matchAll(/(?<!\d)(\d{4})\s*년\s*(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?/g)) {
    push(match, toIso(Number(match[1]), Number(match[2]), match[3] ? Number(match[3]) : undefined));
  }
  for (const match of source.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})(?![-/.\d])/g)) {
    push(match, toIso(Number(match[1]), Number(match[2])));
  }
  if (referenceYear) {
    for (const match of source.matchAll(/(?<![\d년])(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
      push(match, toIso(referenceYear, Number(match[1]), Number(match[2])));
    }
    for (const match of source.matchAll(/(?<![\d./-])(\d{1,2})[./](\d{1,2})(?![\d./])/g)) {
      push(match, toIso(referenceYear, Number(match[1]), Number(match[2])));
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

function referenceYearOf(values: Array<string | undefined>, detail?: string): number | undefined {
  for (const value of values) {
    const match = (value || '').match(/\b((?:19|20)\d{2})\b/);
    if (match) return Number(match[1]);
  }
  const fallback = (detail || '').match(/\b((?:19|20)\d{2})\b/);
  return fallback ? Number(fallback[1]) : undefined;
}

function clausesOf(text: string): string[] {
  return (text || '')
    .replace(/\r\n?/g, '\n')
    .split(/[.!?。\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

const STOP_RE = /(?:중단|중지|끊(?:었|음|는다|고|기)?|감량|마지막\s*(?:복용|투여|투약)|투여\s*중지|discontinu\w*|stop(?:ped)?|withdraw\w*)/i;
const NEGATED_STOP_RE = /(?:중단|중지|감량)[^.\n]{0,8}(?:하지\s*않|않았다|않음|않고|없이)/;

function cleanDate(value?: string): string {
  const trimmed = (value || '').trim();
  return trimmed && isValidDrugDate(trimmed) ? trimmed : '';
}

/** 원문에서 대상 약물의 중단·마지막 복용 날짜를 찾는다(행에 날짜가 비었을 때만 사용). */
export function narrativeStopDate(detail: string, suspectDrug: string, referenceYear?: number): string {
  const drugKey = evidenceDrugToken(suspectDrug);
  if (!drugKey) return '';
  const candidates: string[] = [];
  for (const clause of clausesOf(detail)) {
    if (NEGATED_STOP_RE.test(clause)) continue;
    if (!STOP_RE.test(clause) || !clause.toLowerCase().replace(/[^0-9a-z가-힣]+/g, '').includes(drugKey)) continue;
    const dates = extractDateMentions(clause, referenceYear);
    if (dates.length === 0) continue;
    const stopMatch = clause.match(STOP_RE);
    const stopIndex = stopMatch?.index ?? 0;
    const chosen = [...dates].sort((a, b) => {
      const da = Math.abs(a.index - stopIndex);
      const db = Math.abs(b.index - stopIndex);
      return da - db;
    })[0];
    if (chosen) candidates.push(chosen.iso);
  }
  if (candidates.length === 0) return '';
  // 가장 최근 중단·복용일을 현재 회차의 조치로 본다.
  const sorted = candidates.sort((a, b) => comparePartialDates(a, b) ?? 0);
  return sorted[sorted.length - 1] || '';
}

const RECOVERY_RE = /(?:호전|회복|해소|소실|완화|정상화|subsid\w*|resolv\w*|improv\w*|normaliz\w*)/i;

/** 원문에서 이상반응 회복·호전 날짜를 찾는다(행에 날짜가 비었을 때만 사용). */
export function narrativeRecoveryDate(detail: string, adrTerm: string, referenceYear?: number): string {
  const term = (adrTerm || '').normalize('NFKC').trim().toLowerCase();
  const candidates: string[] = [];
  for (const clause of clausesOf(detail)) {
    if (!RECOVERY_RE.test(clause)) continue;
    // 다른 증상의 회복 문장을 현재 이상반응 근거로 쓰지 않는다.
    if (term && !clause.toLowerCase().includes(term)) continue;
    const dates = extractDateMentions(clause, referenceYear);
    for (const date of dates) {
      const after = clause.slice(date.index + 1, date.index + 18);
      const before = clause.slice(Math.max(0, date.index - 14), date.index);
      // "소실된 뒤인 5월 7일 … 중단"처럼 회복 뒤 다른 사건을 가리키는 날짜는 제외한다.
      if (/^\s*(?:뒤|후|이후)(?:인|에|에는|는)?\s*$/.test(before) || /^\s*(?:뒤|후|이후)(?:인|에|은|는)?/.test(after)) {
        if (STOP_RE.test(clause)) continue;
      }
      candidates.push(date.iso);
    }
  }
  if (candidates.length === 0) return '';
  return candidates.sort((a, b) => comparePartialDates(a, b) ?? 0)[0];
}

function isFullDay(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && isValidDrugDate(iso);
}

export interface DechallengeTimingInput {
  baseline: boolean | null;
  suspectEndDate?: string;
  suspectStartDate?: string;
  adrEndDate?: string;
  adrStartDate?: string;
  detail?: string;
  suspectDrug?: string;
  adrTerm?: string;
}

/**
 * 중단·감량 후 호전은 그 조치가 회복보다 앞서거나 같은 날짜여야 인정한다.
 * 중단이 이미 기록된 회복 뒤에 이뤄졌다면 가점을 주지 않고 미상(null)으로 둔다.
 * 반대 방향의 감점을 강제하지 않는다.
 */
export function adjustDechallengeByTiming(input: DechallengeTimingInput): boolean | null {
  if (input.baseline !== true) return input.baseline;
  const detail = input.detail || '';
  const referenceYear = referenceYearOf(
    [input.adrEndDate, input.adrStartDate, input.suspectEndDate, input.suspectStartDate],
    detail,
  );
  const stopDate = cleanDate(input.suspectEndDate)
    || narrativeStopDate(detail, input.suspectDrug || '', referenceYear);
  const recoveryDate = cleanDate(input.adrEndDate)
    || narrativeRecoveryDate(detail, input.adrTerm || '', referenceYear);
  if (!stopDate || !recoveryDate) return true;
  const cmp = comparePartialDates(stopDate, recoveryDate);
  if (cmp === null) return true;
  if (cmp > 0) return null;
  if (cmp === 0 && !(isFullDay(stopDate) && isFullDay(recoveryDate))) return null;
  return true;
}
