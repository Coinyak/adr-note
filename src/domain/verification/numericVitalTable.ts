import { parseTableRow, splitLinesWithOffsets, type TableRow } from './numericLabTableCells';

const COLUMNS = {
  systolic: /^(?:SBP|수축기)/i,
  diastolic: /^(?:DBP|이완기)/i,
  HR: /^(?:HR|PR|맥박|심박)/i,
  RR: /^(?:RR|호흡)/i,
  BT: /^(?:BT|체온)/i,
  SpO2: /^(?:SpO2|산소포화도)/i,
} as const;
type Column = keyof typeof COLUMNS;

export interface VitalReading { analyte: string; raw: string; value: string; start: number; end: number }

/** 날짜 없이 시각별로 적은 활력징후 표를 읽는다. 수축기와 이완기 칸이 나뉜 혈압은 같은 줄끼리만 묶는다. */
export function extractVitalReadings(text: string): VitalReading[] {
  const readings: VitalReading[] = [];
  let header: { row: TableRow; columns: Map<Column, number> } | null = null;
  for (const line of splitLinesWithOffsets(text)) {
    const row = parseTableRow(line);
    if (!row) {
      header = null;
      continue;
    }
    const columns = new Map((Object.keys(COLUMNS) as Column[]).map((name) => [name, row.cells.findIndex((cell) => COLUMNS[name].test(cell.text.trim()))] as const).filter(([, index]) => index >= 0));
    if (columns.size >= 2) {
      header = { row, columns };
      continue;
    }
    // 빈칸으로 나눈 표는 값이 빠지면 칸이 밀리므로 칸 수가 같은 줄만 읽는다.
    if (!header || row.delimiter !== header.row.delimiter || (row.delimiter === 'space' && row.cells.length !== header.row.cells.length)) continue;
    const at = { start: line.start, end: line.end };
    const valueOf = (name: Column) => row.cells[header?.columns.get(name) ?? -1]?.text.trim().match(/^\d{2,3}(?:\.\d+)?$/)?.[0];
    const [systolic, diastolic] = [valueOf('systolic'), valueOf('diastolic')];
    if (systolic && diastolic) readings.push({ analyte: 'BP', raw: `${systolic}/${diastolic}`, value: `${systolic}/${diastolic}`, ...at });
    for (const analyte of ['HR', 'RR', 'BT', 'SpO2'] as const) {
      const value = valueOf(analyte);
      if (value) readings.push({ analyte, raw: value, value, ...at });
    }
  }
  return readings;
}
