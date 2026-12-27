import { CLAUSE_SPLIT_RE } from './evalContext';
import { comparePartialDates, parseKoreanDateValue } from '../utils/dateValidation';

const CLOCK_GLOBAL_RE = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!\d)/g;
const ISO_DATETIME_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?)?$/;

const BARE_CLOCK_RE = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const DATED_CLOCK_RE =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?:\s+(.+))?$/;
const LABELED_CLOCK_RE = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s+(.+)$/;
const ADMIN_LABEL_RE =
  /^(?:(?:첫\s*)?(?:실제\s*)?(?:투여|투약|복용|주입|주사|접종)|administered|given|started)$/i;
const ONSET_LABEL_RE = /^(?:발현|발생|시작|onset)$/i;
const NARRATIVE_CLOCK_REJECT_RE =
  /(?:\d{1,2}:\d{2}\s*(?:~|–|—|-|또는|or|to|\/)\s*\d{1,2}:\d{2}|\d{1,2}:\d{2}\s*(?:경|쯤|전후|이전|이후)|(?:약|대략|approx\.?|around|about)\s*\d{1,2}:\d{2}|처방|오더|예정|희망일|계획|관찰|내원|외래|미상|불명|모름|추정|불확실|불분명|미확인|확인되지|여부|아님|아니|ordered|planned|scheduled|approx)/i;
const PRIOR_EXPOSURE_RE =
  /(?:선행\s*(?:노출|투여|투약|복용)|이전(?:부터|에)?\s*(?:복용|투여|투약|사용)|기존\s*(?:복용|투여|투약|증상)|이미\s*(?:복용|투여|투약)|prior\s+exposure)/i;
const AGGRAVATION_RE = /(?:악화|worsen|aggravat|exacerbat)/i;
const POST_ONSET_AGGRAVATION_RE = /(?:이후|발현\s*후|발생\s*후|시작\s*후)/;
const PRIOR_NEGATED_RE = /(?:없음|없다|없었|없이|없어|아니|아님|부인|배제|no\s+prior|without)/i;
const PRIOR_GENERIC_REF_RE = /(?:의심약|해당\s*약|동일\s*약|이\s*약|증상)/;
const TEMPORAL_CONFLICT_RE =
  /(?:선후\s*관계|시간(?:적)?\s*(?:선후)?\s*관계)[^.\n]{0,16}(?:불명|미상|미확인|확인되지\s*않|확정되지\s*않|불일치|모름)|(?:투여|투약|복용|발현)\s*시점[^.\n]{0,16}(?:불명|미상|미확인|불일치)/;

function padClock(hour: string, minute: string): string {
  return `${hour.padStart(2, '0')}:${minute}`;
}

function uniqueClocksIn(text: string): string[] {
  const clocks = new Set<string>();
  for (const match of text.matchAll(CLOCK_GLOBAL_RE)) {
    clocks.add(padClock(match[1], match[2]));
  }
  return Array.from(clocks);
}

function isValidClockLabel(
  label: string,
  hour: number,
  labelRe: RegExp,
  allowEmpty: boolean,
): boolean {
  const clean = label.trim();
  if (!clean) return allowEmpty;
  const unwrapped = clean.match(/^\(([^()]+)\)$/)?.[1]?.trim() ?? clean;
  if (labelRe.test(unwrapped)) return true;
  if (clean === '(오전)' || clean === '오전') return hour >= 0 && hour <= 11;
  if (clean === '(오후)' || clean === '오후') return hour >= 12 && hour <= 23;
  return false;
}

/**
 * 단독 시각, 동일 날짜+시각, 또는 허용된 짧은 라벨·시각과 일치하는 오전/오후 표기만 결합한다.
 * 부가어(아님·여부 미확인 등), 타 날짜, 상대날짜, 복수 시각, 불일치 오전/오후는 모두 거부한다.
 */
function extractStrictLabeledClock(
  value: string | undefined,
  labelRe: RegExp,
  expectedDay?: string | null,
): string {
  const text = (value || '').normalize('NFKC').trim();
  if (!text) return '';
  const bare = text.match(BARE_CLOCK_RE);
  if (bare) return padClock(bare[1], bare[2]);
  const dated = text.match(DATED_CLOCK_RE);
  if (dated) {
    const day = dayKeyOf(dated[1]);
    if (!day || !expectedDay || day !== expectedDay) return '';
    if (!isValidClockLabel(dated[4] ?? '', Number(dated[2]), labelRe, true)) return '';
    return padClock(dated[2], dated[3]);
  }
  const labeled = text.match(LABELED_CLOCK_RE);
  if (labeled && isValidClockLabel(labeled[3], Number(labeled[1]), labelRe, false)) {
    return padClock(labeled[1], labeled[2]);
  }
  return '';
}

/** 실제 투여 시각만 추출한다. 부가어·타 날짜·범위·모호·복수 시각은 빈 문자열을 돌려준다. */
export function extractAdminClock(value?: string, expectedDay?: string | null): string {
  return extractStrictLabeledClock(value, ADMIN_LABEL_RE, expectedDay);
}

/** 실제 발현 시각만 추출한다. 부가어·타 날짜·관찰·처방·범위·복수 시각은 빈 문자열을 돌려준다. */
export function extractOnsetClock(value?: string, expectedDay?: string | null): string {
  return extractStrictLabeledClock(value, ONSET_LABEL_RE, expectedDay);
}

function extractNarrativeSegmentClock(segment: string): string {
  if (NARRATIVE_CLOCK_REJECT_RE.test(segment)) return '';
  const clocks = uniqueClocksIn(segment);
  return clocks.length === 1 ? clocks[0] : '';
}

/** 분리된 날짜와 시각을 결합한다. 날짜에 이미 다른 시각이 있으면 충돌로 보고 날짜만 남긴다. */
export function combineDateAndClock(
  dateValue: string,
  clockSource: string | undefined,
  kind: 'admin' | 'onset',
): string {
  const dateText = (dateValue || '').normalize('NFKC').trim();
  if (!dateText) return '';
  const dt = dateText.match(ISO_DATETIME_RE);
  if (dt) {
    const datePart = `${dt[1]}-${dt[2].padStart(2, '0')}-${dt[3].padStart(2, '0')}`;
    const extra = kind === 'admin'
      ? extractAdminClock(clockSource, datePart)
      : extractOnsetClock(clockSource, datePart);
    if (dt[4]) {
      const embedded = padClock(dt[4], dt[5]);
      return extra && extra !== embedded ? datePart : `${datePart} ${embedded}`;
    }
    return extra ? `${datePart} ${extra}` : datePart;
  }
  const expectedDay = dayKeyOf(dateText);
  if (!expectedDay) return dateText;
  const clock = kind === 'admin'
    ? extractAdminClock(clockSource, expectedDay)
    : extractOnsetClock(clockSource, expectedDay);
  return clock ? `${expectedDay} ${clock}` : dateText;
}

export function dayKeyOf(raw: string): string | null {
  const text = (raw || '').normalize('NFKC').trim();
  if (!text) return null;
  const match = text.match(ISO_DATETIME_RE);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  const korean = parseKoreanDateValue(text);
  if (korean?.year && korean.day !== undefined) {
    return `${korean.year}-${String(korean.month).padStart(2, '0')}-${String(korean.day).padStart(2, '0')}`;
  }
  return null;
}

function clockOfDateTime(raw: string): string {
  const match = (raw || '').normalize('NFKC').trim().match(ISO_DATETIME_RE);
  return match && match[4] ? padClock(match[4], match[5]) : '';
}

/**
 * 다른 날은 날짜 비교를 유지하고, 같은 날은 양쪽에 명확하고 서로 다른 시각이 있을 때만 선후를 정한다.
 * 시각 누락·동일 분·모호·부분 날짜는 구간이 겹치는 것으로 보아 null을 돌려준다.
 */
export function compareTemporalValues(
  a: string,
  b: string,
): { cmp: -1 | 0 | 1 | null; sameDayClock: boolean } {
  const cmp = comparePartialDates(a, b);
  if (cmp === null) return { cmp: null, sameDayClock: false };
  if (cmp !== 0) {
    const dayA = dayKeyOf(a);
    const dayB = dayKeyOf(b);
    const sameDayClock = Boolean(dayA && dayB && dayA === dayB);
    return { cmp: cmp < 0 ? -1 : 1, sameDayClock };
  }
  const dayA = dayKeyOf(a);
  const dayB = dayKeyOf(b);
  if (!dayA || !dayB || dayA !== dayB) return { cmp: null, sameDayClock: false };
  const clockA = clockOfDateTime(a);
  const clockB = clockOfDateTime(b);
  if (!clockA || !clockB || clockA === clockB) return { cmp: null, sameDayClock: false };
  return { cmp: clockA < clockB ? -1 : 1, sameDayClock: true };
}

const ADMIN_EVENT_RE = /(?:투여|투약|복용|주입|주사|접종)/;
const ADMIN_STOP_RE = /(?:중단|중지|종료|보류|감량)/;
const ONSET_EVENT_RE = /(?:발현|발생|시작|onset)/i;
const EXPLICIT_DATE_RE = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g;
const TRAILING_DOSE_RE = /\s+\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u|t|정|캡슐|주|amp|vial)\b.*$/i;

export interface SameDayPairContext {
  drug?: string;
  term?: string;
  /** 구조화 시각 칸에 거절된/모호한 HH:MM 표기가 있으면 본문 추론을 금지한다. */
  structuredClockBlocked?: boolean;
}

function normalizeLabelTokens(label?: string, isDrug = false): string[] {
  const cleaned = (label || '').normalize('NFKC').trim();
  if (!cleaned) return [];
  if (isDrug) {
    const base = cleaned.replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ').replace(TRAILING_DOSE_RE, '').trim();
    return base ? [base.toLowerCase()] : [];
  }
  return cleaned
    .split(/[\s,;/·()[\]+-]+/)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length >= 2);
}

function segmentMatchesTokens(segment: string, tokens: readonly string[], isDrug: boolean): boolean {
  if (tokens.length === 0) return true;
  const lowered = segment.toLowerCase();
  return tokens.some((token) => {
    if (!isDrug) return lowered.includes(token);
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(lowered);
  });
}

/** 날짜 문자열이 같은 달력일(시각 제외)을 가리키는지 반환한다. */
export function sharedDayOf(a: string, b: string): string | null {
  const dayA = dayKeyOf(a);
  const dayB = dayKeyOf(b);
  return dayA && dayB && dayA === dayB ? dayA : null;
}

/** 구조화 날짜·시각 값이 이미 시각 토큰을 갖고 있는지 확인한다. */
export function hasClockToken(value?: string): boolean {
  return /\d{1,2}:\d{2}/.test(value || '');
}

/** 투여·발현을 직접 서술하는 절 안에 시각 토큰이 있는지 확인한다(활력징후 측정 등 무관 시각 제외). */
export function hasRelevantClockToken(detail?: string): boolean {
  const text = (detail || '').normalize('NFKC').trim();
  if (!text) return false;
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .some((clause) => (ADMIN_EVENT_RE.test(clause) || ONSET_EVENT_RE.test(clause)) && hasClockToken(clause));
}

const POST_ADMIN_SPLIT_RE =
  /(?:투여|투약|복용|주입|주사|접종)(?:받은|한|된)?\s*(?:(직후|후|뒤|이후|이내)|(\d+(?:\.\d+)?)\s*(초|분|시간)\s*(?:후|뒤|만에|이내))/;

/**
 * 같은 날짜에 구조화 시각이 비어 있을 때만 본문 절의 명시적 투여·발현 시각 선후를 확인한다.
 * 동일 날짜 안에서 투여 시각 < 발현 시각(또는 자정을 넘지 않는 명시적 상대 시간)이 유일하게 성립할 때만 true.
 */
export function hasSameDayNarrativeClockOrder(
  detail: string,
  sharedDay: string,
  pair?: SameDayPairContext,
): boolean {
  const text = (detail || '').normalize('NFKC').trim();
  if (!text || !sharedDay || pair?.structuredClockBlocked) return false;
  const drugTokens = normalizeLabelTokens(pair?.drug, true);
  const adrTokens = normalizeLabelTokens(pair?.term, false);
  const segments = text
    .split(CLAUSE_SPLIT_RE)
    .flatMap((clause) => clause.split(/(?:,\s*|;\s*)/))
    .map((segment) => segment.trim())
    .filter(Boolean);
  const adminClocks = new Set<string>();
  const onsetClocks = new Set<string>();
  for (const segment of segments) {
    const explicitDates = segment.match(EXPLICIT_DATE_RE) ?? [];
    if (explicitDates.some((date) => dayKeyOf(date) && dayKeyOf(date) !== sharedDay)) continue;
    const inlineSplit = POST_ADMIN_SPLIT_RE.exec(segment);
    if (inlineSplit && ONSET_EVENT_RE.test(segment) && !ADMIN_STOP_RE.test(segment)) {
      const splitEnd = inlineSplit.index + inlineSplit[0].length;
      const adminPart = segment.slice(0, splitEnd);
      const onsetPart = segment.slice(splitEnd).trim();
      if (segmentMatchesTokens(adminPart, drugTokens, true) && segmentMatchesTokens(onsetPart, adrTokens, false)) {
        const adminClock = extractNarrativeSegmentClock(adminPart);
        const onsetClock = extractNarrativeSegmentClock(onsetPart);
        if (adminClock && onsetClock) {
          adminClocks.add(adminClock);
          onsetClocks.add(onsetClock);
          continue;
        }
        if (adminClock && inlineSplit[2] && !hasClockToken(onsetPart) && !NARRATIVE_CLOCK_REJECT_RE.test(onsetPart)) {
          const factor = inlineSplit[3] === '시간' ? 60 : inlineSplit[3] === '초' ? 1 / 60 : 1;
          const deltaMin = Number(inlineSplit[2]) * factor;
          const adminMin = Number(adminClock.slice(0, 2)) * 60 + Number(adminClock.slice(3, 5));
          const onsetMin = Math.floor(adminMin + deltaMin);
          if (Number.isFinite(deltaMin) && deltaMin > 0 && onsetMin < 1440) {
            adminClocks.add(adminClock);
            onsetClocks.add(padClock(String(Math.floor(onsetMin / 60)), String(onsetMin % 60)));
            continue;
          }
        }
      }
    }
    if (ADMIN_EVENT_RE.test(segment) && !ADMIN_STOP_RE.test(segment) && segmentMatchesTokens(segment, drugTokens, true)) {
      const clock = extractNarrativeSegmentClock(segment);
      if (clock) adminClocks.add(clock);
    }
    if (ONSET_EVENT_RE.test(segment) && segmentMatchesTokens(segment, adrTokens, false)) {
      const clock = extractNarrativeSegmentClock(segment);
      if (clock) onsetClocks.add(clock);
    }
  }
  if (adminClocks.size !== 1 || onsetClocks.size !== 1) return false;
  const [adminClock] = adminClocks;
  const [onsetClock] = onsetClocks;
  return adminClock < onsetClock;
}

const TIME_NOTE_IGNORE_RE = /(?:예정|희망일|이전|계획|scheduled|planned)/i;
const TIME_NOTE_DATE_RE =
  /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]\d{2}:\d{2})?)\b|(\d{4}\s*년\s*\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?)/g;

/** `adr.timeNote`에서 미래 예정·과거 기준 문구가 아닌 관찰/발현 날짜를 추출한다. */
export function extractTimeNoteDates(timeNote?: string): string[] {
  const text = (timeNote || '').trim();
  if (!text) return [];
  const out: string[] = [];
  for (const clause of text.split(CLAUSE_SPLIT_RE)) {
    const clean = clause.trim();
    if (!clean || TIME_NOTE_IGNORE_RE.test(clean)) continue;
    for (const match of clean.matchAll(TIME_NOTE_DATE_RE)) {
      const raw = (match[1] || match[2] || '').trim();
      if (!raw) continue;
      if (match[1]) {
        const [datePart, timePart] = raw.split(/[ T]/);
        const parts = datePart.split(/[-/.]/);
        if (parts.length === 3) {
          const iso = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
          out.push(timePart ? `${iso} ${timePart}` : iso);
        }
      } else {
        out.push(raw);
      }
    }
  }
  return out;
}

/** 같은 날 시각 역전을 바로잡기 전에 선행 노출·악화·시점 충돌 단서가 있는지 확인한다. */
export function hasPriorExposureOrAggravationOrConflict(detail: string, pair?: SameDayPairContext): boolean {
  const text = (detail || '').trim();
  if (!text) return false;
  const pairTokens = [...normalizeLabelTokens(pair?.drug, true), ...normalizeLabelTokens(pair?.term, false)];
  return text
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .some((clause) => {
      if (TEMPORAL_CONFLICT_RE.test(clause)) return true;
      if (PRIOR_NEGATED_RE.test(clause)) return false;
      if (PRIOR_EXPOSURE_RE.test(clause)) {
        if (!pair?.drug && !pair?.term) return true;
        return PRIOR_GENERIC_REF_RE.test(clause) || segmentMatchesTokens(clause, pairTokens, false);
      }
      if (AGGRAVATION_RE.test(clause) && !POST_ONSET_AGGRAVATION_RE.test(clause)) {
        if (!pair?.drug && !pair?.term) return true;
        return PRIOR_GENERIC_REF_RE.test(clause) || segmentMatchesTokens(clause, pairTokens, false);
      }
      return false;
    });
}
