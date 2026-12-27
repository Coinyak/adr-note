import { findCompoundStrengths, findSingleDosages } from '../../utils/clinicalInvariantRules.mjs';
import {
  formulationMentionsIn,
  isClockNumberSpan,
  isReferenceNumericContext,
  normalizeAnalyteUnit,
  normalizeComparator,
  normalizeNumberToken,
  RANGE_END_RE,
  rangeBoundsAt,
  type AnalyteEntry,
  type EvidenceComparator,
} from './numericEvidence';
import { BASE_LAB_UNIT_SRC, buildLabUnitSource } from './numericUnits';
import { intervalLengthAt } from './numericDates';
import { createLabelDateBlanker, VALUE_END_SOURCE } from './numericLabelDates';
import { extractLabTableEntries, type AnalyteLabelSpec } from './numericLabTable';
import { adjacentUnitCell } from './numericLabTableCells';
import { extractVitalReadings } from './numericVitalTable';

export { buildSourceSpanEntries } from './numericSpanEntries';
export type { AnalyteEntry };

const CMP_BEFORE_SRC = String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만|이상|초과|less\s+than|lower\s+than|below|under|greater\s+than|higher\s+than|above|over|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)[^\S\n]*)?`;
const CMP_AFTER_SRC = String.raw`(?:[^\S\r\n\t]*[을를](?=[^\S\r\n\t]*초과))?[^\S\r\n\t]*(이하|미만|이상|초과)?`;
const CMP_UNIT_AFTER_SRC = String.raw`(?:[^\S\n]*[을를](?=[^\S\n]*초과))?[^\S\n]*(이하|미만|이상|초과|or\s+(?:less|lower|more|greater|higher|above|below))?`;
export const NUM_SRC = String.raw`([1-9]\d{0,2}(?:[ \u00A0]\d{3})+(?!\d)(?:\.\d+)?(?![^\S\n]*(?:~|–|—|-)[^\S\n]*\d)|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
export const SPACE_THOUSANDS_RE = /^[1-9]\d{0,2}(?:[ \u00A0]\d{3})+(?!\d)(?:\.\d+)?$/;
const UNIT_TOKEN_SRC = BASE_LAB_UNIT_SRC;
const unitSourceFor = (extraUnits?: readonly string[]) =>
  (extraUnits?.length ? buildLabUnitSource(extraUnits) : UNIT_TOKEN_SRC);
const unitPatternFor = (extraUnits?: readonly string[]) => String.raw`(?:[^\S\r\n\t]*(${unitSourceFor(extraUnits)}))?`;
const makeScalarCellRe = (extraUnits?: readonly string[]) =>
  new RegExp(`^${CMP_BEFORE_SRC}${NUM_SRC}${CMP_AFTER_SRC}${unitPatternFor(extraUnits)}${CMP_UNIT_AFTER_SRC}$`, 'i');
const BASE_SCALAR_CELL_RE = makeScalarCellRe();

function analyteRegex(prefix: string, extraUnits?: readonly string[]): RegExp {
  return new RegExp(
    `${prefix}\\s*(?:[:=]|(?:은|는|이|가)(?=\\s))?\\s*${CMP_BEFORE_SRC}${NUM_SRC}${CMP_AFTER_SRC}${unitPatternFor(extraUnits)}${CMP_UNIT_AFTER_SRC}`,
    'gid',
  );
}

const EGFR_EXTRA_UNITS = ['mL/min/1.73m2', 'mL/min', 'mL/분'] as const;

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
  { analyte: 'BUN', prefix: String.raw`(?:\bBUN\b|혈액요소질소|혈중요소질소|요소질소)` },
  { analyte: 'Cr', prefix: String.raw`(?:\b(?:SCr|Cr)\b|크레아티닌|creatinine)` },
  { analyte: 'eGFR', prefix: String.raw`(?:\be-?GFR\b|사구체\s*여과율)`, extraUnits: EGFR_EXTRA_UNITS },
  { analyte: 'T.Bil', prefix: String.raw`(?:\bT\.?Bil\b|빌리루빈|bilirubin)` },
  { analyte: 'CRP', prefix: String.raw`\b(?:CRP|hs-CRP)\b` },
  { analyte: 'LDL', prefix: String.raw`(?:\bLDL(?:[-\s]?(?:cholesterol|C)\b|\s*콜레스테롤)|\bLDL\b)` },
  { analyte: 'INR', prefix: String.raw`\bINR\b` },
];

const ALL_EXTRA_UNITS = [...new Set(ANALYTE_DEFS.flatMap((def) => def.extraUnits ?? []))];
export const ALL_UNIT_TAIL_RE = new RegExp(`^[^\\S\\r\\n\\t]*(${buildLabUnitSource(ALL_EXTRA_UNITS)})`, 'i');
const BARE_IU_UNIT_RE = /^[^\S\n]*(?:IU|U)(?:\/L)?(?![A-Za-z0-9_])/i;
/** 상대 단위: 붙은 배, 띄어 쓴 독립 배, fold/-fold, ×+글자, 숫자에 붙은 x(+공백)+글자. */
export const RELATIVE_TAIL_RE = /^(?:배|[ \u00A0]+배(?=$|[^가-힣])|[ \u00A0]*-?fold\b|[ \u00A0]*×[ \u00A0]*[A-Za-z가-힣]|x[ \u00A0]*[A-Za-z가-힣])/i;
const RANGE_VALUE_END_RE = new RegExp(`^${VALUE_END_SOURCE}`, 'iu');

const UNIT_EXACT_BY_ANALYTE = new Map(
  ANALYTE_DEFS.map((def) => [def.analyte, new RegExp(`^(?:${unitSourceFor(def.extraUnits)})$`, 'i')]),
);

/** 해당 검사 항목이 주어진 단위 표기를 쓸 수 있는지 확인한다. */
export const analyteAcceptsUnit = (analyte: string, unit: string): boolean =>
  Boolean(unit && UNIT_EXACT_BY_ANALYTE.get(analyte)?.test(unit.trim()));

const LAB_TABLE_DEPS = {
  specs: ANALYTE_DEFS.map(({ analyte, prefix, compound, extraUnits }): AnalyteLabelSpec => ({
    analyte,
    labelRe: new RegExp(`^(?:${prefix})$`, 'i'),
    scalarCellRe: extraUnits?.length ? makeScalarCellRe(extraUnits) : BASE_SCALAR_CELL_RE,
    ...(compound ? { compound: true } : {}),
    ...(extraUnits ? { extraUnits } : {}),
  })),
  unitTokenSource: UNIT_TOKEN_SRC,
  allExtraUnits: ALL_EXTRA_UNITS,
  allScalarCellRe: ALL_EXTRA_UNITS.length ? makeScalarCellRe(ALL_EXTRA_UNITS) : BASE_SCALAR_CELL_RE,
  isFormulationAbbr: (token: string) => /^[A-Z]+$/.test(token) && formulationMentionsIn(token).has(token.toLowerCase()),
  compoundCellRe: /^(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*mmHg)?$/i,
  normalizeNumberToken,
  normalizeComparator,
  normalizeAnalyteUnit,
};

const blankLabelDates = createLabelDateBlanker({
  labelSource: ANALYTE_DEFS.map((def) => def.prefix).join('|'),
  slashValueLabelRe: new RegExp(`^(?:${ANALYTE_DEFS.filter((def) => def.compound).map((def) => def.prefix).join('|')})`, 'i'),
  comparatorSource: CMP_BEFORE_SRC,
  numberSource: NUM_SRC,
  unitSource: UNIT_TOKEN_SRC,
});

function parseNumberToken(rawNum: string, confirmed: boolean): { value: string; readings?: readonly string[] } {
  if (SPACE_THOUSANDS_RE.test(rawNum) && !confirmed) {
    return {
      value: rawNum,
      readings: [normalizeNumberToken(rawNum), normalizeNumberToken(rawNum.split(/[ \u00A0]/)[0])],
    };
  }
  return { value: normalizeNumberToken(rawNum) };
}

const SCALAR_SPECS = ANALYTE_DEFS
  .filter((def) => !def.compound)
  .map((def) => ({
    analyte: def.analyte,
    prefix: def.prefix,
    exactStartRe: new RegExp(def.prefix, 'iy'),
  }));
const SCALAR_LABEL_FIND_RE = new RegExp(SCALAR_SPECS.map((spec) => `(?:${spec.prefix})`).join('|'), 'gi');
const CONNECTOR_RE = /^[^\S\n]*(?:[:=]|(?:은|는|이|가)(?=\s))?[^\S\n]*/;
const LEFT_SLASH_TOKEN_RE = /([A-Za-z가-힣][A-Za-z0-9가-힣._-]*)[^\S\n]*\/[^\S\n]*$/;
const RIGHT_SLASH_SEP_RE = /^[^\S\n]*\/[^\S\n]*/;
const UNKNOWN_TOKEN_RE = /^[A-Za-z가-힣][A-Za-z0-9가-힣._-]*/;
const SLASH_VALUE_RE = new RegExp(`^${CMP_BEFORE_SRC}${NUM_SRC}`, 'id');

function leftSlashTokenBefore(readable: string, minPos: number, pos: number): number | null {
  let slashPos = pos - 1;
  while (slashPos >= minPos && (readable[slashPos] === ' ' || readable[slashPos] === '\t' || readable[slashPos] === '\u00A0')) slashPos -= 1;
  if (slashPos < minPos || readable[slashPos] !== '/') return null;
  const from = Math.max(minPos, slashPos - 64);
  const m = readable.slice(from, pos).match(LEFT_SLASH_TOKEN_RE);
  return m ? pos - m[0].length : null;
}

interface ParsedSlashValue {
  comparator: EvidenceComparator;
  rawNum: string;
  numEnd: number;
}

interface SlashGroupMatch {
  start: number;
  end: number;
  suppressDose: boolean;
  entries: Array<{ analyte: string; entry: AnalyteEntry }>;
}

function matchScalarLabelAt(text: string, pos: number): { analyte: string; length: number } | null {
  for (const spec of SCALAR_SPECS) {
    spec.exactStartRe.lastIndex = pos;
    const m = spec.exactStartRe.exec(text);
    if (m) return { analyte: spec.analyte, length: m[0].length };
  }
  return null;
}

type MatchWithIndices = RegExpExecArray & { indices?: ReadonlyArray<[number, number] | undefined> };

function readSlashValuesAt(
  readable: string,
  startPos: number,
): { values: ParsedSlashValue[]; end: number } | null {
  const values: ParsedSlashValue[] = [];
  let cursor = startPos;
  let lastGoodEnd = startPos;
  while (true) {
    const m = SLASH_VALUE_RE.exec(readable.slice(cursor, cursor + 80)) as MatchWithIndices | null;
    if (!m) break;
    const rawNum = m[2];
    const numEnd = cursor + m.indices![2]![1];
    values.push({ comparator: normalizeComparator(m[1] ?? ''), rawNum, numEnd });
    lastGoodEnd = numEnd;
    cursor = numEnd;
    if (ALL_UNIT_TAIL_RE.test(readable.slice(cursor, cursor + 28))) break;
    const sep = readable.slice(cursor, cursor + 16).match(RIGHT_SLASH_SEP_RE);
    if (!sep) break;
    cursor += sep[0].length;
  }
  return values.length === 0 ? null : { values, end: lastGoodEnd };
}

function findSlashAnalyteGroups(text: string, readable = blankLabelDates(text)): SlashGroupMatch[] {
  const out: SlashGroupMatch[] = [];
  let lastGroupEnd = 0;
  for (const match of readable.matchAll(new RegExp(SCALAR_LABEL_FIND_RE.source, SCALAR_LABEL_FIND_RE.flags))) {
    const labelStart = match.index ?? 0;
    if (labelStart < lastGroupEnd) continue;
    const first = matchScalarLabelAt(readable, labelStart);
    if (!first) continue;

    // 왼쪽으로 `글자 시작 토큰 + /`가 이어지면 미상 이름을 붙인다.
    let groupStart = labelStart;
    const names: Array<string | null> = [first.analyte];
    while (groupStart > lastGroupEnd) {
      const nextStart = leftSlashTokenBefore(readable, lastGroupEnd, groupStart);
      if (nextStart === null) break;
      groupStart = nextStart;
      names.unshift(null);
    }

    // 오른쪽으로 `/` 뒤 스칼라 검사 이름 또는 미상 글자 토큰을 잇는다.
    let nameEnd = labelStart + first.length;
    while (true) {
      const sep = readable.slice(nameEnd, nameEnd + 16).match(RIGHT_SLASH_SEP_RE);
      if (!sep) break;
      const nextPos = nameEnd + sep[0].length;
      const known = matchScalarLabelAt(readable, nextPos);
      if (known) {
        names.push(known.analyte);
        nameEnd = nextPos + known.length;
        continue;
      }
      const unknown = readable.slice(nextPos, nextPos + 64).match(UNKNOWN_TOKEN_RE);
      if (!unknown) break;
      names.push(null);
      nameEnd = nextPos + unknown[0].length;
    }
    if (names.length < 2) continue;

    const valStart = nameEnd + (readable.slice(nameEnd, nameEnd + 16).match(CONNECTOR_RE)?.[0].length ?? 0);
    const parsed = readSlashValuesAt(readable, valStart);
    if (!parsed) {
      lastGroupEnd = Math.max(lastGroupEnd, nameEnd);
      continue;
    }

    let end = parsed.end;
    let unitRaw = '';
    let hasLabOrIuUnit = false;
    const unitTail = text.slice(end, end + 28).match(ALL_UNIT_TAIL_RE);
    if (unitTail) {
      unitRaw = unitTail[1];
      hasLabOrIuUnit = true;
      end += unitTail[0].length;
    } else {
      const bareTail = text.slice(end, end + 10).match(BARE_IU_UNIT_RE);
      if (bareTail) {
        hasLabOrIuUnit = true;
        end += bareTail[0].length;
      }
    }

    const allKnown = names.every((name): name is string => name !== null);
    const valueSlice = text.slice(valStart, Math.min(text.length, end + 16));
    // 모든 이름이 검사로 확인되지 않았고 공용 복합제 파서가 단위를 읽으면 약물 농도로 보고 용량 검증을 막지 않는다.
    const hasDoseUnit = (() => {
      const compoundHit = findCompoundStrengths(valueSlice).find((item) => item.index === 0);
      if (compoundHit) return Boolean(compoundHit.unit);
      return !hasLabOrIuUnit && findSingleDosages(valueSlice).some((item) => item.index === 0);
    })();
    const suppressDose = hasDoseUnit ? (hasLabOrIuUnit && allKnown) : true;

    const resolvedValues = parsed.values.map((item, idx) => ({
      comparator: item.comparator,
      ...parseNumberToken(item.rawNum, idx < parsed.values.length - 1 || hasLabOrIuUnit),
    }));

    const distinct = allKnown && new Set(names).size === names.length;
    const hasRelative = !unitRaw && parsed.values.some((item) => RELATIVE_TAIL_RE.test(text.slice(item.numEnd, item.numEnd + 16)));
    lastGroupEnd = end;

    if (!distinct || parsed.values.length !== names.length || hasRelative) {
      out.push({ start: groupStart, end, suppressDose, entries: [] });
      continue;
    }

    const raw = text.slice(groupStart, end).trim();
    const entries = resolvedValues.map((item, idx) => {
      const analyte = names[idx] as string;
      const unit = unitRaw && UNIT_EXACT_BY_ANALYTE.get(analyte)?.test(unitRaw)
        ? normalizeAnalyteUnit(unitRaw)
        : '';
      const entry: AnalyteEntry = {
        raw,
        value: item.value,
        ...(item.readings ? { readings: item.readings } : {}),
        comparator: item.comparator,
        unit,
        start: groupStart,
        end,
      };
      return { analyte, entry };
    });
    out.push({ start: groupStart, end, suppressDose, entries });
  }
  return out;
}

/** 검사 단위나 단독 IU/U로 끝났거나 용량 단위가 붙지 않은 슬래시 묶음의 범위를 용량 파서에서 뺀다. */
export function pairedAnalyteRangesIn(text: string): Array<{ start: number; end: number }> {
  return findSlashAnalyteGroups(text).filter((group) => group.suppressDose).map(({ start, end }) => ({ start, end }));
}

const ALL_NAME_PATTERNS = ANALYTE_DEFS.map((def) => ({ analyte: def.analyte, re: new RegExp(def.prefix, 'gi') }));

/** ANALYTE_DEFS 기준으로 원문에 등장하는 모든 검사 이름 위치를 돌려준다. */
export function findAnalyteNameSpans(text: string): Array<{ analyte: string; start: number; end: number }> {
  const out: Array<{ analyte: string; start: number; end: number }> = [];
  for (const { analyte, re } of ALL_NAME_PATTERNS) {
    for (const match of text.matchAll(new RegExp(re.source, re.flags))) {
      const start = match.index ?? 0;
      out.push({ analyte, start, end: start + match[0].length });
    }
  }
  return out;
}

export const entryValueCandidates = (entry: Pick<AnalyteEntry, 'value' | 'readings'>): readonly string[] =>
  entry.readings?.length ? entry.readings : [entry.value];

const ANALYTE_PATTERNS: ReadonlyArray<{ analyte: string; re: RegExp; compound: boolean }> = ANALYTE_DEFS.map((def) => ({
  analyte: def.analyte,
  re: def.compound
    ? /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi
    : analyteRegex(def.prefix, def.extraUnits),
  compound: Boolean(def.compound),
}));
// 원문은 '발진, 38.6도'처럼 이름 없이 체온을 적기도 한다.
const UNNAMED_TEMPERATURE = { analyte: 'BT', re: analyteRegex(String.raw`(?<![\d.])(?=(?:3[4-9]|4[0-3])(?:\.\d+)?\s*(?:도|℃|°C))`, ['도']), compound: false };

/** 검사표 파서가 이미 읽어 분류한 행·구간 범위와 함께 검사값을 추출한다(표 중복 파싱 방지). */
export function extractAnalyteEntriesWithSuppressed(
  text: string,
  isSource = false,
): { entries: Map<string, AnalyteEntry[]>; tableSuppressedRanges: Array<{ start: number; end: number }> } {
  const out = new Map<string, AnalyteEntry[]>();
  const push = (analyte: string, entry: AnalyteEntry) => {
    if (!out.has(analyte)) out.set(analyte, []);
    out.get(analyte)!.push(entry);
  };
  const table = extractLabTableEntries(text, LAB_TABLE_DEPS);
  const tableSuppressedRanges = [...table.suppressedRanges];
  const suppressedRanges = [...table.suppressedRanges];
  for (const item of table.entries) push(item.analyte, item.entry);
  if (isSource) {
    for (const item of extractVitalReadings(text, LAB_TABLE_DEPS)) push(item.analyte, item.entry);
  }
  const isSuppressed = (start: number) => suppressedRanges.some((range) => start >= range.start && start < range.end);
  const readable = blankLabelDates(text);
  for (const group of findSlashAnalyteGroups(text, readable)) {
    if (isSuppressed(group.start)) continue;
    for (const item of group.entries) push(item.analyte, item.entry);
    suppressedRanges.push({ start: group.start, end: group.end });
  }
  for (const { analyte, re, compound } of isSource ? [...ANALYTE_PATTERNS, UNNAMED_TEMPERATURE] : ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of readable.matchAll(regex)) {
      const start = match.index ?? 0;
      if (isSuppressed(start)) continue;
      let end = start + match[0].trimEnd().length;
      if (compound) {
        push(analyte, { raw: text.slice(start, end), value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`, comparator: '', unit: '', start, end });
        continue;
      }
      const matchWithIndices = match as MatchWithIndices;
      const [numStart, numEnd] = matchWithIndices.indices![2]!;
      const extraUnits = LAB_TABLE_DEPS.specs.find((spec) => spec.analyte === analyte)?.extraUnits;
      if (isClockNumberSpan(text, numStart, numEnd)) continue;
      if (match[1] && /^[^\s\p{L}\p{N}]+$/u.test(match[1])) {
        const symRun = text.slice(Math.max(0, numStart - 16), numStart).match(/([^\s\p{L}\p{N}]+)\s*$/u)?.[1] ?? '';
        if (symRun && !normalizeComparator(symRun)) continue;
      }
      if (RELATIVE_TAIL_RE.test(text.slice(numEnd, numEnd + 16))) continue;
      const rangeBounds = rangeBoundsAt(readable, numStart, numEnd);
      let rangeUnit = '';
      let rangeEndPos: number | undefined;
      if (rangeBounds) {
        const rangeTail = readable.slice(numEnd, numEnd + 40).match(RANGE_END_RE);
        if (!rangeTail) continue;
        const rangeEnd = numEnd + rangeTail[0].length;
        const tail = text.slice(rangeEnd, rangeEnd + 28);
        const secondStart = rangeEnd - rangeTail[1].length;
        const unitTail = tail.match(ALL_UNIT_TAIL_RE);
        const adjacent = !unitTail ? adjacentUnitCell(text, rangeEnd, LAB_TABLE_DEPS, extraUnits) : null;
        const unitRaw = unitTail && analyteAcceptsUnit(analyte, unitTail[1]) ? unitTail[1] : '';
        const invalidRange = isClockNumberSpan(text, secondStart, rangeEnd)
          || RELATIVE_TAIL_RE.test(tail.slice(0, 16))
          || intervalLengthAt(text.slice(secondStart, secondStart + 24)) > 0
          || (!unitRaw && !adjacent && !RANGE_VALUE_END_RE.test(tail.slice(0, 16)));
        if (invalidRange) continue;
        rangeUnit = unitRaw ? normalizeAnalyteUnit(unitRaw) : (adjacent?.unit ?? '');
        rangeEndPos = adjacent ? adjacent.end : rangeEnd + (unitRaw ? unitTail![0].length : 0);
        if (isSource) {
          push(analyte, {
            raw: text.slice(start, rangeEndPos),
            value: `${rangeBounds[0]}~${rangeBounds[1]}`,
            readings: rangeBounds,
            rangeBounds,
            comparator: normalizeComparator(match[1] ?? ''),
            unit: rangeUnit,
            start,
            end: rangeEndPos,
          });
          continue;
        }
      }
      // 산문 공백 천단위는 단위가 붙어도 확정하지 않고 항상 두 후보를 둔다.
      const { value, readings } = parseNumberToken(match[2], false);
      const comparator = normalizeComparator(match[1] ?? '')
        || normalizeComparator(match[3] ?? '')
        || normalizeComparator(match[5] ?? '');
      const scalarEnd = matchWithIndices.indices?.[3]?.[1] ?? numEnd;
      const adjacentUnit = !match[4] && !rangeBounds ? adjacentUnitCell(text, scalarEnd, LAB_TABLE_DEPS, extraUnits) : null;
      if (adjacentUnit) end = Math.max(end, adjacentUnit.end);
      push(analyte, {
        raw: text.slice(start, end),
        value,
        ...(readings ? { readings } : {}),
        ...(rangeBounds ? { rangeBounds, rangeEnd: rangeEndPos } : {}),
        ...(rangeBounds && rangeUnit ? { rangeUnit } : {}),
        comparator,
        unit: match[4] ? normalizeAnalyteUnit(match[4]) : (adjacentUnit?.unit ?? ''),
        start,
        end,
      });
    }
  }
  return { entries: out, tableSuppressedRanges };
}

export const extractAnalyteEntries = (text: string, isSource = false): Map<string, AnalyteEntry[]> =>
  extractAnalyteEntriesWithSuppressed(text, isSource).entries;

export function formatAnalyteEntry(entry: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit'>): string {
  return `${entry.comparator}${entry.value}${entry.unit}`;
}

const tidyNum = (value: number) => Number(value.toPrecision(10));

function isThousandFold(left: string, right: string): boolean {
  const a = Number(left);
  const b = Number(right);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return false;
  return tidyNum(a * 1000) === tidyNum(b) || tidyNum(b * 1000) === tidyNum(a);
}

export function analyteEntriesMatch(
  output: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit' | 'readings'>,
  source: Pick<AnalyteEntry, 'comparator' | 'value' | 'unit' | 'readings'>,
): boolean {
  // 서로 다른 단위가 양쪽에 모두 적혔을 때만 불일치로 본다.
  if (output.unit && source.unit && output.unit !== source.unit) return false;
  if (output.comparator !== source.comparator) return false;
  const outCandidates = entryValueCandidates(output);
  const srcCandidates = entryValueCandidates(source);
  // 1,000배 허용은 한쪽에만 개수 단위(/ul)가 적힌 경우(표의 10^3/uL 관행)로 한정한다.
  const oneSideCountUnit = (output.unit === '/ul') !== (source.unit === '/ul') && (!output.unit || !source.unit);
  return outCandidates.some((o) => srcCandidates.some((s) => o === s || (oneSideCountUnit && isThousandFold(o, s))));
}

/** 글 안에 정규화된 해당 검사값(공백 천단위 후보 포함)이 있는지 확인한다. */
export function textContainsAnalyteValue(
  text: string,
  analyte: string,
  targetValue: string,
  opts: { matchBareNumber?: boolean } = {},
): boolean {
  if (!text.trim() || !analyte || !targetValue.trim()) return false;
  // 이전 저장분의 /mm3·IU/L 표기도 정규화된 동등 단위와 같은 값으로 본다.
  const expected = targetValue.trim().toLowerCase().replace(/\/mm3$/i, '/ul').replace(/iu\/l$/i, 'u/l');
  // 이전 저장값에 단위가 없으면 숫자와 비교 기호만으로 비교한다.
  const expectedBareWithCmp = expected.match(/^(?:<=|>=|<|>)?\d+(?:\.\d+)?$/)?.[0];
  const expectedNum = opts.matchBareNumber ? expected.match(/^-?\d+(?:\.\d+)?$/)?.[0] : undefined;
  const entries = extractAnalyteEntries(text).get(analyte) ?? [];
  return entries.some((entry) => {
    const candidates = entry.readings?.length ? [entry.value, ...entry.readings] : [entry.value];
    return candidates.some((value) => {
      const formatted = formatAnalyteEntry({ ...entry, value }).toLowerCase();
      return formatted === expected
        || (Boolean(expectedBareWithCmp) && `${entry.comparator}${value}`.toLowerCase() === expectedBareWithCmp)
        || (Boolean(expectedNum) && String(value) === expectedNum);
    });
  });
}

export function buildAnalyteMap(text: string): Map<string, AnalyteEntry[]> {
  const usable = new Map<string, AnalyteEntry[]>();
  for (const [analyte, list] of extractAnalyteEntries(text, true)) {
    const filtered = list.filter((entry) => !isReferenceNumericContext(text, entry.start, entry.end));
    if (filtered.length > 0) usable.set(analyte, filtered);
  }
  return usable;
}
