import type { AnalyteEntry } from './numericEvidence';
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
const PLACEHOLDER_RE = /^[-–—/]+$/;

/** 날짜 없이 시각별로 적은 활력징후 표를 읽는다. 수축기와 이완기 칸이 나뉜 혈압은 같은 줄끼리만 묶는다. */
export function extractVitalReadings(text: string, deps: LabTableDeps): Array<{ analyte: string; entry: AnalyteEntry }> {
  const specByAnalyte = new Map(deps.specs.map((spec) => [spec.analyte, spec]));
  const readings: Array<{ analyte: string; entry: AnalyteEntry }> = [];
  let header: { row: TableRow; columns: Map<Column, number> } | null = null;
  for (const line of splitLinesWithOffsets(text)) {
    const row = parseTableRow(line);
    if (!row) {
      header = null;
      continue;
    }
    if (row.divider) continue;
    const columns = new Map(
      (Object.keys(COLUMNS) as Column[])
        .map((name) => [name, row.cells.findIndex((cell) => COLUMNS[name].test(stripParens(cell.text)))] as const)
        .filter(([, index]) => index >= 0),
    );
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
    const before = readings.length;
    const cellOf = (name: Column) => row.cells[header?.columns.get(name) ?? -1];
    const mmHgOf = (name: 'systolic' | 'diastolic') => {
      const cell = cellOf(name);
      return cell ? stripAbnormalFlags(cell.text).replace(/\s*mmHg$/i, '').trim().match(/^\d{2,3}(?:\.\d+)?$/)?.[0] : undefined;
    };
    const bpCell = cellOf('BP');
    const bpSpec = specByAnalyte.get('BP');
    const bpEntry = bpCell && bpSpec ? parseLabCellValue(bpCell, bpSpec, '', deps) : null;
    const [systolic, diastolic] = [mmHgOf('systolic'), mmHgOf('diastolic')];
    if (bpEntry) readings.push({ analyte: 'BP', entry: bpEntry });
    else if (systolic && diastolic) {
      const value = `${deps.normalizeNumberToken(systolic)}/${deps.normalizeNumberToken(diastolic)}`;
      readings.push({ analyte: 'BP', entry: { raw: `${systolic}/${diastolic}`, value, comparator: '', unit: '', start: line.start, end: line.end } });
    }
    for (const analyte of ['HR', 'RR', 'BT', 'SpO2'] as const) {
      const cell = cellOf(analyte);
      const spec = specByAnalyte.get(analyte);
      const entry = cell && spec ? parseLabCellValue(cell, spec, '', deps) : null;
      if (entry) readings.push({ analyte, entry });
    }
    if (readings.length === before) {
      const hasNonVitalContent = [...header.columns.values()].some((idx) => {
        const cellText = row.cells[idx]?.text.trim() ?? '';
        return Boolean(cellText) && !PLACEHOLDER_RE.test(cellText) && !unitFromCell(cellText, deps, deps.allExtraUnits);
      });
      if (hasNonVitalContent) header = null;
    }
  }
  return readings;
}
