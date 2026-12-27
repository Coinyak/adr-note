import { dateMarkersIn, isIdentifierLabel, TWO_DIGIT_MONTH_DAY_SOURCE } from './numericDates';
import type { AnalyteEntry } from './numericEvidence';
import {
  alignCellToHeader,
  hasDateCell,
  headerCellFor,
  isNumericOrPlaceholderCell,
  isRangeCell,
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

interface DateColsSchema {
  kind: 'date_cols';
  header: TableRow;
  dateCols: Set<number>;
}

interface AnalyteColsSchema {
  kind: 'analyte_cols';
  header: TableRow;
  analyteCols: Map<number, { spec: AnalyteLabelSpec; defaultUnit: string }>;
  colUnits: Map<number, string>;
  sawData: boolean;
}

type ActiveSchema = DateColsSchema | AnalyteColsSchema | null;

function isPureUnitRow(row: TableRow, deps: LabTableDeps): boolean {
  const nonEmpty = row.cells.filter((cell) => cell.text.trim());
  return nonEmpty.length > 0 && nonEmpty.every((cell) => Boolean(unitFromCell(cell.text, deps, deps.allExtraUnits)));
}

// '12-16' 같은 정상범위와 모양이 같아, 검사 이름과 값이 없는 머리글 줄에서만 월-일로 읽는다.
const HEADER_MONTH_DAY_RE = new RegExp(`^${TWO_DIGIT_MONTH_DAY_SOURCE}$`);

function matchDateColumnHeader(rows: readonly TableRow[], idx: number, deps: LabTableDeps, allowMonthDayHeader = true): DateColsSchema | null {
  const row = rows[idx];
  if (row.divider) return null;
  const fullDateCols: number[] = [];
  const monthDayCols: number[] = [];
  row.cells.forEach((cell, c) => {
    if (hasDateCell(cell)) fullDateCols.push(c);
    else if (HEADER_MONTH_DAY_RE.test(cell.text.trim())) monthDayCols.push(c);
  });
  const dateCols = new Set([...fullDateCols, ...monthDayCols]);
  if (dateCols.size === 0 || dateCols.size === row.cells.length) return null;
  const pureMonthDay = fullDateCols.length === 0 && monthDayCols.length > 0;
  if (pureMonthDay && !allowMonthDayHeader) return null;
  let hasHeaderText = false;
  for (let c = 0; c < row.cells.length; c += 1) {
    if (dateCols.has(c)) continue;
    const cell = row.cells[c];
    if (matchAnalyteLabel(cell.text, deps)) return null;
    if (cell.text.trim()) {
      if (!cell.isIdentifierValue && isNumericOrPlaceholderCell(cell, deps)) return null;
      hasHeaderText = true;
    }
  }
  if (dateCols.size < 2 && !hasHeaderText) return null;
  let sawLabelRow = false;
  let sawMonthDayValue = false;
  for (let r = idx + 1; r < rows.length; r += 1) {
    const next = rows[r];
    if (next.divider || next.cells.some((cell, c) => dateCols.has(c) && hasDateCell(cell))) continue;
    const labelCol = next.cells.findIndex((cell, c) => !dateCols.has(c) && Boolean(matchAnalyteLabel(cell.text, deps)));
    if (labelCol < 0) continue;
    if (!pureMonthDay) return { kind: 'date_cols', header: row, dateCols };
    sawLabelRow = true;
    const label = matchAnalyteLabel(next.cells[labelCol].text, deps)!;
    for (const col of monthDayCols) {
      const cell = alignCellToHeader(next, row, col);
      if (!cell) continue;
      if (isRangeCell(cell)) return null;
      if (parseLabCellValue(cell, label.spec, '', deps)) sawMonthDayValue = true;
    }
  }
  return sawLabelRow && sawMonthDayValue ? { kind: 'date_cols', header: row, dateCols } : null;
}

function matchAnalyteColumnHeader(rows: readonly TableRow[], idx: number, deps: LabTableDeps): AnalyteColsSchema | null {
  const row = rows[idx];
  if (row.divider || row.cells.some((cell) => hasDateCell(cell))) return null;
  const analyteCols = new Map<number, { spec: AnalyteLabelSpec; defaultUnit: string }>();
  row.cells.forEach((cell, c) => {
    const matched = matchAnalyteLabel(cell.text, deps);
    if (matched) analyteCols.set(c, matched);
  });
  if (analyteCols.size === 0) return null;
  const nonLabelOk = row.cells.every((cell, c) => !cell.text.trim() || analyteCols.has(c) || !isNumericOrPlaceholderCell(cell, deps));
  if (!nonLabelOk) return null;
  let sawDatedRow = false;
  for (let r = idx + 1; r < rows.length; r += 1) {
    const next = rows[r];
    if (next.divider || isPureUnitRow(next, deps)) continue;
    if (next.cells.some((cell, c) => !analyteCols.has(c) && hasDateCell(cell, headerCellFor(next, row, c)?.text))) {
      sawDatedRow = true;
      break;
    }
    if (r > idx + 1 && matchDateColumnHeader(rows, r, deps)) break;
  }
  if (!sawDatedRow) return null;
  const colUnits = new Map<number, string>();
  for (const [col, info] of analyteCols) if (info.defaultUnit) colUnits.set(col, info.defaultUnit);
  return { kind: 'analyte_cols', header: row, analyteCols, colUnits, sawData: false };
}

function extractLongFormatRow(
  row: TableRow,
  headerRow: TableRow | undefined,
  deps: LabTableDeps,
  entries: Array<{ analyte: string; entry: AnalyteEntry }>,
  suppressedRanges: Array<{ start: number; end: number }>,
): void {
  const dateCols = new Set(row.cells.flatMap((cell, idx) => (
    hasDateCell(cell, headerRow ? headerCellFor(row, headerRow, idx)?.text : undefined) ? [idx] : []
  )));
  if (dateCols.size === 0) return;
  const labelCols = row.cells.flatMap((cell, idx) => {
    if (dateCols.has(idx)) return [];
    const label = matchAnalyteLabel(cell.text, deps);
    return label ? [{ col: idx, label }] : [];
  });
  if (labelCols.length === 0) return;
  for (let k = 0; k < labelCols.length; k += 1) {
    const { col: labelCol, label } = labelCols[k];
    const segEnd = k + 1 < labelCols.length ? labelCols[k + 1].col : row.cells.length;
    const extraUnits = label.spec.extraUnits;
    const after = Array.from({ length: segEnd - labelCol - 1 }, (_, i) => labelCol + 1 + i).filter((c) => !dateCols.has(c));
    const before = labelCols.length === 1 ? Array.from({ length: labelCol }, (_, i) => i).filter((c) => !dateCols.has(c)) : [];
    const unitHint = label.defaultUnit
      || after.map((c) => unitFromCell(row.cells[c].text, deps, extraUnits)).find(Boolean)
      || before.map((c) => unitFromCell(row.cells[c].text, deps, extraUnits)).find(Boolean)
      || '';
    let matchedCol = -1;
    for (const c of [...after, ...before]) {
      if (unitFromCell(row.cells[c].text, deps, extraUnits)) continue;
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
      if (dateCols.has(c) || !isNumericOrPlaceholderCell(row.cells[c], deps, label.spec)) break;
      suppressEnd = Math.max(suppressEnd, row.cells[c].end);
    }
    suppressedRanges.push({ start: Math.min(labelCell.start, valueCell.start), end: suppressEnd });
  }
}

function extractCaptionDatedLayout(rows: readonly TableRow[], prevLine: TextLine | undefined, deps: LabTableDeps): LabTableExtractionResult | null {
  if (rows.filter((row) => !row.divider).length < 2) return null;
  if (!prevLine || prevLine.text.trim().length === 0 || prevLine.text.trim().length > 100 || dateMarkersIn(prevLine.text).length === 0) return null;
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
    const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, new Set([labelCol]), deps, label.spec.extraUnits);
    for (let c = 0; c < row.cells.length; c += 1) {
      if (c === labelCol || unitFromCell(row.cells[c].text, deps, label.spec.extraUnits)) continue;
      const entry = parseLabCellValue(row.cells[c], label.spec, defaultUnit, deps);
      if (entry) entries.push({ analyte: label.spec.analyte, entry });
    }
  }
  return sawAnalyteRow ? { entries, suppressedRanges } : null;
}

const REF_HEADER_CELL_RE = /^(?:참고치|참고\s*범위|정상\s*범위|기준치|하한|상한|ref(?:erence)?(?:\s*range)?)$/i;

function extractUndatedRangeLayout(rows: readonly TableRow[], deps: LabTableDeps): LabTableExtractionResult | null {
  const dataRows = rows.filter((row) => !row.divider);
  if (dataRows.length === 0) return null;
  const refCols = new Set<number>();
  const idCols = new Set<number>();
  let start = 0;
  if (!dataRows[0].cells.some((cell) => Boolean(matchAnalyteLabel(cell.text, deps)))) {
    dataRows[0].cells.forEach((cell, col) => {
      if (REF_HEADER_CELL_RE.test(cell.text.trim())) refCols.add(col);
      else if (isIdentifierLabel(cell.text)) idCols.add(col);
    });
    start = 1;
  }
  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  for (let r = start; r < dataRows.length; r += 1) {
    const row = dataRows[r];
    const labelCol = row.cells.findIndex((cell) => Boolean(matchAnalyteLabel(cell.text, deps)));
    if (labelCol < 0) continue;
    if (refCols.size === 0 && !row.cells.some((cell, c) => c !== labelCol && isRangeCell(cell))) continue;
    const label = matchAnalyteLabel(row.cells[labelCol].text, deps)!;
    const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, new Set([labelCol]), deps, label.spec.extraUnits);
    const before = entries.length;
    for (let c = 0; c < row.cells.length; c += 1) {
      if (c === labelCol || refCols.has(c) || idCols.has(c)) continue;
      const cell = row.cells[c];
      if (cell.isIdentifierValue || isRangeCell(cell) || unitFromCell(cell.text, deps, label.spec.extraUnits)) continue;
      const entry = parseLabCellValue(cell, label.spec, defaultUnit, deps);
      if (entry) entries.push({ analyte: label.spec.analyte, entry });
    }
    if (entries.length > before) suppressedRanges.push({ start: row.line.start, end: row.line.end });
  }
  return suppressedRanges.length > 0 ? { entries, suppressedRanges } : null;
}

function extractBlockEntries(rows: readonly TableRow[], prevLine: TextLine | undefined, deps: LabTableDeps): LabTableExtractionResult {
  const entries: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  const suppressedRanges: Array<{ start: number; end: number }> = [];
  let activeSchema: ActiveSchema = null;
  let longHeaderRow: TableRow | undefined;

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.divider) continue;
    const dateHeader = matchDateColumnHeader(rows, r, deps, !longHeaderRow);
    if (dateHeader) {
      activeSchema = dateHeader;
      suppressedRanges.push({ start: row.line.start, end: row.line.end });
      continue;
    }
    const analyteHeader = matchAnalyteColumnHeader(rows, r, deps);
    if (analyteHeader) {
      activeSchema = analyteHeader;
      suppressedRanges.push({ start: row.line.start, end: row.line.end });
      continue;
    }
    if (activeSchema?.kind === 'date_cols') {
      const schema = activeSchema;
      if (row.cells.some((cell, c) => schema.dateCols.has(c) && hasDateCell(cell))) {
        activeSchema = null;
      } else {
        const labelCol = row.cells.findIndex((cell, c) => !schema.dateCols.has(c) && Boolean(matchAnalyteLabel(cell.text, deps)));
        if (labelCol >= 0) {
          const label = matchAnalyteLabel(row.cells[labelCol].text, deps)!;
          suppressedRanges.push({ start: row.line.start, end: row.line.end });
          const defaultUnit = label.defaultUnit || rowUnitHint(row.cells, new Set([...schema.dateCols, labelCol]), deps, label.spec.extraUnits);
          for (const dateCol of schema.dateCols) {
            const cell = alignCellToHeader(row, schema.header, dateCol);
            const entry = cell ? parseLabCellValue(cell, label.spec, defaultUnit, deps) : null;
            if (entry) entries.push({ analyte: label.spec.analyte, entry });
          }
        }
        continue;
      }
    }
    if (activeSchema?.kind === 'analyte_cols') {
      const schema = activeSchema;
      if (!schema.sawData && isPureUnitRow(row, deps)) {
        for (const col of schema.analyteCols.keys()) {
          const cell = alignCellToHeader(row, schema.header, col);
          const unit = cell ? unitFromCell(cell.text, deps, schema.analyteCols.get(col)!.spec.extraUnits) : '';
          if (unit) schema.colUnits.set(col, unit);
        }
        continue;
      }
      if (row.cells.some((cell, c) => !schema.analyteCols.has(c) && hasDateCell(cell, headerCellFor(row, schema.header, c)?.text))) {
        let sawStructuredCell = false;
        for (const [col, info] of schema.analyteCols) {
          const cell = alignCellToHeader(row, schema.header, col);
          if (!cell) continue;
          const entry = parseLabCellValue(cell, info.spec, schema.colUnits.get(col) ?? '', deps);
          if (entry) {
            entries.push({ analyte: info.spec.analyte, entry });
            sawStructuredCell = true;
          } else if (isNumericOrPlaceholderCell(cell, deps, info.spec)) {
            sawStructuredCell = true;
          }
        }
        if (sawStructuredCell) {
          suppressedRanges.push({ start: row.line.start, end: row.line.end });
          schema.sawData = true;
        }
      }
      continue;
    }
    if (!longHeaderRow && !row.cells.some((cell) => hasDateCell(cell))) {
      longHeaderRow = row;
      continue;
    }
    extractLongFormatRow(row, longHeaderRow, deps, entries, suppressedRanges);
  }

  if (suppressedRanges.length === 0 && rows.every((row) => row.divider || !row.cells.some((cell) => hasDateCell(cell)))) {
    return extractCaptionDatedLayout(rows, prevLine, deps)
      ?? extractUndatedRangeLayout(rows, deps)
      ?? { entries, suppressedRanges };
  }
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
    const result = extractBlockEntries(rows, blockStartLine > 0 ? lines[blockStartLine - 1] : undefined, deps);
    entries.push(...result.entries);
    suppressedRanges.push(...result.suppressedRanges);
  }
  return { entries, suppressedRanges };
}
