import { detectSwitchPairs, normalizeDateKey, parseOutpatientVisits } from './emrExtract';
import { classifyDrugActionClaim } from '../domain/emrIndex/contextTagger';
import { drugNameMatches } from './drugNameMatch';

/**
 * 외래경과에서 확인되지 않은 의심약 종료일과, 발현 후 교체 처방된 약물의 병용약 오분류를
 * LLM 응답과 무관하게 결정론적으로 보정한다.
 */

export interface DrugRowLike {
  drug: string;
  startDate?: string;
  endDate?: string;
  action?: string;
}

export interface RecordedActionGuardrailResult<T> {
  rows: T[];
  warnings: string[];
}

const ACTIVE_DRUG_ACTIONS = ['투여중지', '용량감소', '용량증가'] as const;
type ActiveDrugAction = (typeof ACTIVE_DRUG_ACTIONS)[number];

const ACTION_EVIDENCE_RE: Record<ActiveDrugAction, RegExp> = {
  투여중지: /(?:투여|복용|약물|약제)?\s*(?:중단|중지|보류|정지|종료|중절|끊|멈(?:추|췄|춰|춤|추었|추지|출)|그만(?:두|뒀|둬|두었|두지|둠)|끝(?:냈|내|냄))|(?:약제|약물|처방|약)(?:을|를|로|으로)?\s*(?:변경|교체|전환)(?!\s*(?:없|하지|않))|\b(?:discontinu\w*|stop(?:ped|s|ping)?|ceas\w*|withdraw\w*|hold|held|d\/c)\b/i,
  용량감소: /(?:감량|용량\s*감소|용량\s*줄임|dose\s*reduc|dose\s*decreas|down[\s-]?titrat|줄여|줄임)/i,
  용량증가: /(?:증량|용량\s*증가|용량\s*늘림|dose\s*increas|up[\s-]?titrat|늘려|늘림)/i,
};

const DRUG_FORM_SUFFIX_RE = /(?:서방정|연질캡슐|경질캡슐|정|주|캡슐|시럽|산|액|주사|tab|inj|cap)$/i;
const ACTION_CLAUSE_BOUND_RE = /[.!?。\n,;]/;
const ACTION_SCOPE_BREAK_RE =
  /[.!?。\n,;]|(?:했고|였고|이고|하고|했다가|였다가|하다가|발생해|발생하여|되어|되어서|해서|하여|다가|고서|면서|후|뒤|때|면|며|중|지만|으나)\s+/g;
const GENERIC_ADMIN_NOUN_RE = /^(?:복용|투약|투여|약물|약제|약|처방|복용량|투여량|용량|용법|복약|이약|해당약)$/;
const TRAILING_OBJECT_PARTICLE_RE = /(?:만을|만|을|를|은|는|이|가|의|도)$/;
const TRAILING_ADJUNCT_RE = /(?:후|뒤|이후|즉시|바로|당장|시|때|경우|중|에도|부터|까지|실제로|결국|최종적으로|다시)$/;
const DOSE_TOKEN_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|%|units?|정|캡슐|tab|tabs|cap|caps|inj|iv|po|sc|im|er|sr|xr|cr|dr|la))$/i;
const TIME_TOKEN_RE = /^\d+(?:[.,]\d+)?(?:일|시간|주|개월|년|월|째|회|번)?(?:째)?$/;

/** 약물명에서 함량·제형을 뺀, 원문 문장 안에서 찾을 핵심 토큰을 만든다. */
function actionDrugKey(drug: string): string {
  const base = drugIdentityToken(drug);
  if (!base) return '';
  const stripped = base.replace(DRUG_FORM_SUFFIX_RE, '');
  return stripped.length >= 2 ? stripped : base;
}

function actionClauseAround(source: string, start: number, end: number): { sourceStart: number; actionStart: number; actionEnd: number; clause: string } {
  let clauseStart = start;
  while (clauseStart > 0 && !ACTION_CLAUSE_BOUND_RE.test(source[clauseStart - 1])) clauseStart -= 1;
  let clauseEnd = end;
  while (clauseEnd < source.length && !ACTION_CLAUSE_BOUND_RE.test(source[clauseEnd])) clauseEnd += 1;
  return {
    sourceStart: clauseStart,
    actionStart: start - clauseStart,
    actionEnd: end - clauseStart,
    clause: source.slice(clauseStart, clauseEnd),
  };
}

function actionScopeBefore(clause: string, actionStart: number): string {
  const before = clause.slice(0, actionStart);
  let lastBreak = 0;
  for (const match of before.matchAll(ACTION_SCOPE_BREAK_RE)) {
    lastBreak = (match.index ?? 0) + match[0].length;
  }
  return before.slice(lastBreak);
}

function mentionsDrug(text: string, drug: string): boolean {
  const normalizedText = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const queries = new Set<string>();
  const raw = drug.normalize('NFKC').toLowerCase().trim();
  if (raw) queries.add(raw);
  const identity = drugIdentityToken(drug);
  if (identity) queries.add(identity);
  const withoutStrength = drug
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:mg|g|ml|mcg|iu)\b/gi, ' ')
    .trim()
    .normalize('NFKC')
    .toLowerCase();
  if (withoutStrength) queries.add(withoutStrength);
  if (Array.from(queries).some((query) => drugNameMatches(normalizedText, query))) return true;
  // 한글 약명이 조사 없이 다음 단어와 붙어 있어도 영문 부분 문자열 약물 경계는 지킨다.
  const key = actionDrugKey(drug);
  if (!key || !/[가-힣]/.test(key)) return false;
  const compactText = compact(text);
  let index = compactText.indexOf(key);
  while (index >= 0) {
    const before = compactText[index - 1] ?? '';
    const after = compactText[index + key.length] ?? '';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    index = compactText.indexOf(key, index + 1);
  }
  return false;
}

/** 조치 절의 문법적 목적어가 대상 약이 아닌 다른 약·대상이면 false로 막는다. */
function hasCompetingActionObject(scopeBefore: string, drug: string): boolean {
  const text = scopeBefore.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const exclusion = /(?:이외|외|빼고|제외하고?|대신|말고)(?:에|는)?\s+/.exec(text);
  if (exclusion) {
    const beforeExclusion = text.slice(0, exclusion.index);
    if (mentionsDrug(beforeExclusion, drug)) return true;
    if (mentionsDrug(text.slice((exclusion.index ?? 0) + exclusion[0].length), drug)) return false;
  }
  if (mentionsDrug(text, drug)) return false;
  const tokens = text.split(' ').filter(Boolean);
  while (tokens.length > 0) {
    const last = tokens[tokens.length - 1];
    if (DOSE_TOKEN_RE.test(last) || TIME_TOKEN_RE.test(last) || TRAILING_ADJUNCT_RE.test(last)) {
      tokens.pop();
      continue;
    }
    break;
  }
  if (tokens.length === 0) return false;
  const noun = compact(tokens[tokens.length - 1].replace(TRAILING_OBJECT_PARTICLE_RE, ''));
  if (!noun) return false;
  return !GENERIC_ADMIN_NOUN_RE.test(noun);
}

function rowHasSourceEvidence(source: string, drug: string, action: ActiveDrugAction): boolean {
  const key = actionDrugKey(drug);
  if (!key || !mentionsDrug(source, drug)) return false;
  const flat = source.replace(/\r\n?/g, '\n');
  const evidenceRe = new RegExp(ACTION_EVIDENCE_RE[action].source, 'gi');
  for (const match of flat.matchAll(evidenceRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const bounds = actionClauseAround(flat, start, end);
    const claim = classifyDrugActionClaim(bounds.clause, bounds.actionStart, bounds.actionEnd);
    if (claim.polarity !== 'affirmed' || claim.temporality !== 'current') continue;
    const scopeBefore = actionScopeBefore(bounds.clause, bounds.actionStart);
    if (hasCompetingActionObject(scopeBefore, drug)) continue;
    if (!mentionsDrug(scopeBefore, drug) && !mentionsDrug(flat.slice(0, start), drug)) continue;
    return true;
  }
  return false;
}

function priorRowRecordedAction<T extends DrugRowLike>(
  priorRows: T[],
  row: T,
  action: string,
): boolean {
  return priorRows.some((prior) => (
    prior.action?.trim() === action && sameDrugToken(prior.drug, row.drug)
  ));
}

/**
 * 교체 처방된 제품의 원문 오더 줄에 같은 약물의 다른 표기(성분명 등)가 괄호로 함께 적혀 있으면
 * 같은 약으로 본다. 예: `Zocor 20mg tab* (simvastatin)` 오더와 AI의 `simvastatin` 조치.
 * 화살표(`A -> B`) 교체 줄에서 새 약물을 중단으로 오인하지 않도록 괄호 안 표기만 비교한다.
 */
function switchPairLineMentionsDrug(source: string, pairFrom: string, drug: string): boolean {
  const fromKey = drugIdentityToken(pairFrom);
  if (!fromKey || !drugIdentityToken(drug)) return false;
  return source.split('\n').some((line) => {
    const flat = line.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '');
    if (!flat.includes(fromKey)) return false;
    for (const match of line.matchAll(/\(([^)]*)\)/g)) {
      if (sameDrugToken(match[1], drug)) return true;
    }
    return false;
  });
}

/**
 * 원문(쓰기 본문·EMR)과 기존 표 입력에 근거가 없는 투여중지/용량증감 조치를 비운다.
 * AI가 기록에 없는 `용량증가`·`투여중지`를 만들어 표·검토의견에 확정하는 것을 막는다.
 * 원문에 조치 표현이 있거나 사용자가 이미 표에 같은 조치를 입력한 경우에는 보존한다.
 */
export function applyRecordedDrugActionGuardrail<T extends DrugRowLike>(
  rows: T[],
  source: string,
  priorRows: T[] = [],
): RecordedActionGuardrailResult<T> {
  const warnings: string[] = [];
  const switchPairs = rows.some((row) => (row.action ?? '').trim() === '투여중지')
    ? detectSwitchPairs(source)
    : [];
  let changed = false;
  const next = rows.map((row) => {
    const action = (row.action ?? '').trim() as ActiveDrugAction;
    if (!ACTIVE_DRUG_ACTIONS.includes(action)) return row;
    if (!row.drug.trim()) return row;
    if (rowHasSourceEvidence(source, row.drug, action)) return row;
    if (action === '투여중지' && switchPairs.some((pair) => (
      sameDrugToken(pair.from, row.drug) ||
      (Boolean(pair.date) && switchPairLineMentionsDrug(source, pair.from, row.drug))
    ))) return row;
    if (priorRowRecordedAction(priorRows, row, action)) return row;
    changed = true;
    warnings.push(
      `약물 "${row.drug.trim()}"의 투여 조치("${action}")는 원문·입력 표에서 근거를 확인하지 못해 비웠습니다.`,
    );
    return { ...row, action: '' };
  });
  return { rows: changed ? next : rows, warnings };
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
