import { normalizeModelText } from '../../utils/modelText';

export type EvidenceComparator = '' | '<' | '<=' | '>' | '>=';

export interface AnalyteEntry {
  raw: string;
  value: string;
  /** 산문에서 공백 천 단위로 읽혀 해석이 확정되지 않은 경우의 후보 값(합친 값과 첫 묶음). */
  readings?: readonly string[];
  /** 범위(a~b, a-b)로 읽힌 경우의 양 끝 숫자(정규화된 문자열). */
  rangeBounds?: readonly [string, string];
  /** 출력 범위 표기 뒤에서 읽힌 단위(정규화된 문자열). 첫 값만 담는 스칼라 `unit`과 분리한다. */
  rangeUnit?: string;
  /** 출력 범위 표기 전체의 끝 위치(단위 포함). `end`는 첫 값 스칼라 끝을 유지한다. */
  rangeEnd?: number;
  comparator: EvidenceComparator;
  unit: string;
  start: number;
  end: number;
}

export function normalizeNumberToken(raw: string): string {
  const cleaned = String(raw).replace(/[, \u00A0]+/g, '');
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
  const compact = String(raw || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3').replace(/\s+/g, '');
  // 1 µL = 1 mm³, 1 IU/L = 1 U/L처럼 임상에서 동등한 단위 표기를 맞춘다.
  if (compact === '/mm3' || compact === 'mm3') return '/ul';
  if (compact === 'iu/l') return 'u/l';
  if (compact === 'ug/l') return 'mcg/l';
  if (compact === '℃' || compact === '°c' || compact === '도') return '°c';
  if (compact === 'ml/min' || compact === 'ml/분') return 'ml/min';
  if (/^ml\/min\/1\.73(?:m2|m²|㎡)$/.test(compact)) return 'ml/min/1.73m2';
  return compact;
}

/** 단위 문자열을 슬래시 양쪽 수평 공백(줄·탭 제외)과 eGFR 면적 보정 위첨자 변형까지 허용하는 정규식 소스로 변환한다. */
export const compileUnitToken = (unit: string): string =>
  unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[^\\S\\r\\n\\t]*\\/[^\\S\\r\\n\\t]*').replace(/1\\\.73m2/g, '1\\.73[^\\S\\r\\n\\t]*(?:m[2²]|㎡)');

// 기준 문구는 같은 줄에서만 본다. 앞 칸의 '참고치'는 다음 칸 숫자를 꾸미지만, 뒤 칸의 '상한 초과'는 앞 칸 숫자의 판정이다.
const REF_BEFORE_RE = /(?:참고|기준|정상|상한|CTCAE|ULN|cutoff|threshold|criteria|범위)(?:[^\S\r\n]|[(:])*$/i;
const REF_AFTER_RE =
  /^(?:은|는|이|가|로|으로|의|이란|라는)?[^\S\r\n\t]*(?:참고|기준|상한|CTCAE|ULN|cutoff|threshold|criteria|정상\s*(?:범위|치|상한))/i;
const REF_COORD_RE =
  /^[^\S\r\n\t]*(?:및|과|와)[^\S\r\n\t]*(?:(?!\.\s)[^!?。(\n]){1,32}?(?:CTCAE|ULN|참고\s*기준|cutoff|threshold|criteria)/i;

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

const TWELVE_HOUR_RE = /^(?:0?[1-9]|1[0-2])$/;
const MERIDIEM_AFTER_RE = /^[^\S\r\n\t]*(?:[ap]m|[ap]\.m\.)(?![A-Za-z0-9_]|[^\S\r\n\t]*\/[^\S\r\n\t]*[A-Za-z])/i;

/** 시각(`08:30`, `14:20:05`, `9am`, `9 am`, `12 PM`, `9 a.m.`)의 일부인 숫자인지 확인한다. */
export function isClockNumberSpan(text: string, start: number, end: number): boolean {
  if ((start >= 2 && /\d:/.test(text.slice(start - 2, start)))
    || (end + 1 < text.length && /:\d/.test(text.slice(end, end + 2)))) return true;
  if (!TWELVE_HOUR_RE.test(text.slice(start, end))) return false;
  if (start > 0 && /[A-Za-z0-9._]/.test(text[start - 1])) return false;
  return MERIDIEM_AFTER_RE.test(text.slice(end, end + 24));
}

export const RANGE_VALUE_RE = /(?<=\d)[^\S\n]*(?:~|–|—|-)[^\S\n]*(?=\d)/;
export const RANGE_END_RE = /^[^\S\n]*(?:~|–|—|-)[^\S\n]*((?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?)/;
const RANGE_START_RE = /((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[^\S\n]*(?:~|–|—|-)[^\S\n]*$/;

/** 숫자 `[start, end)`가 범위(`a~b`, `a-b`)의 한쪽 끝이면 정규화된 양 끝 `[a, b]`를 돌려준다. */
export function rangeBoundsAt(text: string, start: number, end: number): [string, string] | null {
  if (RANGE_VALUE_RE.test(text.slice(Math.max(0, end - 1), Math.min(text.length, end + 6)))) {
    const other = text.slice(end, end + 24).match(RANGE_END_RE)?.[1];
    if (other) return [normalizeNumberToken(text.slice(start, end)), normalizeNumberToken(other)];
  }
  if (RANGE_VALUE_RE.test(text.slice(Math.max(0, start - 6), start + 1))) {
    const other = text.slice(Math.max(0, start - 24), start).match(RANGE_START_RE)?.[1];
    if (other) return [normalizeNumberToken(other), normalizeNumberToken(text.slice(start, end))];
  }
  return null;
}

export function normalizeDrugName(raw: string): string {
  return normalizeModelText(String(raw || '')).toLowerCase().replace(/\s+/g, '').trim();
}

const STRENGTH_IN_DRUG_RE =
  /\d+(?:[.,/]\d+)*\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u(?![A-Za-z0-9_]))(?:\/(?:\d+(?:[.,]\d+)?\s*)?[A-Za-z]+)?/gi;
export const KO_FORM_SRC = '바이알|앰플|시린지|프리필드|주사제|주사액|주사|캡슐|정제|정|주|액|시럽';
const DOSAGE_FORM_IN_DRUG_RE = new RegExp(
  `(?<=^|\\s)(?:vials?|amp(?:ule|oule)?s?|tab(?:let)?s?|cap(?:sule)?s?|inj(?:ection)?|syr(?:inge)?s?|pens?|bags?|bottles?|sol(?:ution)?|susp(?:ension)?|prefilled|${KO_FORM_SRC})(?=\\s|$)`,
  'gi',
);

const MODIFIER_TABLE: ReadonlyArray<readonly [token: string, canonical: string]> = [
  ['서방정', 'er'], ['서방', 'er'], ['이알', 'er'],
  ['er', 'er'], ['sr', 'er'], ['xr', 'er'], ['cr', 'er'],
  ['세미', 'semi'], ['semi', 'semi'],
  ['주니어', 'jr'], ['jr', 'jr'],
  ['포르테', 'forte'], ['forte', 'forte'],
];
const MODIFIER_MAP = new Map(MODIFIER_TABLE);
export const DRUG_MODIFIER_SUFFIXES = MODIFIER_TABLE.map(([token]) => token);
const isAsciiModifier = (token: string) => /^[a-z]+$/i.test(token);
const ASCII_MODIFIER_TOKENS = DRUG_MODIFIER_SUFFIXES.filter(isAsciiModifier);
const KO_MODIFIER_TOKENS = DRUG_MODIFIER_SUFFIXES.filter((t) => !isAsciiModifier(t)).sort((a, b) => b.length - a.length);
const ASCII_MODIFIER_RE = new RegExp(`\\b(?:${ASCII_MODIFIER_TOKENS.join('|')})\\b`, 'gi');
const ANY_MODIFIER_RE = new RegExp(`\\b(?:${ASCII_MODIFIER_TOKENS.join('|')})\\b|(?:${KO_MODIFIER_TOKENS.join('|')})`, 'gi');
const KO_CHAIN_MOD_RE = new RegExp(`^(?:${KO_MODIFIER_TOKENS.join('|')})`);
const KO_FORM_TOKEN_RE = new RegExp(`^(?:${KO_FORM_SRC})`);

function isKoModifierStart(text: string, start: number): boolean {
  if (start === 0) return true;
  return !/[가-힣]/.test(text[start - 1]) || /[가-힣]{2}$/.test(text.slice(Math.max(0, start - 2), start));
}

/** 약 이름 문자열 경계: 수식어 → 추가 수식어 → 선택적 제형 → 끝·비한글. */
function isKoModifierEndForName(text: string, end: number): boolean {
  let pos = end;
  while (pos < text.length) {
    const extra = text.slice(pos, pos + 16).match(KO_CHAIN_MOD_RE);
    if (!extra) break;
    pos += extra[0].length;
  }
  const form = text.slice(pos, pos + 16).match(KO_FORM_TOKEN_RE);
  if (form) pos += form[0].length;
  return pos >= text.length || !/[가-힣]/.test(text[pos]);
}

interface DrugModifierMatch {
  raw: string;
  start: number;
  end: number;
  canonical: string;
}

function findDrugNameModifiers(raw: string): DrugModifierMatch[] {
  const text = String(raw || '');
  const found: DrugModifierMatch[] = [];
  for (const m of text.matchAll(ASCII_MODIFIER_RE)) {
    const start = m.index ?? 0;
    const token = m[0].toLowerCase();
    found.push({ raw: m[0], start, end: start + m[0].length, canonical: MODIFIER_MAP.get(token) ?? token });
  }
  let koMinStart = 0;
  for (let start = 0; start < text.length; start += 1) {
    if (start < koMinStart || !isKoModifierStart(text, start)) continue;
    for (const token of KO_MODIFIER_TOKENS) {
      if (!text.startsWith(token, start)) continue;
      const end = start + token.length;
      if (!isKoModifierEndForName(text, end)) continue;
      found.push({ raw: token, start, end, canonical: MODIFIER_MAP.get(token) ?? token });
      koMinStart = end;
      break;
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** 약 이름 문자열의 제형·함량 접미사를 정규화한다. 한쪽에만 있어도 별도 허가 품목으로 구분한다. */
export function canonicalDrugModifiers(raw: string): string[] {
  return Array.from(new Set(findDrugNameModifiers(raw).map((m) => m.canonical))).sort();
}

/** 약 이름 문자열에서 경계가 확인된 제형·함량 접미사만 공백으로 치환한다. */
export function stripDrugModifiers(raw: string): string {
  const text = String(raw || '');
  const matches = findDrugNameModifiers(text);
  if (matches.length === 0) return text;
  let out = text;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    out = `${out.slice(0, matches[i].start)} ${out.slice(matches[i].end)}`;
  }
  return out;
}

function stripStrengthFromDrug(raw: string): string {
  return stripDrugModifiers(
    normalizeModelText(String(raw || ''))
      .replace(/\([^)]*\)/g, ' ')
      .replace(STRENGTH_IN_DRUG_RE, ' '),
  )
    .replace(/\b(?:PO|IV|IM|SC|SQ|PR|oral)\b/gi, ' ')
    .replace(/(?:경구|정맥|피하|근육)\s*(?:투여|주사)?/g, ' ')
    .replace(DOSAGE_FORM_IN_DRUG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function drugKeyForRow(raw: string): string {
  return normalizeDrugName(stripStrengthFromDrug(raw) || raw);
}

const CANONICAL_FORM_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:vials?|바이알)$/i, 'vial'],
  [/^(?:amp(?:ule|oule)?s?|앰플)$/i, 'amp'],
  [/^(?:tab(?:let)?s?|정제?)$/i, 'tab'],
  [/^(?:cap(?:sule)?s?|캡슐)$/i, 'cap'],
  [/^(?:inj(?:ection)?|주사(?:제|액)?|주)$/i, 'inj'],
  [/^(?:syr(?:inge)?s?|시린지)$/i, 'syr'],
  [/^(?:pens?|펜)$/i, 'pen'],
  [/^(?:bags?|백)$/i, 'bag'],
  [/^(?:bottles?|병)$/i, 'bottle'],
  [/^(?:sol(?:ution)?|액)$/i, 'sol'],
  [/^(?:susp(?:ension)?)$/i, 'susp'],
];

function canonicalDosageForm(raw: string): string {
  const tokens = normalizeModelText(String(raw || '')).replace(/\([^)]*\)/g, ' ').match(new RegExp(DOSAGE_FORM_IN_DRUG_RE.source, 'gi')) ?? [];
  for (const token of tokens) {
    const match = CANONICAL_FORM_RULES.find(([re]) => re.test(token));
    if (match) return match[1];
  }
  return '';
}

/** 양쪽에 명시된 제형이 서로 다르면(vial vs tab 등) 동일 행으로 매칭하지 않는다. */
export function hasConflictingDosageForm(left: string, right: string): boolean {
  const formL = canonicalDosageForm(left);
  const formR = canonicalDosageForm(right);
  return Boolean(formL && formR && formL !== formR);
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

function normalizeFormulationToken(token: string): string {
  const low = token.toLowerCase();
  return low === '서방정' ? '서방' : low;
}

function firstWordWithoutModifierStart(drug: string): string {
  const first = drug.trim().split(/\s+/)[0] ?? '';
  if (!first) return '';
  let hasModifier = false;
  for (const m of first.matchAll(ANY_MODIFIER_RE)) {
    hasModifier = true;
    const start = m.index ?? 0;
    if (/[가-힣]{2}$/.test(first.slice(Math.max(0, start - 2), start))) return '';
  }
  return hasModifier ? first : '';
}

/** 원문의 제형 언급. 첫 단어 안의 수식어가 모두 단어 맨 앞·한 글자 뒤인 확인된 약 이름만 먼저 지우고 넓게 찾는다. */
export function formulationMentionsIn(text: string, drugs: readonly string[] = []): Set<string> {
  let source = String(text || '');
  if (drugs.length > 0) {
    const targets = [...new Set(drugs.map(firstWordWithoutModifierStart).filter(Boolean))].sort((a, b) => b.length - a.length);
    for (const word of targets) {
      source = source.replace(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
    }
  }
  return new Set(Array.from(source.matchAll(ANY_MODIFIER_RE), (match) => normalizeFormulationToken(match[0])));
}

/** 확인된 약 이름 바로 뒤의 수식어는 뒷말과 관계없이 주장으로 보고, 함량 옆 규칙은 약 이름 경계를 통과한 수식어에만 적용한다. */
export function formulationClaimsIn(text: string, drugs: readonly string[]): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(ANY_MODIFIER_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEndRaw = text.indexOf('\n', end);
    const after = text.slice(end, lineEndRaw < 0 ? text.length : lineEndRaw);
    const before = text.slice(lineStart, start).trimEnd().toLowerCase();
    const afterDrug = drugs.some((drug) => drug.trim() && before.endsWith(drug.trim().toLowerCase()));
    if (afterDrug) {
      out.push(normalizeFormulationToken(match[0]));
      continue;
    }
    const nameBoundaryOk = isAsciiModifier(match[0]) || (isKoModifierStart(text, start) && isKoModifierEndForName(text, end));
    if (!nameBoundaryOk) continue;
    const nearStrength = /^[가-힣]*[^\S\n]*\d+(?:\.\d+)?[^\S\n]*(?:mg|mcg|g)(?![a-z]|[^\S\n]*\/)/i.test(after)
      || /\d[^\S\n]*(?:mg|mcg|g)$/.test(before);
    if (nearStrength) out.push(normalizeFormulationToken(match[0]));
  }
  return out;
}

/** 출력의 제형 주장 중 원문에 근거가 없는 것만 돌려준다. canonical이 같고 한쪽이 한글이면 원문 주장과 번역을 인정한다. */
export function ungroundedFormulationsIn(
  outputText: string,
  sourceText: string,
  drugs: readonly string[] = [],
): string[] {
  const outputClaims = formulationClaimsIn(outputText, drugs);
  if (outputClaims.length === 0) return [];
  const mentions = formulationMentionsIn(sourceText, drugs);
  let sourceClaims: string[] | null = null;
  const canonicalOf = (tok: string) => MODIFIER_MAP.get(tok) ?? tok;
  return outputClaims.filter((token) => {
    if (mentions.has(token)) return false;
    sourceClaims ??= formulationClaimsIn(sourceText, drugs);
    const canonical = canonicalOf(token);
    const outputIsKo = !isAsciiModifier(token);
    return !sourceClaims.some((src) => canonicalOf(src) === canonical && (outputIsKo || !isAsciiModifier(src)));
  });
}

const MEASURE_KG_CM_RE = /(?<![\d.])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(kg|cm)(?![A-Za-z])/gi;
const WEIGHT_TEXT_RE = /(?:체중|몸무게|weight)[^\d\n]{0,12}((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/gi;
const HEIGHT_TEXT_RE = /(?:신장|키|height)[^\d\n]{0,12}((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/gi;
const HEIGHT_KEYWORD_RE = /(?:신장|키|height)/i;
const LESION_SIZE_CONTEXT_RE = /(?:병변|종괴|궤양|수포|팽진|홍반|반점|발진|부종|혈종|직경|지름|크기|lesion|mass|ulcer|diameter|size)/i;

const TABLE_SKIP_FIELDS = new Set(['evidenceSpans', 'spanRefs', 'spanIds', 'spanId', 'meddraLabel', 'startDate', 'drug']);

/** 평가자가 이미 확정한 표와 환자 정보. 원문에 없어도 검토의견·상세내용의 근거로 인정한다. */
export interface ConfirmedCase {
  adrRows?: readonly unknown[];
  suspectRows?: readonly unknown[];
  concomRows?: readonly unknown[];
  meta?: ReadonlyArray<{ k: string; v: string }>;
}

/** 검사값·날짜를 읽을 글. 어느 약의 용량인지는 글로 풀면 사라지므로 buildDoseGrounding에 행을 그대로 넘긴다. */
export function confirmedCaseText(c: ConfirmedCase): string {
  const rows = [...(c.adrRows ?? []), ...(c.suspectRows ?? []), ...(c.concomRows ?? [])].map((row) => {
    const record = (row ?? {}) as Record<string, unknown>;
    return [record.startDate, record.drug, ...Object.entries(record).filter(([field]) => !TABLE_SKIP_FIELDS.has(field)).map(([, value]) => value)]
      .filter((value) => typeof value === 'string' && value.trim()).join(' ');
  });
  return [...rows, ...(c.meta ?? []).filter((field) => field.v.trim()).map((field) => `${field.k} ${field.v}`)].filter(Boolean).join('\n');
}

/** 원문의 체중·신장 표기가 차지하는 문자 범위를 돌려준다. */
export function patientMeasureRangesIn(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  for (const re of [MEASURE_KG_CM_RE, WEIGHT_TEXT_RE, HEIGHT_TEXT_RE]) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      const start = m.index ?? 0;
      ranges.push({ start, end: start + m[0].length });
    }
  }
  return ranges;
}

export function buildPatientMeasureGrounding(
  text: string,
  meta: ReadonlyArray<{ k: string; v: string }> = [],
  opts: { unitOnly?: boolean } = {},
): Set<string> {
  const keys = new Set<string>();
  // '체중 50kg은 참고 기준이다'의 값은 환자의 측정값이 아니다.
  const isReference = (start: number, end: number) =>
    isReferenceNumericContext(text, start, end + (text.slice(end).match(/^\s*(?:kg|cm)/i)?.[0].length ?? 0));
  for (const match of text.matchAll(MEASURE_KG_CM_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (comparatorAround(text, start, end) || isReference(start, end)) continue;
    const unit = match[2].toLowerCase();
    const numericValue = Number(match[1].replace(/,/g, ''));
    if (unit === 'cm') {
      if (!(numericValue >= 30 && numericValue <= 250)) continue;
      const rawBefore = text.slice(Math.max(0, start - 32), start);
      if (/\d\s*[×x]\s*$/i.test(rawBefore)) continue;
      const localBefore = rawBefore
        .replace(/^.*(?:[,;.\n/]|\d+(?:\.\d+)?\s*(?:cm|mm|kg))/, '')
        .trim();
      const lastIndexOfMatch = (re: RegExp) => {
        const matches = [...localBefore.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))];
        return matches.length > 0 ? (matches[matches.length - 1].index ?? -1) : -1;
      };
      const lesionAt = lastIndexOfMatch(LESION_SIZE_CONTEXT_RE);
      const heightAt = lastIndexOfMatch(HEIGHT_KEYWORD_RE);
      if (lesionAt >= 0 && lesionAt > heightAt) continue;
    }
    keys.add(`measure:${normalizeNumberToken(match[1])}:${unit}`);
  }
  const addKeywordMeasure = (pattern: RegExp, unit: 'kg' | 'cm', requireUnit: boolean) => {
    const unitAfterRe = new RegExp(`^\\s*${unit}(?![A-Za-z])`, 'i');
    for (const match of text.matchAll(pattern)) {
      const numberText = match[1] ?? '';
      const numberEnd = (match.index ?? 0) + match[0].length;
      const numberStart = numberEnd - numberText.length;
      const before = text.slice(Math.max(0, numberStart - 4), numberStart);
      const after = text.slice(numberEnd, numberEnd + 12);
      if (requireUnit && !unitAfterRe.test(after)) continue;
      if (/[<>≤≥]$/.test(before) || /^(?:\s*(?:kg|cm))?\s*(?:미만|이하|이상|초과|[<>≤≥]|or\s+(?:less|more|above|below))/i.test(after)) continue;
      if (isReference(numberStart, numberEnd)) continue;
      keys.add(`measure:${normalizeNumberToken(numberText)}:${unit}`);
    }
  };
  addKeywordMeasure(WEIGHT_TEXT_RE, 'kg', Boolean(opts.unitOnly));
  addKeywordMeasure(HEIGHT_TEXT_RE, 'cm', Boolean(opts.unitOnly));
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

const EXPECTED_MEASURE_UNIT_RE = {
  kg: /^(?:kg|킬로(?:그램)?)(?![^가-힣()[\],.;])/,
  cm: /^(?:cm|센티(?:미터)?)(?![^가-힣()[\],.;])/,
};

/**
 * 첫 숫자만 맞아도 통과시키지 않는다. 숫자 뒤가 기대한 단위(또는 단위 없음)가 아니거나 비교·범위 표현이 붙으면
 * 원문 표현과 대조한다. 다른 단위를 나열하지 않으므로 처음 보는 단위도 대조된다.
 */
function measureExpressionDiffers(value: string, unit: 'kg' | 'cm', source: string): boolean {
  const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  // '70kg (입원 1일째)'처럼 측정값이 아닌 괄호 주석은 비교에서 뺀다. 괄호 안에 다른 측정값이 있으면 함께 대조한다.
  const text = compact(value).replace(/\([^()]*\)/g, (note) => (/\d(?:kg|cm|킬로|센티)/.test(note) ? note : ''));
  const numbers = [...text.matchAll(/\d+(?:[.,]\d+)*/g)];
  const afterNumber = numbers.length === 1 ? text.slice((numbers[0].index ?? 0) + numbers[0][0].length) : '';
  const unitExpected = !afterNumber || /^(?:[()[\],.;]|정도|가량|쯤)/.test(afterNumber)
    || EXPECTED_MEASURE_UNIT_RE[unit].test(afterNumber);
  if (numbers.length === 1 && unitExpected && !/[<>≤≥]|미만|이하|이상|초과/.test(text)) return false;
  return !compact(source).includes(text);
}

export function validatePatientNumericFields(
  patient: Record<string, unknown> | undefined,
  grounding: ReadonlySet<string>,
  source: string,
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
    if (grounding.has(`measure:${normalizeNumberToken(rawNumber)}:${unit}`) && !measureExpressionDiffers(value, unit, source)) continue;
    delete patient[field];
    cleared = true;
    warnings.push(`환자 ${label}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`);
  }
  return { cleared, warnings };
}
