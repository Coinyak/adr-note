import { findCompoundStrengths, findSingleDosages, normalizeDosageToken } from '../../utils/clinicalInvariantRules.mjs';

export type NumericComparator = '' | '<' | '<=' | '>' | '>=';

export interface AnalyteEntry {
  raw: string;
  value: string;
  comparator: NumericComparator;
  unit: string;
  start: number;
  end: number;
}

export interface NumericFact {
  key: string;
  kind: 'analyte' | 'dose' | 'measure';
  start: number;
  end: number;
  raw: string;
  comparator: NumericComparator;
  /** 비교기호를 뺀 정규화 값(용량 토큰, 수치:단위 등). */
  normalized: string;
  reference: boolean;
}

const CMP_BEFORE =
  String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만|이상|초과|less\s+than|lower\s+than|below|under|greater\s+than|higher\s+than|above|over|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\s*)?`;
const CMP_AFTER = String.raw`\s*(이하|미만|이상|초과)?`;
const NUM = String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
const UNIT =
  String.raw`(?:\s*(\/µL|\/uL|\/μL|\/mm3|\/mm³|µL|uL|μL|mm3|mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C))?`;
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

const MEASURE_UNIT_PATTERN =
  '(?:mg|mcg|ug|µg|μg|g|kg|ml|l|dl|iu|mmhg|bpm|µl|ul|μl|mm3|mm³|℃|°c|u\\/l|iu\\/l|mg\\/dl|g\\/dl|ng\\/ml|meq\\/l|mmol\\/l|µmol\\/l|umol\\/l|cm)';
const MEASURE_TOKEN_RE = new RegExp(
  `(?<![\\d.])((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)\\s*\\/?\\s*(${MEASURE_UNIT_PATTERN})(?![A-Za-z])`,
  'gi',
);

export function normalizeNumberToken(raw: string): string {
  const cleaned = String(raw).replace(/,/g, '');
  const value = Number(cleaned);
  return Number.isFinite(value) ? String(value) : cleaned;
}

export function normalizeComparator(raw: string): NumericComparator {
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

export function normalizeFactUnit(raw: string): string {
  const unit = String(raw || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3').replace(/^\//, '');
  if (!unit) return '';
  if (unit === 'ug' || unit === 'mcg') return 'mcg';
  if (unit === 'mm3' || unit === 'ul') return '/ul';
  if (unit === 'l') return '/l';
  if (unit === 'dl') return '/dl';
  if (unit === 'ml') return '/ml';
  if (unit === 'iu/l') return 'u/l';
  if (unit === 'mcg/l' || unit === 'ug/l') return 'mcg/l';
  if (unit === '℃' || unit === '°c') return '°c';
  return unit;
}

export function normalizeDoseToken(raw: string): string {
  const token = normalizeDosageToken(String(raw || ''));
  return token.replace(/(\d(?:\.\d+)?)(?:ug|µg|μg)/g, '$1mcg');
}

function comparatorBefore(text: string, start: number): NumericComparator {
  const before = text.slice(Math.max(0, start - 30), start).trimEnd();
  const symbol = before.match(/(<=|>=|≤|≥|<|>)$/);
  if (symbol) return normalizeComparator(symbol[1]);
  const korean = before.match(/(이하|미만|이상|초과)$/);
  if (korean) return normalizeComparator(korean[1]);
  const english = before.match(/\b(less\s+than|lower\s+than|below|under|no\s+more\s+than|at\s+most|up\s+to|greater\s+than|higher\s+than|above|over|more\s+than|at\s+least|no\s+less\s+than)$/i);
  return english ? normalizeComparator(english[1]) : '';
}

function comparatorAfter(text: string, end: number): NumericComparator {
  const after = text.slice(end, end + 32);
  const symbol = after.match(/^\s*(<=|>=|≤|≥|<|>)/);
  if (symbol) return normalizeComparator(symbol[1]);
  const korean = after.match(/^\s*(이하|미만|이상|초과)(?=\s|로|은|는|이|가|을|를|과|와|및|도|,|\.|$|이며|이고)/);
  if (korean) return normalizeComparator(korean[1]);
  const english = after.match(/^\s*(or\s+(?:less|lower|more|greater|higher|above|below)|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\b/i);
  return english ? normalizeComparator(english[1]) : '';
}

export function comparatorAround(text: string, start: number, end: number): NumericComparator {
  return comparatorBefore(text, start) || comparatorAfter(text, end);
}

function resolveAnalyteComparator(before?: string, afterNumber?: string, afterUnit?: string): NumericComparator {
  return normalizeComparator(before ?? '') || normalizeComparator(afterNumber ?? '') || normalizeComparator(afterUnit ?? '');
}

function trimEndOfMatch(start: number, matchText: string): number {
  const trimmed = matchText.replace(/\s+$/, '');
  return start + Math.max(trimmed.length, 1);
}

export function extractAnalyteEntries(text: string): Map<string, AnalyteEntry[]> {
  const out = new Map<string, AnalyteEntry[]>();
  for (const { analyte, re, compound } of ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of text.matchAll(regex)) {
      const start = match.index ?? 0;
      const end = trimEndOfMatch(start, match[0]);
      let entry: AnalyteEntry;
      if (compound) {
        entry = {
          raw: match[0].trim(),
          value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`,
          comparator: '',
          unit: '',
          start,
          end,
        };
      } else {
        entry = {
          raw: match[0].trim(),
          value: normalizeNumberToken(match[2]),
          comparator: resolveAnalyteComparator(match[1], match[3], match[5]),
          unit: match[4] ? normalizeFactUnit(match[4]) : '',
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

const REF_BEFORE_RE = /(?:참고|기준|정상|상한|CTCAE|ULN|cutoff|threshold|criteria|범위)\s*$/i;
const REF_AFTER_RE =
  /^(?:은|는|이|가|로|으로|의|이란|라는)?\s*(?:참고|기준|상한|CTCAE|ULN|cutoff|threshold|criteria|정상\s*(?:범위|치|상한))/i;
const REF_COORD_RE =
  /^\s*(?:및|과|와)\s*(?:(?!\.\s)[^!?。(\n]){1,32}?(?:CTCAE|ULN|참고\s*기준|cutoff|threshold|criteria)/i;

/**
 * 비교 기준치·정상상한·참고범위처럼 환자 관측값이 아닌 참고 수치 문맥인지 판별한다.
 * 기준 수치가 환자 관측값으로 승격되거나, 주변의 일반 비교어 때문에 관측값이 가려지지 않게 한다.
 */
export function isReferenceContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 16), start);
  if (REF_BEFORE_RE.test(before)) return true;
  const after = text.slice(end, end + 40);
  return REF_AFTER_RE.test(after) || REF_COORD_RE.test(after);
}

export function extractNumericFacts(text: string): NumericFact[] {
  const facts: NumericFact[] = [];
  for (const [analyte, entries] of extractAnalyteEntries(text)) {
    for (const entry of entries) {
      const comparator = entry.comparator;
      const key = `analyte:${analyte}:${comparator}${entry.value}${entry.unit}`;
      facts.push({
        key,
        kind: 'analyte',
        start: entry.start,
        end: entry.end,
        raw: entry.raw,
        comparator,
        normalized: `${entry.value}${entry.unit}`,
        reference: isReferenceContext(text, entry.start, entry.end),
      });
    }
  }
  const seenDose = new Set<string>();
  const pushDose = (start: number, end: number, raw: string, token: string) => {
    const normalized = normalizeDoseToken(token);
    if (!normalized) return;
    const comparator = comparatorAround(text, start, end);
    const key = `dose:${comparator}${normalized}`;
    if (seenDose.has(`${start}:${key}`)) return;
    seenDose.add(`${start}:${key}`);
    facts.push({
      key,
      kind: 'dose',
      start,
      end,
      raw: raw.trim(),
      comparator,
      normalized,
      reference: isReferenceContext(text, start, end),
    });
  };
  for (const compound of findCompoundStrengths(text)) {
    pushDose(compound.index, compound.end, compound.raw, compound.raw);
  }
  for (const single of findSingleDosages(text)) {
    pushDose(single.index, single.end, text.slice(single.index, single.end), single.token);
  }
  for (const match of text.matchAll(MEASURE_TOKEN_RE)) {
    const start = match.index ?? 0;
    const end = trimEndOfMatch(start, match[0]);
    const number = normalizeNumberToken(match[1]);
    const unit = normalizeFactUnit(match[2]);
    if (!number || !unit) continue;
    const comparator = comparatorAround(text, start, end);
    facts.push({
      key: `measure:${comparator}${number}:${unit}`,
      kind: 'measure',
      start,
      end,
      raw: match[0].trim(),
      comparator,
      normalized: `${number}:${unit}`,
      reference: isReferenceContext(text, start, end),
    });
  }
  return facts.sort((a, b) => a.start - b.start || a.end - b.end);
}


export function normalizeDrugName(raw: string): string {
  return String(raw || '').toLowerCase().replace(/\s+/g, '').trim();
}

export function drugKeyForRow(raw: string): string {
  const stripped = stripStrengthFromDrug(raw);
  return normalizeDrugName(stripped || raw);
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

export function deriveKnownDrugs(rows: ReadonlyArray<{ drug?: string; kpicQuery?: string }> | undefined): string[] {
  const names = new Set<string>();
  for (const row of rows ?? []) {
    for (const raw of [row?.drug, row?.kpicQuery]) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const base = stripStrengthFromDrug(raw);
      if (base) names.add(base);
      const original = raw.trim();
      if (original && stripStrengthFromDrug(original) === original) names.add(original);
    }
  }
  return Array.from(names).sort((a, b) => b.length - a.length);
}

const TOTAL_PHRASE_BEFORE_END_RE =
  /(?:(?:1일|하루|일일)\s*총\s*(?:용량|량)|총\s*(?:용량|량)|daily\s+total(?:\s+dose)?|total\s+daily\s+dose)\s*(?:은|는|이|가|을|를|의|:)?\s*$/i;
const DRUG_STOPWORDS = /^(?:복용|투여|주사|경구|정맥|환자|당시|후|전|및|과|와|또는|그리고|총|용량|시작|중지|중단|변경|위해|으로|에서|에는|의|가|이|은|는|을|를|로|1일|하루|일일|daily|total|dose|of|for)$/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function drugRegexFor(name: string): RegExp {
  const pattern = escapeRegex(name).replace(/\s+/g, '\\s*');
  return new RegExp(pattern, 'gi');
}

export function totalContextAt(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 24), start);
  return TOTAL_PHRASE_BEFORE_END_RE.test(before.trimEnd());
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
  // 알려진 약물명은 문장 안에서 가장 가까운 위치를 사용한다.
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
  const tail = prefix
    .split(/[,;]|(?:[가-힣A-Za-z](?:및|과|와)(?=\s))|(?:\s+(?:및|과|와|그리고|또는)\s+)/)
    .pop() ?? prefix;
  const words = tail.trim().split(/\s+/).filter(Boolean);
  while (words.length > 0 && DRUG_STOPWORDS.test(words[0])) words.shift();
  if (words.length === 0) return best?.key ?? '';
  const phrase = words.slice(-3).join(' ');
  const match = phrase.match(/([가-힣A-Za-z][가-힣A-Za-z0-9-]*(?:\s+[A-Za-z0-9가-힣][가-힣A-Za-z0-9-]*){0,2})$/);
  if (!match) return best?.key ?? '';
  const generic = normalizeDrugName(match[1]);
  if (!best) return generic;
  // 문장 안에서 더 가까운 약물 표기가 있으면 알려진 이름보다 그 표기를 우선한다.
  return generic === best.key || best.distance <= 12 ? best.key : generic;
}

export interface NumericGrounding {
  knownDrugs: string[];
  keys: Set<string>;
  doseByDrug: Map<string, Set<string>>;
  totalByDrug: Map<string, Set<string>>;
  totalUnion: Set<string>;
  hasExplicitFrequency: boolean;
}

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

function computedTotalToken(doseToken: string, count: number): string {
  const match = doseToken.match(/^([\d.]+)([a-z]+)$/);
  if (!match) return '';
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return '';
  return normalizeDoseToken(`${Number((amount * count).toFixed(4))}${match[2]}`);
}

export function buildNumericGrounding(source: string, knownDrugs: readonly string[] = []): NumericGrounding {
  const grounding: NumericGrounding = {
    knownDrugs: [...knownDrugs],
    keys: new Set<string>(),
    doseByDrug: new Map<string, Set<string>>(),
    totalByDrug: new Map<string, Set<string>>(),
    totalUnion: new Set<string>(),
    hasExplicitFrequency: false,
  };
  const facts = extractNumericFacts(source);
  for (const fact of facts) {
    if (fact.reference) continue;
    if (fact.kind === 'dose' && totalContextAt(source, fact.start)) {
      const token = `${fact.comparator}${fact.normalized}`;
      const drug = extractDrugKeyNear(source, fact.start, knownDrugs);
      grounding.totalUnion.add(token);
      if (drug) {
        if (!grounding.totalByDrug.has(drug)) grounding.totalByDrug.set(drug, new Set());
        grounding.totalByDrug.get(drug)!.add(token);
      }
      continue;
    }
    grounding.keys.add(fact.key);
    if (fact.kind === 'dose') {
      const drug = extractDrugKeyNear(source, fact.start, knownDrugs);
      if (drug) {
        if (!grounding.doseByDrug.has(drug)) grounding.doseByDrug.set(drug, new Set());
        grounding.doseByDrug.get(drug)!.add(fact.key);
      }
    }
  }
  const frequencies = frequencyHitsIn(source);
  if (frequencies.length > 0) {
    const isBoundary = (index: number) => {
      const ch = source[index];
      if (ch === ',' || ch === ';' || ch === '!' || ch === '?' || ch === '。' || ch === '\n') return true;
      if (ch !== '.') return false;
      const prev = source[index - 1] ?? '';
      const next = source[index + 1] ?? '';
      return !(/\d/.test(prev) && /\d/.test(next));
    };
    const segmentBounds = (start: number, end: number) => {
      let segStart = 0;
      for (let index = start - 1; index >= 0; index -= 1) {
        if (isBoundary(index)) { segStart = index + 1; break; }
      }
      let segEnd = source.length;
      for (let index = end; index < source.length; index += 1) {
        if (isBoundary(index)) { segEnd = index; break; }
      }
      return { segStart, segEnd };
    };
    const bindings = new Map<number, Array<{ start: number; end: number; count: number }>>();
    for (const hit of frequencies) {
      const { segStart, segEnd } = segmentBounds(hit.start, hit.end);
      const candidates = facts
        .map((fact, index) => ({ fact, index }))
        .filter(({ fact }) => fact.kind === 'dose' && !fact.reference && !fact.comparator
          && !totalContextAt(source, fact.start)
          && fact.start >= segStart && fact.end <= segEnd
          && (hit.start >= fact.end ? hit.start - fact.end : fact.start - hit.end) <= 40);
      if (candidates.length === 0) continue;
      const preceding = candidates.filter(({ fact }) => fact.end <= hit.start);
      const following = candidates
        .filter(({ fact }) => fact.start >= hit.end && fact.start - hit.end <= 20)
        .sort((a, b) => a.fact.start - b.fact.start);
      // 빈도는 같은 절에서 가장 가까운 앞선 용량 하나에만 연결한다(다른 약의 용량으로 차용하지 않는다).
      const chosen = preceding.length > 0 ? [preceding[preceding.length - 1]] : following.slice(0, 1);
      for (const { index } of chosen) {
        if (!bindings.has(index)) bindings.set(index, []);
        bindings.get(index)!.push(hit);
      }
    }
    for (const [index, hits] of bindings) {
      if (hits.length !== 1) continue;
      const fact = facts[index];
      const hit = hits[0];
      const { segStart, segEnd } = segmentBounds(Math.min(fact.start, hit.start), Math.max(fact.end, hit.end));
      const localStart = Math.max(segStart, Math.min(fact.start, hit.start) - 14);
      const localEnd = Math.min(segEnd, Math.max(fact.end, hit.end) + 14);
      if (PRN_OR_STOP_RE.test(source.slice(localStart, localEnd))) continue;
      const totalToken = computedTotalToken(fact.normalized, hit.count);
      if (!totalToken) continue;
      const drug = extractDrugKeyNear(source, fact.start, knownDrugs);
      grounding.hasExplicitFrequency = true;
      grounding.totalUnion.add(totalToken);
      if (drug) {
        if (!grounding.totalByDrug.has(drug)) grounding.totalByDrug.set(drug, new Set());
        grounding.totalByDrug.get(drug)!.add(totalToken);
      }
    }
  }
  return grounding;
}

export interface NumericFactViolation {
  key: string;
  raw: string;
  kind: NumericFact['kind'];
  reason: 'ungrounded' | 'dose_attribution' | 'total_ungrounded' | 'total_attribution';
}

function doseAllowed(
  fact: NumericFact,
  grounding: NumericGrounding,
  drug: string,
): boolean {
  if (drug) {
    if (grounding.doseByDrug.size > 0) return Boolean(grounding.doseByDrug.get(drug)?.has(fact.key));
    return grounding.keys.has(fact.key);
  }
  return grounding.keys.has(fact.key);
}

export function validateNumericFacts(
  text: string,
  grounding: NumericGrounding,
  opts?: { skipReference?: boolean; rowDrug?: string },
): NumericFactViolation[] {
  const violations: NumericFactViolation[] = [];
  const seen = new Set<string>();
  const facts = extractNumericFacts(text);
  const doseSpans = facts.filter((fact) => fact.kind === 'dose').map((fact) => [fact.start, fact.end] as const);
  for (const fact of facts) {
    if (opts?.skipReference && fact.reference) continue;
    if (fact.kind === 'measure' && doseSpans.some(([start, end]) => fact.start < end && start < fact.end)) continue;
    if (fact.kind === 'dose') {
      if (totalContextAt(text, fact.start)) {
        const drug = opts?.rowDrug
          ? normalizeDrugName(opts.rowDrug)
          : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
        const tokenKey = `${fact.comparator}${fact.normalized}`;
        if (drug) {
          const allowed = grounding.totalByDrug.get(drug);
          if (allowed?.has(tokenKey)) continue;
          if (grounding.totalUnion.size === 0 && grounding.doseByDrug.get(drug)?.has(fact.key)) continue;
          const reason = allowed ? 'total_attribution' : 'total_ungrounded';
          const id = `${reason}:${fact.key}:${drug}`;
          if (!seen.has(id)) {
            seen.add(id);
            violations.push({ key: fact.key, raw: fact.raw, kind: fact.kind, reason });
          }
          continue;
        }
        if (grounding.totalUnion.has(tokenKey)) continue;
        if (grounding.totalUnion.size === 0 && grounding.keys.has(fact.key)) continue;
        const id = `total_ungrounded:${fact.key}`;
        if (!seen.has(id)) {
          seen.add(id);
          violations.push({ key: fact.key, raw: fact.raw, kind: fact.kind, reason: 'total_ungrounded' });
        }
        continue;
      }
      const drug = opts?.rowDrug
        ? normalizeDrugName(opts.rowDrug)
        : extractDrugKeyNear(text, fact.start, grounding.knownDrugs);
      if (doseAllowed(fact, grounding, drug)) continue;
      const reason = drug && grounding.doseByDrug.has(drug) ? 'dose_attribution' : 'ungrounded';
      const id = `${reason}:${fact.key}:${drug}`;
      if (!seen.has(id)) {
        seen.add(id);
        violations.push({ key: fact.key, raw: fact.raw, kind: fact.kind, reason });
      }
      continue;
    }
    if (grounding.keys.has(fact.key)) continue;
    const id = `${fact.kind}:${fact.key}`;
    if (!seen.has(id)) {
      seen.add(id);
      violations.push({ key: fact.key, raw: fact.raw, kind: fact.kind, reason: 'ungrounded' });
    }
  }
  return violations;
}
