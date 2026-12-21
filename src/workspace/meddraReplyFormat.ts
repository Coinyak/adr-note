import type { MeddraChatTable, MeddraLltRow } from '../types/meddra';
import { MEDDRA_MISSING_EN, MEDDRA_MISSING_KO, formatMeddraHospitalValue } from '../domain/meddraTable';

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function formatMeddraKoreanCell(row: MeddraLltRow): string {
  const hospital = formatMeddraHospitalValue(row);
  if (hospital) return hospital;
  if (row.koName?.trim()) return row.koName.trim();
  if (row.code) return `${MEDDRA_MISSING_KO} (${row.code})`;
  if (row.status === 'unmatched') return row.note?.trim() || '일치 없음';
  if (row.status === 'needs-check') return row.note?.trim() || '확인 필요';
  return MEDDRA_MISSING_KO;
}

export function formatMeddraEnglishCell(row: MeddraLltRow): string {
  if (row.enName?.trim()) return row.enName.trim();
  if (row.code) return MEDDRA_MISSING_EN;
  return '—';
}

/** Markdown table used in the stored reply text; the UI renders the structured rows directly. */
export function buildMeddraRowsMarkdownTable(rows: readonly MeddraLltRow[]): string {
  const header = '| 원문 | 한글 LLT명 (코드) | 영문 LLT명 |';
  const separator = '| --- | --- | --- |';
  const lines = rows.map(
    (row) =>
      `| ${escapeTableCell(row.original)} | ${escapeTableCell(formatMeddraKoreanCell(row))} | ${escapeTableCell(formatMeddraEnglishCell(row))} |`,
  );
  return [header, separator, ...lines].join('\n');
}

export function buildMeddraChatReplyText(args: {
  title: string;
  rows: readonly MeddraLltRow[];
  footer: string;
  notes?: readonly string[];
}): string {
  const parts: string[] = [args.title];
  if (args.rows.length > 0) {
    parts.push('', buildMeddraRowsMarkdownTable(args.rows));
  }
  for (const note of args.notes ?? []) {
    if (note.trim()) parts.push('', note.trim());
  }
  if (args.footer) parts.push('', args.footer);
  return parts.join('\n');
}

export function buildMeddraChatTable(args: {
  title: string;
  rows: MeddraLltRow[];
  footer: string;
  notes?: string[];
}): MeddraChatTable {
  return {
    title: args.title,
    footer: args.footer,
    ...(args.notes?.length ? { notes: args.notes } : {}),
    rows: args.rows,
  };
}
