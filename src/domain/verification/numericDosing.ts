import { findCompoundStrengths, findSingleDosages, normalizeDosageToken } from '../../utils/clinicalInvariantRules.mjs';
import { dateMarkersIn } from './numericDates';
import { buildDrugIdentityIndex, drugIdentityKey, type DrugIdentityIndex } from './drugIdentity';
import { extractAnalyteEntries, pairedAnalyteRangesIn } from './numericAnalytes';
import { calculationOf, doseUnitConversion, parseDoseAmountAndUnit, recordedIn, tidy, type DoseFact } from './numericDoseAmounts';
import { DRUG_MODIFIER_SUFFIXES, isReferenceNumericContext, normalizeDrugName } from './numericEvidence';
import { stripAbnormalFlags } from './numericLabTableCells';

/**
 * 용량은 산술로만 확인한다. 어느 회차·날짜의 용량인지는 AI가 해석하고,
 * 앱은 원문의 용량으로 나올 수 없는 양과, 이름이 확인된 다른 약의 용량만 찾는다.
 */

/** 앱이 실제 용량 사실로 인정한 범위와 농도표 참고범위 억제 구간을 돌려준다. */
export function acceptedDoseRangesIn(text: string, knownDrugs: readonly string[] = []): Array<{ start: number; end: number }> {
  const table = tabularConcentrationFacts(text, knownDrugs);
  const direct = doseFactsIn(text, true, table.suppressedRanges, { drugs: knownDrugs, requireCompoundUnit: true });
  return [...table.suppressedRanges, ...table.facts, ...direct].map(({ start, end }) => ({ start, end }));
}

/** 필드 문자열 안에 저장된 용량 토큰(시간 분모 없는 이전 저장값 포함)이 남아 있는지 확인한다. */
export function fieldContainsDoseToken(text: string, expectedToken: string): boolean {
  const expected = expectedToken.trim().toLowerCase();
  if (!expected) return false;
  const expectedParsed = parseDoseAmountAndUnit(expected);
  return doseFactsIn(text, false, [], { allowStandaloneU: true }).some((fact) => {
    if (normalizeDosageToken(fact.raw) === expected || fact.normalized === expected) return true;
    // 이전 저장값에 시간 분모가 없으면 숫자와 분자 단위만으로 비교한다.
    return !expectedParsed.rate && Boolean(fact.rate)
      && fact.unit === expectedParsed.unit
      && fact.amounts.join('/') === expectedParsed.amounts.join('/');
  });
}

const RANGE_BEFORE_CONC_RE = /(?:^|[^\p{L}\d/])\d+(?:,\d{3})*(?:\.\d+)?\s*(?:~|–|—|-)\s*$/u;
const STANDALONE_U_RAW_RE = /\d\s*u\s*$/i;
const DOSING_CONTEXT_CUE_RE = /\b(?:IV|IM|SC|SQ|PO|PR|QD|BID|TID|QID|HS|PRN|bolus|infusion)\b|투여|주사|증량|감량|용량|처방/i;

function doseFactsIn(
  text: string,
  skipReference: boolean,
  suppressedRanges: ReadonlyArray<{ start: number; end: number }> = [],
  opts: { drugs?: readonly string[]; owner?: string; allowStandaloneU?: boolean; requireCompoundUnit?: boolean } = {},
): DoseFact[] {
  const compounds = opts.requireCompoundUnit
    ? findCompoundStrengths(text).filter((item) => Boolean(item.unit))
    : findCompoundStrengths(text);
  const found = [
    ...compounds.map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
    ...findSingleDosages(text).map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
  ].sort((a, b) => a.start - b.start);
  if (found.length === 0) return [];
  const excludedRanges = [...suppressedRanges, ...pairedAnalyteRangesIn(text)];
  // 전체 검사값 파싱은 100K+ 원문에서 비용이 크므로 IU/U/mL 단위 후보가 실제로 있을 때만 1회 지연 계산한다.
  let analyteRanges: Array<{ analyte: string; start: number; end: number }> | null = null;
  const getAnalyteRanges = () => {
    if (analyteRanges === null) {
      analyteRanges = [];
      for (const [analyte, list] of extractAnalyteEntries(text, skipReference)) {
        for (const entry of list) analyteRanges.push({ analyte, start: entry.start, end: entry.end });
      }
    }
    return analyteRanges;
  };
  return found.flatMap(({ raw, start, end }) => {
    if (excludedRanges.some((range) => start >= range.start && start < range.end)) return [];
    if (skipReference && isReferenceNumericContext(text, start, end)) return [];
    const normalized = normalizeDosageToken(raw);
    // '1.8 mg/dL'·'655 IU/L'·'30 U/L'은 검사값의 단위이지 약의 용량이 아니다.
    if (/\/l$/.test(normalized) || /^\s*\/\s*(?:dl|l)\b/i.test(text.slice(end, end + 8))) return [];
    // 산문 속 농도 참고범위('10~20 ug/mL')의 상한을 근거 용량으로 읽지 않는다.
    if (skipReference && normalized.endsWith('/ml') && RANGE_BEFORE_CONC_RE.test(text.slice(Math.max(0, start - 24), start))) return [];
    const { amounts, rawAmounts, unit, canonical, rate } = parseDoseAmountAndUnit(normalized);
    if (unit === 'iu' && getAnalyteRanges().some((range) => start >= range.start && start < range.end)) return [];
    if (unit === 'ml' && getAnalyteRanges().some((range) => range.analyte === 'eGFR' && start >= range.start && end <= range.end)) return [];
    const fact: DoseFact = { normalized: canonical, raw: raw.trim(), start, end, amounts, rawAmounts, unit, ...(rate ? { rate } : {}) };
    // 독립 'U' 표기는 표 칸(owner), 알려진 약물 인접, 명시적 투여 문맥, 또는 기존 위반 토큰 대조에서만 용량으로 인정한다.
    if (STANDALONE_U_RAW_RE.test(fact.raw) && !opts.allowStandaloneU) {
      const hasOwner = Boolean(opts.owner);
      const hasDrug = Boolean(opts.drugs?.length && drugAt(text, fact, opts.drugs));
      const localBefore = text.slice(Math.max(0, start - 16), start).split(/[.!?。\n;]/).pop() ?? '';
      const localAfter = text.slice(end, end + 16).split(/[.!?。\n;]/, 1)[0] ?? '';
      if (!hasOwner && !hasDrug && !DOSING_CONTEXT_CUE_RE.test(`${localBefore} ${localAfter}`)) return [];
    }
    return [fact];
  });
}

const PAREN_NON_OWNER_RE = /(?:중단|중지|변경|제외|대신|이전|전)/;
const CLAUSE_STOP_OR_NEG_RE = /(?:중단|중지|변경|제외|대신|미투여|미복용|아닌|않|없|불가|전환)/;

/** 용량 바로 앞('합성약 A정을 5mg', 'Alpha ER 50mg', 'Alpha 1일 1회 50mg', 'Drug PO 10mg')이나 바로 뒤('5mg의 합성약 A')에 적힌, 이름이 확인된 약. */
function drugAt(text: string, fact: DoseFact, drugs: readonly string[]): string {
  const before = text.slice(Math.max(0, fact.start - 160), fact.start);
  const after = text.slice(fact.end, fact.end + 80);
  const formSuffix = String.raw`(?:\s+(?:tabs?|tablets?|caps?|capsules?|inj|vials?|amp(?:ule)?s?|정|캡슐|주사제?|주|액|시럽))?`;
  const dateGap = String.raw`(?:\s+(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}|\d{4}년\s*\d{1,2}월\s*\d{1,2}일?))?`;
  const routeSuffix = String.raw`(?:\s+(?:PO|IV|IM|SC|SQ|PR|oral|경구|정맥|피하|근육|점적|주사|투여|복용)(?:됨|된|함|한|중|시|받은)?(?![가-힣]))?`;
  const freqSuffix = String.raw`(?:\s+(?:QD|BID|TID|QID|QOD|PRN|HS|q\d+h|(?:1일|하루)\s*\d+\s*회|매\s*\d+\s*(?:시간|일)\s*\d*\s*회?))?`;
  const gapSuffix = `${dateGap}(?:${formSuffix}${routeSuffix}${freqSuffix}|${formSuffix}${freqSuffix}${routeSuffix})`;
  const beforeParenStripped = before.replace(/\([^()]{1,40}\)\s*$/, ' ');
  const parenTail = before.match(/\(([^()]{1,40})\)\s*$/)?.[1] ?? '';
  const regexes = drugs.map((name) => {
    const words = name.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
    return {
      name,
      tailRe: new RegExp(`(?<![\\p{L}\\p{N}])${words}[가-힣]{0,3}${gapSuffix}\\s*[():]?\\s*$`, 'iu'),
      afterRe: new RegExp(`^\\s*(?:의|짜리)\\s*${words}[가-힣]{0,3}(?![\\p{L}\\p{N}])`, 'iu'),
      insideParenRe: new RegExp(`\\([^()]*?(?<![\\p{L}\\p{N}])${words}[가-힣]{0,3}${gapSuffix}[^()]*\\)\\s*$`, 'iu'),
    };
  });
  return regexes.find((r) => r.afterRe.test(after))?.name
    ?? regexes.find((r) => r.tailRe.test(before))?.name
    ?? regexes.find((r) => r.tailRe.test(beforeParenStripped))?.name
    ?? (PAREN_NON_OWNER_RE.test(parenTail) ? '' : regexes.find((r) => r.insideParenRe.test(before))?.name)
    ?? '';
}

function singleClauseDrugFor(source: string, fact: DoseFact, directFacts: readonly DoseFact[], drugs: readonly string[]): string {
  if (!drugs.length) return '';
  let clauseStart = 0;
  let clauseEnd = source.length;
  for (let i = fact.start - 1; i >= 0; i -= 1) {
    if (/[.!?。\n;]/.test(source[i])) { clauseStart = i + 1; break; }
  }
  for (let i = fact.end; i < source.length; i += 1) {
    if (/[.!?。\n;]/.test(source[i])) { clauseEnd = i; break; }
  }
  if (directFacts.filter((f) => f.start >= clauseStart && f.end <= clauseEnd).length !== 1) return '';
  const rawClause = source.slice(clauseStart, clauseEnd);
  const relStart = fact.start - clauseStart;
  const stripped = rawClause.replace(/\([^()]*\)/g, (m) => ' '.repeat(m.length));
  const matched: Array<{ drug: string; end: number }> = [];
  let masked = stripped;
  for (const name of drugs) {
    const words = name.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
    for (const m of masked.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'giu'))) {
      if (m.index === undefined) continue;
      matched.push({ drug: name, end: m.index + m[0].length });
      masked = `${masked.slice(0, m.index)}${' '.repeat(m[0].length)}${masked.slice(m.index + m[0].length)}`;
    }
  }
  if (matched.length !== 1 || matched[0].end > relStart) return '';
  return CLAUSE_STOP_OR_NEG_RE.test(stripped.slice(matched[0].end, relStart)) ? '' : matched[0].drug;
}

export interface DoseGrounding {
  facts: Array<DoseFact & { drug: string }>;
  /** 원문이나 표에 이름이 있는 약. */
  drugs: string[];
  /** 한영·상품명/성분명·원문 1-hop 괄호 별칭 인덱스. */
  identity?: DrugIdentityIndex;
}

const CONCENTRATION_UNIT_SOURCE = '(?:ug|mcg|µg|μg|mg|iu)\\s*\\/\\s*ml';
const CONCENTRATION_UNIT_CELL_RE = new RegExp(`^${CONCENTRATION_UNIT_SOURCE}$`, 'i');
const CONCENTRATION_RANGE_UNIT_CELL_RE = new RegExp(
  `^\\d+(?:,\\d{3})*(?:\\.\\d+)?\\s*(?:~|–|—|-)\\s*\\d+(?:,\\d{3})*(?:\\.\\d+)?\\s*(${CONCENTRATION_UNIT_SOURCE})$`,
  'i',
);
const CONCENTRATION_CMP_UNIT_CELL_RE = new RegExp(
  `^(?:<=|>=|≤|≥|<|>)\\s*\\d+(?:,\\d{3})*(?:\\.\\d+)?\\s*(${CONCENTRATION_UNIT_SOURCE})$`,
  'i',
);
const CONCENTRATION_LABEL_UNIT_RE = new RegExp(`(?:[(\\[]\\s*|\\s+)(${CONCENTRATION_UNIT_SOURCE})\\s*[)\\]]?$`, 'i');
const TABLE_CELL_SPLIT_RE = /\t+|\s*\|\s*|\s{2,}/;
const STANDALONE_NUMBER_CELL_RE = /^\d+(?:,\d{3})*(?:\.\d+)?$/;
const REF_COL_HEADER_RE = /^(?:참고치|참고\s*범위|정상\s*범위|기준치|ref(?:erence)?(?:\s*range)?)$/i;
const RESULT_COL_HEADER_RE = /^(?:결과|측정치?|측정\s*결과|수치|농도|result|value|level|conc(?:entration)?)$/i;
const FRACTIONAL_DOSE_AFTER_RE =
  /^(?:\s+(?:IV|IM|SC|SQ|PO|PR|정맥|경구|피하|근육|점적|주사|투여))?\s+(\d+(?:\.\d+)?|\d+\s*\/\s*\d+)\s*(?:vials?|via|바이알|amp(?:ule|oule)?s?|앰플|tab(?:let)?s?|정|cap(?:sule)?s?|캡슐|bags?|백|bottles?|병|syr(?:inge)?s?|포|packs?|[TVAC](?![A-Za-z]))/i;

function fractionalDoseFact(source: string, fact: DoseFact & { drug: string }): (DoseFact & { drug: string }) | null {
  // 농도·비율·주입 속도에는 바이알/제형 분수 배율을 곱하지 않는다.
  if (fact.unit.includes('/') || fact.rate) return null;
  const afterLine = source.slice(fact.end, fact.end + 48).split(/[\r\n]/, 1)[0];
  const match = afterLine.match(FRACTIONAL_DOSE_AFTER_RE);
  if (!match) return null;
  const qty = match[1].replace(/\s+/g, '');
  const factor = qty.includes('/')
    ? (() => {
        const [num, den] = qty.split('/').map(Number);
        return den ? num / den : NaN;
      })()
    : Number(qty);
  if (!Number.isFinite(factor) || factor <= 0 || factor >= 1) return null;
  const end = fact.end + match[0].length;
  const derivedAmounts = fact.amounts.map((amount) => tidy(amount * factor));
  return {
    normalized: `${derivedAmounts.join('/')}${fact.unit}`,
    raw: source.slice(fact.start, end).trim(),
    start: fact.start,
    end,
    amounts: derivedAmounts,
    rawAmounts: derivedAmounts,
    unit: fact.unit,
    drug: fact.drug,
    derived: true,
  };
}

/** 격자형 검사표에서 약물 농도 단위 열·혼합 참고범위 단위 셀과 같은 줄의 단독 수치 셀을 근거로 읽고 참고범위 셀은 억제한다. */
function tabularConcentrationFacts(
  text: string,
  drugs: readonly string[],
): { facts: Array<DoseFact & { drug: string }>; suppressedRanges: Array<{ start: number; end: number }> } {
  const facts: Array<DoseFact & { drug: string }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  let refCols = new Set<number>();
  let resultCols = new Set<number>();
  let offset = 0;
  for (const match of text.matchAll(/([^\r\n]*)(\r?\n|$)/g)) {
    if (!match[0]) break;
    const line = match[1];
    const rawCells = line.split(TABLE_CELL_SPLIT_RE).map((cell) => cell.trim());
    if (rawCells.filter(Boolean).length < 2) {
      refCols = new Set();
      resultCols = new Set();
      offset += match[0].length;
      continue;
    }
    const nextRef = new Set<number>();
    const nextResult = new Set<number>();
    rawCells.forEach((cell, col) => {
      if (REF_COL_HEADER_RE.test(cell)) nextRef.add(col);
      else if (RESULT_COL_HEADER_RE.test(cell)) nextResult.add(col);
    });
    if (nextRef.size > 0 || nextResult.size > 0) {
      refCols = nextRef;
      resultCols = nextResult;
      offset += match[0].length;
      continue;
    }
    const unitCell = rawCells.find((cell) => CONCENTRATION_UNIT_CELL_RE.test(cell))
      ?? rawCells.map((cell) => cell.match(CONCENTRATION_RANGE_UNIT_CELL_RE)?.[1]).find(Boolean)
      ?? rawCells.map((cell) => cell.match(CONCENTRATION_CMP_UNIT_CELL_RE)?.[1]).find(Boolean)
      ?? rawCells.map((cell) => cell.match(CONCENTRATION_LABEL_UNIT_RE)?.[1]).find(Boolean);
    if (unitCell) {
      const unitNorm = normalizeDosageToken(`1${unitCell}`).replace(/^1/, '');
      const [unitFactor, baseUnit] = doseUnitConversion(unitNorm);
      const rowDrug = rawCells
        .filter((cell) => cell && !STANDALONE_NUMBER_CELL_RE.test(stripAbnormalFlags(cell))
          && !CONCENTRATION_UNIT_CELL_RE.test(cell)
          && !CONCENTRATION_RANGE_UNIT_CELL_RE.test(cell)
          && !CONCENTRATION_CMP_UNIT_CELL_RE.test(cell))
        .map((cell) => normalizeDrugName(cell))
        .flatMap((compact) => drugs.filter((name) => compact.includes(normalizeDrugName(name))))[0] ?? '';
      let cursor = 0;
      for (let col = 0; col < rawCells.length; col += 1) {
        const cell = rawCells[col];
        if (!cell) continue;
        const at = line.indexOf(cell, cursor);
        if (at >= 0) cursor = at + cell.length;
        const start = offset + (at >= 0 ? at : 0);
        const end = start + cell.length;
        if (refCols.has(col) || CONCENTRATION_RANGE_UNIT_CELL_RE.test(cell) || CONCENTRATION_CMP_UNIT_CELL_RE.test(cell)) {
          suppressedRanges.push({ start, end });
          continue;
        }
        if (resultCols.size > 0 && !resultCols.has(col)) continue;
        const cleaned = stripAbnormalFlags(cell);
        if (!STANDALONE_NUMBER_CELL_RE.test(cleaned) || dateMarkersIn(cleaned).length > 0) continue;
        const normalized = normalizeDosageToken(`${cleaned}${unitCell}`);
        const amount = tidy(Number(cleaned.replace(/,/g, '')) * unitFactor);
        facts.push({ normalized, raw: `${cleaned} ${unitCell}`, start, end, amounts: [amount], rawAmounts: [tidy(Number(cleaned.replace(/,/g, '')))], unit: baseUnit, drug: rowDrug });
      }
    }
    offset += match[0].length;
  }
  return { facts, suppressedRanges };
}

const DOSE_STRENGTH_STRIP_RE = /\d+(?:[.,/]\d+)*\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u(?![A-Za-z0-9_]))/gi;

/** 표의 용량은 약과 짝지어진 행 그대로 받는다. 글로 풀어 다시 읽으면 어느 약의 용량인지 잃는다. */
export function buildDoseGrounding(
  text: string,
  knownDrugs: readonly string[] = [],
  tableRows: readonly unknown[] = [],
  extraRowDrugs: readonly string[] = [],
): DoseGrounding {
  const rowDrugs = tableRows
    .map((row) => String((row as { drug?: unknown })?.drug ?? '').trim())
    .filter(Boolean);
  const compact = normalizeDrugName(text);
  // 제형 접미사(ER/SEMI 등)가 붙은 표기를 원문에서 별도 약물로 유지해 'Alpha ER'과 'Alpha'의 용량을 섞지 않는다.
  const modifierDrugs: string[] = [];
  const seenModifier = new Set<string>();
  const seenBases = new Set<string>();
  for (const name of [...knownDrugs, ...rowDrugs]) {
    const base = name
      .replace(/[(\uff08][^()\uff08\uff09]*[)\uff09]/g, ' ')
      .replace(DOSE_STRENGTH_STRIP_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!base || seenBases.has(base)) continue;
    seenBases.add(base);
    const normBase = normalizeDrugName(base);
    if (!normBase || !compact.includes(normBase)) continue;
    for (const suffix of DRUG_MODIFIER_SUFFIXES) {
      const candidate = `${base} ${suffix}`;
      if (seenModifier.has(candidate)) continue;
      const normCandidate = normalizeDrugName(candidate);
      if (!normCandidate || !compact.includes(normCandidate)) continue;
      if (new RegExp(`(?<![\\p{L}\\p{N}])${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')}(?![\\p{L}\\p{N}])`, 'iu').test(text)) {
        seenModifier.add(candidate);
        modifierDrugs.push(candidate);
      }
    }
  }
  const identity = buildDrugIdentityIndex({
    sourceText: text,
    knownDrugs: [...knownDrugs, ...modifierDrugs],
    rowDrugs: [...rowDrugs, ...extraRowDrugs],
  });
  const rows = tableRows.map((row) => {
    const rawDrug = String((row as { drug?: unknown })?.drug ?? '').trim();
    const values = Object.values((row ?? {}) as Record<string, unknown>).filter((value) => typeof value === 'string');
    return { rawDrug, values };
  });
  // '합성약 AB'를 '합성약 A'로, 'Alpha ER'을 'Alpha'로 읽지 않도록 긴 이름·제형 접미사 포함 표기부터 찾는다.
  const drugs = Array.from(new Set([...modifierDrugs, ...identity.knownMatchTerms]))
    .filter((name) => {
      const norm = normalizeDrugName(name);
      return Boolean(norm) && (compact.includes(norm) || rows.some((row) => identity.sameDrug(row.rawDrug, name)));
    })
    .sort((a, b) => b.length - a.length);
  const factsOf = (source: string, owner = '') => {
    const table = tabularConcentrationFacts(source, drugs);
    const direct = doseFactsIn(source, true, table.suppressedRanges, { drugs, owner })
      .map((fact) => ({ ...fact, drug: drugAt(source, fact, drugs) || owner }));
    // 단일 농도 표기(예: 'Ciprobay 400mg/200ml', 'Clexane 40mg/0.4ml')의 분모 부피는 앞선 분자 용량의 약물 귀속을 공유한다.
    for (let i = 1; i < direct.length; i += 1) {
      const prev = direct[i - 1];
      const curr = direct[i];
      if (!curr.drug && prev.drug && /^\s*\/\s*$/.test(source.slice(prev.end, curr.start)) && curr.unit === 'ml' && prev.unit !== 'ml') {
        curr.drug = prev.drug;
      }
    }
    if (!owner) {
      for (const fact of direct) {
        if (!fact.drug) fact.drug = singleClauseDrugFor(source, fact, direct, drugs);
      }
    }
    const derived = direct.flatMap((fact) => {
      const fractional = fractionalDoseFact(source, fact);
      return fractional ? [fractional] : [];
    });
    const tabular = table.facts.map((fact) => ({ ...fact, drug: fact.drug || drugAt(source, fact, drugs) || owner }));
    return [...direct, ...derived, ...tabular];
  };
  return {
    drugs,
    identity,
    facts: [
      ...factsOf(text),
      ...rows.flatMap(({ rawDrug, values }) => {
        // 칸마다 따로 읽어, 옆 칸에 적힌 다른 약 이름을 이 칸 용량의 주인으로 보지 않는다.
        const owner = drugs.find((name) => drugIdentityKey(name) && drugIdentityKey(name) === drugIdentityKey(rawDrug)) ?? rawDrug;
        return values.flatMap((value) => factsOf(value, owner));
      }),
    ],
  };
}

export interface DoseFinding {
  fact: DoseFact;
  /** 출력 용량에 귀속된 약 이름(없으면 미귀속). */
  drug?: string;
  /** 원문 용량의 배수로 계산되는 값이면 그 계산식. 없으면 원문에서 나올 수 없는 값이다. */
  calculation?: string;
  /** 원문에 같은 용량이 있으나 다른 약과 같은 절에 있어 귀속이 애매한 경우(값 유지·확인 안내). */
  ambiguousAttribution?: boolean;
}

/** allowed는 이 필드가 근거로 삼은 원문, whole은 원문 전체다. */
export function validateDoseText(
  text: string,
  allowed: DoseGrounding,
  whole: DoseGrounding = allowed,
  opts: { skipReference?: boolean; rowDrug?: string; identity?: DrugIdentityIndex; knownDrugs?: readonly string[] } = {},
): DoseFinding[] {
  const findings = new Map<string, DoseFinding>();
  const identity = opts.identity ?? allowed.identity ?? buildDrugIdentityIndex({
    sourceText: text,
    knownDrugs: [...allowed.drugs, ...(opts.rowDrug ? [opts.rowDrug] : [])],
  });
  const sameDrug = (left: string, right: string) => Boolean(left && right && identity.sameDrug(left, right));
  const rowDrug = opts.rowDrug
    ? allowed.drugs.find((name) => sameDrug(name, opts.rowDrug!)) ?? opts.rowDrug
    : undefined;
  const candidateHasOwnDose = (drug: string) => Boolean(
    drug && allowed.facts.some((item) => Boolean(item.drug) && sameDrug(item.drug, drug)),
  );
  const relationOf = (sourceDrug: string, candidateDrug: string) => (
    sourceDrug && candidateDrug
      ? identity.contextualRelation(sourceDrug, candidateDrug, candidateHasOwnDose(candidateDrug))
      : 'different'
  );
  const findingKeyOf = (drug: string, fact: DoseFact) =>
    `${drugIdentityKey(drug) || drug.trim().toLowerCase()}|${normalizeDosageToken(fact.raw) || fact.normalized}`;
  for (const fact of doseFactsIn(text, Boolean(opts.skipReference), [], { drugs: allowed.drugs, owner: rowDrug, requireCompoundUnit: true })) {
    const drug = drugAt(text, fact, allowed.drugs) || (rowDrug ?? '');
    const findingDrug = drug || (opts.knownDrugs?.length ? drugAt(text, fact, opts.knownDrugs) : '');
    const findingKey = findingKeyOf(findingDrug, fact);
    // 이름이 확인된 다른 약에만 적힌 용량은 이 약의 근거가 아니다.
    // 단독 별칭·중복 성분·단독 ER 생략 등 동일성 미확정 관계는 타 약으로 확정해 지우지 않고 확인 경고로 남긴다.
    const usable = allowed.facts.filter((item) => !drug || !item.drug || relationOf(item.drug, drug) !== 'different');
    const matches = usable.filter((item) => recordedIn([item], fact));
    if (matches.some((item) => !drug || sameDrug(item.drug, drug))) continue;
    if (matches.some((item) => Boolean(drug && item.drug && relationOf(item.drug, drug) === 'uncertain'))) {
      if (!findings.has(findingKey)) findings.set(findingKey, { fact, ...(findingDrug ? { drug: findingDrug } : {}), ambiguousAttribution: true });
      continue;
    }
    // 인접 약명이 없는 미귀속 용량: 같은 약에 직접 연결된 용량이 없고 다른 약(또는 복수 미귀속 기본 용량)이 함께 있으면 비파괴 확인 경고로 남긴다.
    if (matches.length > 0 && drug) {
      const hasOtherDrugs = allowed.drugs.some((name) => !sameDrug(name, drug));
      const hasMultipleUnattributed = allowed.facts.filter((item) => !item.derived && !item.drug).length > 1;
      if (!hasOtherDrugs && !hasMultipleUnattributed) continue;
      if (!findings.has(findingKey)) findings.set(findingKey, { fact, drug: findingDrug, ambiguousAttribution: true });
      continue;
    }
    // 다른 약이나 인용하지 않은 곳에 적힌 값이면 계산값으로 보지 않는다.
    const calculation = recordedIn(whole.facts, fact)
      ? undefined
      : calculationOf(fact, usable.filter((item) => drug && sameDrug(item.drug, drug)), usable);
    // 같은 표기가 여러 번 나오면 원문에서 나올 수 없는 쪽을 남긴다.
    if (!calculation || !findings.has(findingKey)) {
      findings.set(findingKey, { fact, ...(findingDrug ? { drug: findingDrug } : {}), ...(calculation ? { calculation } : {}) });
    }
  }
  return [...findings.values()];
}

/**
 * 공통 스팬 안에서 검증된 행별 실제 인용(quote)에 용량 사실이 있는데 출력 용량이 그 인용과 다르고
 * 다른 행/다른 위치의 용량과 섞였을 가능성이 있으면 값을 유지한 채 확인 경고(ambiguousAttribution)를 반환한다.
 */
export function validateDoseAgainstRowQuotes(
  text: string,
  verifiedQuotes: readonly string[],
  spanGrounding: DoseGrounding,
  opts: {
    knownDrugs: readonly string[];
    rowDrug?: string;
    previousGrounding?: DoseGrounding;
    skipReference?: boolean;
    identity?: DrugIdentityIndex;
  },
): DoseFinding[] {
  const quoteText = verifiedQuotes.filter((q) => q.trim()).join('\n');
  if (!quoteText) return [];
  const quoteGrounding = buildDoseGrounding(quoteText, opts.knownDrugs);
  if (quoteGrounding.facts.length === 0) return [];
  const identity = opts.identity ?? spanGrounding.identity ?? quoteGrounding.identity;
  const sameDrug = (left: string, right: string) => Boolean(left && right && identity?.sameDrug(left, right));
  const relationOf = (src: string, cand: string) => (
    src && cand ? (identity?.contextualRelation(src, cand, false) ?? 'different') : 'different'
  );
  const findings: DoseFinding[] = [];
  const seen = new Set<string>();
  for (const fact of doseFactsIn(text, Boolean(opts.skipReference), [], { drugs: opts.knownDrugs, owner: opts.rowDrug, requireCompoundUnit: true })) {
    if (seen.has(fact.normalized)) continue;
    const quoteMatches = quoteGrounding.facts.filter((item) => recordedIn([item], fact));
    if (quoteMatches.length > 0 && (!opts.rowDrug || !quoteMatches.every((item) => item.drug && relationOf(item.drug, opts.rowDrug!) === 'different'))) {
      continue;
    }
    if (opts.previousGrounding && recordedIn(opts.previousGrounding.facts, fact)) continue;
    const spanMatches = spanGrounding.facts.filter((item) => recordedIn([item], fact));
    if (spanMatches.length === 0) continue;
    if (opts.rowDrug && spanMatches.some((item) => item.drug && sameDrug(item.drug, opts.rowDrug!))) continue;
    seen.add(fact.normalized);
    findings.push({ fact, ambiguousAttribution: true });
  }
  return findings;
}

/**
 * 검증된 단일 행 인용(quote)이 해당 용량(및 분할 파생량)을 다른 약과 충돌 없이 직접 뒷받침하면
 * 넓은 공통 스팬 비교에서 나온 비파괴 귀속 경고(ambiguousAttribution)의 중복을 피한다.
 * error·계산값·다른 약 소유 인용·한 문장 복수 용량 인용은 억제하지 않는다.
 */
export function isDirectlySupportedByRowQuote(
  fact: DoseFact,
  verifiedQuotes: readonly string[],
  spanGrounding: DoseGrounding,
  opts: { knownDrugs: readonly string[]; rowDrug?: string; identity?: DrugIdentityIndex },
): boolean {
  const quoteText = verifiedQuotes.filter((q) => q.trim()).join('\n');
  if (!quoteText) return false;
  const quoteGrounding = buildDoseGrounding(quoteText, opts.knownDrugs);
  const matching = quoteGrounding.facts.filter((item) => recordedIn([item], fact));
  if (matching.length === 0) return false;
  const identity = opts.identity ?? spanGrounding.identity ?? quoteGrounding.identity;
  const sameDrug = (left: string, right: string) => Boolean(left && right && identity?.sameDrug(left, right));
  const relationOf = (src: string, cand: string) => (
    src && cand ? (identity?.contextualRelation(src, cand, false) ?? 'different') : 'different'
  );
  if (opts.rowDrug && matching.some((item) => item.drug && relationOf(item.drug, opts.rowDrug!) === 'different')) {
    return false;
  }
  if (opts.rowDrug && matching.some((item) => item.drug && sameDrug(item.drug, opts.rowDrug!))) {
    return true;
  }
  return quoteGrounding.facts.filter((item) => !item.derived).length === 1;
}

/** 실제 일치하는 인용문 안에서 명시된 owner가 동일 약·동일 용량을 직접 입증하는지 양성 확인한다. */
export function hasDirectOwnedDoseFact(
  quote: string,
  targetValue: string,
  rowDrug: string,
  allDrugs: readonly string[],
): boolean {
  if (!quote.trim() || !targetValue.trim() || !rowDrug.trim()) return false;
  const targets = doseFactsIn(targetValue, false);
  if (targets.length === 0) return false;
  const grounding = buildDoseGrounding(quote, Array.from(new Set([rowDrug, ...allDrugs])));
  return targets.every((target) => grounding.facts.some((item) => (
    Boolean(item.drug)
    && grounding.identity?.sameDrug(item.drug, rowDrug) === true
    && recordedIn([item], target)
  )));
}
