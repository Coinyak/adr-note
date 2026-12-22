import {
  findCompoundStrengths,
  findSingleDosages,
  normalizeDosageToken,
} from '../../utils/clinicalInvariantRules.mjs';
import {
  comparatorAround,
  isReferenceNumericContext,
  normalizeDrugName,
  type EvidenceComparator,
} from './numericEvidence';
import { dayKeysAt, dayMarkersIn, resolveDayKey, type DayKey } from './numericDayContext';

const TOTAL_PHRASE_BEFORE_END_RE =
  /(?:(?:1일|하루|일일)\s*총\s*(?:용량|량)|총\s*(?:용량|량)|daily\s+total(?:\s+dose)?|total\s+daily\s+dose)\s*(?:은|는|이|가|을|를|의|:)?\s*$/i;
const DRUG_STOPWORDS = /^(?:복용|투여|주사|경구|정맥|환자|당시|후|전|및|과|와|또는|그리고|총|총량|용량|시작|중지|중단|변경|위해|으로|에서|에는|에|부터|까지|의|가|이|은|는|을|를|로|1일|하루|일일|오늘|금일|당일|어제|전일|작일|내일|명일|daily|total|dose|of|for)$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function drugRegexFor(name: string): RegExp {
  return new RegExp(escapeRegex(name).replace(/\s+/g, '\\s*'), 'gi');
}

function totalContextAt(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 24), start).trimEnd();
  return TOTAL_PHRASE_BEFORE_END_RE.test(before);
}

/** 용량 앞에 적힌 약 이름 후보. 띄어쓰기를 남겨 '의심약 합성약 A'의 단어 경계를 구분한다. */
function drugPhraseNear(text: string, start: number, knownDrugs: readonly string[]): string {
  const boundary = Math.max(
    text.lastIndexOf('.', start - 1),
    text.lastIndexOf('!', start - 1),
    text.lastIndexOf('?', start - 1),
    text.lastIndexOf('\n', start - 1),
    text.lastIndexOf('。', start - 1),
  );
  const windowStart = Math.max(boundary + 1, start - 48);
  let best: { phrase: string; distance: number } | null = null;
  for (const name of knownDrugs) {
    const regex = drugRegexFor(name);
    for (const match of text.slice(windowStart, start).matchAll(regex)) {
      const matchStart = windowStart + (match.index ?? 0);
      const matchEnd = matchStart + match[0].length;
      const distance = start - matchEnd;
      if (distance < 0 || distance > 36) continue;
      if (!best || distance < best.distance) best = { phrase: name, distance };
    }
  }
  let prefix = text.slice(windowStart, start);
  if (totalContextAt(text, start)) {
    prefix = prefix.replace(TOTAL_PHRASE_BEFORE_END_RE, '').replace(/\s*(?:은|는|이|가|을|를|의)?\s*$/, '');
  }
  // '합성약 A 1일 2회 50mg'·'2026-12-20 합성약 A 50mg'처럼 빈도·날짜가 용량 앞에 와도 약명에서 제거한다.
  let withoutFrequency = removeFrequencyPhrases(prefix);
  const prefixMarkers = dayMarkersIn(withoutFrequency);
  for (const marker of [...prefixMarkers].sort((a, b) => b.start - a.start)) {
    withoutFrequency = withoutFrequency.slice(0, marker.start)
      + ' '.repeat(marker.end - marker.start)
      + withoutFrequency.slice(marker.end);
  }
  const tail = withoutFrequency
    .split(/[,;]|(?:[가-힣A-Za-z](?:및|과|와)(?=\s))|(?:\s+(?:및|과|와|그리고|또는)\s+)/)
    .pop() ?? withoutFrequency;
  const words = tail.trim().split(/\s+/).filter(Boolean);
  while (words.length > 0 && DRUG_STOPWORDS.test(words[0])) words.shift();
  while (words.length > 0 && DRUG_STOPWORDS.test(words[words.length - 1])) words.pop();
  if (words.length > 0) {
    // 조사가 붙은 약명('합성약 A를')은 조사를 뗀 같은 약명으로 정규화한다.
    words[words.length - 1] = words[words.length - 1].replace(/([가-힣A-Za-z0-9])(?:을|를|은|는|이|가|의|에서|으로|로|와|과|및|도|만)$/, '$1');
  }
  if (words.length === 0) return best?.phrase ?? '';
  const phrase = words.slice(-3).join(' ');
  const match = phrase.match(/([가-힣A-Za-z][가-힣A-Za-z0-9-]*(?:\s+[A-Za-z0-9가-힣][가-힣A-Za-z0-9-]*){0,2})$/);
  if (!match) return best?.phrase ?? '';
  return best && best.distance <= 12 ? best.phrase : match[1];
}

/** 약 이름 후보에 들어 있는 연속된 단어 묶음. 긴 것부터 돌려준다. */
function wordRunsOf(phrase: string): string[] {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  const runs: string[] = [];
  for (let size = words.length; size > 0; size -= 1) {
    for (let from = words.length - size; from >= 0; from -= 1) runs.push(normalizeDrugName(words.slice(from, from + size).join(' ')));
  }
  return runs;
}

/** '합성약 A'와 '합성약 A정'·'합성약 A (성분명)'처럼 뒤에 제형·성분만 붙은 이름. '합성약 AB'는 다른 이름이다. */
function sameNameStem(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 2 && long.startsWith(short)
    && !(/[a-z0-9]$/.test(short) && /^[a-z0-9]/.test(long.slice(short.length)));
}

/** '하루 50mg'·'50mg/day'처럼 하루 양으로 적힌 용량. '1일 2회 50mg'은 1회량이므로 해당하지 않는다. */
function dailyAmountAt(text: string, fact: Pick<DoseFact, 'start' | 'end'>): boolean {
  return /(?:1일|하루(?:에)?|일일|daily)\s*$/i.test(text.slice(Math.max(0, fact.start - 10), fact.start))
    || /^\s*\/\s*(?:일|day|d)(?![A-Za-z가-힣])/i.test(text.slice(fact.end, fact.end + 8));
}

export interface DoseFact {
  kind: 'single' | 'compound';
  normalized: string;
  raw: string;
  start: number;
  end: number;
  comparator: EvidenceComparator;
  key: string;
  reference: boolean;
}

export function extractDoseFacts(text: string): DoseFact[] {
  const facts: DoseFact[] = [];
  const seen = new Set<string>();
  const push = (start: number, end: number, raw: string, token: string, kind: DoseFact['kind']) => {
    const normalized = normalizeDosageToken(token);
    if (!normalized) return;
    const comparator = comparatorAround(text, start, end);
    const key = `${comparator}${normalized}`;
    if (seen.has(`${start}:${kind}:${key}`)) return;
    seen.add(`${start}:${kind}:${key}`);
    facts.push({
      kind,
      normalized,
      raw: raw.trim(),
      start,
      end,
      comparator,
      key,
      reference: isReferenceNumericContext(text, start, end),
    });
  };
  for (const compound of findCompoundStrengths(text)) {
    push(compound.index, compound.end, compound.raw, compound.raw, 'compound');
  }
  for (const single of findSingleDosages(text)) {
    // '1.8 mg/dL'은 검사값의 단위이지 약의 용량이 아니다.
    if (/^\s*\/\s*dl\b/i.test(text.slice(single.end, single.end + 8))) continue;
    const raw = (single as { raw?: string }).raw || text.slice(single.index, single.end);
    push(single.index, single.end, raw, single.token, 'single');
  }
  return facts.sort((a, b) => a.start - b.start);
}

export interface DoseGrounding {
  knownDrugs: string[];
  /** 공백을 없앤 원문. 약 이름이 원문에 실제로 있는지 확인한다. */
  normalizedSource: string;
  doseUnion: Set<string>;
  doseByDrug: Map<string, Set<string>>;
  /** 날짜·회차 문맥별 근거. 회차(날짜)를 섞어 다른 날의 총량·용량을 허용하지 않는다. */
  doseUnionDay: Map<string, Set<string>>;
  doseByDrugDay: Map<string, Map<string, Set<string>>>;
  totalUnionDay: Map<string, Set<string>>;
  totalByDrugDay: Map<string, Map<string, Set<string>>>;
  /** 용량·총량 근거가 있는 기준일. 연도 없는 표기를 맞출 때 쓴다. */
  sourceDays: Set<DayKey>;
}

function addToken(map: Map<string, Set<string>>, key: string, token: string): void {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key)!.add(token);
}

function addDayToken(
  map: Map<string, Map<string, Set<string>>>,
  key: string,
  day: DayKey,
  token: string,
): void {
  if (!map.has(key)) map.set(key, new Map());
  addToken(map.get(key)!, day, token);
}

// 용량 바로 뒤(또는 앞)에 붙은 빈도만 같은 투약 지시로 본다. 다른 명사·서술어가 끼면
// 증상 횟수·다른 약 빈도일 수 있으므로 총량을 파생하지 않는다.
const FREQ_GAP_RE = /^\s*(?:을|를|씩|으로|로)?\s*$/;
// 용량 뒤에는 투여 경로·'1정씩'·쉼표·여는 괄호까지 같은 지시로 본다. 2정 이상은 1회량이 달라지므로 연결하지 않는다.
const DOSE_TO_FREQ_GAP_RE =
  /^\s*(?:을|를|씩|으로|로)?\s*[,(]?\s*(?:\[?(?:p\.?o\.?|i\.?v\.?|s\.?c\.?|i\.?m\.?)\]?|경구(?:로)?|정맥(?:으로)?|피하(?:로)?|근육(?:으로)?)?\s*(?:1\s*(?:정|캡슐|포|t|c|tabs?|caps?)(?:씩)?)?\s*[,(]?\s*$/i;
const ADMINISTRATION_RE =
  /투여|복용|투약|처방|사용|주사|경구|정맥|유지|시작|증량|감량|중단|\b(?:po|iv|sc|im)\b/i;
const EVENT_AFTER_FREQ_RE = /발생|호소|나타[나났]|있었|관찰|보였|보임|겪/;

/** '50mg 1일 2회 구토 발생'처럼 빈도 뒤에 투약 서술 없이 사건이 오면 증상 횟수일 수 있다. */
function frequencyDescribesEvent(text: string, frequencyEnd: number): boolean {
  const rest = text.slice(frequencyEnd).split(/[,;!?。\n]|\.(?!\d)/)[0] ?? '';
  if (/^\s*(?:로|씩|\))?\s*(?:후|이후|뒤)/.test(rest)) return false;
  const event = EVENT_AFTER_FREQ_RE.exec(rest);
  return Boolean(event) && !ADMINISTRATION_RE.test(rest.slice(0, event?.index ?? 0));
}

const PRN_OR_STOP_RE =
  /(?:필요\s*시|필요할\s*때|\bprn\b|as\s+needed|보류|일시(?:적|로)?|temporar|간헐|격일|매주|주\s*\d*\s*회|weekly|once\s+a\s+week|q\d+\s*[-~]\s*\d+h)/i;

function frequencyHitsIn(text: string): Array<{ start: number; end: number; count: number }> {
  const hits: Array<{ start: number; end: number; count: number }> = [];
  const push = (start: number, end: number, count: number) => {
    if (!Number.isFinite(count) || count < 1 || count > 12) return;
    hits.push({ start, end, count });
  };
  const korean = /(\d+)\s*(?:회|번)\s*(?:\/|per\s*)?\s*(?:일|day)|(?:1일|하루|일)\s*(\d+)\s*(?:회|번)/gi;
  for (const match of text.matchAll(korean)) {
    const start = match.index ?? 0;
    push(start, start + match[0].length, Number(match[1] ?? match[2]));
  }
  const english = /(\d+)\s*times?\s*(?:a|per)\s*day|\b(qd|od|bid|tid|qid)\b|\b(once|twice|three\s+times|four\s+times)\s*(?:a|per)?\s*(?:day|daily)\b|\bq(\d{1,2})h\b|\bevery\s+(\d{1,2})\s*hours?\b|(\d{1,2})\s*시간\s*(?:마다|간격)/gi;
  for (const match of text.matchAll(english)) {
    const start = match.index ?? 0;
    let count = 0;
    if (match[1]) count = Number(match[1]);
    else if (match[2]) count = { qd: 1, od: 1, bid: 2, tid: 3, qid: 4 }[match[2].toLowerCase()] ?? 0;
    else if (match[3]) count = { once: 1, twice: 2, 'three times': 3, 'four times': 4 }[match[3].toLowerCase().replace(/\s+/g, ' ')] ?? 0;
    else {
      const hours = Number(match[4] ?? match[5] ?? match[6]);
      if (hours > 0 && hours <= 24 && 24 % hours === 0) count = 24 / hours;
    }
    push(start, start + match[0].length, count);
  }
  return hits.sort((a, b) => a.start - b.start);
}

function removeFrequencyPhrases(text: string): string {
  const hits = frequencyHitsIn(text);
  if (hits.length === 0) return text;
  let out = text;
  for (const hit of [...hits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, hit.start) + ' '.repeat(hit.end - hit.start) + out.slice(hit.end);
  }
  return out;
}

function computedTotalToken(doseToken: string, count: number): string {
  const match = doseToken.match(/^([\d.]+)([a-z]+)$/);
  if (!match) return '';
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return '';
  return normalizeDosageToken(`${Number((amount * count).toFixed(4))}${match[2]}`);
}

export function buildDoseGrounding(text: string, knownDrugs: readonly string[] = []): DoseGrounding {
  const grounding: DoseGrounding = {
    knownDrugs: [...knownDrugs],
    normalizedSource: normalizeDrugName(text),
    doseUnion: new Set<string>(),
    doseByDrug: new Map<string, Set<string>>(),
    doseUnionDay: new Map<string, Set<string>>(),
    doseByDrugDay: new Map<string, Map<string, Set<string>>>(),
    totalUnionDay: new Map<string, Set<string>>(),
    totalByDrugDay: new Map<string, Map<string, Set<string>>>(),
    sourceDays: new Set<DayKey>(),
  };
  const markers = dayMarkersIn(text);
  const facts = extractDoseFacts(text);
  const phrases = facts.map((fact) => drugPhraseNear(text, fact.start, knownDrugs));
  const names = new Set([...phrases, ...knownDrugs].map(normalizeDrugName).filter(Boolean));
  // '의심약 합성약 A 25mg'은 다른 곳에 적힌 '합성약 A'의 용량이기도 하다.
  const drugsAt = (index: number) => wordRunsOf(phrases[index]).filter((run) => names.has(run));
  const addTotal = (index: number, days: readonly DayKey[], token: string) => {
    days.forEach((day) => addToken(grounding.totalUnionDay, day, token));
    for (const drug of drugsAt(index)) {
      days.forEach((day) => addDayToken(grounding.totalByDrugDay, drug, day, token));
    }
  };
  facts.forEach((fact, index) => {
    if (fact.reference) return;
    const days = dayKeysAt(text, fact.start, markers);
    days.forEach((day) => grounding.sourceDays.add(day));
    const total = totalContextAt(text, fact.start);
    if (total || dailyAmountAt(text, fact)) addTotal(index, days, fact.key);
    if (total) return;
    grounding.doseUnion.add(fact.key);
    days.forEach((day) => addToken(grounding.doseUnionDay, day, fact.key));
    for (const drug of drugsAt(index)) {
      addToken(grounding.doseByDrug, drug, fact.key);
      days.forEach((day) => addDayToken(grounding.doseByDrugDay, drug, day, fact.key));
    }
  });
  const frequencies = frequencyHitsIn(text);
  if (frequencies.length > 0) {
    const isBoundary = (index: number) => {
      const ch = text[index];
      if (ch === ',' || ch === ';' || ch === '!' || ch === '?' || ch === '。' || ch === '\n') return true;
      if (ch !== '.') return false;
      const prev = text[index - 1] ?? '';
      const next = text[index + 1] ?? '';
      return !(/\d/.test(prev) && /\d/.test(next));
    };
    const segmentBounds = (start: number, end: number) => {
      let segStart = 0;
      for (let index = start - 1; index >= 0; index -= 1) {
        if (isBoundary(index)) { segStart = index + 1; break; }
      }
      let segEnd = text.length;
      for (let index = end; index < text.length; index += 1) {
        if (isBoundary(index)) { segEnd = index; break; }
      }
      return { segStart, segEnd };
    };
    const bindings = new Map<number, Array<{ start: number; end: number; count: number }>>();
    for (const hit of frequencies) {
      if (frequencyDescribesEvent(text, hit.end)) continue;
      const hitDay = dayKeysAt(text, hit.start, markers).join('|');
      const adjacent: number[] = [];
      facts.forEach((fact, index) => {
        if (fact.reference || fact.comparator || totalContextAt(text, fact.start)) return;
        const beforeGap = fact.end <= hit.start ? text.slice(fact.end, hit.start) : null;
        const afterGap = hit.end <= fact.start ? text.slice(hit.end, fact.start) : null;
        const adjacentBefore = beforeGap !== null && DOSE_TO_FREQ_GAP_RE.test(beforeGap);
        const adjacentAfter = afterGap !== null && FREQ_GAP_RE.test(afterGap);
        if (!adjacentBefore && !adjacentAfter) return;
        const factDay = dayKeysAt(text, fact.start, markers).join('|');
        if (hitDay && factDay && hitDay !== factDay) return;
        adjacent.push(index);
      });
      // 빈도에 바로 인접한 용량이 정확히 하나일 때만 연결한다(다른 약의 용량으로 차용하지 않는다).
      if (adjacent.length !== 1) continue;
      const index = adjacent[0];
      if (!bindings.has(index)) bindings.set(index, []);
      bindings.get(index)!.push(hit);
    }
    for (const [index, hits] of bindings) {
      if (hits.length !== 1) continue;
      const fact = facts[index];
      const hit = hits[0];
      const { segStart, segEnd } = segmentBounds(Math.min(fact.start, hit.start), Math.max(fact.end, hit.end));
      const localStart = Math.max(segStart, Math.min(fact.start, hit.start) - 14);
      const localEnd = Math.min(segEnd, Math.max(fact.end, hit.end) + 14);
      if (PRN_OR_STOP_RE.test(text.slice(localStart, localEnd))) continue;
      const totalToken = computedTotalToken(fact.normalized, hit.count);
      if (!totalToken) continue;
      addTotal(index, dayKeysAt(text, fact.start, markers), totalToken);
    }
  }
  return grounding;
}

export interface DoseViolation {
  fact: DoseFact;
  message: string;
}

type DayTokens = ReadonlyMap<string, ReadonlySet<string>>;

interface DoseScope {
  doses: ReadonlySet<string>;
  doseDays: DayTokens;
  totalDays: DayTokens;
}

/** 원문에서 확인되는 약의 용량 기록. 어느 약인지 확인되지 않으면 null이다. */
export function drugScopeOf(grounding: DoseGrounding, phrase: string, isDrugName: boolean): DoseScope | null {
  const byDrug = (key: string): DoseScope => ({
    doses: grounding.doseByDrug.get(key) ?? new Set(),
    doseDays: grounding.doseByDrugDay.get(key) ?? new Map(),
    totalDays: grounding.totalByDrugDay.get(key) ?? new Map(),
  });
  const recorded = [...new Set([...grounding.doseByDrug.keys(), ...grounding.totalByDrugDay.keys()])];
  const runs = wordRunsOf(phrase);
  const exact = runs.find((run) => recorded.includes(run));
  if (exact) return byDrug(exact);
  for (const run of runs) {
    const stem = recorded.filter((key) => sameNameStem(key, run));
    if (stem.length === 1) return byDrug(stem[0]);
  }
  const key = runs[0] ?? '';
  const named = isDrugName || grounding.knownDrugs.some((name) => normalizeDrugName(name) === key);
  if (key && named && recorded.length > 0 && grounding.normalizedSource.includes(key)) return byDrug(key);
  return null;
}

/** '의심약'·'초회 투여'처럼 어느 약인지 확인되지 않으면 다른 약으로 단정하지 않고 원문 전체와 대조한다. */
function scopeFor(grounding: DoseGrounding, phrase: string, isDrugName: boolean): DoseScope {
  return drugScopeOf(grounding, phrase, isDrugName)
    ?? { doses: grounding.doseUnion, doseDays: grounding.doseUnionDay, totalDays: grounding.totalUnionDay };
}

/** supported: 근거 있음, contradicted: 그날 다른 기록이 있음, unrecorded: 그날 기록이 없음. */
type DayVerdict = 'supported' | 'contradicted' | 'unrecorded';

function doseOnDay(scope: DoseScope, token: string, day: DayKey): DayVerdict {
  // 원문에 1일 총량만 있으면 '100mg'이 1회량이라고 단정할 수 없으므로 그 총량과 대조한다.
  if (scope.doses.size === 0) return totalOnDay(scope, token, day);
  if (!day) return scope.doses.has(token) ? 'supported' : 'contradicted';
  const recorded = scope.doseDays.get(day);
  if (recorded) return recorded.has(token) ? 'supported' : 'contradicted';
  // 그날의 용량 기록이 따로 없으면 날짜를 적지 않은 처방 용량만 근거로 인정한다.
  return scope.doseDays.get('')?.has(token) ? 'supported' : 'unrecorded';
}

/** 1일 총량은 원문에 적힌 총량이나 같은 투약 지시의 빈도로 계산한 값만 인정한다. 1회량은 총량의 근거가 아니다. */
function totalOnDay(scope: DoseScope, token: string, day: DayKey): DayVerdict {
  if (!day) {
    // '100mg에서 50mg으로 감량'처럼 날짜를 적지 않은 총량은 어느 날의 근거와든 맞으면 어긋났다고 보지 않는다.
    return [...scope.totalDays.values()].some((set) => set.has(token)) ? 'supported' : 'contradicted';
  }
  const recorded = scope.totalDays.get(day);
  if (recorded) return recorded.has(token) ? 'supported' : 'contradicted';
  if (scope.doseDays.has(day)) return 'contradicted';
  return scope.totalDays.get('')?.has(token) ? 'supported' : 'unrecorded';
}

/**
 * 행의 시작일에 다른 용량이 적혀 있고, 이 용량은 그 전 날짜에만 있을 때 어긋난 용량으로 본다.
 * 시작 뒤 용량을 바꾼 행처럼 날짜 관계가 확실하지 않으면 막지 않는다.
 */
function recordedOnlyBeforeStart(scope: DoseScope | null, token: string, startKey: DayKey): boolean {
  const onStart = scope?.doseDays.get(startKey);
  if (!scope || !onStart || onStart.has(token)) return false;
  const days = [...scope.doseDays].filter(([, doses]) => doses.has(token)).map(([day]) => day);
  return days.length > 0
    && days.every((day) => day.length === startKey.length && day.startsWith('date:') && day < startKey);
}

export function validateDoseText(
  text: string,
  grounding: DoseGrounding,
  opts?: { skipReference?: boolean; rowDrug?: string; startDate?: string },
): DoseViolation[] {
  const violations: DoseViolation[] = [];
  const startIso = opts?.startDate?.trim().match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  const startKey = startIso ? resolveDayKey(`date:${startIso}`, grounding.sourceDays) : '';
  const seen = new Set<string>();
  for (const fact of extractDoseFacts(text)) {
    if (opts?.skipReference && fact.reference) continue;
    const phrase = opts?.rowDrug || drugPhraseNear(text, fact.start, grounding.knownDrugs);
    const scope = scopeFor(grounding, phrase, Boolean(opts?.rowDrug));
    const total = totalContextAt(text, fact.start);
    const days = dayKeysAt(text, fact.start).map((day) => resolveDayKey(day, grounding.sourceDays));
    // '하루 100mg'·'100mg/day'는 1회량으로도 1일 총량으로도 적으므로 둘 중 하나와 맞으면 된다.
    const daily = !total && dailyAmountAt(text, fact);
    const verdicts = days.map((day) => {
      const verdict = (total ? totalOnDay : doseOnDay)(scope, fact.key, day);
      return daily && verdict !== 'supported' ? totalOnDay(scope, fact.key, day) : verdict;
    });
    // 기간은 양 끝 중 어느 날과도 어긋나지 않아야 하며, 기록이 없는 끝날은 다른 끝날의 근거로 판단한다.
    const beforeStart = Boolean(startKey)
      && recordedOnlyBeforeStart(drugScopeOf(grounding, phrase, Boolean(opts?.rowDrug)), fact.key, startKey);
    if (!beforeStart && verdicts.includes('supported') && !verdicts.includes('contradicted')) continue;
    const id = `${total ? 'total' : 'dose'}|${fact.key}|${normalizeDrugName(phrase)}|${days.join('~')}`;
    if (seen.has(id)) continue;
    seen.add(id);
    violations.push({
      fact,
      message: total
        ? `1일 총용량 표기('${fact.raw}')가 같은 약물·회차의 용량과 투여 빈도 근거와 일치하지 않습니다.`
        : `용량·함량 표기('${fact.raw}')가 같은 약물·회차의 원문 인용에 없거나 다릅니다.`,
    });
  }
  return violations;
}
