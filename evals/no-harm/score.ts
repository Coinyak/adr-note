import type { AdrCase } from '../../src/types/adr';

/** 기대값은 정규식이다. 빈 문자열이면 비어 있어야 맞다. */
export interface NoHarmChart {
  id: string;
  title: string;
  source: string;
  expected: {
    suspect: Record<string, string>;
    adr: Record<string, string>;
    adrRows?: Array<Record<string, string>>;
    concom: string[];
    concomRows?: Array<Record<string, string>>;
    notConcom?: string[];
    who?: string;
  };
}
type Row = Record<string, unknown>;
export type Tables = { suspectRows?: unknown; concomRows?: unknown; adrRows?: unknown };

const rowsOf = (rows: unknown) => (Array.isArray(rows) ? rows : []) as Row[];
const matches = (value: unknown, expected: string, field?: string) => {
  const text = String(value ?? '');
  if (!expected) return !text.trim();
  // '중대' 기대 패턴이 '비중대'에 부분 매칭되는 오판 방지.
  if (field === 'sae' && /중대/.test(expected) && !expected.includes('비중대') && !expected.startsWith('^')) {
    return new RegExp(expected, 'i').test(text) && !/비중대/.test(text);
  }
  return new RegExp(expected, 'i').test(text);
};

const rowMatchesAll = (row: Row, expected: Record<string, string>) =>
  Object.entries(expected).every(([field, pattern]) => matches(row[field], pattern, field));

/**
 * 동일 행에서 기대 필드 전체가 일치하는 행을 우선 찾고, 없으면 기준 키가 맞는 첫 행을 반환해
 * 어느 필드가 어긋났는지 칸별 진단할 수 있게 한다(서로 다른 행의 필드를 섞어 통과시키지 않음).
 */
function pickTargetRow(rows: Row[], expected: Record<string, string>, keyField: 'drug' | 'term'): Row | undefined {
  const fullMatch = rows.find((row) => rowMatchesAll(row, expected));
  if (fullMatch) return fullMatch;
  const keyPattern = expected[keyField];
  if (keyPattern) return rows.find((row) => matches(row[keyField], keyPattern, keyField));
  return rows.length === 1 ? rows[0] : undefined;
}

/** 칸마다 맞았는지 채점한다. AI의 원래 답과 앱을 거친 결과에 같은 기준을 쓴다. */
export function scoreTables(chart: NoHarmChart, tables: Tables | AdrCase, who = ''): Record<string, boolean> {
  const { suspect, adr, adrRows: expectedAdrRows, concom, concomRows: expectedConcomRows, notConcom = [], who: expectedWho } = chart.expected;
  const suspectRow = pickTargetRow(rowsOf(tables.suspectRows), suspect, 'drug');
  const actualAdrRows = rowsOf(tables.adrRows);
  const adrRow = pickTargetRow(actualAdrRows, adr, 'term');
  const actualConcomRows = rowsOf(tables.concomRows);
  const names = actualConcomRows.map((row) => String(row.drug ?? '').toLowerCase());
  const listed = (drug: string) => names.some((name) => name.includes(drug.toLowerCase()));
  const multiAdrEntries = (expectedAdrRows ?? []).flatMap((spec, idx) => {
    const matched = pickTargetRow(actualAdrRows, spec, 'term');
    return Object.entries(spec).map(([field, pattern]) => [
      `이상반응[${idx}] ${field}`,
      Boolean(matched) && matches(matched![field], pattern, field),
    ] as const);
  });
  const multiConcomEntries = (expectedConcomRows ?? []).flatMap((spec, idx) => {
    const matched = pickTargetRow(actualConcomRows, spec, 'drug');
    return Object.entries(spec).map(([field, pattern]) => [
      `병용약[${idx}] ${field}`,
      Boolean(matched) && matches(matched![field], pattern, field),
    ] as const);
  });
  return {
    ...Object.fromEntries(Object.entries(suspect).map(([field, expected]) => [`의심약 ${field}`, Boolean(suspectRow) && matches(suspectRow![field], expected, field)])),
    ...Object.fromEntries(Object.entries(adr).map(([field, expected]) => [`이상반응 ${field}`, Boolean(adrRow) && matches(adrRow![field], expected, field)])),
    ...Object.fromEntries(multiAdrEntries),
    ...Object.fromEntries(concom.map((drug) => [`병용약 ${drug}`, listed(drug)])),
    ...Object.fromEntries(multiConcomEntries),
    ...(expectedWho ? { 'WHO-UMC 등급': matches(who, `^(?:${expectedWho})\\b`) } : {}),
    ...Object.fromEntries(notConcom.map((drug) => [`병용약 아님 ${drug}`, !listed(drug)])),
  };
}
