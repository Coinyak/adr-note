import { parseTableRow, splitLinesWithOffsets, type TableRow } from './numericLabTableCells';

const COLUMNS = {
  BP: /^(?:BP(?![a-z])|혈압)/i,
  systolic: /^(?:SBP(?![a-z])|수축기)/i,
  diastolic: /^(?:DBP(?![a-z])|이완기)/i,
  HR: /^(?:(?:HR|PR)(?![a-z])|맥박|심박)/i,
  RR: /^(?:RR(?![a-z])|호흡(?:수|\s*\(|$))/i,
  BT: /^(?:BT(?![a-z])|체온)/i,
  SpO2: /^(?:SpO2(?![a-z])|산소포화도)/i,
} as const;
type Column = keyof typeof COLUMNS;

const NON_VITAL_HEADER_RE = /interval|qrs|qtc|\bms\b/i;
const LEADING_FLAG_RE = /^(?:\((?:H|L|HH|LL)\)|[▲▼↑↓*])\s*/i;
const TRAILING_FLAG_UNIT_RE = /\s*(?:\((?:H|L|HH|LL)\)|(?<=\s)(?:HH|LL|H|L)|[▲▼↑↓*]|mmHg|bpm|회\/(?:min|분)|℃|°C|도|%)+$/i;
const PLACEHOLDER_RE = /^[-–—/]+$/;
const PURE_UNIT_RE = /^\(?(?:mmHg|bpm|회\/(?:min|분)|[℃°C%])\)?$/i;

export interface VitalReading { analyte: string; raw: string; value: string; start: number; end: number }

function cleanVitalCell(text: string): string {
  let value = text.trim().replace(LEADING_FLAG_RE, '');
  let prev = '';
  while (value !== prev) {
    prev = value;
    value = value.replace(TRAILING_FLAG_UNIT_RE, '').trim();
  }
  return value;
}

function parseVitalValue(name: Column, text: string): string | undefined {
  const cleaned = cleanVitalCell(text);
  if (name === 'BP') {
    const match = cleaned.match(/^(\d{2,3})\s*\/\s*(\d{2,3})$/);
    return match ? `${match[1]}/${match[2]}` : undefined;
  }
  const re = name === 'RR' ? /^\d{1,3}(?:\.\d+)?$/ : /^\d{2,3}(?:\.\d+)?$/;
  return cleaned.match(re)?.[0];
}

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
    if (row.divider) continue;
    const columns = new Map(
      (Object.keys(COLUMNS) as Column[])
        .map((name) => [name, row.cells.findIndex((cell) => {
          const cellText = cell.text.trim();
          return !NON_VITAL_HEADER_RE.test(cellText) && COLUMNS[name].test(cellText);
        })] as const)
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
    const at = { start: line.start, end: line.end };
    const before = readings.length;
    const valueOf = (name: Column) => {
      const idx = header?.columns.get(name) ?? -1;
      const cell = row.cells[idx];
      return cell ? parseVitalValue(name, cell.text) : undefined;
    };
    const bp = valueOf('BP');
    const [systolic, diastolic] = [valueOf('systolic'), valueOf('diastolic')];
    if (bp) readings.push({ analyte: 'BP', raw: bp, value: bp, ...at });
    else if (systolic && diastolic) readings.push({ analyte: 'BP', raw: `${systolic}/${diastolic}`, value: `${systolic}/${diastolic}`, ...at });
    for (const analyte of ['HR', 'RR', 'BT', 'SpO2'] as const) {
      const value = valueOf(analyte);
      if (value) readings.push({ analyte, raw: value, value, ...at });
    }
    if (readings.length === before) {
      const hasNonVitalContent = [...header.columns.values()].some((idx) => {
        const cellText = row.cells[idx]?.text.trim() ?? '';
        return Boolean(cellText) && !PLACEHOLDER_RE.test(cellText) && !PURE_UNIT_RE.test(cellText);
      });
      if (hasNonVitalContent) header = null;
    }
  }
  return readings;
}
