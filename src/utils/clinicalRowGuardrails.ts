import { detectSwitchPairs, parseOutpatientVisits } from './emrExtract';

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

/** 원문에 해당 약물의 마지막 복용·중단 날짜가 같은 날짜와 함께 명시되어 있는지 확인한다. */
export function hasExplicitLastDoseDate(source: string, drug: string, date: string): boolean {
  const day = date.trim().replace(/[-/.]/g, '-');
  if (!/^\d{4}-\d{1,2}-\d{1,2}$/.test(day)) return false;
  const [year, month, rawDay] = day.split('-');
  const monthDay = new RegExp(`(?<!\\d)(?:${year}[-/.]?)?0?${Number(month)}[-/.]0?${Number(rawDay)}(?!\\d)`);
  const drugKey = drugIdentityToken(drug);
  for (const line of source.split('\n')) {
    if (!monthDay.test(line.replace(/\s+/g, ' '))) continue;
    if (!LAST_DOSE_RE.test(line) && !STOP_PHRASE_RE.test(line)) continue;
    if (drugKey && !compact(line).includes(drugKey)) continue;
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

/**
 * 이상반응 발현 후 기존 의심약을 대체해 새로 처방된 약(switch drug)은
 * 발현 당시 동시 투여된 병용약이 아니므로 병용약 목록에서 제외한다.
 * 교체 전 약물이 의심약으로 기록된 경우에만 적용해 일반 처방 변경을 오인하지 않는다.
 */
export function applySwitchDrugConcomGuardrail<T extends DrugRowLike>(
  rows: T[],
  source: string,
  suspectDrugs: string[] = [],
): T[] {
  if (rows.length === 0) return rows;
  const pairs = detectSwitchPairs(source);
  if (pairs.length === 0) return rows;
  const suspects = suspectDrugs.filter((drug) => drug.trim());
  // 의심약 정보가 없으면 가장 최근 교체 한 건만 적용해 과거 처방 변경을 오인하지 않는다.
  const effectivePairs = suspects.length === 0 ? pairs.slice(-1) : pairs;
  const next = rows.filter((row) => {
    const pair = effectivePairs.find((candidate) => sameDrugToken(candidate.to, row.drug));
    if (!pair) return true;
    const fromIsSuspect = suspects.length === 0
      ? true
      : suspects.some((drug) => sameDrugToken(drug, pair.from));
    return !fromIsSuspect;
  });
  return next.length === rows.length ? rows : next;
}
