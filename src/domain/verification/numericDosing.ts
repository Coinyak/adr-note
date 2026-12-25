import { findCompoundStrengths, findSingleDosages, normalizeDosageToken } from '../../utils/clinicalInvariantRules.mjs';
import { dateMarkersIn } from './numericDates';
import { drugKeyForRow, isReferenceNumericContext, normalizeDrugName } from './numericEvidence';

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
}

const tidy = (value: number) => Number(value.toPrecision(10));
const keyOf = (amounts: readonly number[]) => [...amounts].sort((a, b) => a - b).join('/');

function doseFactsIn(text: string, skipReference: boolean): DoseFact[] {
  const found = [
    ...findCompoundStrengths(text).map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
    ...findSingleDosages(text).map((item) => ({ raw: item.raw, start: item.index, end: item.end })),
  ].sort((a, b) => a.start - b.start);
  return found.flatMap(({ raw, start, end }) => {
    if (skipReference && isReferenceNumericContext(text, start, end)) return [];
    const normalized = normalizeDosageToken(raw);
    // '1.8 mg/dL'·'655 IU/L'은 검사값의 단위이지 약의 용량이 아니다.
    if (/\/l$/.test(normalized) || /^\s*\/\s*dl\b/i.test(text.slice(end, end + 8))) return [];
    const [, numbers = '', suffix = ''] = normalized.match(/^([\d./]*\d)(\D*)/) ?? [];
    const [factor, unit] = IN_BASE_UNIT[suffix] ?? [1, suffix];
    return [{ normalized, raw: raw.trim(), start, end, amounts: numbers.split('/').map((value) => tidy(Number(value) * factor)), unit }];
  });
}

/** 용량 바로 앞('합성약 A정을 5mg')이나 바로 뒤('5mg의 합성약 A')에 적힌, 이름이 확인된 약. 떨어져 있으면 추측하지 않는다. */
function drugAt(text: string, fact: DoseFact, drugs: readonly string[]): string {
  const before = text.slice(0, fact.start);
  const after = text.slice(fact.end);
  return drugs.find((name) => {
    const words = name.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
    return new RegExp(`${words}[가-힣]{0,3}\\s*[(:]?\\s*$`, 'i').test(before) || new RegExp(`^\\s*(?:의|짜리)\\s*${words}`, 'i').test(after);
  }) ?? '';
}

export interface DoseGrounding {
  facts: Array<DoseFact & { drug: string }>;
  /** 원문이나 표에 이름이 있는 약. */
  drugs: string[];
}

const CONCENTRATION_UNIT_CELL_RE = /^(?:ug|mcg|µg|μg|mg|iu)\s*\/\s*ml$/i;
const TABLE_CELL_SPLIT_RE = /\t+|\s*\|\s*|\s{2,}/;
const STANDALONE_NUMBER_CELL_RE = /^\d+(?:,\d{3})*(?:\.\d+)?$/;
const REF_COL_HEADER_RE = /^(?:참고치|참고\s*범위|정상\s*범위|기준치|ref(?:erence)?(?:\s*range)?)$/i;
const RESULT_COL_HEADER_RE = /^(?:결과|측정치?|측정\s*결과|수치|농도|result|value|level|conc(?:entration)?)$/i;

/** 격자형 검사표에서 약물 농도 단위 열(ug/mL 등)과 같은 줄의 단독 수치 셀을 근거로 읽는다(범위·날짜·참고치 열 제외). */
function tabularConcentrationFacts(text: string, drugs: readonly string[]): Array<DoseFact & { drug: string }> {
  const facts: Array<DoseFact & { drug: string }> = [];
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
    const unitCell = rawCells.find((cell) => CONCENTRATION_UNIT_CELL_RE.test(cell));
    if (unitCell) {
      const unitNorm = normalizeDosageToken(`1${unitCell}`).replace(/^1/, '');
      const rowDrug = rawCells
        .filter((cell) => cell && !STANDALONE_NUMBER_CELL_RE.test(cell) && !CONCENTRATION_UNIT_CELL_RE.test(cell))
        .map((cell) => normalizeDrugName(cell))
        .flatMap((compact) => drugs.filter((name) => compact.includes(normalizeDrugName(name))))[0] ?? '';
      let cursor = 0;
      for (let col = 0; col < rawCells.length; col += 1) {
        const cell = rawCells[col];
        if (!cell) continue;
        const at = line.indexOf(cell, cursor);
        if (at >= 0) cursor = at + cell.length;
        if (refCols.has(col) || (resultCols.size > 0 && !resultCols.has(col))) continue;
        if (!STANDALONE_NUMBER_CELL_RE.test(cell) || dateMarkersIn(cell).length > 0) continue;
        const normalized = normalizeDosageToken(`${cell}${unitCell}`);
        const amount = tidy(Number(cell.replace(/,/g, '')));
        const start = offset + (at >= 0 ? at : 0);
        facts.push({ normalized, raw: `${cell} ${unitCell}`, start, end: start + cell.length, amounts: [amount], unit: unitNorm, drug: rowDrug });
      }
    }
    offset += match[0].length;
  }
  return facts;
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
  const factsOf = (source: string, owner = '') => [
    ...doseFactsIn(source, true).map((fact) => ({ ...fact, drug: drugAt(source, fact, drugs) || owner })),
    ...tabularConcentrationFacts(source, drugs).map((fact) => ({ ...fact, drug: fact.drug || drugAt(source, fact, drugs) || owner })),
  ];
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
  const bases = (own.length > 0 ? own : usable).filter((item) => item.unit === unit && item.amounts.length === 1);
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
  const rowDrug = allowed.drugs.find((name) => normalizeDrugName(name) === opts.rowDrug);
  for (const fact of doseFactsIn(text, Boolean(opts.skipReference))) {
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
