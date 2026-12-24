import { dateMarkersIn } from './numericDates';
import type { AnalyteEntry, EvidenceComparator } from './numericEvidence';

export type TableDelimiter = 'tab' | 'pipe' | 'space';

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

interface TextLine {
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

interface TableRow {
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

function splitLinesWithOffsets(text: string): TextLine[] {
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

function parseTableRow(line: TextLine): TableRow | null {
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

function matchAnalyteLabel(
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

function unitFromCell(cellText: string, deps: LabTableDeps): string {
  const match = cellText.trim().match(PURE_UNIT_RE);
  return match ? deps.normalizeAnalyteUnit(match[1]) : '';
}

function hasDateCell(cell: TableCell): boolean {
  return dateMarkersIn(cell.text).length > 0;
}

function stripAbnormalFlags(raw: string): string {
  return raw.trim().replace(LEADING_FLAG_RE, '').replace(TRAILING_FLAG_RE, '').trim();
}

function parseLabCellValue(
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
  const match = cleaned.match(deps.scalarCellRe);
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

function alignCellToHeader(row: TableRow, header: TableRow, targetCol: number): TableCell | undefined {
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

function rowUnitHint(cells: readonly TableCell[], skipCols: ReadonlySet<number>, deps: LabTableDeps): string {
  for (let i = 0; i < cells.length; i += 1) {
    if (skipCols.has(i)) continue;
    const unit = unitFromCell(cells[i].text, deps);
    if (unit) return unit;
  }
  return '';
}

function extractDateColumnLayout(
  rows: readonly TableRow[],
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  const headerIdx = rows.findIndex((row, idx) => idx <= 1 && !row.divider && row.cells.some(hasDateCell));
  if (headerIdx < 0) return null;
  const header = rows[headerIdx];
  const dateCols = new Set(header.cells.flatMap((cell, idx) => (hasDateCell(cell) ? [idx] : [])));
  if (dateCols.size === 0 || dateCols.size === header.cells.length) return null;
  if (header.cells.some((cell, idx) => !dateCols.has(idx) && Boolean(matchAnalyteLabel(cell.text, deps)))) {
    return null;
  }

  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [{ start: header.line.start, end: header.line.end }];
  let sawAnalyteRow = false;
  for (let r = headerIdx + 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.divider) continue;
    let labelCol = -1;
    let label: { spec: AnalyteLabelSpec; defaultUnit: string } | null = null;
    for (let c = 0; c < row.cells.length; c += 1) {
      if (dateCols.has(c)) continue;
      const matched = matchAnalyteLabel(row.cells[c].text, deps);
      if (matched) {
        labelCol = c;
        label = matched;
        break;
      }
    }
    if (!label) continue;
    sawAnalyteRow = true;
    suppressedRanges.push({ start: row.line.start, end: row.line.end });
    const skip = new Set([...dateCols, labelCol]);
    const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, skip, deps);
    for (const dateCol of dateCols) {
      const cell = alignCellToHeader(row, header, dateCol);
      if (!cell) continue;
      const entry = parseLabCellValue(cell, label.spec, defaultUnit, deps);
      if (entry) entries.push({ analyte: label.spec.analyte, entry });
    }
  }
  if (!sawAnalyteRow) return null;
  return { entries, suppressedRanges };
}

function extractAnalyteColumnLayout(
  rows: readonly TableRow[],
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  const headerIdx = rows.findIndex((row, idx) => idx <= 1 && !row.divider);
  if (headerIdx < 0) return null;
  const header = rows[headerIdx];
  if (header.cells.some(hasDateCell)) return null;
  const analyteCols = new Map<number, { spec: AnalyteLabelSpec; defaultUnit: string }>();
  header.cells.forEach((cell, idx) => {
    const matched = matchAnalyteLabel(cell.text, deps);
    if (matched) analyteCols.set(idx, matched);
  });
  if (analyteCols.size === 0) return null;

  let dataStart = headerIdx + 1;
  const colUnits = new Map<number, string>();
  for (const [col, info] of analyteCols) if (info.defaultUnit) colUnits.set(col, info.defaultUnit);
  const nextRow = rows[dataStart] && !rows[dataStart].divider ? rows[dataStart] : rows[dataStart + 1];
  if (nextRow && !nextRow.divider && !nextRow.cells.some(hasDateCell)) {
    const nonEmpty = nextRow.cells.filter((cell) => cell.text.trim());
    if (nonEmpty.length > 0 && nonEmpty.every((cell) => Boolean(unitFromCell(cell.text, deps)))) {
      for (const col of analyteCols.keys()) {
        const cell = alignCellToHeader(nextRow, header, col);
        const unit = cell ? unitFromCell(cell.text, deps) : '';
        if (unit) colUnits.set(col, unit);
      }
      dataStart = rows.indexOf(nextRow) + 1;
    }
  }

  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [{ start: header.line.start, end: header.line.end }];
  let sawDatedRow = false;
  for (let r = dataStart; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.divider) continue;
    const dated = row.cells.some((cell, idx) => !analyteCols.has(idx) && hasDateCell(cell));
    if (!dated) continue;
    sawDatedRow = true;
    suppressedRanges.push({ start: row.line.start, end: row.line.end });
    for (const [col, info] of analyteCols) {
      const cell = alignCellToHeader(row, header, col);
      if (!cell) continue;
      const entry = parseLabCellValue(cell, info.spec, colUnits.get(col) ?? '', deps);
      if (entry) entries.push({ analyte: info.spec.analyte, entry });
    }
  }
  if (!sawDatedRow) return null;
  return { entries, suppressedRanges };
}

function extractLongFormatRows(rows: readonly TableRow[], deps: LabTableDeps): LabTableExtractionResult {
  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  for (const row of rows) {
    if (row.divider) continue;
    const dateCol = row.cells.findIndex(hasDateCell);
    if (dateCol < 0) continue;
    const labelCol = row.cells.findIndex((cell, idx) => idx !== dateCol && Boolean(matchAnalyteLabel(cell.text, deps)));
    if (labelCol < 0) continue;
    const label = matchAnalyteLabel(row.cells[labelCol].text, deps)!;
    const skip = new Set([dateCol, labelCol]);
    const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, skip, deps);
    for (let c = 0; c < row.cells.length; c += 1) {
      if (skip.has(c) || unitFromCell(row.cells[c].text, deps)) continue;
      const entry = parseLabCellValue(row.cells[c], label.spec, defaultUnit, deps);
      if (entry) entries.push({ analyte: label.spec.analyte, entry });
    }
    suppressedRanges.push({ start: row.line.start, end: row.line.end });
  }
  return { entries, suppressedRanges };
}

function extractCaptionDatedLayout(
  rows: readonly TableRow[],
  prevLine: TextLine | undefined,
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  if (rows.filter((row) => !row.divider).length < 2) return null;
  if (rows.some((row) => !row.divider && row.cells.some(hasDateCell))) return null;
  if (!prevLine || prevLine.text.trim().length === 0 || prevLine.text.trim().length > 100) return null;
  if (dateMarkersIn(prevLine.text).length === 0) return null;

  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  let sawAnalyteRow = false;
  for (const row of rows) {
    if (row.divider) continue;
    const labelCol = row.cells.findIndex((cell) => Boolean(matchAnalyteLabel(cell.text, deps)));
    if (labelCol < 0) continue;
    sawAnalyteRow = true;
    suppressedRanges.push({ start: row.line.start, end: row.line.end });
    const label = matchAnalyteLabel(row.cells[labelCol].text, deps)!;
    const skip = new Set([labelCol]);
    const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, skip, deps);
    for (let c = 0; c < row.cells.length; c += 1) {
      if (c === labelCol || unitFromCell(row.cells[c].text, deps)) continue;
      const entry = parseLabCellValue(row.cells[c], label.spec, defaultUnit, deps);
      if (entry) entries.push({ analyte: label.spec.analyte, entry });
    }
  }
  if (!sawAnalyteRow) return null;
  return { entries, suppressedRanges };
}

/** 원문 전체에서 날짜가 걸린 격자형 검사표(탭·파이프·다중 공백) 셀만 추출한다. */
export function extractLabTableEntries(text: string, deps: LabTableDeps): LabTableExtractionResult {
  const lines = splitLinesWithOffsets(text);
  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < lines.length) {
    const first = parseTableRow(lines[i]);
    if (!first) {
      i += 1;
      continue;
    }
    const blockStartLine = i;
    const rows: TableRow[] = [first];
    i += 1;
    while (i < lines.length) {
      const next = parseTableRow(lines[i]);
      if (!next || next.delimiter !== first.delimiter) break;
      rows.push(next);
      i += 1;
    }
    const prevLine = blockStartLine > 0 ? lines[blockStartLine - 1] : undefined;
    const layout = extractDateColumnLayout(rows, deps)
      ?? extractAnalyteColumnLayout(rows, deps)
      ?? (() => {
        const longResult = extractLongFormatRows(rows, deps);
        return longResult.suppressedRanges.length > 0 ? longResult : null;
      })()
      ?? extractCaptionDatedLayout(rows, prevLine, deps);
    if (layout) {
      entries.push(...layout.entries);
      suppressedRanges.push(...layout.suppressedRanges);
    }
  }
  return { entries, suppressedRanges };
}
