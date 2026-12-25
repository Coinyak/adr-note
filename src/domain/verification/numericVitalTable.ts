import { isReferenceNumericContext, type AnalyteEntry } from './numericEvidence';
import {
  parseLabCellValue,
  parseTableRow,
  splitLinesWithOffsets,
  stripAbnormalFlags,
  unitFromCell,
  type LabTableDeps,
  type TableRow,
} from './numericLabTableCells';

const stripParens = (raw: string) => raw.replace(/[([][^\]()]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();
const COLUMNS = {
  BP: /^(?:BP|혈압)$/i,
  systolic: /^(?:SBP|수축기(?:\s*혈압)?)$/i,
  diastolic: /^(?:DBP|이완기(?:\s*혈압)?)$/i,
  HR: /^(?:HR|PR|맥박|심박수?)$/i,
  RR: /^(?:RR|호흡수?)$/i,
  BT: /^(?:BT|체온)$/i,
  SpO2: /^(?:SpO2|산소포화도)$/i,
} as const;
type Column = keyof typeof COLUMNS;
const ALLOWED_PARENS: Record<Column, ReadonlySet<string>> = {
  BP: new Set(['mmhg']),
  systolic: new Set(['mmhg']),
  diastolic: new Set(['mmhg']),
  HR: new Set(['pr', 'hr', 'bpm']),
  RR: new Set(['bpm']),
  BT: new Set(['°c', '°f']),
  SpO2: new Set(['%']),
};
const UNIT_PARENS = new Set(['°c', '°f', '%', 'mmhg', 'bpm']);
const PLACEHOLDER_RE = /^[-–—/]+$/;

function normalizeHeaderToken(raw: string, deps: LabTableDeps): string {
  const token = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (token === '℉' || token === '°f') return '°f';
  // 맥박과 호흡의 분당 횟수는 표기가 달라도 같은 단위다.
  if (/^회?\/(?:min|분)$/.test(token)) return 'bpm';
  return deps.normalizeAnalyteUnit(token);
}

function matchVitalHeaderCell(name: Column, cellText: string, deps: LabTableDeps): { unit: string } | null {
  if (!COLUMNS[name].test(stripParens(cellText))) return null;
  let unit = '';
  for (const match of cellText.matchAll(/[([]([^\]()]+)[)\]]/g)) {
    const token = normalizeHeaderToken(match[1], deps);
    if (!ALLOWED_PARENS[name].has(token)) return null;
    if (UNIT_PARENS.has(token)) unit = token;
  }
  return { unit };
}

/** 날짜 없이 시각별로 적은 활력징후 표를 읽는다. 수축기와 이완기 칸이 나뉜 혈압은 같은 줄끼리만 묶는다. */
export function extractVitalReadings(text: string, deps: LabTableDeps): Array<{ analyte: string; entry: AnalyteEntry }> {
  const specByAnalyte = new Map(deps.specs.map((spec) => [spec.analyte, spec]));
  const readings: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  let header: { row: TableRow; columns: Map<Column, { index: number; unit: string }> } | null = null;
  for (const line of splitLinesWithOffsets(text)) {
    const row = parseTableRow(line);
    if (!row) {
      header = null;
      continue;
    }
    if (row.divider) continue;
    const columns = new Map<Column, { index: number; unit: string }>();
    for (const name of Object.keys(COLUMNS) as Column[]) {
      const index = row.cells.findIndex((cell) => matchVitalHeaderCell(name, cell.text, deps) !== null);
      if (index >= 0) columns.set(name, { index, unit: matchVitalHeaderCell(name, row.cells[index].text, deps)!.unit });
    }
    if (columns.size >= 2) {
      header = { row, columns };
      continue;
    }
    if (!header) continue;
    if (row.delimiter !== header.row.delimiter) {
      header = null;
      continue;
    }
    // 빈칸으로 나눈 표는 값이 빠지면 칸이 밀리므로 칸 수가 같은 줄만 읽는다.
    if (row.delimiter === 'space' && row.cells.length !== header.row.cells.length) continue;
    const mappedCols = new Set([...header.columns.values()].map((item) => item.index));
    const isRefRow = row.cells.some((cell, idx) => !mappedCols.has(idx) && isReferenceNumericContext(`${cell.text} `, cell.text.length + 1, cell.text.length + 1));
    if (isRefRow) continue;
    const before = readings.length;
    const colOf = (name: Column) => {
      const meta = header?.columns.get(name);
      return meta ? { cell: row.cells[meta.index], unit: meta.unit } : undefined;
    };
    const mmHgOf = (name: 'systolic' | 'diastolic') => {
      const cell = colOf(name)?.cell;
      const value = cell ? stripAbnormalFlags(cell.text).replace(/\s*mmHg$/i, '').trim().match(/^\d{2,3}(?:\.\d+)?$/)?.[0] : undefined;
      return cell && value ? { cell, value } : undefined;
    };
    const bpCol = colOf('BP');
    const bpSpec = specByAnalyte.get('BP');
    const bpEntry = bpCol?.cell && bpSpec ? parseLabCellValue(bpCol.cell, bpSpec, '', deps) : null;
    const [systolic, diastolic] = [mmHgOf('systolic'), mmHgOf('diastolic')];
    if (bpEntry) readings.push({ analyte: 'BP', entry: bpEntry });
    else if (systolic && diastolic) {
      const value = `${deps.normalizeNumberToken(systolic.value)}/${deps.normalizeNumberToken(diastolic.value)}`;
      readings.push({ analyte: 'BP', entry: { raw: `${systolic.value}/${diastolic.value}`, value, comparator: '', unit: '', start: Math.min(systolic.cell.start, diastolic.cell.start), end: Math.max(systolic.cell.end, diastolic.cell.end) } });
    }
    for (const analyte of ['HR', 'RR', 'BT', 'SpO2'] as const) {
      const col = colOf(analyte);
      const spec = specByAnalyte.get(analyte);
      const entry = col?.cell && spec ? parseLabCellValue(col.cell, spec, col.unit, deps) : null;
      if (entry) readings.push({ analyte, entry });
    }
    if (readings.length === before) {
      const hasNonVitalContent = [...mappedCols].some((idx) => {
        const cellText = row.cells[idx]?.text.trim() ?? '';
        return Boolean(cellText) && !PLACEHOLDER_RE.test(cellText) && !unitFromCell(cellText, deps, deps.allExtraUnits);
      });
      if (hasNonVitalContent) header = null;
    }
  }
  return readings;
}
