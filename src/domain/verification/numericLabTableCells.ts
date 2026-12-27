import { dateMarkersIn, isIdentifierLabel } from './numericDates';
import { compileUnitToken, RANGE_VALUE_RE, type AnalyteEntry, type EvidenceComparator } from './numericEvidence';

type TableDelimiter = 'tab' | 'pipe' | 'space';
type LineMarker = { start: number; end: number; compact: boolean };

export interface AnalyteLabelSpec {
  analyte: string;
  labelRe: RegExp;
  scalarCellRe: RegExp;
  compound?: boolean;
  extraUnits?: readonly string[];
}

export interface LabTableDeps {
  specs: readonly AnalyteLabelSpec[];
  unitTokenSource: string;
  allExtraUnits: readonly string[];
  allScalarCellRe: RegExp;
  isFormulationAbbr: (token: string) => boolean;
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
  isIdentifierValue: boolean;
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
const LEADING_FLAG_RE = /^(?:critical|high|low|\((?:H|L|HH|LL|Critical)\)|[▲▼↑↓*])\s*/i;
const TRAILING_FLAG_RE = /\s*(?:\((?:H|L|HH|LL|Critical)\)|(?<=\s)(?:HH|LL|H|L|Critical)|[▲▼↑↓*])+$/i;
const UNIT_RE_CACHE = new Map<string, { pure: RegExp; suffix: RegExp; paren: RegExp; tail: RegExp }>();

function unitRegexes(deps: LabTableDeps, extraUnits?: readonly string[]) {
  const source = extraUnits?.length ? `${deps.unitTokenSource}|${extraUnits.map(compileUnitToken).join('|')}` : deps.unitTokenSource;
  let compiled = UNIT_RE_CACHE.get(source);
  if (!compiled) {
    compiled = {
      pure: new RegExp(`^\\(?\\s*(${source})\\s*\\)?$`, 'i'),
      suffix: new RegExp(`\\s+(${source})$`, 'i'),
      paren: new RegExp(`[(\\[]\\s*(${source})\\s*[)\\]]`, 'i'),
      tail: new RegExp(`(?:^|[^A-Za-z])(?:${source})$`, 'i'),
    };
    UNIT_RE_CACHE.set(source, compiled);
  }
  return compiled;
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

function makeCell(line: TextLine, relStart: number, relEnd: number, markers: readonly LineMarker[]): TableCell {
  let start = relStart;
  let end = relEnd;
  while (start < end && /\s/.test(line.text[start])) start += 1;
  while (end > start && /\s/.test(line.text[end - 1])) end -= 1;
  const inside = markers.filter((m) => m.start >= start && m.end <= end);
  return {
    text: line.text.slice(start, end),
    start: line.start + start,
    end: line.start + end,
    colOffset: start,
    hasDate: inside.length > 0,
    compactDateOnly: inside.length > 0 && inside.every((m) => m.compact),
    isIdentifierValue: false,
  };
}

function splitByChar(line: TextLine, ch: string, trimOuter: boolean, markers: readonly LineMarker[]): TableCell[] {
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
      cells.push(makeCell(line, cursor, to, markers));
      break;
    }
    cells.push(makeCell(line, cursor, idx, markers));
    cursor = idx + 1;
  }
  return cells;
}

function splitByMultiSpace(line: TextLine, markers: readonly LineMarker[]): TableCell[] {
  const cells: TableCell[] = [];
  let cursor = 0;
  for (const match of line.text.matchAll(/ {2,}/g)) {
    const sepStart = match.index ?? 0;
    const cell = makeCell(line, cursor, sepStart, markers);
    if (cell.text) cells.push(cell);
    cursor = sepStart + match[0].length;
  }
  const tail = makeCell(line, cursor, line.text.length, markers);
  if (tail.text) cells.push(tail);
  return cells;
}

function markIdentifierCells(cells: TableCell[]): TableCell[] {
  for (let i = 1; i < cells.length; i += 1) {
    if (isIdentifierLabel(cells[i - 1].text)) cells[i].isIdentifierValue = true;
  }
  return cells;
}

export function parseTableRow(line: TextLine): TableRow | null {
  if (!line.text.trim()) return null;
  const markers = dateMarkersIn(line.text);
  if (line.text.includes('\t')) {
    const cells = markIdentifierCells(splitByChar(line, '\t', false, markers));
    return cells.length >= 2 ? { line, delimiter: 'tab', cells, divider: false } : null;
  }
  if (line.text.includes('|')) {
    const cells = markIdentifierCells(splitByChar(line, '|', true, markers));
    if (cells.length < 2) return null;
    const divider = MARKDOWN_DIVIDER_RE.test(line.text.trim()) && line.text.includes('-');
    return { line, delimiter: 'pipe', cells, divider };
  }
  const spaceCells = markIdentifierCells(splitByMultiSpace(line, markers));
  return spaceCells.length >= 2 ? { line, delimiter: 'space', cells: spaceCells, divider: false } : null;
}

function resolveDefaultUnit(raw: string, stripped: string, deps: LabTableDeps, extraUnits?: readonly string[]): string {
  const patterns = unitRegexes(deps, extraUnits);
  const unit = raw.match(patterns.paren)?.[1] ?? stripped.match(patterns.suffix)?.[1] ?? '';
  return unit ? deps.normalizeAnalyteUnit(unit) : '';
}

export function matchAnalyteLabel(
  cellText: string,
  deps: LabTableDeps,
): { spec: AnalyteLabelSpec; defaultUnit: string } | null {
  const raw = cellText.trim();
  if (!raw || raw.length > 48 || dateMarkersIn(raw).length > 0) return null;
  const stripped = raw.replace(/[([][^\]()]*[\])]/g, ' ').replace(/\s+/g, ' ').trim().replace(unitRegexes(deps).suffix, '').trim();
  const direct = deps.specs.find((item) => item.labelRe.test(stripped));
  if (direct) return { spec: direct, defaultUnit: resolveDefaultUnit(raw, stripped, deps, direct.extraUnits) };
  if (!/\d/.test(stripped)) {
    for (const match of raw.matchAll(/[([]([^\]()]+)[)\]]/g)) {
      const inner = match[1].trim();
      if (!inner || deps.isFormulationAbbr(inner)) continue;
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

/** 값 끝(`pos`) 바로 뒤가 단일 탭 구분자이고 다음 칸 전체가 명시적 단위일 때만 읽는다. 줄·빈 칸·다음 칸은 넘지 않는다. */
export function adjacentUnitCell(
  text: string,
  pos: number,
  deps: LabTableDeps,
  extraUnits?: readonly string[],
): { unit: string; end: number } | null {
  let cursor = pos;
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\u00A0')) cursor += 1;
  if (text[cursor] !== '\t') return null;
  const cellStart = cursor + 1;
  let cellEnd = cellStart;
  while (cellEnd < text.length && text[cellEnd] !== '\t' && text[cellEnd] !== '\r' && text[cellEnd] !== '\n') cellEnd += 1;
  let trimmedEnd = cellEnd;
  while (trimmedEnd > cellStart && /\s/.test(text[trimmedEnd - 1])) trimmedEnd -= 1;
  if (trimmedEnd <= cellStart) return null;
  const unit = unitFromCell(text.slice(cellStart, trimmedEnd), deps, extraUnits);
  return unit ? { unit, end: trimmedEnd } : null;
}

export function hasDateCell(cell: TableCell, colHeaderText?: string): boolean {
  return cell.hasDate && !(cell.compactDateOnly && colHeaderText && isIdentifierLabel(colHeaderText));
}

function nearestCol(offset: number, refRow: TableRow): number {
  let bestCol = 0;
  let bestDist = Math.abs(offset - refRow.cells[0].colOffset);
  for (let i = 1; i < refRow.cells.length; i += 1) {
    const dist = Math.abs(offset - refRow.cells[i].colOffset);
    if (dist < bestDist) {
      bestCol = i;
      bestDist = dist;
    }
  }
  return bestCol;
}

export function headerCellFor(row: TableRow, header: TableRow, colIdx: number): TableCell | undefined {
  if (row.delimiter !== 'space' || row.cells.length === header.cells.length) return header.cells[colIdx];
  const cell = row.cells[colIdx];
  return cell ? header.cells[nearestCol(cell.colOffset, header)] : undefined;
}

export function alignCellToHeader(row: TableRow, header: TableRow, targetCol: number): TableCell | undefined {
  if (row.delimiter !== 'space' || row.cells.length === header.cells.length) return row.cells[targetCol];
  let bestCell: TableCell | undefined;
  let bestDist = Infinity;
  for (const cell of row.cells) {
    const col = nearestCol(cell.colOffset, header);
    const dist = Math.abs(cell.colOffset - header.cells[col].colOffset);
    if (col === targetCol && dist < bestDist) {
      bestCell = cell;
      bestDist = dist;
    }
  }
  return bestCell;
}

export function stripAbnormalFlags(raw: string, deps?: LabTableDeps, extraUnits?: readonly string[]): string {
  const value = raw.trim().replace(LEADING_FLAG_RE, '').trim();
  const tailUnitRe = deps ? unitRegexes(deps, extraUnits).tail : null;
  if (tailUnitRe?.test(value)) return value;
  return value.replace(TRAILING_FLAG_RE, '').trim();
}

export function isRangeCell(cell: TableCell): boolean {
  const cleaned = stripAbnormalFlags(cell.text);
  return Boolean(cleaned) && RANGE_VALUE_RE.test(cleaned);
}

export function isNumericOrPlaceholderCell(cell: TableCell, deps: LabTableDeps, spec?: AnalyteLabelSpec): boolean {
  const raw = cell.text.trim();
  const extraUnits = spec ? spec.extraUnits : deps.allExtraUnits;
  if (!raw || /^[-–—]+$/.test(raw) || unitFromCell(raw, deps, extraUnits)) return true;
  const cleaned = stripAbnormalFlags(raw, deps, extraUnits);
  if (!cleaned) return true;
  if (RANGE_VALUE_RE.test(cleaned) && /^[\d.,\s~–—-]+$/.test(cleaned)) return true;
  const scalarRe = spec ? spec.scalarCellRe : deps.allScalarCellRe;
  return scalarRe.test(cleaned) || deps.compoundCellRe.test(cleaned);
}

export function parseLabCellValue(
  cell: TableCell,
  spec: AnalyteLabelSpec,
  defaultUnit: string,
  deps: LabTableDeps,
): AnalyteEntry | null {
  const raw = cell.text.trim();
  if (!raw || /^[-–—]+$/.test(raw)) return null;
  const cleaned = stripAbnormalFlags(raw, deps, spec.extraUnits);
  if (!cleaned) return null;
  if (spec.compound) {
    const match = cleaned.match(deps.compoundCellRe);
    if (!match) return null;
    return { raw, value: `${deps.normalizeNumberToken(match[1])}/${deps.normalizeNumberToken(match[2])}`, comparator: '', unit: '', start: cell.start, end: cell.end };
  }
  if (cell.hasDate || RANGE_VALUE_RE.test(cleaned)) return null;
  const match = cleaned.match(spec.scalarCellRe);
  if (!match) return null;
  const comparator = deps.normalizeComparator(match[1] ?? '') || deps.normalizeComparator(match[3] ?? '') || deps.normalizeComparator(match[5] ?? '');
  return { raw, value: deps.normalizeNumberToken(match[2]), comparator, unit: match[4] ? deps.normalizeAnalyteUnit(match[4]) : defaultUnit, start: cell.start, end: cell.end };
}

export function rowUnitHint(cells: readonly TableCell[], skipCols: ReadonlySet<number>, deps: LabTableDeps, extraUnits?: readonly string[]): string {
  for (let i = 0; i < cells.length; i += 1) {
    if (skipCols.has(i)) continue;
    const unit = unitFromCell(cells[i].text, deps, extraUnits);
    if (unit) return unit;
  }
  const suffixRe = unitRegexes(deps, extraUnits).suffix;
  for (let i = 0; i < cells.length; i += 1) {
    if (skipCols.has(i) || !isRangeCell(cells[i])) continue;
    const unit = stripAbnormalFlags(cells[i].text, deps, extraUnits).match(suffixRe)?.[1];
    if (unit) return deps.normalizeAnalyteUnit(unit);
  }
  return '';
}
