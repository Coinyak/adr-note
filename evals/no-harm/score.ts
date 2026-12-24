import type { AdrCase } from '../../src/types/adr';

/** 기대값은 정규식이다. 빈 문자열이면 비어 있어야 맞다. */
export interface NoHarmChart {
  id: string;
  title: string;
  source: string;
  expected: { suspect: Record<string, string>; adr: Record<string, string>; concom: string[]; notConcom?: string[]; who?: string };
}
type Row = Record<string, unknown>;
export type Tables = { suspectRows?: unknown; concomRows?: unknown; adrRows?: unknown };

const rowsOf = (rows: unknown) => (Array.isArray(rows) ? rows : []) as Row[];
const matches = (value: unknown, expected: string) => (
  expected ? new RegExp(expected, 'i').test(String(value ?? '')) : !String(value ?? '').trim());

/** 칸마다 맞았는지 채점한다. AI의 원래 답과 앱을 거친 결과에 같은 기준을 쓴다. */
export function scoreTables(chart: NoHarmChart, tables: Tables | AdrCase, who = ''): Record<string, boolean> {
  const { suspect, adr, concom, notConcom = [], who: expectedWho } = chart.expected;
  const suspectRow = rowsOf(tables.suspectRows).find((row) => matches(row.drug, suspect.drug));
  const names = rowsOf(tables.concomRows).map((row) => String(row.drug ?? '').toLowerCase());
  const listed = (drug: string) => names.some((name) => name.includes(drug.toLowerCase()));
  return {
    ...Object.fromEntries(Object.entries(suspect).map(([field, expected]) => [`의심약 ${field}`, Boolean(suspectRow) && matches(suspectRow![field], expected)])),
    ...Object.fromEntries(Object.entries(adr).map(([field, expected]) => [`이상반응 ${field}`, rowsOf(tables.adrRows).some((row) => matches(row[field], expected))])),
    ...Object.fromEntries(concom.map((drug) => [`병용약 ${drug}`, listed(drug)])),
    ...(expectedWho ? { 'WHO-UMC 등급': matches(who, `^(?:${expectedWho})\\b`) } : {}),
    ...Object.fromEntries(notConcom.map((drug) => [`병용약 아님 ${drug}`, !listed(drug)])),
  };
}
