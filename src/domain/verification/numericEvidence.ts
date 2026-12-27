import { normalizeModelText } from '../../utils/modelText';
import { createLabelDateBlanker } from './numericLabelDates';
import { extractLabTableEntries, type AnalyteLabelSpec } from './numericLabTable';
import { extractVitalReadings } from './numericVitalTable';
import type { SpanLike } from './types';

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
  if (unit === '℃' || unit === '°c' || unit === '도') return '°c';
  return unit;
}

const REF_BEFORE_RE = /(?:참고|기준|정상|상한|CTCAE|ULN|cutoff|threshold|criteria|범위)[\s(:]*$/i;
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
  return normalizeModelText(String(raw || '')).toLowerCase().replace(/\s+/g, '').trim();
}

const STRENGTH_IN_DRUG_RE =
  /\d+(?:[.,/]\d+)*\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u(?![A-Za-z0-9_]))(?:\/(?:\d+(?:[.,]\d+)?\s*)?[A-Za-z]+)?/gi;
const DOSAGE_FORM_IN_DRUG_RE =
  /(?<=^|\s)(?:vials?|amp(?:ule|oule)?s?|tab(?:let)?s?|cap(?:sule)?s?|inj(?:ection)?|syr(?:inge)?s?|pens?|bags?|bottles?|sol(?:ution)?|susp(?:ension)?|prefilled|바이알|앰플|시린지|프리필드|주사(?:제|액)?|캡슐|정제?|주)(?=\s|$)/gi;

function stripStrengthFromDrug(raw: string): string {
  return normalizeModelText(String(raw || ''))
    .replace(/\([^)]*\)/g, ' ')
    .replace(STRENGTH_IN_DRUG_RE, ' ')
    .replace(/\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?:서방|세미|주니어)/gi, ' ')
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

const FORMULATION_RE = /\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?:서방|세미|주니어)/gi;

/** 원문·출력에 적힌 제형 표기. 'Cr 1.8'·'ER 내원'도 들어 있으므로 원문에 있는지 확인할 때만 쓴다. */
export function formulationMentionsIn(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(FORMULATION_RE), (match) => match[0].toLowerCase()));
}

/** 'Cr 1.8'(크레아티닌)·'ER 내원'(응급실)·'제형(서방정 등) 확인 필요'와 구분하려고, 함량이나 약 이름 옆에 있을 때만 그 약의 제형으로 본다. */
export function formulationClaimsIn(text: string, drugs: readonly string[]): string[] {
  return [...text.matchAll(FORMULATION_RE)].filter((match) => {
    const before = text.slice(0, match.index).trimEnd().toLowerCase();
    return /^[가-힣]*\s*\d+(?:\.\d+)?\s*(?:mg|mcg|g)(?![a-z]|\s*\/)/i.test(text.slice(match.index + match[0].length))
      || /\d\s*(?:mg|mcg|g)$/.test(before)
      || drugs.some((drug) => before.endsWith(drug.toLowerCase()));
  }).map((match) => match[0].toLowerCase());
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

export function buildPatientMeasureGrounding(text: string, meta: ReadonlyArray<{ k: string; v: string }> = []): Set<string> {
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
  const addKeywordMeasure = (pattern: RegExp, unit: 'kg' | 'cm') => {
    for (const match of text.matchAll(pattern)) {
      const numberText = match[1] ?? '';
      const numberEnd = (match.index ?? 0) + match[0].length;
      const numberStart = numberEnd - numberText.length;
      const before = text.slice(Math.max(0, numberStart - 4), numberStart);
      const after = text.slice(numberEnd, numberEnd + 12);
      if (/[<>≤≥]$/.test(before) || /^(?:\s*(?:kg|cm))?\s*(?:미만|이하|이상|초과|[<>≤≥]|or\s+(?:less|more|above|below))/i.test(after)) continue;
      if (isReference(numberStart, numberEnd)) continue;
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

const CMP_BEFORE = String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만|이상|초과|less\s+than|lower\s+than|below|under|greater\s+than|higher\s+than|above|over|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\s*)?`;
// '1000 U/L을 초과할 때'처럼 조사가 끼어도 기준값이다.
const CMP_AFTER = String.raw`\s*(?:[을를]\s*(?=초과))?(이하|미만|이상|초과)?`;
const NUM = String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
const UNIT_TOKEN_SOURCE = String.raw`\/µL|\/uL|\/μL|\/mm3|\/mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C`;
const escapeUnitRegex = (unit: string) => unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unitPatternFor = (extraUnits?: readonly string[]) => {
  const source = extraUnits?.length ? `${UNIT_TOKEN_SOURCE}|${extraUnits.map(escapeUnitRegex).join('|')}` : UNIT_TOKEN_SOURCE;
  return String.raw`(?:\s*(${source}))?`;
};
const UNIT = unitPatternFor();
const CMP_UNIT_AFTER = String.raw`\s*(?:[을를]\s*(?=초과))?(이하|미만|이상|초과|or\s+(?:less|lower|more|greater|higher|above|below))?`;
const makeScalarCellRe = (extraUnits?: readonly string[]) =>
  new RegExp(`^${CMP_BEFORE}${NUM}${CMP_AFTER}${unitPatternFor(extraUnits)}${CMP_UNIT_AFTER}$`, 'i');
const BASE_SCALAR_CELL_RE = makeScalarCellRe();

function analyteRegex(prefix: string): RegExp {
  return new RegExp(`${prefix}\\s*(?:[:=]|(?:은|는|이|가)(?=\\s))?\\s*${CMP_BEFORE}${NUM}${CMP_AFTER}${UNIT}${CMP_UNIT_AFTER}`, 'gi');
}

const ANALYTE_DEFS: ReadonlyArray<{ analyte: string; prefix: string; compound?: boolean; extraUnits?: readonly string[] }> = [
  { analyte: 'BP', prefix: String.raw`(?:\bBP\b|혈압)`, compound: true },
  { analyte: 'HR', prefix: String.raw`(?:\bHR\b|\bPR\b|맥박|심박수)` },
  { analyte: 'RR', prefix: String.raw`(?:\bRR\b|호흡수)` },
  // '발열 38.9도'도 체온이다. '발열 30분'과 구분하려고 온도 단위가 붙은 것만 읽는다.
  { analyte: 'BT', prefix: String.raw`(?:\bBT\b|체온|(?:발열|고열)(?=\s*\d{2}(?:\.\d+)?\s*(?:도|℃|°C)))`, extraUnits: ['도'] },
  { analyte: 'SpO2', prefix: String.raw`(?:\bSpO2\b|산소포화도)` },
  { analyte: 'AST', prefix: String.raw`\b(?:AST|GOT)\b` },
  { analyte: 'ALT', prefix: String.raw`\b(?:ALT|GPT)\b` },
  { analyte: 'ALP', prefix: String.raw`\bALP\b` },
  { analyte: 'GGT', prefix: String.raw`\bGGT\b` },
  { analyte: 'CK', prefix: String.raw`\b(?:CK|CPK)\b` },
  { analyte: 'ANC', prefix: String.raw`(?:\bANC\b|절대\s*호중구|호중구\s*수)` },
  { analyte: 'WBC', prefix: String.raw`\bWBC\b` },
  { analyte: 'PLT', prefix: String.raw`\bPLT\b` },
  { analyte: 'Hb', prefix: String.raw`\b(?:Hb|Hgb)\b` },
  { analyte: 'Cr', prefix: String.raw`(?:\b(?:SCr|Cr)\b|크레아티닌|creatinine)` },
  { analyte: 'T.Bil', prefix: String.raw`(?:\bT\.?Bil\b|빌리루빈|bilirubin)` },
  { analyte: 'CRP', prefix: String.raw`\b(?:CRP|hs-CRP)\b` },
  { analyte: 'LDL', prefix: String.raw`(?:\bLDL(?:[-\s]?(?:cholesterol|C)\b|\s*콜레스테롤)|\bLDL\b)` },
  { analyte: 'INR', prefix: String.raw`\bINR\b` },
];

const blankLabelDates = createLabelDateBlanker({
  labelSource: ANALYTE_DEFS.map((def) => def.prefix).join('|'),
  slashValueLabelRe: new RegExp(`^(?:${ANALYTE_DEFS.filter((def) => def.compound).map((def) => def.prefix).join('|')})`, 'i'),
  comparatorSource: CMP_BEFORE,
  numberSource: NUM,
  unitSource: UNIT_TOKEN_SOURCE,
});

const ANALYTE_PATTERNS: Array<{ analyte: string; re: RegExp; compound?: boolean }> = ANALYTE_DEFS.map(
  ({ analyte, prefix, compound }) => ({
    analyte,
    re: compound
      ? /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi
      : analyteRegex(prefix),
    ...(compound ? { compound: true } : {}),
  }),
);

const ALL_EXTRA_UNITS = [...new Set(ANALYTE_DEFS.flatMap((def) => def.extraUnits ?? []))];
const LAB_TABLE_DEPS = {
  specs: ANALYTE_DEFS.map(({ analyte, prefix, compound, extraUnits }): AnalyteLabelSpec => ({
    analyte,
    labelRe: new RegExp(`^(?:${prefix})$`, 'i'),
    scalarCellRe: extraUnits?.length ? makeScalarCellRe(extraUnits) : BASE_SCALAR_CELL_RE,
    ...(compound ? { compound: true } : {}),
    ...(extraUnits ? { extraUnits } : {}),
  })),
  unitTokenSource: UNIT_TOKEN_SOURCE,
  allExtraUnits: ALL_EXTRA_UNITS,
  allScalarCellRe: ALL_EXTRA_UNITS.length ? makeScalarCellRe(ALL_EXTRA_UNITS) : BASE_SCALAR_CELL_RE,
  isFormulationAbbr: (token: string) => /^[A-Z]+$/.test(token) && formulationMentionsIn(token).has(token.toLowerCase()),
  compoundCellRe: /^(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*mmHg)?$/i,
  normalizeNumberToken,
  normalizeComparator,
  normalizeAnalyteUnit,
};

const SCALAR_ANALYTE_SPECS = ANALYTE_DEFS
  .filter((def) => !def.compound)
  .map((def) => ({ analyte: def.analyte, labelRe: new RegExp(`^(?:${def.prefix})$`, 'i'), prefix: def.prefix }));
const PAIRED_LABEL_SOURCE = SCALAR_ANALYTE_SPECS.map((spec) => spec.prefix).join('|');
const PAIRED_ANALYTE_RE = new RegExp(
  `(${PAIRED_LABEL_SOURCE})\\s*\\/\\s*(${PAIRED_LABEL_SOURCE})\\s*[:=]?\\s*${CMP_BEFORE}${NUM}\\s*\\/\\s*${CMP_BEFORE}${NUM}${UNIT}`,
  'gi',
);
const PAIRED_UNIT_TAIL_RE = /^\s*(?:IU|U)(?:\/L)?(?![A-Za-z0-9_])/i;

interface PairedAnalyteMatch {
  start: number;
  end: number;
  raw: string;
  firstAnalyte: string;
  secondAnalyte: string;
  firstValue: string;
  secondValue: string;
  firstComparator: EvidenceComparator;
  secondComparator: EvidenceComparator;
  unit: string;
}

function findPairedAnalyteMatches(text: string, readable = blankLabelDates(text)): PairedAnalyteMatch[] {
  const out: PairedAnalyteMatch[] = [];
  for (const match of readable.matchAll(new RegExp(PAIRED_ANALYTE_RE.source, PAIRED_ANALYTE_RE.flags))) {
    const start = match.index ?? 0;
    const first = SCALAR_ANALYTE_SPECS.find((spec) => spec.labelRe.test(match[1].trim()));
    const second = SCALAR_ANALYTE_SPECS.find((spec) => spec.labelRe.test(match[2].trim()));
    if (!first || !second || first.analyte === second.analyte) continue;
    let end = start + match[0].trimEnd().length;
    if (!match[7]) {
      const tail = text.slice(end, end + 8).match(PAIRED_UNIT_TAIL_RE);
      if (tail) end += tail[0].length;
    }
    out.push({
      start,
      end,
      raw: text.slice(start, end).trim(),
      firstAnalyte: first.analyte,
      secondAnalyte: second.analyte,
      firstValue: normalizeNumberToken(match[4]),
      secondValue: normalizeNumberToken(match[6]),
      firstComparator: normalizeComparator(match[3] ?? ''),
      secondComparator: normalizeComparator(match[5] ?? ''),
      unit: match[7] ? normalizeAnalyteUnit(match[7]) : '',
    });
  }
  return out;
}

/** 쌍별 슬래시 검사값(AST/ALT 30/31 IU 등)의 문자 범위를 용량 파서와 공유한다. */
export function pairedAnalyteRangesIn(text: string): Array<{ start: number; end: number }> {
  return findPairedAnalyteMatches(text).map(({ start, end }) => ({ start, end }));
}

// 원문은 '발진, 38.6도'처럼 이름 없이 체온을 적기도 한다.
const UNNAMED_TEMPERATURE = { analyte: 'BT', re: analyteRegex(String.raw`(?<![\d.])(?=(?:3[4-9]|4[0-3])(?:\.\d+)?\s*(?:도|℃|°C))`), compound: false };

export interface AnalyteEntry {
  raw: string;
  value: string;
  comparator: EvidenceComparator;
  unit: string;
  start: number;
  end: number;
}

export function extractAnalyteEntries(text: string, isSource = false): Map<string, AnalyteEntry[]> {
  const out = new Map<string, AnalyteEntry[]>();
  const push = (analyte: string, entry: AnalyteEntry) => {
    if (!out.has(analyte)) out.set(analyte, []);
    out.get(analyte)!.push(entry);
  };
  let suppressedRanges: Array<{ start: number; end: number }> = [];
  if (isSource) {
    const table = extractLabTableEntries(text, LAB_TABLE_DEPS);
    suppressedRanges = table.suppressedRanges;
    for (const item of table.entries) push(item.analyte, item.entry);
    for (const item of extractVitalReadings(text, LAB_TABLE_DEPS)) push(item.analyte, item.entry);
  }
  const isSuppressed = (start: number) => suppressedRanges.some((range) => start >= range.start && start < range.end);
  const readable = blankLabelDates(text);
  for (const pair of findPairedAnalyteMatches(text, readable)) {
    if (isSuppressed(pair.start)) continue;
    push(pair.firstAnalyte, { raw: pair.raw, value: pair.firstValue, comparator: pair.firstComparator, unit: pair.unit, start: pair.start, end: pair.end });
    push(pair.secondAnalyte, { raw: pair.raw, value: pair.secondValue, comparator: pair.secondComparator, unit: pair.unit, start: pair.start, end: pair.end });
    suppressedRanges.push({ start: pair.start, end: pair.end });
  }
  for (const { analyte, re, compound } of isSource ? [...ANALYTE_PATTERNS, UNNAMED_TEMPERATURE] : ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of readable.matchAll(regex)) {
      const start = match.index ?? 0;
      if (isSuppressed(start)) continue;
      const end = start + match[0].trimEnd().length;
      if (compound) {
        push(analyte, { raw: text.slice(start, end), value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`, comparator: '', unit: '', start, end });
      } else {
        const comparator = normalizeComparator(match[1] ?? '')
          || normalizeComparator(match[3] ?? '')
          || normalizeComparator(match[5] ?? '');
        push(analyte, {
          raw: text.slice(start, end),
          value: normalizeNumberToken(match[2]),
          comparator,
          unit: match[4] ? normalizeAnalyteUnit(match[4]) : '',
          start,
          end,
        });
      }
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
  // 한쪽에만 단위가 있으면 어긋났다고 확인할 수 없다. 서로 다른 단위가 적혔을 때만 불일치로 본다.
  return !output.unit || !source.unit || output.unit === source.unit;
}

export function buildAnalyteMap(text: string): Map<string, AnalyteEntry[]> {
  const usable = new Map<string, AnalyteEntry[]>();
  for (const [analyte, list] of extractAnalyteEntries(text, true)) {
    const filtered = list.filter((entry) => !isReferenceNumericContext(text, entry.start, entry.end));
    if (filtered.length > 0) usable.set(analyte, filtered);
  }
  return usable;
}

function addEntriesBySpanOffset(
  fullText: string,
  ranges: ReadonlyArray<{ id: string; start: number; end: number }>,
  spanEntries: Map<string, Map<string, AnalyteEntry[]>>,
): void {
  for (const [analyte, list] of extractAnalyteEntries(fullText, true)) {
    for (const entry of list) {
      if (isReferenceNumericContext(fullText, entry.start, entry.end)) continue;
      const owner = ranges.find((range) => entry.start >= range.start && entry.start < range.end);
      if (!owner) continue;
      const map = spanEntries.get(owner.id);
      if (!map) continue;
      if (!map.has(analyte)) map.set(analyte, []);
      map.get(analyte)!.push(entry);
    }
  }
}

/** 표 머리글이 2,000자 스팬 경계에서 끊기지 않게 원문 전체에서 읽고 셀의 문자 위치로 스팬에 연결한다. */
export function buildSourceSpanEntries(
  original: string,
  sourceSpans: readonly SpanLike[],
): Map<string, Map<string, AnalyteEntry[]>> {
  const spanEntries = new Map<string, Map<string, AnalyteEntry[]>>();
  const indexed = sourceSpans.map((span, idx) => ({
    span,
    id: String(span.spanId ?? span.span_id ?? '') || String(idx),
    text: String(span.rawExcerpt ?? span.raw_excerpt ?? ''),
  }));
  for (const { id, text } of indexed) {
    if (text.trim()) spanEntries.set(id, new Map());
  }
  if (original.trim()) {
    const resolved: Array<{ id: string; start: number; end: number }> = [];
    const unresolved: Array<{ id: string; text: string }> = [];
    let cursor = 0;
    for (const item of indexed) {
      if (!item.text.trim()) continue;
      const startOpt = item.span.charStart ?? item.span.char_start;
      const endOpt = item.span.charEnd ?? item.span.char_end;
      if (typeof startOpt === 'number' && typeof endOpt === 'number' && startOpt >= 0 && startOpt < endOpt && endOpt <= original.length) {
        resolved.push({ id: item.id, start: startOpt, end: endOpt });
        cursor = Math.max(cursor, endOpt);
        continue;
      }
      const found = original.indexOf(item.text, cursor);
      if (found >= 0) {
        resolved.push({ id: item.id, start: found, end: found + item.text.length });
        cursor = found + item.text.length;
      } else {
        unresolved.push({ id: item.id, text: item.text });
      }
    }
    if (resolved.length > 0) addEntriesBySpanOffset(original, resolved, spanEntries);
    for (const item of unresolved) spanEntries.set(item.id, buildAnalyteMap(item.text));
    return spanEntries;
  }
  const nonEmpty = indexed.filter((item) => item.text.trim());
  if (nonEmpty.length === 0) return spanEntries;
  const ranges: Array<{ id: string; start: number; end: number }> = [];
  let joined = '';
  for (let i = 0; i < nonEmpty.length; i += 1) {
    if (i > 0 && !nonEmpty[i - 1].text.endsWith('\n')) joined += '\n\n';
    const start = joined.length;
    joined += nonEmpty[i].text;
    ranges.push({ id: nonEmpty[i].id, start, end: joined.length });
  }
  addEntriesBySpanOffset(joined, ranges, spanEntries);
  return spanEntries;
}
