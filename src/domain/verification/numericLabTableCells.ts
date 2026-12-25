import { dateMarkersIn, isIdentifierLabel } from './numericDates';
import type { AnalyteEntry, EvidenceComparator } from './numericEvidence';

type TableDelimiter = 'tab' | 'pipe' | 'space';

export interface AnalyteLabelSpec {
  analyte: string;
  labelRe: RegExp;
  compound?: boolean;
  extraUnits?: readonly string[];
}

export interface LabTableDeps {
  specs: readonly AnalyteLabelSpec[];
  unitTokenSource: string;
  buildScalarCellRe: (extraUnits?: readonly string[]) => RegExp;
  compoundCellRe: RegExp;
  normalizeNumberToken: (raw: string) => string;
  normalizeComparator: (raw: string) => EvidenceComparator;
  normalizeAnalyteUnit: (raw: string) => string;
}

export interface TextLine {
  text: string;
  start: number;
  end: number;
}

interface TableCell {
  text: string;
  start: number;
  end: number;
  colOffset: number;
  hasDate: boolean;
  compactDateOnly: boolean;
}

export interface TableRow {
  line: TextLine;
  delimiter: TableDelimiter;
  cells: TableCell[];
  divider: boolean;
}

export interface LabTableExtractionResult {
  entries: Array<{ analyte: string; entry: AnalyteEntry }>;
  suppressedRanges: Array<{ start: number; end: number }>;
}

const MARKDOWN_DIVIDER_RE = /^\|?[\s:|-]+\|?$/;
const RANGE_VALUE_RE = /(?<=\d)\s*(?:~|–|—|-)\s*(?=\d)/;
const LEADING_FLAG_RE = /^(?:critical|high|low|\((?:H|L|HH|LL|Critical)\)|[▲▼↑↓*])\s*/i;
const TRAILING_FLAG_RE = /\s*(?:\((?:H|L|HH|LL|Critical)\)|(?<=\s)(?:HH|LL|H|L|Critical)|[▲▼↑↓*])+$/i;
// 서방형 제형 약어(FORMULATION_RE)와 같은 대문자 괄호 표기는 크레아티닌(Cr) 등 검사명으로 오인하지 않는다.
const FORMULATION_ABBR_RE = /^(?:CR|ER|SR|XR)$/;
const UNIT_RE_CACHE = new Map<string, { pure: RegExp; suffix: RegExp; paren: RegExp }>();
const escapeRegex = (raw: string) => raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function unitRegexes(deps: LabTableDeps, extraUnits?: readonly string[]) {
  const source = extraUnits?.length
    ? `${deps.unitTokenSource}|${extraUnits.map(escapeRegex).join('|')}`
    : deps.unitTokenSource;
  const cached = UNIT_RE_CACHE.get(source);
  if (cached) return cached;
  const compiled = {
    pure: new RegExp(`^\\(?\\s*(${source})\\s*\\)?$`, 'i'),
    suffix: new RegExp(`\\s+(${source})$`, 'i'),
    paren: new RegExp(`[(\\[]\\s*(${source})\\s*[)\\]]`, 'i'),
  };
  UNIT_RE_CACHE.set(source, compiled);
  return compiled;
}

export function collectExtraUnits(deps: LabTableDeps): string[] {
  return [...new Set(deps.specs.flatMap((spec) => spec.extraUnits ?? []))];
}

export function splitLinesWithOffsets(text: string): TextLine[] {
  const lines: TextLine[] = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const rawEnd = nl < 0 ? text.length : nl;
    const end = rawEnd > pos && text[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
    lines.push({ text: text.slice(pos, end), start: pos, end });
    if (nl < 0) break;
    pos = nl + 1;
  }
  return lines;
}

function makeCell(
  line: TextLine,
  relStart: number,
  relEnd: number,
  lineMarkers: ReadonlyArray<{ start: number; end: number; compact: boolean }>,
): TableCell {
  let start = relStart;
  let end = relEnd;
  while (start < end && /\s/.test(line.text[start])) start += 1;
  while (end > start && /\s/.test(line.text[end - 1])) end -= 1;
  const inside = lineMarkers.filter((marker) => marker.start >= start && marker.end <= end);
  return {
    text: line.text.slice(start, end),
    start: line.start + start,
    end: line.start + end,
    colOffset: start,
    hasDate: inside.length > 0,
    compactDateOnly: inside.length > 0 && inside.every((marker) => marker.compact),
  };
}

function splitByChar(
  line: TextLine,
  ch: string,
  trimOuter: boolean,
  lineMarkers: ReadonlyArray<{ start: number; end: number; compact: boolean }>,
): TableCell[] {
  let from = 0;
  let to = line.text.length;
  if (trimOuter) {
    while (from < to && /\s/.test(line.text[from])) from += 1;
    while (to > from && /\s/.test(line.text[to - 1])) to -= 1;
    if (line.text[from] === ch) from += 1;
    if (to > from && line.text[to - 1] === ch) to -= 1;
  }
  const cells: TableCell[] = [];
  let cursor = from;
  while (cursor <= to) {
    const idx = line.text.indexOf(ch, cursor);
    if (idx < 0 || idx >= to) {
      cells.push(makeCell(line, cursor, to, lineMarkers));
      break;
    }
    cells.push(makeCell(line, cursor, idx, lineMarkers));
    cursor = idx + 1;
  }
  return cells;
}

function splitByMultiSpace(
  line: TextLine,
  lineMarkers: ReadonlyArray<{ start: number; end: number; compact: boolean }>,
): TableCell[] {
  const cells: TableCell[] = [];
  let cursor = 0;
  for (const match of line.text.matchAll(/ {2,}/g)) {
    const sepStart = match.index ?? 0;
    const cell = makeCell(line, cursor, sepStart, lineMarkers);
    if (cell.text) cells.push(cell);
    cursor = sepStart + match[0].length;
  }
  const tail = makeCell(line, cursor, line.text.length, lineMarkers);
  if (tail.text) cells.push(tail);
  return cells;
}

export function parseTableRow(line: TextLine): TableRow | null {
  if (!line.text.trim()) return null;
  const lineMarkers = dateMarkersIn(line.text);
  if (line.text.includes('\t')) {
    const cells = splitByChar(line, '\t', false, lineMarkers);
    return cells.length >= 2 ? { line, delimiter: 'tab', cells, divider: false } : null;
  }
  if (line.text.includes('|')) {
    const cells = splitByChar(line, '|', true, lineMarkers);
    if (cells.length < 2) return null;
    const divider = MARKDOWN_DIVIDER_RE.test(line.text.trim()) && line.text.includes('-');
    return { line, delimiter: 'pipe', cells, divider };
  }
  const spaceCells = splitByMultiSpace(line, lineMarkers);
  return spaceCells.length >= 2 ? { line, delimiter: 'space', cells: spaceCells, divider: false } : null;
}

function resolveDefaultUnit(raw: string, stripped: string, deps: LabTableDeps, extraUnits?: readonly string[]): string {
  const patterns = unitRegexes(deps, extraUnits);
  const parenUnit = raw.match(patterns.paren)?.[1] ?? '';
  const suffixUnit = stripped.match(patterns.suffix)?.[1] ?? '';
  return parenUnit || suffixUnit ? deps.normalizeAnalyteUnit(parenUnit || suffixUnit) : '';
}

export function matchAnalyteLabel(
  cellText: string,
  deps: LabTableDeps,
): { spec: AnalyteLabelSpec; defaultUnit: string } | null {
  const raw = cellText.trim();
  if (!raw || raw.length > 48 || dateMarkersIn(raw).length > 0) return null;
  const basePatterns = unitRegexes(deps);
  let stripped = raw.replace(/[([][^\]()]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();
  stripped = stripped.replace(basePatterns.suffix, '').trim();
  const direct = deps.specs.find((item) => item.labelRe.test(stripped));
  if (direct) return { spec: direct, defaultUnit: resolveDefaultUnit(raw, stripped, deps, direct.extraUnits) };
  if (!/\d/.test(stripped)) {
    for (const match of raw.matchAll(/[([]([^\]()]+)[)\]]/g)) {
      const inner = match[1].trim();
      if (!inner || FORMULATION_ABBR_RE.test(inner)) continue;
      const spec = deps.specs.find((item) => item.labelRe.test(inner));
      if (spec) return { spec, defaultUnit: resolveDefaultUnit(raw, stripped, deps, spec.extraUnits) };
    }
  }
  return null;
}

export function unitFromCell(cellText: string, deps: LabTableDeps, extraUnits?: readonly string[]): string {
  const match = cellText.trim().match(unitRegexes(deps, extraUnits).pure);
  return match ? deps.normalizeAnalyteUnit(match[1]) : '';
}

export function hasDateCell(cell: TableCell, colHeaderText?: string): boolean {
  if (!cell.hasDate) return false;
  if (cell.compactDateOnly && colHeaderText && isIdentifierLabel(colHeaderText)) return false;
  return true;
}

export function headerCellFor(row: TableRow, header: TableRow, colIdx: number): TableCell | undefined {
  if (row.delimiter !== 'space' || row.cells.length === header.cells.length) return header.cells[colIdx];
  const cell = row.cells[colIdx];
  if (!cell) return undefined;
  let best = header.cells[0];
  let bestDist = Math.abs(cell.colOffset - best.colOffset);
  for (let i = 1; i < header.cells.length; i += 1) {
    const dist = Math.abs(cell.colOffset - header.cells[i].colOffset);
    if (dist < bestDist) {
      best = header.cells[i];
      bestDist = dist;
    }
  }
  return best;
}

function stripAbnormalFlags(raw: string): string {
  return raw.trim().replace(LEADING_FLAG_RE, '').replace(TRAILING_FLAG_RE, '').trim();
}

export function isNumericOrPlaceholderCell(
  cell: TableCell,
  deps: LabTableDeps,
  extraUnits?: readonly string[],
): boolean {
  const raw = cell.text.trim();
  if (!raw || /^[-–—]+$/.test(raw) || unitFromCell(raw, deps, extraUnits)) return true;
  const cleaned = stripAbnormalFlags(raw);
  if (!cleaned) return true;
  if (RANGE_VALUE_RE.test(cleaned) && /^[\d.,\s~–—-]+$/.test(cleaned)) return true;
  return deps.buildScalarCellRe(extraUnits).test(cleaned) || deps.compoundCellRe.test(cleaned);
}

export function parseLabCellValue(
  cell: TableCell,
  spec: AnalyteLabelSpec,
  defaultUnit: string,
  deps: LabTableDeps,
): AnalyteEntry | null {
  const raw = cell.text.trim();
  if (!raw || /^[-–—]+$/.test(raw)) return null;
  const cleaned = stripAbnormalFlags(raw);
  if (!cleaned) return null;
  if (spec.compound) {
    const match = cleaned.match(deps.compoundCellRe);
    if (!match) return null;
    return {
      raw,
      value: `${deps.normalizeNumberToken(match[1])}/${deps.normalizeNumberToken(match[2])}`,
      comparator: '',
      unit: '',
      start: cell.start,
      end: cell.end,
    };
  }
  if (cell.hasDate || RANGE_VALUE_RE.test(cleaned)) return null;
  const match = cleaned.match(deps.buildScalarCellRe(spec.extraUnits));
  if (!match) return null;
  const comparator = deps.normalizeComparator(match[1] ?? '')
    || deps.normalizeComparator(match[3] ?? '')
    || deps.normalizeComparator(match[5] ?? '');
  return {
    raw,
    value: deps.normalizeNumberToken(match[2]),
    comparator,
    unit: match[4] ? deps.normalizeAnalyteUnit(match[4]) : defaultUnit,
    start: cell.start,
    end: cell.end,
  };
}

export function alignCellToHeader(row: TableRow, header: TableRow, targetCol: number): TableCell | undefined {
  if (row.delimiter !== 'space' || row.cells.length === header.cells.length) return row.cells[targetCol];
  let bestCell: TableCell | undefined;
  let bestDist = Infinity;
  for (const cell of row.cells) {
    let col = 0;
    let dist = Math.abs(cell.colOffset - header.cells[0].colOffset);
    for (let i = 1; i < header.cells.length; i += 1) {
      const candidate = Math.abs(cell.colOffset - header.cells[i].colOffset);
      if (candidate < dist) {
        col = i;
        dist = candidate;
      }
    }
    if (col === targetCol && dist < bestDist) {
      bestCell = cell;
      bestDist = dist;
    }
  }
  return bestCell;
}

export function rowUnitHint(
  cells: readonly TableCell[],
  skipCols: ReadonlySet<number>,
  deps: LabTableDeps,
  extraUnits?: readonly string[],
): string {
  for (let i = 0; i < cells.length; i += 1) {
    if (skipCols.has(i)) continue;
    const unit = unitFromCell(cells[i].text, deps, extraUnits);
    if (unit) return unit;
  }
  return '';
}
