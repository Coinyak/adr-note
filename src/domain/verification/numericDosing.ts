import { findCompoundStrengths, findSingleDosages, normalizeDosageToken } from '../../utils/clinicalInvariantRules.mjs';
import { dateMarkersIn } from './numericDates';
import { drugKeyForRow, extractAnalyteEntries, isReferenceNumericContext, normalizeDrugName, pairedAnalyteRangesIn } from './numericEvidence';
import { stripAbnormalFlags } from './numericLabTableCells';

/**
 * 용량은 산술로만 확인한다. 어느 회차·날짜의 용량인지는 AI가 해석하고,
 * 앱은 원문의 용량으로 나올 수 없는 양과, 이름이 확인된 다른 약의 용량만 찾는다.
 */
const IN_BASE_UNIT: Record<string, [factor: number, unit: string]> = { g: [1000, 'mg'], mcg: [0.001, 'mg'] };
/** 정 수·횟수를 곱한 값으로 볼 배수. */
const MULTIPLES = [0.5, 2, 3, 4, 5, 6, 7, 8, 9, 12];

interface DoseFact {
  normalized: string;
  raw: string;
  start: number;
  end: number;
  /** 단위를 맞춘 양. 복합제는 성분별로 하나씩이다. */
  amounts: number[];
  unit: string;
  /** 분수 바이알·정제 등 원문 용량에서 산출된 실투여 파생값. */
  derived?: boolean;
}

const tidy = (value: number) => Number(value.toPrecision(10));
const keyOf = (amounts: readonly number[]) => [...amounts].sort((a, b) => a - b).join('/');

const RANGE_BEFORE_CONC_RE = /(?:^|[^\p{L}\d/])\d+(?:,\d{3})*(?:\.\d+)?\s*(?:~|–|—|-)\s*$/u;
const STANDALONE_U_RAW_RE = /\d\s*u\s*$/i;
const DOSING_CONTEXT_CUE_RE = /\b(?:IV|IM|SC|SQ|PO|PR|QD|BID|TID|QID|HS|PRN|bolus|infusion)\b|투여|주사|증량|감량|용량|처방/i;

function doseFactsIn(
  text: string,
  skipReference: boolean,
  suppressedRanges: ReadonlyArray<{ start: number; end: number }> = [],
  opts: { drugs?: readonly string[]; owner?: string } = {},
): DoseFact[] {
  const found = [
    ...findCompoundStrengths(text).map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
    ...findSingleDosages(text).map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
  ].sort((a, b) => a.start - b.start);
  if (found.length === 0) return [];
  const excludedRanges = [...suppressedRanges, ...pairedAnalyteRangesIn(text)];
  // 전체 검사값 파싱은 100K+ 원문에서 비용이 크므로 IU/U/단위 후보가 실제로 있을 때만 1회 지연 계산한다.
  let analyteRanges: Array<{ start: number; end: number }> | null = null;
  const getAnalyteRanges = () => {
    if (analyteRanges === null) {
      analyteRanges = [];
      for (const list of extractAnalyteEntries(text, skipReference).values()) {
        for (const entry of list) analyteRanges.push({ start: entry.start, end: entry.end });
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
    const [, numbers = '', suffix = ''] = normalized.match(/^([\d./]*\d)(\D*)/) ?? [];
    const [factor, unit] = IN_BASE_UNIT[suffix] ?? [1, suffix];
    if (unit === 'iu' && getAnalyteRanges().some((range) => start >= range.start && start < range.end)) return [];
    const fact: DoseFact = { normalized, raw: raw.trim(), start, end, amounts: numbers.split('/').map((value) => tidy(Number(value) * factor)), unit };
    // 독립 'U' 표기는 표 칸(owner), 알려진 약물 인접, 또는 명시적 투여 문맥이 있을 때만 용량으로 인정한다.
    if (STANDALONE_U_RAW_RE.test(fact.raw)) {
      const hasOwner = Boolean(opts.owner);
      const hasDrug = Boolean(opts.drugs?.length && drugAt(text, fact, opts.drugs));
      const localBefore = text.slice(Math.max(0, start - 16), start).split(/[.!?。\n;]/).pop() ?? '';
      const localAfter = text.slice(end, end + 16).split(/[.!?。\n;]/, 1)[0] ?? '';
      if (!hasOwner && !hasDrug && !DOSING_CONTEXT_CUE_RE.test(`${localBefore} ${localAfter}`)) return [];
    }
    return [fact];
  });
}

/** 용량 바로 앞('합성약 A정을 5mg')이나 바로 뒤('5mg의 합성약 A')에 적힌, 이름이 확인된 약. 떨어져 있으면 추측하지 않는다. */
function drugAt(text: string, fact: DoseFact, drugs: readonly string[]): string {
  const before = text.slice(0, fact.start);
  const after = text.slice(fact.end);
  return drugs.find((name) => {
    const words = name.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
    return new RegExp(`(?<![\\p{L}\\p{N}])${words}[가-힣]{0,3}\\s*[(:]?\\s*$`, 'iu').test(before)
      || new RegExp(`^\\s*(?:의|짜리)\\s*${words}(?![\\p{L}\\p{N}])`, 'iu').test(after);
  }) ?? '';
}

export interface DoseGrounding {
  facts: Array<DoseFact & { drug: string }>;
  /** 원문이나 표에 이름이 있는 약. */
  drugs: string[];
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
  // 농도·비율 단위(mg/mL, mcg/mL, IU/mL 등)에는 바이알/제형 분수 배율을 곱하지 않는다.
  if (fact.unit.includes('/')) return null;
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
  return {
    normalized: `${fact.amounts.map((amount) => tidy(amount * factor)).join('/')}${fact.unit}`,
    raw: source.slice(fact.start, end).trim(),
    start: fact.start,
    end,
    amounts: fact.amounts.map((amount) => tidy(amount * factor)),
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
        const amount = tidy(Number(cleaned.replace(/,/g, '')));
        facts.push({ normalized, raw: `${cleaned} ${unitCell}`, start, end, amounts: [amount], unit: unitNorm, drug: rowDrug });
      }
    }
    offset += match[0].length;
  }
  return { facts, suppressedRanges };
}

/** 표의 용량은 약과 짝지어진 행 그대로 받는다. 글로 풀어 다시 읽으면 어느 약의 용량인지 잃는다. */
export function buildDoseGrounding(text: string, knownDrugs: readonly string[] = [], tableRows: readonly unknown[] = []): DoseGrounding {
  const compact = normalizeDrugName(text);
  const rows = tableRows.map((row) => {
    const values = Object.values((row ?? {}) as Record<string, unknown>).filter((value) => typeof value === 'string');
    return { key: drugKeyForRow(String((row as { drug?: unknown })?.drug ?? '')), values };
  });
  // '합성약 AB'를 '합성약 A'로 읽지 않도록 긴 이름부터 찾는다.
  const drugs = knownDrugs.filter((name) => compact.includes(normalizeDrugName(name)) || rows.some((row) => row.key === normalizeDrugName(name))).sort((a, b) => b.length - a.length);
  const factsOf = (source: string, owner = '') => {
    const table = tabularConcentrationFacts(source, drugs);
    const direct = doseFactsIn(source, true, table.suppressedRanges, { drugs, owner })
      .map((fact) => ({ ...fact, drug: drugAt(source, fact, drugs) || owner }));
    const derived = direct.flatMap((fact) => {
      const fractional = fractionalDoseFact(source, fact);
      return fractional ? [fractional] : [];
    });
    const tabular = table.facts.map((fact) => ({ ...fact, drug: fact.drug || drugAt(source, fact, drugs) || owner }));
    return [...direct, ...derived, ...tabular];
  };
  return { drugs, facts: [...factsOf(text), ...rows.flatMap(({ key, values }) => {
    // 칸마다 따로 읽어, 옆 칸에 적힌 다른 약 이름을 이 칸 용량의 주인으로 보지 않는다.
    const owner = drugs.find((name) => normalizeDrugName(name) === key);
    return values.flatMap((value) => factsOf(value, owner));
  })] };
}

/** 같은 양이 적혀 있는지 본다. 복합제는 성분 하나의 양이나 합계로도 적는다(500/125mg = 625mg). */
function recordedIn(facts: readonly DoseFact[], { amounts, unit }: DoseFact): boolean {
  return facts.some((item) => (item.unit === unit || !item.unit || !unit) && (keyOf(item.amounts) === keyOf(amounts)
    || (amounts.length === 1 && [...item.amounts, tidy(item.amounts.reduce((sum, value) => sum + value, 0))].includes(amounts[0]))));
}

/** 같은 약의 용량을 정 수·횟수만큼 곱한 값이면 계산식을 돌려준다. 같은 약의 용량이 없을 때만 다른 용량을 본다. */
function calculationOf({ amounts, unit }: DoseFact, own: readonly DoseFact[], usable: readonly DoseFact[]): string | undefined {
  const bases = (own.length > 0 ? own : usable).filter((item) => !item.derived && item.unit === unit && item.amounts.length === 1);
  const isTimes = (item: DoseFact, times: number) => amounts.length === 1 && tidy(item.amounts[0] * times) === amounts[0];
  // 10배는 자릿수를 틀린 값과 구분할 수 없다.
  if (bases.some((item) => isTimes(item, 10))) return undefined;
  return bases.flatMap((item) => MULTIPLES.filter((times) => isTimes(item, times)).map((times) => `${item.raw} × ${times}`))[0];
}

export interface DoseFinding {
  fact: DoseFact;
  /** 원문 용량의 배수로 계산되는 값이면 그 계산식. 없으면 원문에서 나올 수 없는 값이다. */
  calculation?: string;
}

/** allowed는 이 필드가 근거로 삼은 원문, whole은 원문 전체다. */
export function validateDoseText(
  text: string,
  allowed: DoseGrounding,
  whole: DoseGrounding = allowed,
  opts: { skipReference?: boolean; rowDrug?: string } = {},
): DoseFinding[] {
  const findings = new Map<string, DoseFinding>();
  const rowDrug = allowed.drugs.find((name) => normalizeDrugName(name) === opts.rowDrug) ?? (opts.rowDrug || undefined);
  for (const fact of doseFactsIn(text, Boolean(opts.skipReference), [], { drugs: allowed.drugs, owner: rowDrug })) {
    const drug = drugAt(text, fact, allowed.drugs) || (rowDrug ?? '');
    // 이름이 확인된 다른 약에만 적힌 용량은 이 약의 근거가 아니다.
    const usable = allowed.facts.filter((item) => !drug || !item.drug || item.drug === drug);
    if (recordedIn(usable, fact)) continue;
    // 다른 약이나 인용하지 않은 곳에 적힌 값이면 계산값으로 보지 않는다.
    const calculation = recordedIn(whole.facts, fact) ? undefined : calculationOf(fact, usable.filter((item) => drug && item.drug === drug), usable);
    // 같은 표기가 여러 번 나오면 원문에서 나올 수 없는 쪽을 남긴다.
    if (!calculation || !findings.has(fact.normalized)) findings.set(fact.normalized, { fact, ...(calculation ? { calculation } : {}) });
  }
  return [...findings.values()];
}
