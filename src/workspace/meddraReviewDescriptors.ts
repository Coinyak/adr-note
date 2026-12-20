import type { AdrCase } from '../types/adr';
import type { MeddraTermRole } from '../types/meddra';
import { normalizeMeddraText, splitMeddraPhrases } from '../domain/meddraTable';

const EIGHT_DIGIT_RE = /(?<![\d-])(\d{8})(?![\d-])/;

function extractEightDigitCode(value: string | undefined): string | undefined {
  const match = (value ?? '').match(EIGHT_DIGIT_RE);
  return match?.[1];
}

function normalizeDrugName(value: string): string {
  return normalizeMeddraText(value).replace(/[()[\],]/g, ' ').replace(/\s+/g, ' ').trim();
}

function drugMatches(mention: string, drugName: string): boolean {
  const a = normalizeDrugName(mention);
  const b = normalizeDrugName(drugName);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 2 && b.includes(a)) return true;
  return b.length >= 2 && a.includes(b);
}

interface DrugRowMatch {
  table: 'suspect' | 'concom';
  index: number;
  drug: string;
}

export function matchCurrentDrugRows(curCase: AdrCase, mention: string): DrugRowMatch[] {
  const normalizedMention = normalizeDrugName(mention);
  if (!normalizedMention) return [];
  const matches: DrugRowMatch[] = [];
  curCase.suspectRows.forEach((row, index) => {
    if (row.drug.trim() && drugMatches(mention, row.drug)) {
      matches.push({ table: 'suspect', index, drug: row.drug.trim() });
    }
  });
  curCase.concomRows.forEach((row, index) => {
    if (row.drug.trim() && drugMatches(mention, row.drug)) {
      matches.push({ table: 'concom', index, drug: row.drug.trim() });
    }
  });
  return matches;
}

export interface MeddraReviewDescriptor {
  id: string;
  original: string;
  role: MeddraTermRole;
  targetDrug?: string;
  sourceLabel?: string;
  codeHint?: string;
  legacyKo?: string;
  legacyEn?: string;
  legacyPtCode?: string;
  legacyPtTerm?: string;
  originalMissing?: boolean;
  legacyStatus?: 'confirmed';
  adrRowIdx?: number;
  applyTarget?: { term: string; code: string; rowIdx?: number };
  note?: string;
}

function findCaseMeddraTag(curCase: AdrCase, code: string) {
  return curCase.meddra.find((tag) => tag.code.trim() === code && tag.source !== 'auto');
}

export function hasHangul(value: string | undefined): boolean {
  return Boolean(value && /[가-힣]/.test(value));
}

function legacyNames(curCase: AdrCase, code: string, label?: string): { ko?: string; en?: string } {
  const tag = findCaseMeddraTag(curCase, code);
  const ko = tag?.ko?.trim() || (hasHangul(label) ? label?.trim() : '') || undefined;
  const tagEn = tag?.en?.trim();
  const en = tagEn && tagEn !== ko ? tagEn : undefined;
  return { ko, en };
}

/**
 * Collects the deterministic review rows from current structured fields and legacy tags.
 * The original column is always the exact field phrase (or '원문 확인 필요' for old tags).
 */
export function collectReviewMeddraDescriptors(curCase: AdrCase): MeddraReviewDescriptor[] {
  const descriptors: MeddraReviewDescriptor[] = [];
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}:${counter++}`;

  for (const phrase of splitMeddraPhrases(curCase.dx)) {
    descriptors.push({
      id: nextId('dx'),
      original: phrase,
      role: 'diagnosis',
      sourceLabel: '진단 필드',
    });
  }

  curCase.suspectRows.forEach((row) => {
    const drug = row.drug.trim();
    if (!drug) return;
    const phrases = splitMeddraPhrases(row.indication);
    const code = phrases.length === 1 ? extractEightDigitCode(row.meddraCode) : undefined;
    for (const phrase of phrases) {
      descriptors.push({
        id: nextId('suspect'),
        original: phrase,
        role: 'suspect_indication',
        targetDrug: drug,
        sourceLabel: '의심약 투여목적',
        ...(code ? { codeHint: code } : {}),
      });
    }
  });

  curCase.concomRows.forEach((row) => {
    const drug = row.drug.trim();
    if (!drug) return;
    const phrases = splitMeddraPhrases(row.indication);
    const code = phrases.length === 1 ? extractEightDigitCode(row.meddraCode) : undefined;
    for (const phrase of phrases) {
      descriptors.push({
        id: nextId('concom'),
        original: phrase,
        role: 'concom_indication',
        targetDrug: drug,
        sourceLabel: '병용약 투여목적',
        ...(code ? { codeHint: code } : {}),
      });
    }
  });

  const adrCodes = new Set<string>();
  curCase.adrRows.forEach((row, index) => {
    const term = row.term.trim();
    const code = extractEightDigitCode(row.meddra);
    if (code) adrCodes.add(code);
    if (!term) return;
    const labelKo = hasHangul(row.meddraLabel) ? row.meddraLabel?.trim() : undefined;
    const applyTerm = labelKo || term;
    descriptors.push({
      id: nextId('adr'),
      original: term,
      role: 'adverse_reaction',
      sourceLabel: '이상반응 표',
      ...(code ? { codeHint: code } : {}),
      adrRowIdx: index,
      ...(code ? { applyTarget: { term: applyTerm, code, rowIdx: index } } : {}),
    });
  });

  curCase.meddra.forEach((tag) => {
    if (tag.source === 'auto') return;
    const code = tag.code.trim();
    if (!code) return;
    if (adrCodes.has(code)) {
      const existing = descriptors.find((item) => item.role === 'adverse_reaction' && item.codeHint === code);
      if (existing && !existing.applyTarget) {
        existing.applyTarget = { term: tag.ko.trim() || existing.original, code, rowIdx: existing.adrRowIdx };
      }
      return;
    }
    adrCodes.add(code);
    const names = legacyNames(curCase, code);
    descriptors.push({
      id: nextId('legacy'),
      original: '',
      originalMissing: true,
      role: 'adverse_reaction',
      sourceLabel: '저장된 MedDRA 태그',
      codeHint: code,
      legacyKo: hasHangul(tag.ko) ? names.ko : undefined,
      legacyEn: names.en,
      applyTarget: { term: names.ko || tag.ko.trim() || code, code },
    });
  });

  for (const proposal of curCase.pendingProposals ?? []) {
    if (proposal.kind !== 'adr' || proposal.rejected) continue;
    const rows = Array.isArray(proposal.payload.adrRows) ? proposal.payload.adrRows : [];
    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as { term?: string; meddra?: string; meddraLabel?: string };
      const term = (row.term ?? '').trim();
      if (!term) continue;
      const code = extractEightDigitCode(row.meddra);
      descriptors.push({
        id: nextId('adr_prop'),
        original: term,
        role: 'adverse_reaction',
        sourceLabel: '이상반응 제안',
        ...(code
          ? {
              codeHint: code,
              applyTarget: { term: row.meddraLabel?.trim() || term, code },
            }
          : {}),
      });
    }
  }

  return descriptors;
}
