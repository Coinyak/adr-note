import type { AdrRow, ConcomRow, SuspectRow } from '../../types/adr';
import type { EmrSpan } from '../../types/emrIndex';
import type { RowWithSpans, VerificationViolation } from '../../domain/verification/types';
import { rowHasSpanQuote, rowSpanSignature } from '../../domain/verification/spanGuard';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { normalizedDatesIn } from '../../domain/verification/numericDates';
import { hasDirectOwnedDoseFact } from '../../domain/verification/numericDosing';
import { drugKeyForRow, hasConflictingDosageForm } from '../../domain/verification/numericEvidence';
import { extractAnalyteEntries, formatAnalyteEntry } from '../../domain/verification/numericAnalytes';
import { combineDateAndClock } from '../../domain/temporalCompare';
import { normalizeModelText, readRowCells } from '../../utils/adrResponseParser';
import { isPlaceholderText } from '../../utils/casePlaceholder';
import { splitClock } from './eventTimeline';
import { MAX_REPAIR_VIOLATIONS } from './targetedRepair';
import type { StepAExtraction, StepAPairLink } from './longEmrPipelineSupport';

type TableName = 'adrRows' | 'suspectRows' | 'concomRows';
type TableKind = 'adr' | 'suspect' | 'concom';
type AnyRow = AdrRow | SuspectRow | ConcomRow;
type RowRecord = Record<string, unknown>;

const TABLE_META: ReadonlyArray<{ name: TableName; kind: TableKind; prefix: string; keyField: 'term' | 'drug'; clockField: 'timeNote' | 'startTime' }> = [
  { name: 'adrRows', kind: 'adr', prefix: 'adr', keyField: 'term', clockField: 'timeNote' },
  { name: 'suspectRows', kind: 'suspect', prefix: 'sus', keyField: 'drug', clockField: 'startTime' },
  { name: 'concomRows', kind: 'concom', prefix: 'con', keyField: 'drug', clockField: 'startTime' },
];

const RECOGNIZED_PATCH_KEYS = new Set([
  'patient', 'adrRows', 'suspectRows', 'concomRows',
  'pairEvals', 'meddraTerms', 'clinicalReasoning', 'questions', 'clearedCells',
]);

const ROW_STRING_FIELDS: Record<TableName, ReadonlySet<string>> = {
  adrRows: new Set(['term', 'meddra', 'startDate', 'endDate', 'endTime', 'timeNote', 'outcome', 'sae', 'action']),
  suspectRows: new Set(['drug', 'kpicQuery', 'dose', 'doseNote', 'freq', 'interval', 'startDate', 'startTime', 'endDate', 'endTime', 'indication', 'meddraCode', 'action', 'rechallenge', 'lot']),
  concomRows: new Set(['drug', 'kpicQuery', 'dose', 'doseNote', 'freq', 'interval', 'startDate', 'startTime', 'endDate', 'endTime', 'indication', 'meddraCode', 'action', 'note']),
};

interface AppendEvidenceTarget {
  reason: 'dosage' | 'analyte';
  field: string;
  value: string;
  analyte?: string;
}

interface TargetRule {
  wholeRow: boolean;
  canDelete: boolean;
  allowedFields: Set<string>;
  appendEvidenceTargets: AppendEvidenceTarget[];
}

const fullIsoDate = (raw: unknown): string => normalizedDatesIn(String(raw ?? ''))[0] ?? '';

const LINE_CLOCK_RE = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!\d)/g;

/** 실제 일치하는 인용 줄만 반환한다(스팬 내 다른 줄 날짜·시각으로 상쇄 금지). */
function citedLineText(spanExcerpt: string, quote: string): string {
  const idx = spanExcerpt.indexOf(quote);
  if (idx < 0) return '';
  const lineStart = spanExcerpt.lastIndexOf('\n', idx - 1) + 1;
  const endIdx = idx + quote.length;
  const lineEndRaw = spanExcerpt.indexOf('\n', endIdx);
  const lineEnd = lineEndRaw < 0 ? spanExcerpt.length : lineEndRaw;
  return spanExcerpt.slice(lineStart, lineEnd);
}

function lineClocksIn(line: string): string[] {
  return [...line.matchAll(LINE_CLOCK_RE)].map((m) => `${m[1].padStart(2, '0')}:${m[2]}`);
}

function hasExplicitDateConflict(
  prevRow: RowRecord,
  spanExcerpt: string,
  quote: string,
  otherRoundDates: ReadonlySet<string>,
  meta: (typeof TABLE_META)[number],
): boolean {
  const line = citedLineText(spanExcerpt, quote);
  const lineDates = normalizedDatesIn(line);
  if (lineDates.length === 0) return false;
  const rowStart = fullIsoDate(prevRow.startDate);
  const rowEnd = fullIsoDate(prevRow.endDate);
  if (!rowStart && !rowEnd) return false;
  if (rowStart && rowEnd && !lineDates.some((d) => d >= rowStart && d <= rowEnd)) return true;
  if (rowStart && !rowEnd && lineDates.every((d) => d < rowStart || (d !== rowStart && otherRoundDates.has(d)))) return true;
  if (!rowStart && rowEnd && lineDates.every((d) => d > rowEnd)) return true;
  if (rowStart && lineDates.includes(rowStart)) {
    const rowStartDt = combineDateAndClock(String(prevRow.startDate ?? ''), String(prevRow[meta.clockField] ?? ''), meta.kind === 'adr' ? 'onset' : 'admin');
    const rowClock = lineClocksIn(rowStartDt)[0] ?? '';
    const lineClocks = lineClocksIn(line);
    if (rowClock && lineClocks.length > 0 && !lineClocks.includes(rowClock)) return true;
  }
  return false;
}

function quoteProvesAnalyteTarget(quote: string, analyte: string, targetValue: string): boolean {
  const entries = extractAnalyteEntries(quote).get(analyte) ?? [];
  if (entries.length === 0 || !targetValue.trim()) return false;
  const expected = targetValue.trim().toLowerCase().replace(/\/mm3$/i, '/ul').replace(/iu\/l$/i, 'u/l');
  const expectedNum = expected.match(/^-?\d+(?:\.\d+)?$/)?.[0];
  return entries.some((entry) => {
    const formatted = formatAnalyteEntry(entry).toLowerCase();
    return formatted === expected || (Boolean(expectedNum) && String(entry.value) === expectedNum);
  });
}

function collectAppendableEvidenceRefs(params: {
  rawRefs: unknown[];
  prevRow: RowRecord;
  nextRow: RowRecord;
  meta: (typeof TABLE_META)[number];
  targets: readonly AppendEvidenceTarget[];
  spans: readonly EmrSpan[];
  allDrugs: readonly string[];
  otherRoundDates: ReadonlySet<string>;
}): unknown[] {
  const rowDrug = params.meta.kind === 'adr' ? '' : String(params.nextRow[params.meta.keyField] ?? params.prevRow[params.meta.keyField] ?? '').trim();
  const prevRefs = Array.isArray(params.prevRow.evidenceSpans) ? params.prevRow.evidenceSpans : [];
  const seen = new Set(prevRefs.map((ref) => {
    const r = asPlainObject(ref);
    return `${String(r?.spanId ?? '').trim()}|${String(r?.quote ?? '').trim()}`;
  }));
  const spanById = new Map(params.spans.map((span) => [span.spanId, span]));
  const rawValidRefs = params.rawRefs
    .map(asPlainObject)
    .filter((ref): ref is RowRecord => Boolean(ref));
  const appended: unknown[] = [];
  for (const r of rawValidRefs) {
    const spanId = String(r.spanId ?? '').trim();
    const quote = String(r.quote ?? '').trim();
    const span = spanById.get(spanId);
    if (!span || !quote || !span.rawExcerpt.includes(quote)) continue;
    const dedupeKey = `${spanId}|${quote}`;
    if (seen.has(dedupeKey)) continue;
    if (hasExplicitDateConflict(params.prevRow, span.rawExcerpt, quote, params.otherRoundDates, params.meta)) continue;
    // 인용문 자체 안에서 해당 약·교정된 용량 또는 검사값 대상을 직접 입증해야 한다.
    const directlyProvesTarget = params.targets.some((target) => {
      if (target.reason === 'analyte') {
        return Boolean(target.analyte) && quoteProvesAnalyteTarget(quote, target.analyte!, target.value);
      }
      if (!rowDrug) return false;
      const patchedValue = String(params.nextRow[target.field] ?? '').trim();
      const effectiveValue = patchedValue && patchedValue !== String(params.prevRow[target.field] ?? '').trim()
        ? patchedValue
        : target.value;
      return hasDirectOwnedDoseFact(quote, effectiveValue, rowDrug, params.allDrugs);
    });
    if (!directlyProvesTarget) continue;
    seen.add(dedupeKey);
    appended.push({ spanId, quote });
  }
  return appended;
}

const asPlainObject = (value: unknown): RowRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RowRecord : null;

const exactRowKey = (raw: unknown): string => normalizeModelText(String(raw ?? '').trim()).replace(/\s+/g, ' ').toLowerCase();

const normRowKey = (kind: TableKind, raw: unknown): string => {
  const text = normalizeModelText(String(raw ?? '').trim());
  if (!text) return '';
  return kind === 'adr' ? text.toLowerCase() : drugKeyForRow(text);
};

function kindToTableName(kind: unknown): TableName | null {
  if (kind === 'adr' || kind === 'adrRows') return 'adrRows';
  if (kind === 'suspect' || kind === 'suspectRows') return 'suspectRows';
  if (kind === 'concom' || kind === 'concomRows') return 'concomRows';
  return null;
}

/** 수리 프롬프트에만 넣을 임시 `_rowId` 부여 사본(원본 행 객체는 건드리지 않음). */
export function attachRepairRowIds(rows: Pick<StepAExtraction, 'adrRows' | 'suspectRows' | 'concomRows'>): {
  adrRows: RowRecord[];
  suspectRows: RowRecord[];
  concomRows: RowRecord[];
} {
  return {
    adrRows: rows.adrRows.map((row, idx) => ({ _rowId: `adr_${idx}`, ...(row as unknown as RowRecord) })),
    suspectRows: rows.suspectRows.map((row, idx) => ({ _rowId: `sus_${idx}`, ...(row as unknown as RowRecord) })),
    concomRows: rows.concomRows.map((row, idx) => ({ _rowId: `con_${idx}`, ...(row as unknown as RowRecord) })),
  };
}

function buildTargetRules(
  initialRows: StepAExtraction,
  violations: readonly VerificationViolation[],
): Map<TableName, Map<string, TargetRule>> {
  const instructed = violations.filter((item) => item.severity === 'error').slice(0, MAX_REPAIR_VIOLATIONS);
  const rulesByTable = new Map<TableName, Map<string, TargetRule>>();
  const ensureRule = (tableName: TableName, rowId: string): TargetRule => {
    if (!rulesByTable.has(tableName)) rulesByTable.set(tableName, new Map());
    const tableMap = rulesByTable.get(tableName)!;
    if (!tableMap.has(rowId)) tableMap.set(rowId, { wholeRow: false, canDelete: false, allowedFields: new Set(), appendEvidenceTargets: [] });
    return tableMap.get(rowId)!;
  };
  for (const violation of instructed) {
    const details = violation.details ?? {};
    const rowKey = String(details.rowKey ?? violation.rowKey ?? '').trim();
    const rowIndex = typeof details.rowIndex === 'number' ? details.rowIndex : undefined;
    const field = typeof details.field === 'string' ? details.field.trim() : '';
    const isV1 = violation.code === 'V1';
    const explicitTable = kindToTableName(details.kind);
    const tablesToScan = explicitTable
      ? TABLE_META.filter((item) => item.name === explicitTable)
      : TABLE_META;
    for (const meta of tablesToScan) {
      const rows = initialRows[meta.name] as unknown as RowRecord[];
      const targetNorm = normRowKey(meta.kind, rowKey);
      const spanFilter = new Set<string>(
        [
          ...(typeof violation.spanId === 'string' && violation.spanId.trim() ? [violation.spanId.trim()] : []),
          ...(Array.isArray(details.citedSpanIds)
            ? details.citedSpanIds.map((id) => String(id ?? '').trim()).filter(Boolean)
            : []),
        ],
      );
      const matchesKey = (row: RowRecord) => {
        const keyText = String(row[meta.keyField] ?? '').trim();
        if (!rowKey) return false;
        if (meta.kind !== 'adr' && hasConflictingDosageForm(keyText, rowKey)) return false;
        return keyText === rowKey || (Boolean(targetNorm) && normRowKey(meta.kind, keyText) === targetNorm);
      };
      const hasSpanMatch = spanFilter.size > 0 && rows.some((row) => {
        if (rowKey && !matchesKey(row)) return false;
        const refs = Array.isArray(row.evidenceSpans) ? row.evidenceSpans : [];
        return refs.some((ref) => spanFilter.has(String((ref as { spanId?: unknown })?.spanId ?? '').trim()));
      });
      const errSig = typeof details.rowSignature === 'string' ? details.rowSignature : '';
      const errQuote = typeof details.quote === 'string' ? details.quote.trim() : '';
      const primarySpanId = typeof violation.spanId === 'string' ? violation.spanId.trim() : '';
      const matchingIndices: number[] = [];
      rows.forEach((row, idx) => {
        if (rowIndex !== undefined && idx !== rowIndex) return;
        const keyOk = rowKey ? matchesKey(row) : explicitTable !== null && rowIndex === idx;
        if (!keyOk) return;
        const candidate = row as RowWithSpans;
        if (isV1 && errSig) {
          if (rowSpanSignature(candidate) !== errSig) return;
        } else if (rowIndex === undefined && hasSpanMatch) {
          if (isV1 && errQuote) {
            if (!rowHasSpanQuote(candidate, primarySpanId, errQuote)) return;
          } else {
            const refs = Array.isArray(row.evidenceSpans) ? row.evidenceSpans : [];
            if (!refs.some((ref) => spanFilter.has(String((ref as { spanId?: unknown })?.spanId ?? '').trim()))) return;
          }
        }
        matchingIndices.push(idx);
      });
      // V1에서 rowIndex·시그니처 없이 동명 복수 행으로 남아 모호하면 삭제 권한을 열지 않는다.
      if (isV1 && rowIndex === undefined && matchingIndices.length > 1) continue;
      for (const idx of matchingIndices) {
        const rule = ensureRule(meta.name, `${meta.prefix}_${idx}`);
        if (isV1) {
          // V1 인용 교정만 열 때 wholeRow를 켜면 같은 행의 비표적 sae·outcome까지 덮어쓰게 된다.
          rule.canDelete = true;
          rule.allowedFields.add('evidenceSpans');
          rule.allowedFields.add(meta.keyField);
        } else if (!field) {
          rule.wholeRow = true;
        } else {
          rule.allowedFields.add(field);
          if (field === 'dose') rule.allowedFields.add('doseNote');
          if (field === 'startDate' || field === 'startTime') {
            rule.allowedFields.add('startDate');
            rule.allowedFields.add(meta.clockField);
          }
          // V3 용량·검사값 오류에서 같은 약·교정값 또는 검사값을 직접 입증하는 근거 스팬만 기존 근거에 추가 허용한다.
          const targetValue = typeof details.value === 'string' ? details.value.trim() : '';
          const analyte = typeof details.analyte === 'string' ? details.analyte.trim() : '';
          if (violation.code === 'V3' && targetValue && details.reason === 'dosage') {
            rule.appendEvidenceTargets.push({ reason: 'dosage', field, value: targetValue });
          } else if (
            violation.code === 'V3' && analyte && targetValue
            && (details.reason === 'contradiction' || details.reason === 'missing_evidence')
          ) {
            rule.appendEvidenceTargets.push({ reason: 'analyte', field, value: targetValue, analyte });
          }
        }
      }
    }
  }
  return rulesByTable;
}

function applyRowPatch(
  prevRow: RowRecord,
  rawRow: RowRecord,
  rule: TargetRule,
  meta: (typeof TABLE_META)[number],
  spans: readonly EmrSpan[],
  context: { allDrugs: readonly string[]; otherRoundDates: ReadonlySet<string> },
): { row: RowRecord; changed: boolean } {
  const next: RowRecord = { ...prevRow };
  delete next._rowId;
  delete next.delete;
  const coerced = readRowCells(rawRow);
  const validFields = ROW_STRING_FIELDS[meta.name];
  // V1 수리(sae 미개방)에서 기존 sae를 가진 ADR의 반응명을 다른 증상으로 바꾸면 중대성 오이식을 막기 위해 패치를 거부한다.
  if (
    meta.kind === 'adr'
    && !rule.wholeRow
    && !rule.allowedFields.has('sae')
    && String(prevRow.sae ?? '').trim()
    && typeof coerced.term === 'string'
    && coerced.term.trim()
    && !isPlaceholderText(coerced.term)
    && normRowKey('adr', coerced.term) !== normRowKey('adr', prevRow.term)
  ) {
    return { row: prevRow, changed: false };
  }
  let changed = false;
  for (const field of Object.keys(rawRow)) {
    if (field === '_rowId' || field === 'delete' || field === 'evidenceSpans' || !Object.prototype.hasOwnProperty.call(rawRow, field)) continue;
    if (!validFields.has(field)) continue;
    if (!rule.wholeRow && !rule.allowedFields.has(field)) continue;
    const rawValue = coerced[field];
    if (typeof rawValue !== 'string') continue;
    if (field === 'sae' && !rule.allowedFields.has('sae') && !rawValue.trim() && String(prevRow.sae ?? '').trim()) continue;
    if ((field === 'term' || field === 'drug') && (!rawValue.trim() || isPlaceholderText(rawValue))) continue;
    if (rawValue !== String(prevRow[field] ?? '')) {
      next[field] = rawValue;
      changed = true;
    }
  }
  if (meta.kind !== 'adr' && String(next.drug ?? '') !== String(prevRow.drug ?? '')) {
    const rawQuery = typeof coerced.kpicQuery === 'string' ? coerced.kpicQuery.trim() : '';
    const nextDrugNorm = normRowKey(meta.kind, next.drug);
    if (rawQuery && normRowKey(meta.kind, rawQuery) === nextDrugNorm) {
      next.kpicQuery = rawQuery;
    } else if (!String(prevRow.kpicQuery ?? '').trim() || normRowKey(meta.kind, prevRow.kpicQuery) === normRowKey(meta.kind, prevRow.drug)) {
      next.kpicQuery = String(next.drug ?? '');
    }
  } else if (meta.kind === 'adr' && normRowKey('adr', next.term) !== normRowKey('adr', prevRow.term) && !rule.allowedFields.has('meddra')) {
    next.meddra = '';
  }
  if (Array.isArray(rawRow.evidenceSpans)) {
    if (rule.wholeRow || rule.allowedFields.has('evidenceSpans')) {
      const aligned = (alignEvidenceRefs([{ evidenceSpans: rawRow.evidenceSpans }], spans)[0] as RowRecord).evidenceSpans;
      if (JSON.stringify(aligned ?? []) !== JSON.stringify(prevRow.evidenceSpans ?? [])) {
        next.evidenceSpans = aligned;
        changed = true;
      }
    } else if (rule.appendEvidenceTargets.length > 0) {
      const appended = collectAppendableEvidenceRefs({
        rawRefs: rawRow.evidenceSpans,
        prevRow,
        nextRow: next,
        meta,
        targets: rule.appendEvidenceTargets,
        spans,
        allDrugs: context.allDrugs,
        otherRoundDates: context.otherRoundDates,
      });
      if (appended.length > 0) {
        const prevRefs = Array.isArray(prevRow.evidenceSpans) ? prevRow.evidenceSpans : [];
        next.evidenceSpans = [...prevRefs, ...appended];
        changed = true;
      }
    }
  }
  const normalized = (rule.wholeRow || rule.allowedFields.has('startDate') || rule.allowedFields.has(meta.clockField))
    ? splitClock(next as never, meta.clockField as never) as unknown as RowRecord
    : next;
  return { row: normalized, changed };
}

interface SurvivingKeySets {
  exact: Set<string>;
  norm: Set<string>;
}

function survivingSetsFor(rows: readonly unknown[], kind: TableKind, keyField: 'term' | 'drug'): SurvivingKeySets {
  const exact = new Set<string>();
  const norm = new Set<string>();
  for (const row of rows) {
    const raw = (row as RowRecord)?.[keyField];
    const ek = exactRowKey(raw);
    const nk = normRowKey(kind, raw);
    if (ek) exact.add(ek);
    if (nk) norm.add(nk);
  }
  return { exact, norm };
}

function syncPairEvals(
  pairs: readonly StepAPairLink[] | undefined,
  deleted: ReadonlyArray<{ kind: TableKind; key: string }>,
  renamed: ReadonlyArray<{ kind: TableKind; from: string; to: string; allowNorm: boolean }>,
  keptPreRenameByKind: Record<TableKind, SurvivingKeySets>,
  keptUnchangedByKind: Record<TableKind, SurvivingKeySets>,
  survivingSuspectNorm: Set<string>,
): StepAPairLink[] | undefined {
  if (!pairs?.length || (deleted.length === 0 && renamed.length === 0)) return pairs ? [...pairs] : undefined;
  const adrExactMap = new Map<string, string>();
  const adrNormMap = new Map<string, string>();
  const susExactMap = new Map<string, string>();
  const susNormMap = new Map<string, string>();
  for (const item of renamed) {
    if (item.kind === 'concom') continue;
    const fromExact = exactRowKey(item.from);
    const fromNorm = normRowKey(item.kind, item.from);
    if (!fromExact || !item.to) continue;
    if (item.kind === 'adr') {
      adrExactMap.set(fromExact, item.to);
      if (item.allowNorm && fromNorm) adrNormMap.set(fromNorm, item.to);
    } else {
      susExactMap.set(fromExact, item.to);
      if (item.allowNorm && fromNorm) susNormMap.set(fromNorm, item.to);
    }
  }
  let next = pairs.map((pair) => ({ ...pair }));
  // 삭제 대상은 개명되지 않고 남은 행 기준으로 판정하되, 개명 대상(fromExact) 쌍은 다음 단일 패스 치환으로 넘긴다.
  for (const item of deleted) {
    const delExact = exactRowKey(item.key);
    const delNorm = normRowKey(item.kind, item.key);
    if (!delNorm) continue;
    if (item.kind === 'concom' && (keptPreRenameByKind.suspect.norm.has(delNorm) || survivingSuspectNorm.has(delNorm))) continue;
    if (keptPreRenameByKind[item.kind].exact.has(delExact)) continue;
    const hasOtherRound = keptUnchangedByKind[item.kind].norm.has(delNorm);
    const exactRenameMap = item.kind === 'adr' ? adrExactMap : susExactMap;
    next = next.filter((pair) => {
      const pairRaw = item.kind === 'adr' ? pair.term : pair.drug;
      const pairExact = exactRowKey(pairRaw);
      if (exactRenameMap.has(pairExact)) return true;
      const pairNorm = normRowKey(item.kind === 'adr' ? 'adr' : 'suspect', pairRaw);
      if (hasOtherRound) return !(delExact !== delNorm && pairExact === delExact);
      return pairExact !== delExact && pairNorm !== delNorm;
    });
  }
  // 단일 패스 치환으로 A→B·B→C 연쇄 치환 및 A↔B 교환 손실을 방지한다(병용약 rename은 의심약 쌍을 건드리지 않는다).
  return next.map((pair) => {
    const term = adrExactMap.get(exactRowKey(pair.term)) ?? adrNormMap.get(normRowKey('adr', pair.term)) ?? pair.term;
    const drug = susExactMap.get(exactRowKey(pair.drug)) ?? susNormMap.get(normRowKey('suspect', pair.drug)) ?? pair.drug;
    return term === pair.term && drug === pair.drug ? pair : { ...pair, term, drug };
  });
}

/**
 * Step A 국소 수리 응답을 임시 `_rowId`(없으면 유일 키 한정)로 1:1 부분 반영한다.
 * - `{}`·미인식 키·비표적 표/필드 수정·중복 행 모호성·미투약 약 신규 삽입 차단.
 * - 누락(및 단순 `[]`)은 삭제가 아니며, V1 대상 행에 `"delete": true`가 명시된 경우에만 삭제한다.
 * - `pairEvals`는 명시 삭제·유일 개명에 맞춰 동기화하고 `clearedCells`는 원본 지시분만 유지한다.
 */
export function mergeStepARepairPatch(params: {
  initialRows: StepAExtraction;
  rawParsed: unknown;
  violations: readonly VerificationViolation[];
  spans: readonly EmrSpan[];
}): StepAExtraction | null {
  const parsed = asPlainObject(params.rawParsed);
  if (!parsed || !Object.keys(parsed).some((key) => RECOGNIZED_PATCH_KEYS.has(key))) return null;
  const rulesByTable = buildTargetRules(params.initialRows, params.violations);
  if (rulesByTable.size === 0) return null;

  const allDrugs = Array.from(new Set(
    [...params.initialRows.suspectRows, ...params.initialRows.concomRows]
      .map((row) => String((row as unknown as RowRecord).drug ?? '').trim())
      .filter(Boolean),
  ));
  const nextExtraction: StepAExtraction = {
    ...params.initialRows,
    ...(params.initialRows.clearedCells ? { clearedCells: [...params.initialRows.clearedCells] } : {}),
  };
  const deletedKeys: Array<{ kind: TableKind; key: string }> = [];
  const renamedKeys: Array<{ kind: TableKind; from: string; to: string; allowNorm: boolean }> = [];
  const keptPreRenameRows: Record<TableKind, RowRecord[]> = {
    adr: [...(params.initialRows.adrRows as unknown as RowRecord[])],
    suspect: [...(params.initialRows.suspectRows as unknown as RowRecord[])],
    concom: [...(params.initialRows.concomRows as unknown as RowRecord[])],
  };
  const keptUnchangedRows: Record<TableKind, RowRecord[]> = {
    adr: [...(params.initialRows.adrRows as unknown as RowRecord[])],
    suspect: [...(params.initialRows.suspectRows as unknown as RowRecord[])],
    concom: [...(params.initialRows.concomRows as unknown as RowRecord[])],
  };
  let anyChanged = false;

  for (const meta of TABLE_META) {
    if (!Object.prototype.hasOwnProperty.call(parsed, meta.name)) continue;
    const tableRules = rulesByTable.get(meta.name);
    if (!tableRules?.size) continue;
    const rawValue = parsed[meta.name];
    if (!Array.isArray(rawValue)) return null;
    const rawRows = rawValue.map(asPlainObject).filter((row): row is RowRecord => Boolean(row));
    if (rawRows.length !== rawValue.length) return null;
    // 명시적 빈 배열([])이나 생략만으로는 행을 삭제하지 않는다.
    if (rawRows.length === 0) continue;

    const prevRows = params.initialRows[meta.name] as unknown as RowRecord[];
    const keyCounts = new Map<string, number>();
    const exactCounts = new Map<string, number>();
    prevRows.forEach((row) => {
      const k = normRowKey(meta.kind, row[meta.keyField]);
      const ek = exactRowKey(row[meta.keyField]);
      keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
      exactCounts.set(ek, (exactCounts.get(ek) ?? 0) + 1);
    });

    const rawByRowId = new Map<string, RowRecord>();
    const unmatchedByKey = new Map<string, RowRecord[]>();
    for (const rawRow of rawRows) {
      const rowId = typeof rawRow._rowId === 'string' ? rawRow._rowId.trim() : '';
      if (rowId) {
        if (rawByRowId.has(rowId)) return null;
        rawByRowId.set(rowId, rawRow);
        continue;
      }
      const k = normRowKey(meta.kind, rawRow[meta.keyField]);
      if (!k) continue;
      unmatchedByKey.set(k, [...(unmatchedByKey.get(k) ?? []), rawRow]);
    }

    const mergedRows: AnyRow[] = [];
    const keptRows: RowRecord[] = [];
    const unchangedRows: RowRecord[] = [];
    for (let idx = 0; idx < prevRows.length; idx += 1) {
      const prevRow = prevRows[idx];
      const rowId = `${meta.prefix}_${idx}`;
      const rule = tableRules.get(rowId);
      if (!rule) {
        mergedRows.push(prevRow as unknown as AnyRow);
        keptRows.push(prevRow);
        unchangedRows.push(prevRow);
        continue;
      }
      const keyNorm = normRowKey(meta.kind, prevRow[meta.keyField]);
      let rawMatch = rawByRowId.get(rowId);
      if (!rawMatch) {
        const keyHits = unmatchedByKey.get(keyNorm) ?? [];
        if ((keyCounts.get(keyNorm) ?? 0) > 1 && keyHits.length > 0) return null;
        if ((keyCounts.get(keyNorm) ?? 0) === 1 && keyHits.length === 1) rawMatch = keyHits[0];
        else if ((keyCounts.get(keyNorm) ?? 0) > 1 && rawRows.length > 0 && rawByRowId.size === 0) return null;
      }
      if (!rawMatch) {
        // 누락은 삭제가 아니다.
        mergedRows.push(prevRow as unknown as AnyRow);
        keptRows.push(prevRow);
        unchangedRows.push(prevRow);
        continue;
      }
      if (rawMatch.delete === true) {
        if (rule.canDelete) {
          anyChanged = true;
          deletedKeys.push({ kind: meta.kind, key: String(prevRow[meta.keyField] ?? '') });
          continue;
        }
        mergedRows.push(prevRow as unknown as AnyRow);
        keptRows.push(prevRow);
        unchangedRows.push(prevRow);
        continue;
      }
      const otherRoundDates = new Set(
        prevRows
          .filter((other, otherIdx) => otherIdx !== idx && normRowKey(meta.kind, other[meta.keyField]) === keyNorm)
          .map((other) => fullIsoDate(other.startDate))
          .filter(Boolean),
      );
      const patched = applyRowPatch(prevRow, rawMatch, rule, meta, params.spans, { allDrugs, otherRoundDates });
      let wasRenamed = false;
      if (patched.changed) {
        anyChanged = true;
        const beforeKey = String(prevRow[meta.keyField] ?? '').trim();
        const afterKey = String(patched.row[meta.keyField] ?? '').trim();
        const beforeExact = exactRowKey(beforeKey);
        const afterExact = exactRowKey(afterKey);
        if (beforeExact && afterExact && beforeExact !== afterExact && (exactCounts.get(beforeExact) ?? 0) === 1) {
          wasRenamed = true;
          renamedKeys.push({ kind: meta.kind, from: beforeKey, to: afterKey, allowNorm: (keyCounts.get(keyNorm) ?? 0) === 1 });
        }
      }
      mergedRows.push(patched.row as unknown as AnyRow);
      keptRows.push(prevRow);
      if (!wasRenamed) unchangedRows.push(prevRow);
    }
    keptPreRenameRows[meta.kind] = keptRows;
    keptUnchangedRows[meta.kind] = unchangedRows;
    (nextExtraction as unknown as Record<string, unknown>)[meta.name] = mergedRows;
  }

  if (deletedKeys.length > 0 || renamedKeys.length > 0) {
    const keptPreRenameByKind: Record<TableKind, SurvivingKeySets> = {
      adr: survivingSetsFor(keptPreRenameRows.adr, 'adr', 'term'),
      suspect: survivingSetsFor(keptPreRenameRows.suspect, 'suspect', 'drug'),
      concom: survivingSetsFor(keptPreRenameRows.concom, 'concom', 'drug'),
    };
    const keptUnchangedByKind: Record<TableKind, SurvivingKeySets> = {
      adr: survivingSetsFor(keptUnchangedRows.adr, 'adr', 'term'),
      suspect: survivingSetsFor(keptUnchangedRows.suspect, 'suspect', 'drug'),
      concom: survivingSetsFor(keptUnchangedRows.concom, 'concom', 'drug'),
    };
    const survivingSuspectNorm = survivingSetsFor(nextExtraction.suspectRows, 'suspect', 'drug').norm;
    nextExtraction.pairEvals = syncPairEvals(params.initialRows.pairEvals, deletedKeys, renamedKeys, keptPreRenameByKind, keptUnchangedByKind, survivingSuspectNorm);
  }
  return anyChanged ? nextExtraction : null;
}
