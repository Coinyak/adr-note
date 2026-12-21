import type { MeddraLltRow, MeddraTermRole } from '../types/meddra';
import { isMeddraQualifierFragment } from './meddraEvidence';

export const MEDDRA_ROLE_LABELS: Record<MeddraTermRole, string> = {
  general: '용어',
  diagnosis: '진단명',
  history: '과거력',
  indication: '투여목적',
  suspect_indication: '의심약 투여목적',
  concom_indication: '병용약 투여목적',
  adverse_reaction: '이상반응',
};

export const MEDDRA_REVIEW_ROLE_ORDER: readonly MeddraTermRole[] = [
  'diagnosis',
  'history',
  'suspect_indication',
  'concom_indication',
  'adverse_reaction',
];

export const MEDDRA_MISSING_ORIGINAL = '원문 확인 필요';
export const MEDDRA_MISSING_KO = '한글명 미등록';
export const MEDDRA_MISSING_EN = '영문명 미등록';

export function normalizeMeddraText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().toLowerCase();
}

/** Strips 8-digit code-like numbers from model-provided queries/notes. */
export function stripMeddraCodeTokens(value: string): string {
  return value
    .replace(/(?<![\d-])\d{8}(?![\d-])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Exact evidence check: the quote must literally appear in the given source text. */
export function meddraQuoteInSource(source: string, quote: string): boolean {
  const cleanSource = source.replace(/\r\n?/g, '\n');
  const cleanQuote = quote.replace(/\r\n?/g, '\n').trim();
  return cleanQuote.length > 0 && cleanSource.includes(cleanQuote);
}

export function isEightDigitMeddraCode(value: string | undefined): boolean {
  return /^\d{8}$/.test((value ?? '').trim());
}

/** `한글 LLT명 (8자리 코드)` with one space before the opening parenthesis. */
export function formatMeddraHospitalValue(row: Pick<MeddraLltRow, 'koName' | 'code'>): string | null {
  const ko = (row.koName ?? '').trim();
  const code = (row.code ?? '').trim();
  if (!ko || !isEightDigitMeddraCode(code)) return null;
  return `${ko} (${code})`;
}

export function isMeddraRowCopyReady(row: Pick<MeddraLltRow, 'koName' | 'code'>): boolean {
  return formatMeddraHospitalValue(row) !== null;
}

export function isMeddraRowConfirmed(row: Pick<MeddraLltRow, 'status'>): boolean {
  return row.status === 'confirmed';
}

export interface MeddraBulkCopyPayload {
  text: string;
  included: MeddraLltRow[];
  excludedUnconfirmed: number;
  excludedMissingKo: number;
  excludedTotal: number;
}

export interface MeddraBulkCopySummary {
  unconfirmed: number;
  missingKo: number;
  total: number;
  message: string;
}

function splitBulkEligible(rows: readonly MeddraLltRow[]): {
  eligible: MeddraLltRow[];
  excludedUnconfirmed: number;
  excludedMissingKo: number;
} {
  const eligible: MeddraLltRow[] = [];
  let excludedUnconfirmed = 0;
  let excludedMissingKo = 0;
  for (const row of rows) {
    if (!isMeddraRowConfirmed(row)) {
      excludedUnconfirmed += 1;
      continue;
    }
    if (!isMeddraRowCopyReady(row)) {
      excludedMissingKo += 1;
      continue;
    }
    eligible.push(row);
  }
  return { eligible, excludedUnconfirmed, excludedMissingKo };
}

/** List copy: confirmed `한글명 (코드)` values, one per line. Never includes the original column. */
export function buildMeddraListCopy(rows: readonly MeddraLltRow[]): MeddraBulkCopyPayload {
  const { eligible, excludedUnconfirmed, excludedMissingKo } = splitBulkEligible(rows);
  const lines = eligible
    .map((row) => formatMeddraHospitalValue(row))
    .filter((value): value is string => value !== null);
  return {
    text: lines.join('\n'),
    included: eligible,
    excludedUnconfirmed,
    excludedMissingKo,
    excludedTotal: excludedUnconfirmed + excludedMissingKo,
  };
}

/**
 * Table copy for spreadsheet paste:
 * 구분 \t [대상 약물] \t 한글명 (코드) \t 영문 LLT명
 * The original evidence column is display-only and intentionally excluded.
 */
export function buildMeddraTableCopy(rows: readonly MeddraLltRow[]): MeddraBulkCopyPayload {
  const { eligible, excludedUnconfirmed, excludedMissingKo } = splitBulkEligible(rows);
  const withTargetDrug = eligible.some((row) => Boolean(row.targetDrug?.trim()));
  const header = [
    '구분',
    ...(withTargetDrug ? ['대상 약물'] : []),
    '한글명 (코드)',
    '영문 LLT명',
  ];
  const lines = [
    header.join('\t'),
    ...eligible.map((row) => {
      const value = formatMeddraHospitalValue(row) ?? '';
      const en = (row.enName ?? '').trim() || MEDDRA_MISSING_EN;
      return [
        MEDDRA_ROLE_LABELS[row.role] ?? MEDDRA_ROLE_LABELS.general,
        ...(withTargetDrug ? [(row.targetDrug ?? '').trim()] : []),
        value,
        en,
      ].join('\t');
    }),
  ];
  return {
    text: lines.join('\n'),
    included: eligible,
    excludedUnconfirmed,
    excludedMissingKo,
    excludedTotal: excludedUnconfirmed + excludedMissingKo,
  };
}

export function summarizeMeddraBulkCopyExclusion(
  payload: Pick<MeddraBulkCopyPayload, 'excludedUnconfirmed' | 'excludedMissingKo' | 'excludedTotal'>,
): MeddraBulkCopySummary {
  const parts: string[] = [];
  if (payload.excludedUnconfirmed > 0) parts.push(`미확정 ${payload.excludedUnconfirmed}건`);
  if (payload.excludedMissingKo > 0) parts.push(`한글명 미등록 ${payload.excludedMissingKo}건`);
  return {
    unconfirmed: payload.excludedUnconfirmed,
    missingKo: payload.excludedMissingKo,
    total: payload.excludedTotal,
    message: parts.length > 0 ? `${parts.join(' · ')} 제외` : '',
  };
}

export function meddraRowStatusLabel(row: Pick<MeddraLltRow, 'status'>): string {
  if (row.status === 'unmatched') return '일치 없음';
  if (row.status === 'needs-check') return '확인 필요';
  if (row.status === 'candidate') return '선택 필요';
  return '';
}

export interface MeddraRowMergeKeyParts {
  original: string;
  targetDrug?: string;
  role: MeddraTermRole;
  code?: string;
}

export function meddraRowMergeKey(row: MeddraRowMergeKeyParts): string {
  return [
    row.original.trim(),
    (row.targetDrug ?? '').trim(),
    row.role,
    (row.code ?? '').trim(),
  ].join('\u241f');
}

/**
 * Merges only rows whose original evidence, target drug, role and LLT code are all identical.
 * Distinct originals or roles that resolve to the same code stay separate.
 */
export function dedupeMeddraRows(rows: readonly MeddraLltRow[]): MeddraLltRow[] {
  const byKey = new Map<string, MeddraLltRow>();
  const order: string[] = [];
  for (const row of rows) {
    const key = meddraRowMergeKey(row);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
      order.push(key);
      continue;
    }
    if (existing.status !== 'confirmed' && row.status === 'confirmed') {
      byKey.set(key, row);
    }
  }
  return order.map((key) => byKey.get(key)!);
}

/**
 * Splits a multi-valued diagnosis/indication field into exact phrases while leaving the
 * phrase text untouched. Splits on line breaks, semicolons, middots, spaced slashes/plus
 * and commas outside parentheses.
 */
export function splitMeddraPhrases(value: string): string[] {
  const source = (value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return [];
  const pieces: string[] = [];
  let depth = 0;
  let current = '';
  const flush = () => {
    const clean = current.trim();
    if (clean) pieces.push(clean);
    current = '';
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') depth += 1;
    else if ((ch === ')' || ch === '）' || ch === ']' || ch === '】') && depth > 0) depth -= 1;
    if (depth === 0) {
      if (ch === '\n' || ch === ';' || ch === '；' || ch === '·' || ch === '•') {
        flush();
        continue;
      }
      if (ch === ',' || ch === '，') {
        const rest = source.slice(i + 1);
        const nextChunk = rest.split(/[;,，；·\n]/)[0].trim();
        if (nextChunk && isMeddraQualifierFragment(nextChunk)) {
          current += ch;
          continue;
        }
        flush();
        continue;
      }
      if (ch === '/' || ch === '+') {
        const before = source[i - 1] ?? '';
        const after = source[i + 1] ?? '';
        if (/\s/.test(before) || /\s/.test(after)) {
          flush();
          continue;
        }
      }
    }
    current += ch;
  }
  flush();
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const piece of pieces) {
    const key = normalizeMeddraText(piece);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(piece);
  }
  return unique;
}

export interface MeddraRowGroup {
  role: MeddraTermRole;
  label: string;
  rows: MeddraLltRow[];
}

export function groupMeddraRows(rows: readonly MeddraLltRow[]): MeddraRowGroup[] {
  const groups: MeddraRowGroup[] = [];
  for (const role of MEDDRA_REVIEW_ROLE_ORDER) {
    const roleRows = rows.filter((row) => row.role === role);
    if (roleRows.length === 0) continue;
    groups.push({ role, label: MEDDRA_ROLE_LABELS[role], rows: roleRows });
  }
  const extra = rows.filter((row) => !MEDDRA_REVIEW_ROLE_ORDER.includes(row.role));
  if (extra.length > 0) {
    groups.push({ role: 'general', label: MEDDRA_ROLE_LABELS.general, rows: extra });
  }
  return groups;
}

export function groupKeyForRow(parts: { original: string; role: MeddraTermRole; targetDrug?: string }): string {
  return [parts.original.trim(), parts.role, (parts.targetDrug ?? '').trim()].join('\u241f');
}
