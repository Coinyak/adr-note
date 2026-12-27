import { normalizeModelText } from '../../utils/modelText';

export type EvidenceComparator = '' | '<' | '<=' | '>' | '>=';

export interface AnalyteEntry {
  raw: string;
  value: string;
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
  const unit = String(raw || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3');
  // 1 µL = 1 mm³, 1 IU/L = 1 U/L처럼 임상에서 동등한 단위 표기를 맞춘다.
  if (unit === '/mm3' || unit === 'mm3') return '/ul';
  if (unit === 'iu/l') return 'u/l';
  if (unit === 'ug/l') return 'mcg/l';
  if (unit === '℃' || unit === '°c' || unit === '도') return '°c';
  const compact = unit.replace(/\s+/g, '');
  if (compact === 'ml/min' || compact === 'ml/분') return 'ml/min';
  if (/^ml\/min\/1\.73(?:m2|m²|㎡)$/.test(compact)) return 'ml/min/1.73m2';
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

const KO_MODIFIER_WORDS = '(?:서방정?|이알|세미|주니어|포르테)';
const KO_MOD_SEP = String.raw`(?:$|[\s\-.,;:!?()[\]])`;
const KO_MOD_TAIL = String.raw`(?=${KO_MOD_SEP}|(?:정|캡슐)${KO_MOD_SEP}|서방정?(?=${KO_MOD_SEP}|(?:으?로|[은는이가을를의에도만와과])${KO_MOD_SEP})|(?:으?로|[은는이가을를의에도만와과])${KO_MOD_SEP}|\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|μg|g|ml)(?![A-Za-z0-9_/]))`;
export const DRUG_MODIFIER_SUFFIXES = ['ER', 'SR', 'XR', 'CR', 'SEMI', 'JR', 'FORTE', '서방정', '서방', '이알', '세미', '주니어', '포르테'] as const;
export const DRUG_MODIFIER_RE = new RegExp(
  String.raw`\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?<=^|[\s-]|[가-힣]{2})${KO_MODIFIER_WORDS}${KO_MOD_TAIL}`,
  'gi',
);

/** 제형·함량 접미사를 정규화한다. 한쪽에만 있어도 별도 허가 품목으로 구분한다. */
export function canonicalDrugModifiers(raw: string): string[] {
  const mods = new Set<string>();
  for (const match of String(raw || '').matchAll(new RegExp(DRUG_MODIFIER_RE.source, DRUG_MODIFIER_RE.flags))) {
    const low = match[0].toLowerCase();
    if (low === '서방' || low === '서방정' || low === '이알' || low === 'er' || low === 'sr' || low === 'xr' || low === 'cr') mods.add('er');
    else if (low === '세미' || low === 'semi') mods.add('semi');
    else if (low === '주니어' || low === 'jr') mods.add('jr');
    else if (low === '포르테' || low === 'forte') mods.add('forte');
  }
  return Array.from(mods).sort();
}

function stripStrengthFromDrug(raw: string): string {
  return normalizeModelText(String(raw || ''))
    .replace(/\([^)]*\)/g, ' ')
    .replace(STRENGTH_IN_DRUG_RE, ' ')
    .replace(new RegExp(DRUG_MODIFIER_RE.source, DRUG_MODIFIER_RE.flags), ' ')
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

/** 원문·출력에 적힌 제형 표기. 'Cr 1.8'·'ER 내원'도 들어 있으므로 원문에 있는지 확인할 때만 쓴다. */
export function formulationMentionsIn(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(new RegExp(DRUG_MODIFIER_RE.source, DRUG_MODIFIER_RE.flags)), (match) => normalizeFormulationToken(match[0])));
}

/** 'Cr 1.8'(크레아티닌)·'ER 내원'(응급실)·'제형(서방정 등) 확인 필요'와 구분하려고, 함량이나 약 이름 옆에 있을 때만 그 약의 제형으로 본다. */
export function formulationClaimsIn(text: string, drugs: readonly string[]): string[] {
  return [...text.matchAll(new RegExp(DRUG_MODIFIER_RE.source, DRUG_MODIFIER_RE.flags))].filter((match) => {
    const before = text.slice(0, match.index).trimEnd().toLowerCase();
    return /^[가-힣]*\s*\d+(?:\.\d+)?\s*(?:mg|mcg|g)(?![a-z]|\s*\/)/i.test(text.slice(match.index + match[0].length))
      || /\d\s*(?:mg|mcg|g)$/.test(before)
      || drugs.some((drug) => before.endsWith(drug.toLowerCase()));
  }).map((match) => normalizeFormulationToken(match[0]));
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
