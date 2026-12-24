import { dateMarkersIn } from './numericDates';
import type { AnalyteEntry } from './numericEvidence';
import {
  alignCellToHeader,
  hasDateCell,
  headerCellFor,
  isNumericOrPlaceholderCell,
  matchAnalyteLabel,
  parseLabCellValue,
  parseTableRow,
  rowUnitHint,
  splitLinesWithOffsets,
  unitFromCell,
  type AnalyteLabelSpec,
  type LabTableDeps,
  type LabTableExtractionResult,
  type TableRow,
  type TextLine,
} from './numericLabTableCells';

export type { AnalyteLabelSpec, LabTableDeps, LabTableExtractionResult };

function extractDateColumnLayout(
  rows: readonly TableRow[],
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  const headerIdx = rows.findIndex((row, idx) => idx <= 1 && !row.divider && row.cells.some((cell) => hasDateCell(row.line, cell)));
  if (headerIdx < 0) return null;
  const header = rows[headerIdx];
  const dateCols = new Set(header.cells.flatMap((cell, idx) => (hasDateCell(header.line, cell) ? [idx] : [])));
  if (dateCols.size === 0 || dateCols.size === header.cells.length) return null;
  if (header.cells.some((cell, idx) => !dateCols.has(idx) && Boolean(matchAnalyteLabel(cell.text, deps)))) {
    return null;
  }

  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [{ start: header.line.start, end: header.line.end }];
  let sawAnalyteRow = false;
  for (let r = headerIdx + 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.divider || row.cells.some((cell, idx) => dateCols.has(idx) && hasDateCell(row.line, cell))) continue;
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

function isPureUnitRow(row: TableRow, deps: LabTableDeps): boolean {
  const nonEmpty = row.cells.filter((cell) => cell.text.trim());
  return nonEmpty.length > 0 && nonEmpty.every((cell) => Boolean(unitFromCell(cell.text, deps)));
}

function extractAnalyteColumnLayout(
  rows: readonly TableRow[],
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  const headerIdx = rows.findIndex((row, idx) => idx <= 1 && !row.divider);
  if (headerIdx < 0) return null;
  const header = rows[headerIdx];
  if (header.cells.some((cell) => hasDateCell(header.line, cell))) return null;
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
  if (nextRow && !nextRow.divider && !nextRow.cells.some((cell) => hasDateCell(nextRow.line, cell)) && isPureUnitRow(nextRow, deps)) {
    for (const col of analyteCols.keys()) {
      const cell = alignCellToHeader(nextRow, header, col);
      const unit = cell ? unitFromCell(cell.text, deps) : '';
      if (unit) colUnits.set(col, unit);
    }
    dataStart = rows.indexOf(nextRow) + 1;
  }

  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [{ start: header.line.start, end: header.line.end }];
  let sawDatedRow = false;
  for (let r = dataStart; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.divider) continue;
    const dated = row.cells.some((cell, idx) => !analyteCols.has(idx) && hasDateCell(row.line, cell, headerCellFor(row, header, idx)?.text));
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
  const firstNonDivider = rows.find((row) => !row.divider);
  const headerRow = firstNonDivider && !firstNonDivider.cells.some((cell) => hasDateCell(firstNonDivider.line, cell))
    ? firstNonDivider
    : undefined;
  for (const row of rows) {
    if (row.divider || row === headerRow) continue;
    const dateCols = new Set(row.cells.flatMap((cell, idx) => (
      hasDateCell(row.line, cell, headerRow ? headerCellFor(row, headerRow, idx)?.text : undefined) ? [idx] : []
    )));
    if (dateCols.size === 0) continue;
    const labelCols = row.cells.flatMap((cell, idx) => {
      if (dateCols.has(idx)) return [];
      const label = matchAnalyteLabel(cell.text, deps);
      return label ? [{ col: idx, label }] : [];
    });
    if (labelCols.length === 0) continue;
    for (let k = 0; k < labelCols.length; k += 1) {
      const { col: labelCol, label } = labelCols[k];
      const segEnd = k + 1 < labelCols.length ? labelCols[k + 1].col : row.cells.length;
      const after = Array.from({ length: segEnd - labelCol - 1 }, (_, i) => labelCol + 1 + i)
        .filter((c) => !dateCols.has(c));
      const before = labelCols.length === 1
        ? Array.from({ length: labelCol }, (_, i) => i).filter((c) => !dateCols.has(c))
        : [];
      const unitHint = label.defaultUnit
        || after.map((c) => unitFromCell(row.cells[c].text, deps)).find(Boolean)
        || before.map((c) => unitFromCell(row.cells[c].text, deps)).find(Boolean)
        || '';
      let matchedCol = -1;
      for (const c of [...after, ...before]) {
        if (unitFromCell(row.cells[c].text, deps)) continue;
        const entry = parseLabCellValue(row.cells[c], label.spec, unitHint, deps);
        if (entry) {
          entries.push({ analyte: label.spec.analyte, entry });
          matchedCol = c;
          break;
        }
      }
      if (matchedCol < 0) continue;
      const labelCell = row.cells[labelCol];
      const valueCell = row.cells[matchedCol];
      let suppressEnd = Math.max(labelCell.end, valueCell.end);
      for (let c = Math.max(labelCol, matchedCol) + 1; c < segEnd; c += 1) {
        if (dateCols.has(c) || !isNumericOrPlaceholderCell(row.cells[c], deps)) break;
        suppressEnd = Math.max(suppressEnd, row.cells[c].end);
      }
      suppressedRanges.push({ start: Math.min(labelCell.start, valueCell.start), end: suppressEnd });
    }
  }
  return { entries, suppressedRanges };
}

function extractCaptionDatedLayout(
  rows: readonly TableRow[],
  prevLine: TextLine | undefined,
  deps: LabTableDeps,
): LabTableExtractionResult | null {
  if (rows.filter((row) => !row.divider).length < 2) return null;
  if (rows.some((row) => !row.divider && row.cells.some((cell) => hasDateCell(row.line, cell)))) return null;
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

function isDateColumnHeaderRow(row: TableRow, deps: LabTableDeps): boolean {
  if (row.divider) return false;
  const dateCols = new Set(row.cells.flatMap((cell, idx) => (hasDateCell(row.line, cell) ? [idx] : [])));
  if (dateCols.size === 0 || dateCols.size === row.cells.length) return false;
  let hasHeaderText = false;
  for (let c = 0; c < row.cells.length; c += 1) {
    if (dateCols.has(c)) continue;
    const cell = row.cells[c];
    if (matchAnalyteLabel(cell.text, deps)) return false;
    if (cell.text.trim()) {
      if (isNumericOrPlaceholderCell(cell, deps)) return false;
      hasHeaderText = true;
    }
  }
  return dateCols.size >= 2 || hasHeaderText;
}

function hasFollowingDatedRow(rows: readonly TableRow[], fromIdx: number, deps: LabTableDeps): boolean {
  for (let i = fromIdx + 1; i < rows.length; i += 1) {
    if (rows[i].divider || isPureUnitRow(rows[i], deps)) continue;
    return rows[i].cells.some((cell) => hasDateCell(rows[i].line, cell));
  }
  return false;
}

function isAnalyteColumnHeaderRow(rows: readonly TableRow[], idx: number, deps: LabTableDeps): boolean {
  const row = rows[idx];
  if (row.divider || row.cells.some((cell) => hasDateCell(row.line, cell))) return false;
  const hasLabel = row.cells.some((cell) => Boolean(matchAnalyteLabel(cell.text, deps)));
  if (!hasLabel) return false;
  const nonLabelOk = row.cells.every((cell) => (
    !cell.text.trim() || Boolean(matchAnalyteLabel(cell.text, deps)) || !isNumericOrPlaceholderCell(cell, deps)
  ));
  return nonLabelOk && hasFollowingDatedRow(rows, idx, deps);
}

function splitTableBlocks(rows: readonly TableRow[], deps: LabTableDeps): TableRow[][] {
  const blocks: TableRow[][] = [];
  let current: TableRow[] = [];
  let currentHasHeader = false;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const startsHeader = isDateColumnHeaderRow(row, deps) || isAnalyteColumnHeaderRow(rows, i, deps);
    if (startsHeader && current.length > 0 && (currentHasHeader || current.length >= 2)) {
      blocks.push(current);
      current = [];
      currentHasHeader = false;
    }
    if (startsHeader && current.length === 0) currentHasHeader = true;
    current.push(row);
  }
  if (current.length > 0) blocks.push(current);
  return blocks;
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
    const subBlocks = splitTableBlocks(rows, deps);
    for (let subIdx = 0; subIdx < subBlocks.length; subIdx += 1) {
      const subRows = subBlocks[subIdx];
      const layout = extractDateColumnLayout(subRows, deps)
        ?? extractAnalyteColumnLayout(subRows, deps)
        ?? (() => {
          const longResult = extractLongFormatRows(subRows, deps);
          return longResult.suppressedRanges.length > 0 ? longResult : null;
        })()
        ?? extractCaptionDatedLayout(subRows, subIdx === 0 ? prevLine : undefined, deps);
      if (layout) {
        entries.push(...layout.entries);
        suppressedRanges.push(...layout.suppressedRanges);
      }
    }
  }
  return { entries, suppressedRanges };
}
