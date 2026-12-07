import { detectSwitchPairs, normalizeDateKey, parseOutpatientVisits } from './emrExtract';

/**
 * 외래경과에서 확인되지 않은 의심약 종료일과, 발현 후 교체 처방된 약물의 병용약 오분류를
 * LLM 응답과 무관하게 결정론적으로 보정한다.
 */

export interface DrugRowLike {
  drug: string;
  startDate?: string;
  endDate?: string;
}

function compact(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:mg|g|ml|mcg|iu)\b/g, ' ')
    .replace(/[^a-z0-9가-힣]+/g, '')
    .trim();
}

/** 약물명에서 함량·제형 표기를 뺀 비교용 핵심 토큰을 만든다. */
export function drugIdentityToken(value: string): string {
  const withoutSalt = value.replace(/\([^)]*\)/g, ' ').trim();
  const head = withoutSalt.split(/[,\s]+/).filter(Boolean).slice(0, 2).join('');
  return compact(head || withoutSalt);
}

function sameDrugToken(left: string, right: string): boolean {
  const a = drugIdentityToken(left);
  const b = drugIdentityToken(right);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

export function isOutpatientRecord(source: string): boolean {
  return parseOutpatientVisits(source).length > 0 || /외래\s*경과/.test(source);
}

const STOP_PHRASE_RE = /(투여\s*중단|복용\s*중단|약물\s*중단|중단|중지|discontinu|stopped|withdraw)/i;
const LAST_DOSE_RE = /(마지막|최종|last)\s*(복용|투여|dose)?/i;
const UNTIL_DOSE_RE = /까지.*?(?:복용|투여|사용)/;
const CONDITIONAL_STOP_RE = /(발생하면|발생\s*시|나타나면|주의\s*:)/;

function buildExplicitDatePattern(date: string): RegExp | null {
  const cleaned = date.trim().replace(/[-/.]/g, '-');
  const ymd = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    const [, year, month, rawDay] = ymd;
    return new RegExp(`(?<!\\d)(?:${year}[-/.]?)?0?${Number(month)}[-/.]0?${Number(rawDay)}(?!\\d)`);
  }
  const ym = cleaned.match(/^(\d{4})-(\d{1,2})$/);
  if (ym) {
    const [, year, month] = ym;
    return new RegExp(`(?<!\\d)${year}[-/.]0?${Number(month)}(?!\\d)`);
  }
  return null;
}

/** 원문에 해당 약물의 마지막 복용·중단 날짜(연-월 또는 연-월-일)가 함께 명시되어 있는지 확인한다. */
export function hasExplicitLastDoseDate(source: string, drug: string, date: string): boolean {
  const dateRe = buildExplicitDatePattern(date);
  if (!dateRe) return false;
  const drugKey = drugIdentityToken(drug);
  for (const line of source.split('\n')) {
    const collapsed = line.replace(/\s+/g, ' ');
    if (!dateRe.test(collapsed)) continue;
    if (CONDITIONAL_STOP_RE.test(collapsed)) continue;
    const hasStop = LAST_DOSE_RE.test(collapsed) || STOP_PHRASE_RE.test(collapsed);
    const hasUntilDose = UNTIL_DOSE_RE.test(collapsed) && new RegExp(`${dateRe.source}\\s*까지`).test(collapsed);
    if (!hasStop && !hasUntilDose) continue;
    if (drugKey && !compact(collapsed).includes(drugKey)) continue;
    return true;
  }
  return false;
}

/**
 * 외래 환자는 처방 변경일이 있어도 실제 마지막 복용일을 알 수 없으므로,
 * 원문에 명시적 최종 복용·중단 날짜가 없으면 의심약 `endDate`를 빈칸으로 유지한다.
 * 입원 투약기록이나 명시적 날짜가 있으면 값을 보존한다.
 */
export function applyOutpatientEndDateGuardrail<T extends DrugRowLike>(rows: T[], source: string): T[] {
  if (!isOutpatientRecord(source)) return rows;
  let changed = false;
  const next = rows.map((row) => {
    const endDate = (row.endDate ?? '').trim();
    if (!endDate || !row.drug.trim()) return row;
    if (hasExplicitLastDoseDate(source, row.drug, endDate)) return row;
    changed = true;
    return { ...row, endDate: '' };
  });
  return changed ? next : rows;
}

function comparableIsoDate(value?: string): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimmed)) return normalizeDateKey(trimmed);
  const ym = trimmed.match(/^(\d{4})[-/.](\d{1,2})$/);
  return ym ? `${ym[1]}-${ym[2].padStart(2, '0')}` : '';
}

function comparePartialIso(left: string, right: string): number {
  const prefixLen = Math.min(left.length, right.length);
  if (prefixLen === 0) return 0;
  return left.slice(0, prefixLen).localeCompare(right.slice(0, prefixLen));
}

/**
 * 이상반응 발현 후 기존 의심약을 대체해 새로 처방된 약(switch drug)은
 * 발현 당시 동시 투여된 병용약이 아니므로 병용약 목록에서 제외한다.
 * 의심약이 확인되고 교체 시점이 발현·현 의심약 투여 전의 과거 이력이 아닐 때만 적용한다.
 */
export function applySwitchDrugConcomGuardrail<T extends DrugRowLike>(
  rows: T[],
  source: string,
  suspectInputs: Array<string | DrugRowLike> = [],
  adrOnsetDates: string[] = [],
): T[] {
  if (rows.length === 0) return rows;
  const suspects: DrugRowLike[] = suspectInputs
    .map((item) => (typeof item === 'string' ? { drug: item } : item))
    .filter((item) => item.drug.trim());
  if (suspects.length === 0) return rows;

  const pairs = detectSwitchPairs(source);
  if (pairs.length === 0) return rows;

  const onsetDates = adrOnsetDates.map(comparableIsoDate).filter(Boolean).sort();
  const earliestOnset = onsetDates[0] ?? '';

  const next = rows.filter((row) => {
    const matchingPairs = pairs.filter((candidate) => sameDrugToken(candidate.to, row.drug));
    if (matchingPairs.length === 0) return true;

    const rowStart = comparableIsoDate(row.startDate);
    if (rowStart && earliestOnset && comparePartialIso(rowStart, earliestOnset) < 0) {
      return true;
    }

    const activeSwitch = matchingPairs.some((pair) => {
      const matchedSuspects = suspects.filter((suspect) => sameDrugToken(suspect.drug, pair.from));
      if (matchedSuspects.length === 0) return false;
      const pairDate = comparableIsoDate(pair.date);
      if (!pairDate) return true;
      if (earliestOnset && comparePartialIso(pairDate, earliestOnset) < 0) {
        return false;
      }
      const suspectStarts = matchedSuspects
        .map((suspect) => comparableIsoDate(suspect.startDate))
        .filter(Boolean)
        .sort();
      const latestSuspectStart = suspectStarts[suspectStarts.length - 1];
      if (latestSuspectStart && comparePartialIso(pairDate, latestSuspectStart) < 0) {
        return false;
      }
      return true;
    });

    return !activeSwitch;
  });

  return next.length === rows.length ? rows : next;
}
