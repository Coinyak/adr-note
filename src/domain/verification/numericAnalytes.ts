import { findSingleDosages } from '../../utils/clinicalInvariantRules.mjs';
import { dateMarkersIn, intervalLengthAt } from './numericDates';
import {
  formulationMentionsIn,
  normalizeAnalyteUnit,
  normalizeComparator,
  normalizeNumberToken,
  isReferenceNumericContext,
  type AnalyteEntry,
  type EvidenceComparator,
} from './numericEvidence';
import { createLabelDateBlanker } from './numericLabelDates';
import { extractLabTableEntries, type AnalyteLabelSpec } from './numericLabTable';
import { extractVitalReadings } from './numericVitalTable';
import type { SpanLike } from './types';

export type { AnalyteEntry };

const CMP_BEFORE = String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만|이상|초과|less\s+than|lower\s+than|below|under|greater\s+than|higher\s+than|above|over|at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than)\s*)?`;
// '1000 U/L을 초과할 때'처럼 조사가 끼어도 기준값이다.
const CMP_AFTER = String.raw`\s*(?:[을를]\s*(?=초과))?(이하|미만|이상|초과)?`;
const NUM_UNIT_GUARD = String.raw`(?!\d|[-/]\d|:\d|\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|kg|cm|mm|일|주|개월|달|시간|분|초|회|차|정|캡슐|바이알|앰플|시|년|월)(?![A-Za-z0-9_/]))`;
const NUM = String.raw`((?:\d{1,3}(?:,\d{3})+(?!\d)|\d{1,3}(?:[ \u00A0]\d{3})+${NUM_UNIT_GUARD}|\d+)(?:\.\d+)?)`;
const UNIT_TOKEN_SOURCE = String.raw`\/µL|\/uL|\/μL|\/mm3|\/mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C`;
const escapeUnitRegex = (unit: string) => unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\s*\\/\\s*');
const unitPatternFor = (extraUnits?: readonly string[]) => {
  const source = extraUnits?.length
    ? `${[...extraUnits].sort((a, b) => b.length - a.length).map(escapeUnitRegex).join('|')}|${UNIT_TOKEN_SOURCE}`
    : UNIT_TOKEN_SOURCE;
  return String.raw`(?:\s*(${source}))?`;
};
const CMP_UNIT_AFTER = String.raw`\s*(?:[을를]\s*(?=초과))?(이하|미만|이상|초과|or\s+(?:less|lower|more|greater|higher|above|below))?`;
const makeScalarCellRe = (extraUnits?: readonly string[]) =>
  new RegExp(`^${CMP_BEFORE}${NUM}${CMP_AFTER}${unitPatternFor(extraUnits)}${CMP_UNIT_AFTER}$`, 'i');
const BASE_SCALAR_CELL_RE = makeScalarCellRe();

function analyteRegex(prefix: string, extraUnits?: readonly string[]): RegExp {
  return new RegExp(`${prefix}\\s*(?:[:=]|(?:은|는|이|가)(?=\\s))?\\s*${CMP_BEFORE}${NUM}${CMP_AFTER}${unitPatternFor(extraUnits)}${CMP_UNIT_AFTER}`, 'gi');
}

const EGFR_EXTRA_UNITS = [
  'mL/min/1.73m2',
  'mL/min/1.73m²',
  'mL/min/1.73㎡',
  'mL/min/1.73 m2',
  'mL/min/1.73 m²',
  'mL/min/1.73 ㎡',
  'mL/min',
  'mL/분',
] as const;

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

const blankLabelDates = createLabelDateBlanker({
  labelSource: ANALYTE_DEFS.map((def) => def.prefix).join('|'),
  slashValueLabelRe: new RegExp(`^(?:${ANALYTE_DEFS.filter((def) => def.compound).map((def) => def.prefix).join('|')})`, 'i'),
  comparatorSource: CMP_BEFORE,
  numberSource: NUM,
  unitSource: UNIT_TOKEN_SOURCE,
});

const ANALYTE_PATTERNS: Array<{ analyte: string; re: RegExp; compound?: boolean }> = ANALYTE_DEFS.map(
  ({ analyte, prefix, compound, extraUnits }) => ({
    analyte,
    re: compound
      ? /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi
      : analyteRegex(prefix, extraUnits),
    ...(compound ? { compound: true } : {}),
  }),
);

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

const LABEL_SPECS = ANALYTE_DEFS.map((def) => ({
  analyte: def.analyte,
  compound: Boolean(def.compound),
  labelRe: new RegExp(`^(?:${def.prefix})$`, 'i'),
}));

const RELATIVE_MULTIPLIER_AFTER_RE =
  /^[ \u00A0]*(?:배(?=$|[^가-힣]|(?:으?로|이(?:며|고|다|었)?|였|가|은|는|을|를|의|에|에서|부터|까지|도|만|와|과|씩)(?![가-힣]))|[- ]?fold\b|[×x*][ \u00A0]*(?:(?:ULN|baseline)\b|정상|기저|상한)|times\b(?:\s+(?:the\s+)?(?:ULN|upper\s+limit|normal|baseline)\b)?)/i;

const BARE_NUMBER_AFTER_RE = /^[ \u00A0]((?:\d{1,3}(?:[ \u00A0]\d{3})+|\d+)(?:\.\d+)?)(?=$|[^\p{L}\p{N}/.:-])/u;
const TIME_AFTER_RE = /^[ \u00A0]\d{1,2}:\d{2}/;

function isAmbiguousBareNumberAfter(text: string, numEnd: number): boolean {
  const after = text.slice(numEnd, numEnd + 36);
  if (TIME_AFTER_RE.test(after)) return false;
  const bare = after.match(BARE_NUMBER_AFTER_RE);
  if (!bare) return false;
  const trimmed = after.trimStart();
  if (dateMarkersIn(trimmed).some((marker) => marker.start === 0)) return false;
  if (intervalLengthAt(trimmed) > 0) return false;
  return true;
}

function isClearProseNumberContext(text: string, numStart: number, numEnd: number, rawNum: string): boolean {
  if (/[ \u00A0]/.test(rawNum)) {
    if (/\d[ \u00A0]$/.test(text.slice(Math.max(0, numStart - 4), numStart))) return false;
    if (isAmbiguousBareNumberAfter(text, numEnd)) return false;
    return true;
  }
  const after = text.slice(numEnd, numEnd + 24);
  if (!/^[ \u00A0](?:\d{1,3}(?:[ \u00A0]\d{3})+|\d{4,})(?=$|[^\p{L}\p{N}/.:-])/u.test(after)) return true;
  const trimmed = after.trimStart();
  if (dateMarkersIn(trimmed).some((marker) => marker.start === 0)) return true;
  return findSingleDosages(trimmed).some((item) => item.index === 0);
}

const SLASH_LABEL_TOKEN_SRC = String.raw`(?:T\.?Bil|hs-CRP|e-?GFR|SpO2|[A-Za-z][A-Za-z0-9._-]{0,19}|[가-힣]{1,12})`;
const SLASH_LABEL_CHAIN_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9가-힣/])(${SLASH_LABEL_TOKEN_SRC}(?:[^\S\n]*\/[^\S\n]*${SLASH_LABEL_TOKEN_SRC})+)(?=$|[^A-Za-z0-9가-힣/]|(?:은|는|이|가)(?=\s))`,
  'g',
);
const SLASH_CONNECTOR_SRC = String.raw`(?:[:=]|(?:은|는|이|가)(?=\s))?`;
const SLASH_RATIO_WORD_SRC = String.raw`(?:ratio\b|비율(?![가-힣])|비(?=$|[^가-힣]|(?:은|는|이|가|을|를|로|으로|에|도)(?![가-힣])))`;
const SLASH_RATIO_TAIL_RE = new RegExp(
  String.raw`^[^\S\n]*${SLASH_CONNECTOR_SRC}[^\S\n]*${SLASH_RATIO_WORD_SRC}[^\S\n]*[:=]?[^\S\n]*${CMP_BEFORE}${NUM}(?:[^\S\n]*[:/]${NUM})?`,
  'i',
);
const SLASH_RATIO_AFTER_VALUE_RE = new RegExp(String.raw`^[^\S\n]*${SLASH_RATIO_WORD_SRC}`, 'i');
const SLASH_VALUE_LIST_RE = new RegExp(
  String.raw`^[^\S\n]*${SLASH_CONNECTOR_SRC}[^\S\n]*((?:${CMP_BEFORE}${NUM})(?:[^\S\n]*\/[^\S\n]*${CMP_BEFORE}${NUM})*)`,
  'i',
);
const SLASH_VALUE_ITEM_RE = new RegExp(String.raw`${CMP_BEFORE}${NUM}`, 'gi');
const SLASH_UNIT_TAIL_RE = new RegExp(
  String.raw`^[^\S\n]*(${[...new Set([...ALL_EXTRA_UNITS.map(escapeUnitRegex), ...UNIT_TOKEN_SOURCE.split('|')])].sort((a, b) => b.length - a.length).join('|')})`,
  'i',
);
const DOSAGE_ONLY_UNIT_TAIL_RE = /^[^\S\n]*(?:mg|mcg|ug|µg|μg|g|ml)(?![A-Za-z0-9_/])/i;
const PAIRED_UNIT_TAIL_RE = /^[^\S\n]*(?:IU|U)(?:\/L)?(?![A-Za-z0-9_])/i;

interface SlashGroupMatch {
  start: number;
  end: number;
  suppressDose: boolean;
  entries: Array<{ analyte: string; entry: AnalyteEntry }>;
}

function findSlashAnalyteGroups(text: string, readable = blankLabelDates(text)): SlashGroupMatch[] {
  const out: SlashGroupMatch[] = [];
  for (const match of readable.matchAll(new RegExp(SLASH_LABEL_CHAIN_RE.source, SLASH_LABEL_CHAIN_RE.flags))) {
    const start = match.index ?? 0;
    const rawLabels = match[1].split('/').map((token) => token.trim());
    if (rawLabels.length < 2) continue;
    const resolved = rawLabels.map((label) => LABEL_SPECS.find((spec) => spec.labelRe.test(label)) ?? null);
    if (!resolved.some(Boolean)) continue;
    // '저혈압/BP 80/50'처럼 단일 복합 혈압(BP)만 마지막에 오고 앞이 미상인 경우는 혈압을 보존한다.
    if (resolved[resolved.length - 1]?.compound && resolved.slice(0, -1).every((spec) => spec === null)) continue;
    const allKnown = resolved.every(Boolean);
    const afterLabelStart = start + match[0].length;
    const after = readable.slice(afterLabelStart);

    const ratioMatch = after.match(SLASH_RATIO_TAIL_RE);
    if (ratioMatch) {
      let end = afterLabelStart + ratioMatch[0].trimEnd().length;
      const unitTail = text.slice(end, end + 20).match(SLASH_UNIT_TAIL_RE);
      if (unitTail) end += unitTail[0].length;
      out.push({ start, end, suppressDose: true, entries: [] });
      continue;
    }

    const valueMatch = after.match(SLASH_VALUE_LIST_RE);
    if (!valueMatch) continue;
    const valueItems = [...valueMatch[1].matchAll(new RegExp(SLASH_VALUE_ITEM_RE.source, SLASH_VALUE_ITEM_RE.flags))];
    if (valueItems.length === 0) continue;

    let end = afterLabelStart + valueMatch[0].trimEnd().length;
    const knownLabels = rawLabels.filter((_label, idx) => resolved[idx] !== null);
    const allKnownAreFormulationAbbr = knownLabels.length > 0 && knownLabels.every((label) => LAB_TABLE_DEPS.isFormulationAbbr(label));
    if (!allKnown && DOSAGE_ONLY_UNIT_TAIL_RE.test(text.slice(end, end + 12))) {
      // 알려진 라벨이 모두 제형 약어(CR/ZZ, ZZ/CR 등)일 때만 복합제 용량 검증을 유지하고, 그 외 미상 검사+mg는 제외한다.
      if (allKnownAreFormulationAbbr) {
        out.push({ start, end, suppressDose: false, entries: [] });
        continue;
      }
      const dosageTail = text.slice(end, end + 12).match(DOSAGE_ONLY_UNIT_TAIL_RE);
      if (dosageTail) end += dosageTail[0].length;
      out.push({ start, end, suppressDose: true, entries: [] });
      continue;
    }
    let unit = '';
    const unitTail = text.slice(end, end + 28).match(SLASH_UNIT_TAIL_RE);
    if (unitTail) {
      unit = normalizeAnalyteUnit(unitTail[1]);
      end += unitTail[0].length;
    } else {
      const bareTail = text.slice(end, end + 10).match(PAIRED_UNIT_TAIL_RE);
      if (bareTail) end += bareTail[0].length;
    }
    const trailingRatio = text.slice(end, end + 16).match(SLASH_RATIO_AFTER_VALUE_RE);
    if (trailingRatio) {
      end += trailingRatio[0].length;
      out.push({ start, end, suppressDose: true, entries: [] });
      continue;
    }

    const distinctScalar = allKnown
      && resolved.every((spec) => spec && !spec.compound)
      && new Set(resolved.map((spec) => spec!.analyte)).size === resolved.length;
    const hasRelativeMultiplier = !unit && valueItems.some((item) => {
      const valueListOffset = valueMatch[0].indexOf(valueMatch[1]);
      const itemEnd = afterLabelStart + (valueListOffset >= 0 ? valueListOffset : 0) + (item.index ?? 0) + item[0].length;
      return RELATIVE_MULTIPLIER_AFTER_RE.test(text.slice(itemEnd, itemEnd + 24));
    });
    if (!distinctScalar || valueItems.length !== rawLabels.length || hasRelativeMultiplier) {
      out.push({ start, end, suppressDose: true, entries: [] });
      continue;
    }
    const raw = text.slice(start, end).trim();
    const entries = valueItems.map((item, idx) => ({
      analyte: resolved[idx]!.analyte,
      entry: {
        raw,
        value: normalizeNumberToken(item[2]),
        comparator: normalizeComparator(item[1] ?? ''),
        unit,
        start,
        end,
      },
    }));
    out.push({ start, end, suppressDose: true, entries });
  }
  return out;
}

/** 슬래시 묶음 검사값(유효 매핑 및 미상·불일치·ratio 억제 범위 포함, 복합제 약물 표기 제외)의 문자 범위를 용량 파서와 공유한다. */
export function pairedAnalyteRangesIn(text: string): Array<{ start: number; end: number }> {
  return findSlashAnalyteGroups(text).filter((group) => group.suppressDose).map(({ start, end }) => ({ start, end }));
}

// 원문은 '발진, 38.6도'처럼 이름 없이 체온을 적기도 한다.
const UNNAMED_TEMPERATURE = { analyte: 'BT', re: analyteRegex(String.raw`(?<![\d.])(?=(?:3[4-9]|4[0-3])(?:\.\d+)?\s*(?:도|℃|°C))`), compound: false };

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
      const end = start + match[0].trimEnd().length;
      if (compound) {
        push(analyte, { raw: text.slice(start, end), value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`, comparator: '', unit: '', start, end });
        continue;
      }
      const rawNum = match[2];
      const suffixStart = [match[5], match[4], match[3]].reduce(
        (pos, part) => (part ? Math.max(0, match[0].lastIndexOf(part, pos)) : pos),
        match[0].length,
      );
      const numOffset = match[0].lastIndexOf(rawNum, Math.max(0, suffixStart - rawNum.length));
      const numStart = start + (numOffset >= 0 ? numOffset : 0);
      const numEnd = numStart + rawNum.length;
      if (!match[4] && RELATIVE_MULTIPLIER_AFTER_RE.test(text.slice(numEnd, numEnd + 24))) continue;
      if (!isClearProseNumberContext(readable, numStart, numEnd, rawNum)) continue;
      const comparator: EvidenceComparator = normalizeComparator(match[1] ?? '')
        || normalizeComparator(match[3] ?? '')
        || normalizeComparator(match[5] ?? '');
      push(analyte, {
        raw: text.slice(start, end),
        value: normalizeNumberToken(rawNum),
        comparator,
        unit: match[4] ? normalizeAnalyteUnit(match[4]) : '',
        start,
        end,
      });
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
