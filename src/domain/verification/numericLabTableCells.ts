import { dateMarkersIn } from './numericDates';
import type { AnalyteEntry, EvidenceComparator } from './numericEvidence';

type TableDelimiter = 'tab' | 'pipe' | 'space';

export interface AnalyteLabelSpec {
  analyte: string;
  labelRe: RegExp;
  compound?: boolean;
}

export interface LabTableDeps {
  specs: readonly AnalyteLabelSpec[];
  scalarCellRe: RegExp;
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

const UNIT_TOKEN_SOURCE = String.raw`\/µL|\/uL|\/μL|\/mm3|\/mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C`;
const PURE_UNIT_RE = new RegExp(`^\\(?\\s*(${UNIT_TOKEN_SOURCE})\\s*\\)?$`, 'i');
const UNIT_SUFFIX_RE = new RegExp(`\\s+(${UNIT_TOKEN_SOURCE})$`, 'i');
const PAREN_UNIT_RE = new RegExp(`[(\\[]\\s*(${UNIT_TOKEN_SOURCE})\\s*[)\\]]`, 'i');
const MARKDOWN_DIVIDER_RE = /^\|?[\s:|-]+\|?$/;
const RANGE_VALUE_RE = /(?<=\d)\s*(?:~|–|—|-)\s*(?=\d)/;
const LEADING_FLAG_RE = /^(?:critical|high|low|\((?:H|L|HH|LL|Critical)\)|[▲▼↑↓*])\s*/i;
const TRAILING_FLAG_RE = /\s*(?:\((?:H|L|HH|LL|Critical)\)|(?<=\s)(?:HH|LL|H|L|Critical)|[▲▼↑↓*])+$/i;
const BT_DEGREE_RE = /(?<=\d)\s*도(?=\s*(?:$|이하|미만|이상|초과))/i;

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

function makeCell(line: TextLine, relStart: number, relEnd: number): TableCell {
  let start = relStart;
  let end = relEnd;
  while (start < end && /\s/.test(line.text[start])) start += 1;
  while (end > start && /\s/.test(line.text[end - 1])) end -= 1;
  return { text: line.text.slice(start, end), start: line.start + start, end: line.start + end, colOffset: start };
}

function splitByChar(line: TextLine, ch: string, trimOuter: boolean): TableCell[] {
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
      cells.push(makeCell(line, cursor, to));
      break;
    }
    cells.push(makeCell(line, cursor, idx));
    cursor = idx + 1;
  }
  return cells;
}

function splitByMultiSpace(line: TextLine): TableCell[] {
  const cells: TableCell[] = [];
  let cursor = 0;
  for (const match of line.text.matchAll(/ {2,}/g)) {
    const sepStart = match.index ?? 0;
    const cell = makeCell(line, cursor, sepStart);
    if (cell.text) cells.push(cell);
    cursor = sepStart + match[0].length;
  }
  const tail = makeCell(line, cursor, line.text.length);
  if (tail.text) cells.push(tail);
  return cells;
}

export function parseTableRow(line: TextLine): TableRow | null {
  if (!line.text.trim()) return null;
  if (line.text.includes('\t')) {
    const cells = splitByChar(line, '\t', false);
    return cells.length >= 2 ? { line, delimiter: 'tab', cells, divider: false } : null;
  }
  if (line.text.includes('|')) {
    const cells = splitByChar(line, '|', true);
    if (cells.length < 2) return null;
    const divider = MARKDOWN_DIVIDER_RE.test(line.text.trim()) && line.text.includes('-');
    return { line, delimiter: 'pipe', cells, divider };
  }
  const spaceCells = splitByMultiSpace(line);
  return spaceCells.length >= 2 ? { line, delimiter: 'space', cells: spaceCells, divider: false } : null;
}

export function matchAnalyteLabel(
  cellText: string,
  deps: LabTableDeps,
): { spec: AnalyteLabelSpec; defaultUnit: string } | null {
  const raw = cellText.trim();
  if (!raw || raw.length > 48 || dateMarkersIn(raw).length > 0) return null;
  const parenUnit = raw.match(PAREN_UNIT_RE)?.[1] ?? '';
  let stripped = raw.replace(/[([][^\]()]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();
  const suffixUnit = stripped.match(UNIT_SUFFIX_RE)?.[1] ?? '';
  if (suffixUnit) stripped = stripped.replace(UNIT_SUFFIX_RE, '').trim();
  const defaultUnit = parenUnit || suffixUnit ? deps.normalizeAnalyteUnit(parenUnit || suffixUnit) : '';
  const direct = deps.specs.find((item) => item.labelRe.test(stripped));
  if (direct) return { spec: direct, defaultUnit };
  if (!/\d/.test(stripped)) {
    for (const match of raw.matchAll(/[([]([^\]()]+)[)\]]/g)) {
      const inner = match[1].trim();
      if (!inner || inner === 'CR') continue;
      const spec = deps.specs.find((item) => item.labelRe.test(inner));
      if (spec) return { spec, defaultUnit };
    }
  }
  return null;
}

export function unitFromCell(cellText: string, deps: LabTableDeps): string {
  const match = cellText.trim().match(PURE_UNIT_RE);
  return match ? deps.normalizeAnalyteUnit(match[1]) : '';
}

export function hasDateCell(line: TextLine, cell: TableCell, colHeaderText?: string): boolean {
  const relStart = cell.start - line.start;
  const relEnd = cell.end - line.start;
  if (!dateMarkersIn(line.text).some((marker) => marker.start >= relStart && marker.end <= relEnd)) return false;
  const header = colHeaderText?.trim();
  if (!header) return true;
  return dateMarkersIn(`${header}: ${cell.text}`).some((marker) => marker.start >= header.length + 2);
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

export function isNumericOrPlaceholderCell(cell: TableCell, deps: LabTableDeps): boolean {
  const raw = cell.text.trim();
  if (!raw || /^[-–—]+$/.test(raw) || unitFromCell(raw, deps)) return true;
  const cleaned = stripAbnormalFlags(raw);
  if (!cleaned) return true;
  if (RANGE_VALUE_RE.test(cleaned) && /^[\d.,\s~–—-]+$/.test(cleaned)) return true;
  const btCand = cleaned.replace(BT_DEGREE_RE, '℃');
  return deps.scalarCellRe.test(btCand) || deps.compoundCellRe.test(cleaned);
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
  if (dateMarkersIn(cleaned).length > 0 || RANGE_VALUE_RE.test(cleaned)) return null;
  const candidate = spec.analyte === 'BT' ? cleaned.replace(BT_DEGREE_RE, '℃') : cleaned;
  const match = candidate.match(deps.scalarCellRe);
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

export function rowUnitHint(cells: readonly TableCell[], skipCols: ReadonlySet<number>, deps: LabTableDeps): string {
  for (let i = 0; i < cells.length; i += 1) {
    if (skipCols.has(i)) continue;
    const unit = unitFromCell(cells[i].text, deps);
    if (unit) return unit;
  }
  return '';
}
