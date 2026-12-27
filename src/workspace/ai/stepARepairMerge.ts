import type { AdrRow, ConcomRow, SuspectRow } from '../../types/adr';
import type { EmrSpan } from '../../types/emrIndex';
import type { RowWithSpans, VerificationViolation } from '../../domain/verification/types';
import { rowHasSpanQuote, rowSpanSignature } from '../../domain/verification/spanGuard';
import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { normalizedDatesIn } from '../../domain/verification/numericDates';
import { hasDirectOwnedDoseFact } from '../../domain/verification/numericDosing';
import { drugKeyForRow } from '../../domain/verification/numericEvidence';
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
  reason: 'dosage';
  value: string;
}

interface TargetRule {
  wholeRow: boolean;
  canDelete: boolean;
  allowedFields: Set<string>;
  appendEvidenceTargets: AppendEvidenceTarget[];
}

const fullIsoDate = (raw: unknown): string => normalizedDatesIn(String(raw ?? ''))[0] ?? '';

/** 실제 일치하는 인용 줄에 붙은 날짜만 추출한다(스팬 내 다른 줄 날짜로 상쇄 금지). */
function citedLineDates(spanExcerpt: string, quote: string): string[] {
  const idx = spanExcerpt.indexOf(quote);
  if (idx < 0) return [];
  const lineStart = spanExcerpt.lastIndexOf('\n', idx - 1) + 1;
  const endIdx = idx + quote.length;
  const lineEndRaw = spanExcerpt.indexOf('\n', endIdx);
  const lineEnd = lineEndRaw < 0 ? spanExcerpt.length : lineEndRaw;
  return normalizedDatesIn(spanExcerpt.slice(lineStart, lineEnd));
}

function hasExplicitDateConflict(
  prevRow: RowRecord,
  spanExcerpt: string,
  quote: string,
  otherRoundDates: ReadonlySet<string>,
): boolean {
  const lineDates = citedLineDates(spanExcerpt, quote);
  if (lineDates.length === 0) return false;
  const rowStart = fullIsoDate(prevRow.startDate);
  const rowEnd = fullIsoDate(prevRow.endDate);
  if (!rowStart && !rowEnd) return false;
  if (rowStart && rowEnd) return !lineDates.some((d) => d >= rowStart && d <= rowEnd);
  if (rowStart) {
    return lineDates.every((d) => d < rowStart || (d !== rowStart && otherRoundDates.has(d)));
  }
  return lineDates.every((d) => d > rowEnd);
}

function collectAppendableEvidenceRefs(params: {
  rawRefs: unknown[];
  prevRow: RowRecord;
  meta: (typeof TABLE_META)[number];
  targets: readonly AppendEvidenceTarget[];
  spans: readonly EmrSpan[];
  allDrugs: readonly string[];
  otherRoundDates: ReadonlySet<string>;
}): unknown[] {
  const rowDrug = params.meta.kind === 'adr' ? '' : String(params.prevRow[params.meta.keyField] ?? '').trim();
  if (!rowDrug) return [];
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
    if (hasExplicitDateConflict(params.prevRow, span.rawExcerpt, quote, params.otherRoundDates)) continue;
    // 인용문 자체 안에서 명시된 owner가 동일 약·동일 용량을 직접 입증해야 한다(빈 owner·타약·무관한 줄 차용 차단).
    const directlyProvesTarget = params.targets.some((target) => (
      hasDirectOwnedDoseFact(quote, target.value, rowDrug, params.allDrugs)
    ));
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
        return rowKey
          ? keyText === rowKey || (Boolean(targetNorm) && normRowKey(meta.kind, keyText) === targetNorm)
          : false;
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
          // V3 용량 오류에서 같은 약과 오류 대상 용량을 직접 입증하는 근거 스팬만 기존 근거에 추가 허용한다(범위 밖 formulation 자동추가 제외).
          const targetValue = typeof details.value === 'string' ? details.value.trim() : '';
          if (violation.code === 'V3' && targetValue && details.reason === 'dosage') {
            rule.appendEvidenceTargets.push({ reason: 'dosage', value: targetValue });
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
  let changed = false;
  for (const field of Object.keys(rawRow)) {
    if (field === '_rowId' || field === 'delete' || !Object.prototype.hasOwnProperty.call(rawRow, field)) continue;
    if (field === 'evidenceSpans') {
      if (!Array.isArray(rawRow.evidenceSpans)) continue;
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
      continue;
    }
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
  survivingSuspectNorm: Set<string>,
): StepAPairLink[] | undefined {
  if (!pairs?.length || (deleted.length === 0 && renamed.length === 0)) return pairs ? [...pairs] : undefined;
  let next = pairs.map((pair) => ({ ...pair }));
  // 삭제 대상은 개명 전 생존 행 기준으로 판정하고 삭제를 먼저 적용해, 같은 수리에서 B→A 개명된 쌍이 옛 A 삭제에 말려들지 않게 한다.
  for (const item of deleted) {
    const delExact = exactRowKey(item.key);
    const delNorm = normRowKey(item.kind, item.key);
    if (!delNorm) continue;
    // 동명 병용약 삭제가 의심약 쌍(개명 후 포함)을 절대 지우지 않도록 생존 의심약을 먼저 확인한다.
    if (item.kind === 'concom' && (keptPreRenameByKind.suspect.norm.has(delNorm) || survivingSuspectNorm.has(delNorm))) continue;
    const kept = keptPreRenameByKind[item.kind];
    if (kept.exact.has(delExact)) continue;
    const hasOtherRound = kept.norm.has(delNorm);
    next = next.filter((pair) => {
      const pairRaw = item.kind === 'adr' ? pair.term : pair.drug;
      const pairExact = exactRowKey(pairRaw);
      const pairNorm = normRowKey(item.kind === 'adr' ? 'adr' : 'suspect', pairRaw);
      if (hasOtherRound) {
        return !(delExact !== delNorm && pairExact === delExact);
      }
      return pairExact !== delExact && pairNorm !== delNorm;
    });
  }
  // 단일 패스 치환으로 A→B·B→C 연쇄 치환 및 A↔B 교환 손실을 방지한다(병용약 rename은 의심약 쌍을 건드리지 않는다).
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
    for (let idx = 0; idx < prevRows.length; idx += 1) {
      const prevRow = prevRows[idx];
      const rowId = `${meta.prefix}_${idx}`;
      const rule = tableRules.get(rowId);
      if (!rule) {
        mergedRows.push(prevRow as unknown as AnyRow);
        keptRows.push(prevRow);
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
        continue;
      }
      const otherRoundDates = new Set(
        prevRows
          .filter((other, otherIdx) => otherIdx !== idx && normRowKey(meta.kind, other[meta.keyField]) === keyNorm)
          .map((other) => fullIsoDate(other.startDate))
          .filter(Boolean),
      );
      const patched = applyRowPatch(prevRow, rawMatch, rule, meta, params.spans, { allDrugs, otherRoundDates });
      if (patched.changed) {
        anyChanged = true;
        const beforeKey = String(prevRow[meta.keyField] ?? '').trim();
        const afterKey = String(patched.row[meta.keyField] ?? '').trim();
        const beforeExact = exactRowKey(beforeKey);
        const afterExact = exactRowKey(afterKey);
        if (beforeExact && afterExact && beforeExact !== afterExact && (exactCounts.get(beforeExact) ?? 0) === 1) {
          renamedKeys.push({ kind: meta.kind, from: beforeKey, to: afterKey, allowNorm: (keyCounts.get(keyNorm) ?? 0) === 1 });
        }
      }
      mergedRows.push(patched.row as unknown as AnyRow);
      keptRows.push(prevRow);
    }
    keptPreRenameRows[meta.kind] = keptRows;
    (nextExtraction as unknown as Record<string, unknown>)[meta.name] = mergedRows;
  }

  if (deletedKeys.length > 0 || renamedKeys.length > 0) {
    const keptPreRenameByKind: Record<TableKind, SurvivingKeySets> = {
      adr: survivingSetsFor(keptPreRenameRows.adr, 'adr', 'term'),
      suspect: survivingSetsFor(keptPreRenameRows.suspect, 'suspect', 'drug'),
      concom: survivingSetsFor(keptPreRenameRows.concom, 'concom', 'drug'),
    };
    const survivingSuspectNorm = survivingSetsFor(nextExtraction.suspectRows, 'suspect', 'drug').norm;
    nextExtraction.pairEvals = syncPairEvals(params.initialRows.pairEvals, deletedKeys, renamedKeys, keptPreRenameByKind, survivingSuspectNorm);
  }
  return anyChanged ? nextExtraction : null;
}
