import {
  findCompoundStrengths,
  findSingleDosages,
  normalizeDosageToken,
} from '../../utils/clinicalInvariantRules.mjs';

export type EvidenceComparator = '' | '<' | '<=' | '>' | '>=';

export function normalizeNumberToken(raw: string): string {
  const cleaned = String(raw).replace(/,/g, '');
  const value = Number(cleaned);
  return Number.isFinite(value) ? String(value) : cleaned;
}

export function normalizeComparator(raw: string): EvidenceComparator {
  const value = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!value) return '';
  if (value === '<=' || value === '≤' || value === '이하' || value === 'at most' || value === 'up to'
    || value === 'no more than' || value === 'or less' || value === 'or lower' || value === 'or below') return '<=';
  if (value === '<' || value === '미만' || value === 'less than' || value === 'lower than' || value === 'below' || value === 'under') return '<';
  if (value === '>=' || value === '≥' || value === '이상' || value === 'at least' || value === 'no less than'
    || value === 'or more' || value === 'or greater' || value === 'or higher' || value === 'or above') return '>=';
  if (value === '>' || value === '초과' || value === 'greater than' || value === 'higher than' || value === 'above' || value === 'over' || value === 'more than') return '>';
  return '';
}

export function normalizeAnalyteUnit(raw: string): string {
  const unit = String(raw || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3');
  // 1 µL = 1 mm³, 1 IU/L = 1 U/L처럼 임상에서 동등한 단위 표기를 맞춘다.
  if (unit === '/mm3' || unit === 'mm3') return '/ul';
  if (unit === 'iu/l') return 'u/l';
  if (unit === 'ug/l') return 'mcg/l';
  if (unit === '℃' || unit === '°c') return '°c';
  return unit;
}

const REF_BEFORE_RE = /(?:참고|기준|정상|상한|CTCAE|ULN|cutoff|threshold|criteria|범위)\s*$/i;
const REF_AFTER_RE =
  /^(?:은|는|이|가|로|으로|의|이란|라는)?\s*(?:참고|기준|상한|CTCAE|ULN|cutoff|threshold|criteria|정상\s*(?:범위|치|상한))/i;
const REF_COORD_RE =
  /^\s*(?:및|과|와)\s*(?:(?!\.\s)[^!?。(\n]){1,32}?(?:CTCAE|ULN|참고\s*기준|cutoff|threshold|criteria)/i;

/** 기준치·참고범위 문맥의 수치인지 판별한다. 관측값의 비교 방향은 별도로 보존한다. */
export function isReferenceNumericContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 16), start);
  if (REF_BEFORE_RE.test(before)) return true;
  const after = text.slice(end, end + 40);
  return REF_AFTER_RE.test(after) || REF_COORD_RE.test(after);
}

function comparatorBefore(text: string, start: number): EvidenceComparator {
  const before = text.slice(Math.max(0, start - 30), start).trimEnd();
  const symbol = before.match(/(<=|>=|≤|≥|<|>)$/);
  if (symbol) return normalizeComparator(symbol[1]);
  const korean = before.match(/(이하|미만|이상|초과)$/);
  if (korean) return normalizeComparator(korean[1]);
  const english = before.match(/\b(less\s+than|lower\s+than|below|under|no\s+more\s+than|at\s+most|up\s+to|greater\s+than|higher\s+than|above|over|more\s+than|at\s+least|no\s+less\s+than)$/i);
  return english ? normalizeComparator(english[1]) : '';
}

function comparatorAfter(text: string, end: number): EvidenceComparator {
  const after = text.slice(end, end + 32);
  const symbol = after.match(/^\s*(<=|>=|≤|≥|<|>)/);
  if (symbol) return normalizeComparator(symbol[1]);
  const korean = after.match(/^\s*(이하|미만|이상|초과)(?=\s|로|은|는|이|가|을|를|과|와|및|도|,|\.|$|이며|이고)/);
  if (korean) return normalizeComparator(korean[1]);
  const english = after.match(/^\s*(or\s+(?:less|lower|more|greater|higher|above|below)|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\b/i);
  return english ? normalizeComparator(english[1]) : '';
}

export function comparatorAround(text: string, start: number, end: number): EvidenceComparator {
  return comparatorBefore(text, start) || comparatorAfter(text, end);
}

export function normalizeDrugName(raw: string): string {
  return String(raw || '').toLowerCase().replace(/\s+/g, '').trim();
}

function stripStrengthFromDrug(raw: string): string {
  return String(raw || '')
    .replace(/\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml|iu)(?:\/[A-Za-z]+)?/gi, ' ')
    .replace(/\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?:서방|세미|주니어)/gi, ' ')
    .replace(/\b(?:PO|IV|IM|SC|SQ|PR|oral)\b/gi, ' ')
    .replace(/(?:경구|정맥|피하|근육)\s*(?:투여|주사)?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function drugKeyForRow(raw: string): string {
  return normalizeDrugName(stripStrengthFromDrug(raw) || raw);
}

export function deriveKnownDrugs(rows: ReadonlyArray<{ drug?: string }> | undefined): string[] {
  const names = new Set<string>();
  for (const row of rows ?? []) {
    if (typeof row?.drug !== 'string' || !row.drug.trim()) continue;
    const base = stripStrengthFromDrug(row.drug);
    if (base) names.add(base);
  }
  return Array.from(names).sort((a, b) => b.length - a.length);
}

const TOTAL_PHRASE_BEFORE_END_RE =
  /(?:(?:1일|하루|일일)\s*총\s*(?:용량|량)|총\s*(?:용량|량)|daily\s+total(?:\s+dose)?|total\s+daily\s+dose)\s*(?:은|는|이|가|을|를|의|:)?\s*$/i;
const DRUG_STOPWORDS = /^(?:복용|투여|주사|경구|정맥|환자|당시|후|전|및|과|와|또는|그리고|총|총량|용량|시작|중지|중단|변경|위해|으로|에서|에는|의|가|이|은|는|을|를|로|1일|하루|일일|오늘|금일|당일|어제|전일|작일|내일|명일|daily|total|dose|of|for)$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function drugRegexFor(name: string): RegExp {
  return new RegExp(escapeRegex(name).replace(/\s+/g, '\\s*'), 'gi');
}

export function totalContextAt(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 24), start).trimEnd();
  return TOTAL_PHRASE_BEFORE_END_RE.test(before);
}

export function extractDrugKeyNear(text: string, start: number, knownDrugs: readonly string[]): string {
  const boundary = Math.max(
    text.lastIndexOf('.', start - 1),
    text.lastIndexOf('!', start - 1),
    text.lastIndexOf('?', start - 1),
    text.lastIndexOf('\n', start - 1),
    text.lastIndexOf('。', start - 1),
  );
  const windowStart = Math.max(boundary + 1, start - 48);
  let best: { key: string; distance: number } | null = null;
  for (const name of knownDrugs) {
    const regex = drugRegexFor(name);
    for (const match of text.slice(windowStart, start).matchAll(regex)) {
      const matchStart = windowStart + (match.index ?? 0);
      const matchEnd = matchStart + match[0].length;
      const distance = start - matchEnd;
      if (distance < 0 || distance > 36) continue;
      if (!best || distance < best.distance) best = { key: normalizeDrugName(name), distance };
    }
  }
  let prefix = text.slice(windowStart, start);
  if (totalContextAt(text, start)) {
    prefix = prefix.replace(TOTAL_PHRASE_BEFORE_END_RE, '').replace(/\s*(?:은|는|이|가|을|를|의)?\s*$/, '');
  }
  // '합성약 A 1일 2회 50mg'처럼 빈도가 용량 앞에 와도 빈도 표현을 약명에서 제거한다.
  const withoutFrequency = removeFrequencyPhrases(prefix);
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
  if (words.length === 0) return best?.key ?? '';
  const phrase = words.slice(-3).join(' ');
  const match = phrase.match(/([가-힣A-Za-z][가-힣A-Za-z0-9-]*(?:\s+[A-Za-z0-9가-힣][가-힣A-Za-z0-9-]*){0,2})$/);
  if (!match) return best?.key ?? '';
  const generic = normalizeDrugName(match[1]);
  if (!best) return generic;
  return generic === best.key || best.distance <= 12 ? best.key : generic;
}

export type DayKey = 'today' | 'yesterday' | 'tomorrow' | `date:${string}` | '';

export interface DayMarker {
  start: number;
  end: number;
  key: DayKey;
}

const DAY_MARKER_RE = /(오늘|금일|당일|어제|전일|작일|내일|명일)|(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g;
const DAY_MARKER_KEYS: Record<string, DayKey> = {
  오늘: 'today', 금일: 'today', 당일: 'today',
  어제: 'yesterday', 전일: 'yesterday', 작일: 'yesterday',
  내일: 'tomorrow', 명일: 'tomorrow',
};

function dayMarkersIn(text: string): DayMarker[] {
  const markers: DayMarker[] = [];
  for (const match of text.matchAll(DAY_MARKER_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const key: DayKey = match[1]
      ? (DAY_MARKER_KEYS[match[1]] ?? '')
      : (`date:${match[2]}-${String(match[3]).padStart(2, '0')}-${String(match[4]).padStart(2, '0')}` as DayKey);
    if (key) markers.push({ start, end, key });
  }
  return markers;
}

function sentenceStartBefore(text: string, position: number): number {
  for (let index = position - 1; index >= 0; index -= 1) {
    const ch = text[index];
    if (ch === '\n' || ch === '!' || ch === '?' || ch === '。') return index + 1;
    if (ch === '.') {
      const prev = text[index - 1] ?? '';
      const next = text[index + 1] ?? '';
      if (!(/\d/.test(prev) && /\d/.test(next))) return index + 1;
    }
  }
  return 0;
}

/** 같은 문장에서 수치·용량 앞에 명시된 날짜 표현(오늘/어제/명시 날짜)을 기준일 키로 돌려준다. */
export function dayKeyAt(text: string, position: number, markers?: readonly DayMarker[]): DayKey {
  const list = markers ?? dayMarkersIn(text);
  const boundary = sentenceStartBefore(text, position);
  let key: DayKey = '';
  for (const marker of list) {
    if (marker.end > position) break;
    if (marker.start < boundary) continue;
    key = marker.key;
  }
  return key;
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
    push(single.index, single.end, single.raw || text.slice(single.index, single.end), single.token, 'single');
  }
  return facts.sort((a, b) => a.start - b.start);
}

export interface DoseGrounding {
  knownDrugs: string[];
  doseUnion: Set<string>;
  doseByDrug: Map<string, Set<string>>;
  totalUnion: Set<string>;
  totalByDrug: Map<string, Set<string>>;
  /** 날짜·회차 문맥별 근거. 회차(날짜)를 섞어 다른 날의 총량·용량을 허용하지 않는다. */
  doseUnionDay: Map<string, Set<string>>;
  doseByDrugDay: Map<string, Map<string, Set<string>>>;
  totalUnionDay: Map<string, Set<string>>;
  totalByDrugDay: Map<string, Map<string, Set<string>>>;
  hasExplicitFrequency: boolean;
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

const PRN_OR_STOP_RE =
  /(?:필요\s*시|필요할\s*때|\bprn\b|as\s+needed|중지|중단|보류|일시(?:적|로)?|temporar|간헐|격일|매주|주\s*\d*\s*회|weekly|once\s+a\s+week|q\d+\s*[-~]\s*\d+h)/i;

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
  const english = /(\d+)\s*times?\s*(?:a|per)\s*day|\b(qd|od|bid|tid|qid)\b|\b(once|twice|three\s+times|four\s+times)\s*(?:a|per)?\s*(?:day|daily)\b|\bq(\d{1,2})h\b|\bevery\s+(\d{1,2})\s*hours?\b/gi;
  for (const match of text.matchAll(english)) {
    const start = match.index ?? 0;
    let count = 0;
    if (match[1]) count = Number(match[1]);
    else if (match[2]) count = { qd: 1, od: 1, bid: 2, tid: 3, qid: 4 }[match[2].toLowerCase()] ?? 0;
    else if (match[3]) count = { once: 1, twice: 2, 'three times': 3, 'four times': 4 }[match[3].toLowerCase().replace(/\s+/g, ' ')] ?? 0;
    else {
      const hours = Number(match[4] ?? match[5]);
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
    doseUnion: new Set<string>(),
    doseByDrug: new Map<string, Set<string>>(),
    totalUnion: new Set<string>(),
    totalByDrug: new Map<string, Set<string>>(),
    doseUnionDay: new Map<string, Set<string>>(),
    doseByDrugDay: new Map<string, Map<string, Set<string>>>(),
    totalUnionDay: new Map<string, Set<string>>(),
    totalByDrugDay: new Map<string, Map<string, Set<string>>>(),
    hasExplicitFrequency: false,
  };
  const markers = dayMarkersIn(text);
  const facts = extractDoseFacts(text);
  for (const fact of facts) {
    if (fact.reference) continue;
    const day = dayKeyAt(text, fact.start, markers);
    const drug = extractDrugKeyNear(text, fact.start, knownDrugs);
    if (totalContextAt(text, fact.start)) {
      grounding.totalUnion.add(fact.key);
      addToken(grounding.totalUnionDay, day, fact.key);
      if (drug) {
        addToken(grounding.totalByDrug, drug, fact.key);
        addDayToken(grounding.totalByDrugDay, drug, day, fact.key);
      }
      continue;
    }
    grounding.doseUnion.add(fact.key);
    addToken(grounding.doseUnionDay, day, fact.key);
    if (drug) {
      addToken(grounding.doseByDrug, drug, fact.key);
      addDayToken(grounding.doseByDrugDay, drug, day, fact.key);
    }
  }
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
    const bindings = new Map<number, Array<{ start: number; end: number; count: number; day: DayKey }>>();
    for (const hit of frequencies) {
      const hitDay = dayKeyAt(text, hit.start, markers);
      const adjacent: number[] = [];
      facts.forEach((fact, index) => {
        if (fact.reference || fact.comparator || totalContextAt(text, fact.start)) return;
        const beforeGap = fact.end <= hit.start ? text.slice(fact.end, hit.start) : null;
        const afterGap = hit.end <= fact.start ? text.slice(hit.end, fact.start) : null;
        const adjacentBefore = beforeGap !== null && FREQ_GAP_RE.test(beforeGap);
        const adjacentAfter = afterGap !== null && FREQ_GAP_RE.test(afterGap);
        if (!adjacentBefore && !adjacentAfter) return;
        const factDay = dayKeyAt(text, fact.start, markers);
        if (hitDay && factDay && hitDay !== factDay) return;
        adjacent.push(index);
      });
      // 빈도에 바로 인접한 용량이 정확히 하나일 때만 연결한다(다른 약의 용량으로 차용하지 않는다).
      if (adjacent.length !== 1) continue;
      const index = adjacent[0];
      const day = dayKeyAt(text, facts[index].start, markers);
      if (!bindings.has(index)) bindings.set(index, []);
      bindings.get(index)!.push({ ...hit, day });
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
      const drug = extractDrugKeyNear(text, fact.start, knownDrugs);
      grounding.hasExplicitFrequency = true;
      grounding.totalUnion.add(totalToken);
      addToken(grounding.totalUnionDay, hit.day, totalToken);
      if (drug) {
        addToken(grounding.totalByDrug, drug, totalToken);
        addDayToken(grounding.totalByDrugDay, drug, hit.day, totalToken);
      }
    }
  }
  return grounding;
}

export interface DoseViolation {
  fact: DoseFact;
  reason: 'dosage' | 'dosage_pairing';
  message: string;
}

function doseAllowed(fact: DoseFact, grounding: DoseGrounding, drug: string): boolean {
  if (drug) {
    if (grounding.doseByDrug.size > 0) return Boolean(grounding.doseByDrug.get(drug)?.has(fact.key));
    return grounding.doseUnion.has(fact.key);
  }
  return grounding.doseUnion.has(fact.key);
}

function dayAllowsToken(
  map: Map<string, Set<string>> | undefined,
  token: string,
  day: DayKey,
): boolean {
  if (!map || map.size === 0) return false;
  if (day) return Boolean(map.get(day)?.has(token));
  if (map.get('')?.has(token)) return true;
  const sets = [...map.values()].filter((set) => set.size > 0);
  if (sets.length === 0) return false;
  // 날짜 한정이 없는 총량 주장은 근거가 있는 모든 날에 같은 값일 때만 허용한다.
  return sets.every((set) => set.has(token));
}

function doseDayAllows(
  fact: DoseFact,
  grounding: DoseGrounding,
  drug: string,
  day: DayKey,
): boolean | null {
  // null이면 날짜별 근거가 없으므로 기존 전체 판정으로 돌아간다.
  if (!day) return null;
  if (drug) {
    if (grounding.doseByDrugDay.get(drug)?.get(day)?.has(fact.key)) return true;
    return (grounding.doseByDrugDay.get(drug)?.size ?? 0) > 0 ? false : null;
  }
  if (grounding.doseUnionDay.get(day)?.has(fact.key)) return true;
  return grounding.doseUnionDay.size > 0 ? false : null;
}

export function validateDoseText(
  text: string,
  grounding: DoseGrounding,
  opts?: { skipReference?: boolean; rowDrug?: string },
): DoseViolation[] {
  const violations: DoseViolation[] = [];
  const seen = new Set<string>();
  for (const fact of extractDoseFacts(text)) {
    if (opts?.skipReference && fact.reference) continue;
    const day = dayKeyAt(text, fact.start);
    if (totalContextAt(text, fact.start)) {
      const drug = opts?.rowDrug
        ? normalizeDrugName(opts.rowDrug)
        : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
      let allowed = false;
      if (drug) {
        if (day) {
          if (grounding.totalByDrugDay.get(drug)?.get(day)?.has(fact.key)) {
            allowed = true;
          } else if ((grounding.totalByDrugDay.get(drug)?.size ?? 0) === 0) {
            allowed = doseDayAllows(fact, grounding, drug, day) === true;
          }
        } else if (dayAllowsToken(grounding.totalByDrugDay.get(drug), fact.key, '')) {
          allowed = true;
        } else if ((grounding.totalByDrugDay.get(drug)?.size ?? 0) === 0
          && grounding.doseByDrug.get(drug)?.has(fact.key)) {
          allowed = true;
        }
      } else if (day) {
        if (grounding.totalUnionDay.get(day)?.has(fact.key)) {
          allowed = true;
        } else if (grounding.totalUnionDay.size === 0
          && grounding.doseUnionDay.get(day)?.has(fact.key)) {
          allowed = true;
        }
      } else if (dayAllowsToken(grounding.totalUnionDay, fact.key, '')) {
        allowed = true;
      } else if (grounding.totalUnionDay.size === 0 && grounding.doseUnion.has(fact.key)) {
        allowed = true;
      }
      if (allowed) continue;
      const id = `total|${fact.key}|${drug}|${day}`;
      if (seen.has(id)) continue;
      seen.add(id);
      violations.push({
        fact,
        reason: 'dosage',
        message: `1일 총용량 표기('${fact.raw}')가 같은 약물·회차의 용량과 투여 빈도 근거와 일치하지 않습니다.`,
      });
      continue;
    }
    const drug = opts?.rowDrug
      ? normalizeDrugName(opts.rowDrug)
      : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
    const dayResult = doseDayAllows(fact, grounding, drug, day);
    if (dayResult === true) continue;
    if (dayResult === false) {
      const id = `dose|${fact.key}|${drug}|${day}`;
      if (seen.has(id)) continue;
      seen.add(id);
      violations.push({
        fact,
        reason: 'dosage',
        message: `용량·함량 표기('${fact.raw}')가 같은 약물·회차의 원문 인용에 없거나 다릅니다.`,
      });
      continue;
    }
    if (doseAllowed(fact, grounding, drug)) continue;
    const id = `dose|${fact.key}|${drug}`;
    if (seen.has(id)) continue;
    seen.add(id);
    violations.push({
      fact,
      reason: 'dosage',
      message: `용량·함량 표기('${fact.raw}')가 같은 약물·회차의 원문 인용에 없거나 다릅니다.`,
    });
  }
  return violations;
}

const MEASURE_KG_CM_RE = /(?<![\d.])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(kg|cm)(?![A-Za-z])/gi;
const WEIGHT_TEXT_RE = /(?:체중|몸무게|weight)[^\d\n]{0,12}((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/gi;
const HEIGHT_TEXT_RE = /(?:신장|키|height)[^\d\n]{0,12}((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/gi;

export function buildPatientMeasureGrounding(text: string, meta: ReadonlyArray<{ k: string; v: string }> = []): Set<string> {
  const keys = new Set<string>();
  for (const match of text.matchAll(MEASURE_KG_CM_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (comparatorAround(text, start, end)) continue;
    const unit = match[2].toLowerCase();
    keys.add(`measure:${normalizeNumberToken(match[1])}:${unit}`);
  }
  const addKeywordMeasure = (pattern: RegExp, unit: 'kg' | 'cm') => {
    for (const match of text.matchAll(pattern)) {
      const numberText = match[1] ?? '';
      const numberEnd = (match.index ?? 0) + match[0].length;
      const numberStart = numberEnd - numberText.length;
      const before = text.slice(Math.max(0, numberStart - 4), numberStart);
      const after = text.slice(numberEnd, numberEnd + 12);
      if (/[<>≤≥]$/.test(before) || /^(?:\s*(?:kg|cm))?\s*(?:미만|이하|이상|초과|[<>≤≥]|or\s+(?:less|more|above|below))/i.test(after)) continue;
      keys.add(`measure:${normalizeNumberToken(numberText)}:${unit}`);
    }
  };
  addKeywordMeasure(WEIGHT_TEXT_RE, 'kg');
  addKeywordMeasure(HEIGHT_TEXT_RE, 'cm');
  for (const field of meta) {
    const value = String(field.v ?? '').trim();
    if (!value) continue;
    const isWeight = /체중|몸무게|weight/i.test(field.k);
    const isHeight = /신장|키|height/i.test(field.k);
    if (!isWeight && !isHeight) continue;
    const unit = isWeight ? 'kg' : 'cm';
    const bare = value.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/);
    if (bare) {
      keys.add(`measure:${normalizeNumberToken(bare[0])}:${unit}`);
      continue;
    }
    for (const match of value.matchAll(MEASURE_KG_CM_RE)) {
      if (comparatorAround(value, match.index ?? 0, (match.index ?? 0) + match[0].length)) continue;
      if (match[2].toLowerCase() === unit) keys.add(`measure:${normalizeNumberToken(match[1])}:${unit}`);
    }
  }
  return keys;
}

export function validatePatientNumericFields(
  patient: Record<string, unknown> | undefined,
  grounding: ReadonlySet<string>,
): { cleared: boolean; warnings: string[] } {
  if (!patient || typeof patient !== 'object') return { cleared: false, warnings: [] };
  const warnings: string[] = [];
  let cleared = false;
  for (const [field, label] of [['weight', '체중'], ['height', '신장']] as const) {
    const value = patient[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    const rawNumber = value.replace(/,/g, '').match(/\d+(?:\.\d+)?/)?.[0];
    if (!rawNumber) continue;
    const unit = field === 'weight' ? 'kg' : 'cm';
    if (grounding.has(`measure:${normalizeNumberToken(rawNumber)}:${unit}`)) continue;
    delete patient[field];
    cleared = true;
    warnings.push(`환자 ${label}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`);
  }
  return { cleared, warnings };
}

const CMP_BEFORE = String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만|이상|초과|less\s+than|lower\s+than|below|under|greater\s+than|higher\s+than|above|over|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\s*)?`;
const CMP_AFTER = String.raw`\s*(이하|미만|이상|초과)?`;
const NUM = String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
const UNIT = String.raw`(?:\s*(\/µL|\/uL|\/μL|\/mm3|\/mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C))?`;
const CMP_UNIT_AFTER = String.raw`\s*(이하|미만|이상|초과|or\s+(?:less|lower|more|greater|higher|above|below))?`;

function analyteRegex(prefix: string): RegExp {
  return new RegExp(`${prefix}\\s*[:=]?\\s*${CMP_BEFORE}${NUM}${CMP_AFTER}${UNIT}${CMP_UNIT_AFTER}`, 'gi');
}

const ANALYTE_PATTERNS: Array<{ analyte: string; re: RegExp; compound?: boolean }> = [
  { analyte: 'BP', re: /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi, compound: true },
  { analyte: 'HR', re: analyteRegex(String.raw`(?:\bHR\b|\bPR\b|맥박|심박수)`) },
  { analyte: 'RR', re: analyteRegex(String.raw`(?:\bRR\b|호흡수)`) },
  { analyte: 'BT', re: analyteRegex(String.raw`(?:\bBT\b|체온)`) },
  { analyte: 'SpO2', re: analyteRegex(String.raw`(?:\bSpO2\b|산소포화도)`) },
  { analyte: 'AST', re: analyteRegex(String.raw`\b(?:AST|GOT)\b`) },
  { analyte: 'ALT', re: analyteRegex(String.raw`\b(?:ALT|GPT)\b`) },
  { analyte: 'ALP', re: analyteRegex(String.raw`\bALP\b`) },
  { analyte: 'GGT', re: analyteRegex(String.raw`\bGGT\b`) },
  { analyte: 'CK', re: analyteRegex(String.raw`\b(?:CK|CPK)\b`) },
  { analyte: 'ANC', re: analyteRegex(String.raw`(?:\bANC\b|절대\s*호중구|호중구\s*수)`) },
  { analyte: 'WBC', re: analyteRegex(String.raw`\bWBC\b`) },
  { analyte: 'PLT', re: analyteRegex(String.raw`\bPLT\b`) },
  { analyte: 'Hb', re: analyteRegex(String.raw`\b(?:Hb|Hgb)\b`) },
  { analyte: 'Cr', re: analyteRegex(String.raw`(?:\b(?:SCr|Cr)\b|크레아티닌|creatinine)`) },
  { analyte: 'T.Bil', re: analyteRegex(String.raw`(?:\bT\.?Bil\b|빌리루빈|bilirubin)`) },
  { analyte: 'CRP', re: analyteRegex(String.raw`\b(?:CRP|hs-CRP)\b`) },
  { analyte: 'LDL', re: analyteRegex(String.raw`\bLDL(?:[-\s]?C)?\b`) },
  { analyte: 'INR', re: analyteRegex(String.raw`\bINR\b`) },
];

export interface AnalyteEntry {
  raw: string;
  value: string;
  comparator: EvidenceComparator;
  unit: string;
  start: number;
  end: number;
}

export function extractAnalyteEntries(text: string): Map<string, AnalyteEntry[]> {
  const out = new Map<string, AnalyteEntry[]>();
  for (const { analyte, re, compound } of ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of text.matchAll(regex)) {
      const start = match.index ?? 0;
      const end = start + match[0].trimEnd().length;
      let entry: AnalyteEntry;
      if (compound) {
        entry = { raw: match[0], value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`, comparator: '', unit: '', start, end };
      } else {
        const comparator = normalizeComparator(match[1] ?? '')
          || normalizeComparator(match[3] ?? '')
          || normalizeComparator(match[5] ?? '');
        entry = {
          raw: match[0].trim(),
          value: normalizeNumberToken(match[2]),
          comparator,
          unit: match[4] ? normalizeAnalyteUnit(match[4]) : '',
          start,
          end,
        };
      }
      if (!out.has(analyte)) out.set(analyte, []);
      out.get(analyte)!.push(entry);
    }
  }
  return out;
}

export function formatAnalyteEntry(entry: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit'>): string {
  return `${entry.comparator}${entry.value}${entry.unit}`;
}

export function analyteEntriesMatch(
  output: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit'>,
  source: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit'>,
): boolean {
  if (output.value !== source.value) return false;
  if (output.comparator !== source.comparator) return false;
  return !output.unit || output.unit === source.unit;
}
