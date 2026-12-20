import type { AdrCase } from '../types/adr';
import type {
  MeddraLltRow,
  MeddraReviewExtractionTerm,
} from '../types/meddra';
import type { MeddraStatus } from '../services/tauri/meddra';
import {
  dedupeMeddraRows,
  groupKeyForRow,
  meddraQuoteInSource,
} from '../domain/meddraTable';
import { meddraConfirmationBases, meddraConfirmationBlockReason, meddraEvidenceContextCurrent, meddraTextMentionsDrug, normalizeMeddraEvidenceText } from '../domain/meddraEvidence';
import type { MeddraSearcher } from './meddraAutoMatch';
import { lookupMeddraItemForChat } from './meddraQueryLookup';
import {
  attachMeddraPtTerms,
  buildRowsForExplicitCode,
  buildRowsForLookupItem,
  type MeddraRowBuildContext,
} from './meddraRowBuilder';
import {
  collectReviewMeddraDescriptors,
  hasHangul,
  matchCurrentDrugRows,
  type MeddraReviewDescriptor,
} from './meddraReviewDescriptors';

export { collectReviewMeddraDescriptors };

function rowFromDescriptor(
  descriptor: MeddraReviewDescriptor,
  status: MeddraLltRow['status'],
  code?: string,
  koName?: string,
  enName?: string,
  note?: string,
  ptCode?: string,
  ptTerm?: string,
): MeddraLltRow {
  const original = descriptor.originalMissing ? '원문 확인 필요' : descriptor.original;
  return {
    id: descriptor.id,
    original,
    ...(descriptor.originalMissing ? { originalMissing: true } : {}),
    ...(code ? { code } : {}),
    ...(koName?.trim() ? { koName: koName.trim() } : {}),
    ...(enName?.trim() ? { enName: enName.trim() } : {}),
    ...(ptCode ? { ptCode } : {}),
    ...(ptTerm ? { ptTerm } : {}),
    status,
    role: descriptor.role,
    ...(descriptor.targetDrug ? { targetDrug: descriptor.targetDrug } : {}),
    ...(descriptor.sourceLabel ? { sourceLabel: descriptor.sourceLabel } : {}),
    ...(note ? { note } : {}),
    groupKey: groupKeyForRow({
      original,
      role: descriptor.role,
      targetDrug: descriptor.targetDrug,
    }),
  };
}

function codeOfficialNameMatchesOriginal(original: string, row: Pick<MeddraLltRow, 'koName' | 'enName'>): boolean {
  const bases = meddraConfirmationBases(original);
  const names = [row.koName, row.enName]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map((value) => normalizeMeddraEvidenceText(value));
  if (names.length === 0) return false;
  return bases.some((base) => names.includes(base));
}

function blockedRowStatus(row: MeddraLltRow, reason: string): MeddraLltRow {
  if (row.status !== 'confirmed') return row;
  return { ...row, status: 'needs-check', note: reason };
}

export async function resolveDescriptorRows(
  descriptor: MeddraReviewDescriptor,
  search: MeddraSearcher,
  status: MeddraStatus | null,
  signal?: AbortSignal,
): Promise<MeddraLltRow[]> {
  const dictionaryReady = Boolean(status && status.totalCount > 0);
  const offlineNote = status && status.totalCount === 0 ? 'MedDRA 사전 미임포트' : 'MedDRA 사전 미연결';
  if (!dictionaryReady) {
    if (descriptor.codeHint) {
      const legacyKo = hasHangul(descriptor.legacyKo) ? descriptor.legacyKo?.trim() : undefined;
      const legacyEn = descriptor.legacyEn?.trim() && !hasHangul(descriptor.legacyEn) ? descriptor.legacyEn.trim() : undefined;
      return [
        rowFromDescriptor(
          descriptor,
          'needs-check',
          descriptor.codeHint,
          legacyKo,
          legacyEn,
          offlineNote,
          descriptor.legacyPtCode,
          descriptor.legacyPtTerm,
        ),
      ];
    }
    return [rowFromDescriptor(descriptor, 'unmatched', undefined, undefined, undefined, offlineNote)];
  }
  const context: MeddraRowBuildContext = {
    original: descriptor.originalMissing ? '원문 확인 필요' : descriptor.original,
    role: descriptor.role,
    targetDrug: descriptor.targetDrug,
    sourceLabel: descriptor.sourceLabel,
    idPrefix: descriptor.id,
    search,
    signal,
  };
  const blockedReason = descriptor.originalMissing ? null : meddraConfirmationBlockReason(descriptor.original);
  if (descriptor.codeHint) {
    const originalForRow = descriptor.originalMissing ? '원문 확인 필요' : descriptor.original;
    const built = await buildRowsForExplicitCode(originalForRow, descriptor.codeHint, context);
    const hit = built.find((row) => row.code === descriptor.codeHint);
    if (hit) {
      if (descriptor.originalMissing) {
        return [
          rowFromDescriptor(
            descriptor,
            'needs-check',
            descriptor.codeHint,
            hit.koName,
            hit.enName,
            descriptor.note ?? '원문 확인 필요',
            hit.ptCode,
            hit.ptTerm,
          ),
        ];
      }
      if (codeOfficialNameMatchesOriginal(descriptor.original, hit)) {
        if (!signal?.aborted) {
          const lookupItem = await lookupMeddraItemForChat(descriptor.original, search, signal);
          const byOriginal = buildRowsForLookupItem(lookupItem, context);
          if (byOriginal.length > 1 && byOriginal.every((row) => row.status === 'candidate')) {
            const candidateRows = byOriginal.map((row, index) => ({
              ...row,
              id: `${descriptor.id}:${index}`,
              ...(descriptor.note ? { note: descriptor.note } : {}),
            }));
            return blockedReason
              ? candidateRows.map((row) => blockedRowStatus(row, blockedReason))
              : candidateRows;
          }
        }
        const statusValue: MeddraLltRow['status'] = blockedReason ? 'needs-check' : 'confirmed';
        return [
          rowFromDescriptor(
            descriptor,
            statusValue,
            descriptor.codeHint,
            hit.koName,
            hit.enName,
            blockedReason ?? descriptor.note,
            hit.ptCode,
            hit.ptTerm,
          ),
        ];
      }
    } else {
      const lookupError = built.find((row) => row.status === 'needs-check' && row.note?.includes('조회 실패'));
      if (lookupError) {
        return [
          rowFromDescriptor(
            descriptor,
            'needs-check',
            descriptor.codeHint,
            undefined,
            undefined,
            lookupError.note,
          ),
        ];
      }
      return [
        rowFromDescriptor(
          descriptor,
          'needs-check',
          descriptor.codeHint,
          undefined,
          undefined,
          descriptor.originalMissing
            ? '원문 확인 필요 · 사전에서 확인되지 않은 코드'
            : '사전에서 확인되지 않은 코드 — 확인 필요',
        ),
      ];
    }
  }
  if (signal?.aborted) return [];
  const item = await lookupMeddraItemForChat(descriptor.original, search, signal);
  const built = buildRowsForLookupItem(item, context);
  const rows = built.map((row, index) => ({
    ...row,
    id: built.length > 1 ? `${descriptor.id}:${index}` : descriptor.id,
    ...(descriptor.note ? { note: descriptor.note } : {}),
  }));
  return blockedReason ? rows.map((row) => blockedRowStatus(row, blockedReason)) : rows;
}

function buildStoredReviewRows(
  curCase: AdrCase,
  terms: readonly MeddraReviewExtractionTerm[],
  dictionaryReady: boolean,
  offlineNote?: string,
): MeddraLltRow[] {
  const allSources = [curCase.detail, curCase.rawEmr, curCase.originalDetail]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map((value) => value.replace(/\r\n?/g, '\n'));
  const sourceForLabel = (label?: string): string[] => {
    const raw = label === '상세내용'
      ? curCase.detail
      : label === '원시 EMR'
        ? curCase.rawEmr
        : label === '원본 본문'
          ? curCase.originalDetail
          : '';
    const clean = (raw ?? '').replace(/\r\n?/g, '\n');
    return clean.trim() ? [clean] : allSources;
  };
  const drugNames = [
    ...curCase.suspectRows.map((row) => row.drug),
    ...curCase.concomRows.map((row) => row.drug),
  ].filter((name) => name.trim());
  const rows: MeddraLltRow[] = [];
  terms.forEach((term, index) => {
    if (term.decision === 'exclude' || term.decision === 'context') return;
    const original = term.original?.trim();
    if (!original) return;
    const sources = sourceForLabel(term.sourceLabel);
    if (term.sourceContext) {
      if (!meddraEvidenceContextCurrent(sources, term.sourceContext)) return;
    } else if (!sources.some((source) => meddraQuoteInSource(source, original))) {
      return;
    }
    let role = term.role;
    let targetDrug = term.targetDrug?.trim() || undefined;
    const modelTargetDrug = targetDrug;
    let note = term.note;
    let status: MeddraLltRow['status'] = term.status ?? (term.decision === 'defer' ? 'needs-check' : 'confirmed');
    if (!term.code && status === 'confirmed') status = 'needs-check';
    const blockedReason = meddraConfirmationBlockReason(original);
    if (blockedReason && status === 'confirmed') {
      status = 'needs-check';
      note = note ?? blockedReason;
    }
    if (role === 'indication' || role === 'suspect_indication' || role === 'concom_indication') {
      if (!targetDrug) {
        role = 'suspect_indication';
        targetDrug = '대상 약물 확인 필요';
        status = 'needs-check';
        note = note || '대상 약물 확인 필요';
      } else {
        const evidenceText = `${original} ${term.sourceContext ?? ''}`;
        const grounded = meddraTextMentionsDrug(evidenceText, modelTargetDrug ?? targetDrug, drugNames);
        const matches = matchCurrentDrugRows(curCase, targetDrug);
        if (matches.length === 0) return;
        if (matches.length === 1) {
          role = matches[0].table === 'suspect' ? 'suspect_indication' : 'concom_indication';
          targetDrug = matches[0].drug;
          if (!grounded) {
            status = 'needs-check';
            note = note || '대상 약물 근거 확인 필요';
          }
        } else {
          role = 'suspect_indication';
          status = 'needs-check';
          note = note || '대상 약물 확인 필요';
        }
      }
    }
    if (term.decision === 'defer' && status === 'confirmed') status = 'needs-check';
    if (!dictionaryReady && status === 'confirmed') {
      status = 'needs-check';
      note = note || offlineNote || 'MedDRA 사전 미연결';
    }
    const row: MeddraLltRow = {
      id: `stored:${index}`,
      original,
      ...(term.code ? { code: term.code } : {}),
      ...(term.koName?.trim() ? { koName: term.koName.trim() } : {}),
      ...(term.enName?.trim() ? { enName: term.enName.trim() } : {}),
      ...(term.ptCode ? { ptCode: term.ptCode } : {}),
      ...(term.ptTerm ? { ptTerm: term.ptTerm } : {}),
      status,
      role,
      ...(targetDrug ? { targetDrug } : {}),
      ...(term.sourceLabel ? { sourceLabel: term.sourceLabel } : {}),
      ...(note ? { note } : {}),
      groupKey: groupKeyForRow({ original, role, targetDrug }),
    };
    rows.push(row);
  });
  return rows;
}

async function revalidateStoredRows(
  rows: MeddraLltRow[],
  search: MeddraSearcher,
  signal?: AbortSignal,
): Promise<MeddraLltRow[]> {
  const codes = Array.from(new Set(
    rows.filter((row) => row.status === 'confirmed' && row.code).map((row) => row.code as string),
  ));
  if (codes.length === 0) return rows;
  const infoByCode = new Map<string, { ko?: string; en?: string; found: boolean }>();
  for (const code of codes) {
    if (signal?.aborted) break;
    const hits = (await search(code).catch(() => null)) ?? [];
    const same = hits.filter((row) => row.code === code);
    if (same.length === 0) {
      infoByCode.set(code, { found: false });
      continue;
    }
    const koRow = same.find((row) => row.lang.toLowerCase() === 'ko' || hasHangul(row.term));
    const enRow = same.find((row) => row !== koRow && (row.lang.toLowerCase() === 'en' || !hasHangul(row.term)));
    infoByCode.set(code, {
      found: true,
      ko: koRow?.term.trim() || undefined,
      en: enRow?.term.trim() || undefined,
    });
  }
  return rows.map((row) => {
    if (row.status !== 'confirmed' || !row.code) return row;
    const info = infoByCode.get(row.code);
    if (!info) return row;
    if (!info.found) {
      const { koName: _ko, enName: _en, ...rest } = row;
      return { ...rest, status: 'needs-check', note: '사전에서 확인되지 않은 코드 — 확인 필요' };
    }
    const { koName: _oldKo, enName: _oldEn, ...rest } = row;
    return {
      ...rest,
      ...(info.ko ? { koName: info.ko } : {}),
      ...(info.en ? { enName: info.en } : {}),
    };
  });
}

export interface ReviewMeddraRowsResult {
  rows: MeddraLltRow[];
  applyTargets: Map<string, { term: string; code: string; rowIdx?: number }>;
  loading: boolean;
}

/**
 * Builds current review rows: stored model evidence filtered by current text/drugs plus
 * structured field rows resolved against the local dictionary (no AI calls).
 */
export async function buildReviewMeddraRows(args: {
  curCase: AdrCase;
  descriptors: readonly MeddraReviewDescriptor[];
  search: MeddraSearcher;
  status: MeddraStatus | null;
  signal?: AbortSignal;
}): Promise<ReviewMeddraRowsResult> {
  const { curCase, descriptors, search, status, signal } = args;
  const dictionaryReady = Boolean(status && status.totalCount > 0);
  const offlineNote = status && status.totalCount === 0 ? 'MedDRA 사전 미임포트' : 'MedDRA 사전 미연결';
  const structuredRows: MeddraLltRow[] = [];
  const applyTargets = new Map<string, { term: string; code: string; rowIdx?: number }>();
  for (const descriptor of descriptors) {
    if (signal?.aborted) break;
    const rows = await resolveDescriptorRows(descriptor, search, status, signal);
    for (const row of rows) {
      structuredRows.push(row);
      if (descriptor.applyTarget && row.code) {
        const code = row.code;
        applyTargets.set(row.id, {
          term: row.koName || descriptor.applyTarget.term,
          code,
          ...(descriptor.applyTarget.rowIdx !== undefined ? { rowIdx: descriptor.applyTarget.rowIdx } : {}),
        });
      }
    }
  }
  const storedBase = buildStoredReviewRows(curCase, curCase.meddraReviewTerms ?? [], dictionaryReady, offlineNote);
  const storedRows = dictionaryReady
    ? await revalidateStoredRows(storedBase, search, signal)
    : storedBase;
  const combined = dedupeMeddraRows([...structuredRows, ...storedRows]);
  if (signal?.aborted) return { rows: [], applyTargets, loading: false };
  const enriched = await attachMeddraPtTerms(combined, search, signal);
  return { rows: enriched, applyTargets, loading: false };
}

/** Synchronous fallback used when the desktop dictionary backend is not available (web preview). */
export function buildReviewMeddraRowsWithoutDictionary(curCase: AdrCase): ReviewMeddraRowsResult {
  const descriptors = collectReviewMeddraDescriptors(curCase);
  const rows: MeddraLltRow[] = [];
  const applyTargets = new Map<string, { term: string; code: string; rowIdx?: number }>();
  for (const descriptor of descriptors) {
    if (descriptor.codeHint) {
      const legacyKo = hasHangul(descriptor.legacyKo) ? descriptor.legacyKo?.trim() : undefined;
      const legacyEn = descriptor.legacyEn?.trim() && !hasHangul(descriptor.legacyEn) ? descriptor.legacyEn.trim() : undefined;
      const row = rowFromDescriptor(
        descriptor,
        'needs-check',
        descriptor.codeHint,
        legacyKo,
        legacyEn,
        'MedDRA 사전 미연결',
        descriptor.legacyPtCode,
        descriptor.legacyPtTerm,
      );
      rows.push(row);
      if (descriptor.applyTarget && row.code) {
        applyTargets.set(row.id, {
          term: row.koName || descriptor.applyTarget.term,
          code: row.code,
          ...(descriptor.applyTarget.rowIdx !== undefined ? { rowIdx: descriptor.applyTarget.rowIdx } : {}),
        });
      }
    } else {
      rows.push(rowFromDescriptor(descriptor, 'unmatched', undefined, undefined, undefined, 'MedDRA 사전 미연결'));
    }
  }
  const stored = buildStoredReviewRows(curCase, curCase.meddraReviewTerms ?? [], false, 'MedDRA 사전 미연결');
  return { rows: dedupeMeddraRows([...rows, ...stored]), applyTargets, loading: false };
}
