import { detectSwitchPairs, normalizeDateKey, parseOutpatientVisits } from './emrExtract';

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
  투여중지: /(?:투여|복용|약물)?\s*(?:중단|중지|보류|멈추[가-힣]*|멈췄[가-힣]*|멈춤)|교체|(?:약제|약물|처방|약)(?:을|를|로|으로)?\s*(?:변경|교체|전환)(?!\s*(?:없|하지|않))|\b(?:discontinu\w*|stop(?:ped)?|withdraw\w*|hold|d\/c)\b/i,
  용량감소: /(?:감량|용량\s*감소|용량\s*줄임|dose\s*reduc|dose\s*decreas|down[\s-]?titrat|줄여|줄임)/i,
  용량증가: /(?:증량|용량\s*증가|용량\s*늘림|dose\s*increas|up[\s-]?titrat|늘려|늘림)/i,
};

/** 일시적 중지·보류는 영구 중단으로 추정하지 않는다. */
function isTransientStopWindow(window: string, matchIndex: number, matchLength: number): boolean {
  const around = window.slice(Math.max(0, matchIndex - 22), matchIndex + matchLength + 26);
  if (/(?:일시적|잠시|일시|잠깐|temporar|hold)[^.\n]{0,14}(?:중단|중지|멈추|멈췄|보류|hold)/i.test(around)) {
    return !/(?:영구|완전|최종|결국|permanent)/i.test(around);
  }
  return /(?:중단|중지|멈추|멈췄|보류)[^.\n]{0,14}(?:재개|다시\s*(?:시작|투여|복용)|재시작|resum)/i.test(around)
    && /(?:일시적|잠시|일시|잠깐|temporar)/i.test(around);
}

const DRUG_FORM_SUFFIX_RE = /(?:서방정|연질캡슐|경질캡슐|정|주|캡슐|시럽|산|액|주사|tab|inj|cap)$/i;

/** 약물명에서 함량·제형을 뺀, 원문 문장 안에서 찾을 핵심 토큰을 만든다. */
function actionDrugKey(drug: string): string {
  const base = drugIdentityToken(drug);
  if (!base) return '';
  const stripped = base.replace(DRUG_FORM_SUFFIX_RE, '');
  return stripped.length >= 2 ? stripped : base;
}

function rowHasSourceEvidence(source: string, drug: string, action: ActiveDrugAction): boolean {
  const key = actionDrugKey(drug);
  if (!key || !compact(source).includes(key)) return false;
  const flat = source.replace(/\s+/g, ' ');
  const evidenceRe = new RegExp(ACTION_EVIDENCE_RE[action].source, 'gi');
  for (const match of flat.matchAll(evidenceRe)) {
    const start = match.index ?? 0;
    const window = flat.slice(Math.max(0, start - 80), start + match[0].length + 80);
    if (!compact(window).includes(key)) continue;
    if (action === '투여중지' && isTransientStopWindow(window, start - Math.max(0, start - 80), match[0].length)) continue;
    if (!nearestDrugBinding(flat, start, window, start - Math.max(0, start - 80), drug)) continue;
    return true;
  }
  return false;
}

/** 문장 부근에서 다른 약물보다 대상 약물이 조치 표현에 더 가까운지 확인한다. */
function nearestDrugBinding(
  source: string,
  absoluteAnchor: number,
  window: string,
  windowStart: number,
  drug: string,
): boolean {
  const target = drugIdentityToken(drug);
  if (!target) return false;
  const targetTokens = Array.from(new Set([
    target,
    ...drug
      .replace(/\([^)]*\)/g, ' ')
      .split(/[\s,]+/)
      .map((token) => compact(token))
      .filter((token) => token.length >= 2 && !/^\d+$/.test(token)),
  ]));
  const lowered = source.toLowerCase();
  let targetDist: number | null = null;
  for (const token of targetTokens) {
    let index = lowered.indexOf(token, Math.max(0, absoluteAnchor - 120));
    while (index >= 0 && index <= absoluteAnchor + 120) {
      const distance = Math.abs(index + token.length / 2 - absoluteAnchor);
      if (targetDist === null || distance < targetDist) targetDist = distance;
      index = lowered.indexOf(token, index + 1);
    }
  }
  if (targetDist === null || targetDist > 80) return false;
  const otherRe = /(?:[가-힣]{2,}(?:정|주|캡슐|시럽|연고|패치|산|액)|[A-Za-z][A-Za-z0-9-]{2,}\s*(?:\d+(?:\.\d+)?\s*)?(?:mg|mcg|g|ml|iu|tab|inj|cap))/gi;
  for (const match of source.slice(Math.max(0, absoluteAnchor - 120), absoluteAnchor + 120).matchAll(otherRe)) {
    const token = compact(match[0]);
    if (!token || targetTokens.some((candidate) => token.includes(candidate) || candidate.includes(token))) continue;
    const absoluteIndex = Math.max(0, absoluteAnchor - 120) + (match.index ?? 0);
    const distance = Math.abs(absoluteIndex + match[0].length / 2 - absoluteAnchor);
    if (distance < targetDist) return false;
  }
  void window;
  void windowStart;
  return true;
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

const STOP_PHRASE_RE = /(투여\s*중단|복용\s*중단|약물\s*중단|중단|중지|멈추[가-힣]*|멈췄[가-힣]*|멈춤|discontinu\w*|stop(?:ped)?|withdraw\w*)/i;
const LAST_DOSE_RE = /(마지막|최종|last)\s*(복용|투여|dose)?/i;
const UNTIL_DOSE_RE = /까지.*?(?:복용|투여|사용)/;
const CONDITIONAL_STOP_RE = /(발생하면|발생\s*시|나타나면|주의\s*:|필요\s*시|예정|계획|prn|조건부)/i;
const NEGATED_STOP_RE = /(?:중단|중지|멈추|멈췄|끊)[^.\n]{0,8}(?:하지\s*않|않았|않음|않고|않는다|없이)/;

interface TargetDate {
  year: string;
  month: number;
  day?: number;
}

function parseTargetDate(date: string): TargetDate | null {
  const cleaned = date.trim().replace(/[-/.]/g, '-');
  const ymd = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) return { year: ymd[1], month: Number(ymd[2]), day: Number(ymd[3]) };
  const ym = cleaned.match(/^(\d{4})-(\d{1,2})$/);
  if (ym) return { year: ym[1], month: Number(ym[2]) };
  return null;
}

function dateMatches(flat: string, target: TargetDate): Array<{ index: number; length: number }> {
  const raw: Array<{ index: number; length: number }> = [];
  const add = (index: number, length: number) => raw.push({ index, length });
  for (const m of flat.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    if (m[1] === target.year && Number(m[2]) === target.month && target.day !== undefined && Number(m[3]) === target.day) {
      add(m.index ?? 0, m[0].length);
    }
  }
  for (const m of flat.matchAll(/(?<!\d)(\d{4})\s*년\s*(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?/g)) {
    const sameYearMonth = m[1] === target.year && Number(m[2]) === target.month;
    if (!sameYearMonth) continue;
    if (target.day !== undefined && (!m[3] || Number(m[3]) !== target.day)) continue;
    add(m.index ?? 0, m[0].length);
  }
  if (target.day !== undefined) {
    for (const m of flat.matchAll(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
      if (Number(m[1]) !== target.month || Number(m[2]) !== target.day) continue;
      const prefix = flat.slice(Math.max(0, (m.index ?? 0) - 10), m.index ?? 0);
      if (/\d{4}\s*년\s*$/.test(prefix) || /\d{4}[-/.]\s*$/.test(prefix)) continue;
      add(m.index ?? 0, m[0].length);
    }
    for (const m of flat.matchAll(/(?<![\d./-])(\d{1,2})[-/.](\d{1,2})(?![\d./-])/g)) {
      if (Number(m[1]) !== target.month || Number(m[2]) !== target.day) continue;
      const prefix = flat.slice(Math.max(0, (m.index ?? 0) - 10), m.index ?? 0);
      if (/\d{4}[-/.]\s*$/.test(prefix)) continue;
      add(m.index ?? 0, m[0].length);
    }
  } else {
    for (const m of flat.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})(?!\d)/g)) {
      if (m[1] === target.year && Number(m[2]) === target.month) add(m.index ?? 0, m[0].length);
    }
  }
  const sorted = raw.sort((a, b) => a.index - b.index || b.length - a.length);
  const accepted: Array<{ index: number; length: number }> = [];
  for (const item of sorted) {
    if (accepted.some((prev) => item.index < prev.index + prev.length && item.index + item.length > prev.index)) continue;
    accepted.push(item);
  }
  return accepted;
}

function matchIndexInWindow(window: string, re: RegExp): number {
  return window.search(re);
}

/** 원문에 해당 약물의 마지막 복용·중단 날짜가 명시되어 있는지 확인한다. 줄바꿈·한글 날짜·다른 연도 반례를 구분한다. */
export function hasExplicitLastDoseDate(source: string, drug: string, date: string): boolean {
  const target = parseTargetDate(date);
  const drugKey = drugIdentityToken(drug);
  if (!target || !drugKey) return false;
  const blocks = (source || '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n|\n(?=\s*(?:외래경과|입원경과|퇴원\s*요약|작성과|간호일지|투약기록|MAR|Lab|LAB|검사결과))/i);
  for (const block of blocks) {
    const flat = block.replace(/\n+/g, ' ');
    for (const match of dateMatches(flat, target)) {
      const windowStart = Math.max(0, match.index - 100);
      const windowEnd = Math.min(flat.length, match.index + match.length + 120);
      const window = flat.slice(windowStart, windowEnd);
      if (CONDITIONAL_STOP_RE.test(window) || NEGATED_STOP_RE.test(window)) continue;
      if (!compact(window).includes(drugKey)) continue;
      const stopIndex = matchIndexInWindow(window, STOP_PHRASE_RE);
      const lastIndex = matchIndexInWindow(window, LAST_DOSE_RE);
      const untilIndex = matchIndexInWindow(window, UNTIL_DOSE_RE);
      const untilAttached = /^까지/.test(flat.slice(match.index + match.length, match.index + match.length + 6));
      const beforeDateIndex = match.index - windowStart;
      let anchor: number | null = null;
      if (stopIndex >= 0) {
        if (isTransientStopWindow(window, stopIndex, window.match(STOP_PHRASE_RE)?.[0].length ?? 1)) continue;
        anchor = windowStart + stopIndex;
      } else if (untilAttached && untilIndex >= 0) {
        anchor = match.index;
      } else if (lastIndex >= 0) {
        anchor = windowStart + lastIndex;
      }
      if (anchor === null) continue;
      if (!nearestDrugBinding(flat, anchor, window, windowStart, drug)) continue;
      void beforeDateIndex;
      return true;
    }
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
