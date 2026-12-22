import { checkDosageInvariants } from '../../utils/clinicalInvariants';
import {
  findCompoundPairingMismatches,
  findCompoundStrengths,
  findSingleDosages,
  normalizeDosageToken,
} from '../../utils/clinicalInvariantRules.mjs';
import { rowLabel, spanIdOf, spanText } from './spanGuard';
import { canonicalRelativeDate, datePairSupportsRelative, deriveAnchoredDates, normalizeDate, normalizedDatesIn, normalizedRelativeDates, relativeDateEntries, sourceRelativeSupportsEvent } from './numericDates';
import {
  addedUnitNotice,
  analyteEntriesMatch,
  buildPatientMeasureGrounding,
  deriveKnownDrugs,
  drugKeyForRow,
  extractAnalyteEntries,
  formatAnalyteEntry,
  formulationClaimsIn,
  formulationMentionsIn,
  isReferenceNumericContext,
  type AnalyteEntry,
} from './numericEvidence';
import { buildDoseGrounding, validateDoseText } from './numericDosing';
import type { RowWithSpans, SpanLike, VerificationResult, VerificationViolation } from './types';

export interface NumericFormulationInput {
  sourceText?: string;
  rawText?: string;
  outputText?: string;
  opinion?: string;
  detail?: string;
  revisedDetail?: string;
  spans?: readonly SpanLike[];
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  /** 원문에 없어도 근거로 인정할, 평가자가 확정한 표·환자 정보(confirmedCaseText). */
  confirmedText?: string;
  /** 후보 행에 약명이 없어도 기존 표·사례의 약물 사전을 함께 사용한다. */
  knownDrugs?: readonly string[];
}

export interface NumericFormulationResult extends VerificationResult {
  needsTargetedRepair: boolean;
  tamperedTokens: string[];
}

export function extractAnalytePairs(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [analyte, entries] of extractAnalyteEntries(text)) {
    out.set(analyte, new Set(entries.map((entry) => `${entry.comparator}${entry.value}${entry.unit}`)));
  }
  return out;
}

type RowKind = 'adr' | 'suspect' | 'concom';

interface OutputSource {
  label: string;
  text: string;
  kind: 'output' | 'opinion' | 'detail' | RowKind;
  rowIndex?: number;
  rowKey?: string;
  rowSignature?: string;
  field?: string;
  /** 용량 필드일 때 같은 행의 시작일. 그날 기록과 어긋난 용량을 찾는다. */
  startDate?: string;
  citedSpanIds: string[];
}

const ROW_SKIP_FIELDS = new Set(['evidenceSpans', 'spanRefs', 'spanIds', 'spanId', 'meddraLabel']);

function citedSpanIdsOf(row: RowWithSpans): string[] {
  const ids: string[] = [];
  if (Array.isArray(row.evidenceSpans)) {
    for (const ref of row.evidenceSpans) {
      const id = String(ref?.spanId ?? ref?.span_id ?? '');
      if (id) ids.push(id);
    }
  }
  if (Array.isArray(row.spanRefs)) {
    for (const ref of row.spanRefs) {
      const id = String(ref?.spanId ?? ref?.span_id ?? '');
      if (id) ids.push(id);
    }
  }
  if (Array.isArray(row.spanIds)) ids.push(...row.spanIds.map(String));
  if (typeof row.spanId === 'string') ids.push(row.spanId);
  return Array.from(new Set(ids));
}

function rowSignatureOf(row: RowWithSpans): string {
  const record = row as unknown as Record<string, unknown>;
  return Object.keys(record)
    .filter((field) => !ROW_SKIP_FIELDS.has(field))
    .sort()
    .map((field) => `${field}:${typeof record[field] === 'string' ? record[field] : JSON.stringify(record[field] ?? '')}`)
    .join('|');
}

function rowSources(rows: readonly RowWithSpans[] | undefined, kind: RowKind): OutputSource[] {
  if (!rows?.length) return [];
  const out: OutputSource[] = [];
  rows.forEach((row, rowIndex) => {
    const label = `${kind === 'adr' ? '이상반응' : kind === 'suspect' ? '의심약' : '병용약'} ${rowLabel(row)}`;
    const record = row as unknown as Record<string, unknown>;
    const rowSignature = rowSignatureOf(row);
    for (const [field, value] of Object.entries(record)) {
      if (ROW_SKIP_FIELDS.has(field) || typeof value !== 'string' || !value.trim()) continue;
      out.push({
        label,
        text: value,
        kind,
        rowIndex,
        rowKey: rowLabel(row),
        rowSignature,
        field,
        ...(field === 'dose' || field === 'doseNote' ? { startDate: String(record.startDate ?? '') } : {}),
        citedSpanIds: citedSpanIdsOf(row),
      });
    }
  });
  return out;
}

/** 단일 용량과 복합제 함량을 같은 정규화 토큰으로 모은다. */
function dosageTokensOf(text: string): string[] {
  const tokens = new Set<string>();
  for (const compound of findCompoundStrengths(text)) {
    const token = normalizeDosageToken(compound.raw);
    if (token) tokens.add(token);
  }
  for (const single of findSingleDosages(text)) {
    if (single.token) tokens.add(single.token);
  }
  return Array.from(tokens);
}

export interface NumericFieldViolationDetails {
  reason?: unknown;
  analyte?: unknown;
  value?: unknown;
  date?: unknown;
}

/**
 * V3 위반이 가리키는 구조화된 값과 대상이 필드 문자열에 실제로 남아 있는지
 * numericGuard와 같은 파서·정규화로 확인한다. 보류·복원·재검증에서 공용한다.
 */
export function fieldContainsNumericViolation(
  fieldValue: string,
  details: NumericFieldViolationDetails | undefined,
): boolean {
  const text = String(fieldValue ?? '');
  if (!text.trim() || !details) return false;
  const reason = String(details.reason ?? '');
  if (reason === 'contradiction' || reason === 'missing_evidence' || (!reason && details.analyte)) {
    const analyte = String(details.analyte ?? '');
    const rawExpected = String(details.value ?? '');
    if (!analyte || !rawExpected) return false;
    // 이전 저장분의 /mm3·IU/L 표기도 정규화된 동등 단위와 같은 값으로 본다.
    const expected = rawExpected.replace(/\/mm3$/i, '/ul').replace(/iu\/l$/i, 'u/l');
    const entries = extractAnalyteEntries(text).get(analyte) ?? [];
    return entries.some((entry) => formatAnalyteEntry(entry) === expected);
  }
  if (reason === 'dosage') {
    const expected = String(details.value ?? '');
    return Boolean(expected) && dosageTokensOf(text).includes(expected);
  }
  if (reason === 'formulation') {
    const expected = String(details.value ?? '').toLowerCase();
    if (!expected) return false;
    return formulationMentionsIn(text).has(expected);
  }
  if (reason === 'date') {
    const expected = String(details.date ?? '');
    return Boolean(expected) && normalizedDatesIn(text).includes(expected);
  }
  if (reason === 'relative_date') {
    const rawExpected = String(details.value ?? '');
    const legacy = rawExpected.match(/^([\d.]+)(초|분|시간|일|주|개월|년)(후|뒤|만에|전|이내|경|째)$/);
    const expected = legacy
      ? canonicalRelativeDate(Number(legacy[1]), legacy[2], legacy[3])
      : rawExpected;
    return Boolean(expected) && normalizedRelativeDates(text).includes(expected);
  }
  if (reason === 'dosage_pairing') {
    const expected = String(details.value ?? '');
    return Boolean(expected) && dosageTokensOf(text).includes(expected);
  }
  // 구조화된 reason이 없는 구형·수동 위반은 정규화된 값 포함 여부로 보수적으로 판정한다.
  const bad = String(details.value ?? details.date ?? '').trim();
  if (!bad) return false;
  const normalize = (value: string) => value.replace(/\s+/g, '').replace(/[µμ]/g, 'u').toLowerCase();
  return normalize(text).includes(normalize(bad));
}

/** V3. Numeric & Formulation Guard: 같은 스팬·행의 분석물 수치, 용량·함량, 인용 가능한 날짜를 차단한다. */
export function verifyNumericFormulationGuard(input: NumericFormulationInput): NumericFormulationResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const tamperedTokens: string[] = [];
  const seenViolations = new Set<string>();
  const original = String(input.rawText ?? input.sourceText ?? '');
  const confirmed = original.trim() ? input.confirmedText?.trim() ?? '' : '';
  const source = [original, confirmed].filter((text) => text.trim()).join('\n');
  const spanList: readonly SpanLike[] = [
    ...(input.spans?.length ? input.spans : original.trim() ? [{ spanId: 'source', rawExcerpt: original }] : []),
    ...(confirmed ? [{ spanId: 'confirmed', rawExcerpt: confirmed }] : []),
  ];

  const spanEntries = new Map<string, Map<string, AnalyteEntry[]>>();
  const spanTexts = new Map<string, string>();
  for (const span of spanList) {
    const text = spanText(span);
    if (!text.trim()) continue;
    const id = spanIdOf(span) || String(spanEntries.size);
    const usable = new Map<string, AnalyteEntry[]>();
    for (const [analyte, list] of extractAnalyteEntries(text)) {
      const filtered = list.filter((entry) => !isReferenceNumericContext(text, entry.start, entry.end));
      if (filtered.length > 0) usable.set(analyte, filtered);
    }
    spanEntries.set(id, usable);
    spanTexts.set(id, text);
  }
  const hasStructuredRows = Boolean(input.adrRows?.length || input.suspectRows?.length || input.concomRows?.length);
  const skipJsonOutput = hasStructuredRows && Boolean(input.outputText && /^\s*\{/.test(input.outputText));
  const sources: OutputSource[] = [
    ...(!skipJsonOutput && input.outputText
      ? [{ label: '출력', text: input.outputText, kind: 'output' as const, citedSpanIds: [] }]
      : []),
    ...(input.opinion ? [{ label: '검토의견', text: input.opinion, kind: 'opinion' as const, field: 'opinion', citedSpanIds: [] }] : []),
    ...(input.detail ? [{ label: '상세내용', text: input.detail, kind: 'detail' as const, field: 'detail', citedSpanIds: [] }] : []),
    ...(input.revisedDetail ? [{ label: '정리본', text: input.revisedDetail, kind: 'detail' as const, field: 'revisedDetail', citedSpanIds: [] }] : []),
    ...rowSources(input.adrRows, 'adr'),
    ...rowSources(input.suspectRows, 'suspect'),
    ...rowSources(input.concomRows, 'concom'),
  ].filter((item) => item.text.trim());

  const pushViolation = (
    key: string,
    violation: VerificationViolation,
    token?: string,
  ) => {
    if (seenViolations.has(key)) return;
    seenViolations.add(key);
    if (token) tamperedTokens.push(token);
    violations.push(violation);
  };

  // 1) 분석물 수치: 같은 스팬을 근거로 삼은 값만 허용하고 부재와 모순을 구분한다.
  if (spanEntries.size > 0) {
    for (const item of sources) {
      const skipReference = item.kind === 'opinion' || item.kind === 'detail' || item.kind === 'output';
      const outputEntries = new Map<string, AnalyteEntry[]>();
      for (const [analyte, list] of extractAnalyteEntries(item.text)) {
        const filtered = skipReference
          ? list.filter((entry) => !isReferenceNumericContext(item.text, entry.start, entry.end))
          : list;
        if (filtered.length > 0) outputEntries.set(analyte, filtered);
      }
      if (outputEntries.size === 0) continue;
      const cited = item.citedSpanIds.filter((id) => spanEntries.has(id));
      const scopedToCitations = item.citedSpanIds.length > 0 && Boolean(input.spans?.length);
      for (const [analyte, entries] of outputEntries) {
        const allSpansWithAnalyte = [...spanEntries.entries()].filter(([, map]) => map.has(analyte));
        const citedWithAnalyte = allSpansWithAnalyte.filter(([spanId]) => cited.includes(spanId));
        // 인용 스팬을 지정한 행은 그 인용 안에 있는 값만 허용한다(다른 인용의 값으로 대체하지 않는다).
        const usableSpans = scopedToCitations
          ? citedWithAnalyte
          : citedWithAnalyte.length > 0 ? citedWithAnalyte : allSpansWithAnalyte;
        for (const entry of entries) {
          const base = {
            kind: item.kind,
            ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
            ...(item.rowKey ? { rowKey: item.rowKey } : {}),
            ...(item.rowSignature ? { rowSignature: item.rowSignature } : {}),
            ...(item.field ? { field: item.field } : {}),
            citedSpanIds: item.citedSpanIds,
            analyte,
            value: formatAnalyteEntry(entry),
          };
          if (usableSpans.length === 0) {
            pushViolation(
              `missing|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${formatAnalyteEntry(entry)}`,
              {
                code: 'V3',
                severity: 'error',
                message: `${item.label}${item.field ? `.${item.field}` : ''}의 ${analyte} 수치(${formatAnalyteEntry(entry)})에 대한 원문 근거가 없습니다.`,
                rowKey: item.rowKey ?? item.label,
                details: { ...base, expected: [], reason: 'missing_evidence' },
              },
              formatAnalyteEntry(entry),
            );
            continue;
          }
          const allowedEntries = usableSpans.flatMap(([, map]) => map.get(analyte) ?? []);
          const matched = allowedEntries.filter((allowed) => analyteEntriesMatch(entry, allowed));
          if (matched.length > 0) {
            const notice = addedUnitNotice(item.label, analyte, entry, matched);
            if (notice && !warnings.includes(notice)) warnings.push(notice);
            continue;
          }
          const allowedLabels = Array.from(new Set(allowedEntries.map(formatAnalyteEntry)));
          pushViolation(
            `contradiction|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${formatAnalyteEntry(entry)}`,
            {
              code: 'V3',
              severity: 'error',
              message: `${item.label}${item.field ? `.${item.field}` : ''}의 ${analyte} 수치(${formatAnalyteEntry(entry)})가 같은 스팬 원문(${allowedLabels.join(', ')})과 일치하지 않습니다.`,
              rowKey: item.rowKey ?? item.label,
              details: { ...base, expected: allowedLabels, reason: 'contradiction' },
            },
            formatAnalyteEntry(entry),
          );
        }
      }
    }
  }

  // 의견·상세내용의 체중·신장도 근거가 있어야 한다.
  const measures = buildPatientMeasureGrounding([source, ...spanTexts.values()].join('\n'));
  for (const item of source.trim() ? sources.filter(({ kind }) => kind === 'opinion' || kind === 'detail') : []) {
    for (const key of buildPatientMeasureGrounding(item.text)) {
      if (measures.has(key)) continue;
      const value = key.split(':').slice(1).join('');
      pushViolation(`${key}|${item.kind}|${item.field}`, {
        code: 'V3', severity: 'error', message: `${item.label}의 체중·신장 수치(${value})에 대한 원문 근거가 없습니다.`, rowKey: item.label,
        details: { kind: item.kind, field: item.field, value, reason: 'measure' },
      }, value);
    }
  }

  // 2) 용량·함량·제형: 인용 스팬(없으면 문서 전체)의 같은 약물·회차 표기만 허용한다.
  const sourceCorpus = [source, ...spanList.map((span) => spanText(span))].filter(Boolean).join('\n');
  if (sourceCorpus.trim()) {
    const allOutputText = sources.map((item) => item.text).join('\n');
    const dosage = checkDosageInvariants(source, allOutputText);
    dosage.warnings.forEach((message) => warnings.push(message));
    const reportedDosageValues = new Set<string>();
    const knownDrugs = deriveKnownDrugs([
      ...(input.knownDrugs ?? []).map((drug) => ({ drug })),
      ...(input.suspectRows ?? []).map((row) => ({ drug: String(row.drug ?? '') })),
      ...(input.concomRows ?? []).map((row) => ({ drug: String(row.drug ?? '') })),
    ]);
    for (const item of sources) {
      const scoped = item.citedSpanIds.length > 0 && Boolean(input.spans?.length);
      const allowedText = scoped
        ? item.citedSpanIds.map((id) => spanTexts.get(id) ?? '').filter(Boolean).join('\n')
        : sourceCorpus;
      const fieldLabel = `${item.label}${item.field ? `.${item.field}` : ''}`;
      const detailsBase = {
        kind: item.kind,
        ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
        ...(item.rowKey ? { rowKey: item.rowKey } : {}),
        ...(item.rowSignature ? { rowSignature: item.rowSignature } : {}),
        ...(item.field ? { field: item.field } : {}),
        citedSpanIds: item.citedSpanIds,
      };
      const rowDrug = item.kind === 'suspect' || item.kind === 'concom'
        ? drugKeyForRow(item.rowKey ?? '')
        : undefined;
      const skipReference = item.kind === 'opinion' || item.kind === 'detail' || item.kind === 'output';
      const grounding = buildDoseGrounding(allowedText, knownDrugs);
      for (const doseViolation of validateDoseText(item.text, grounding, {
        skipReference,
        ...(rowDrug ? { rowDrug, startDate: item.startDate } : {}),
      })) {
        const value = doseViolation.fact.normalized;
        reportedDosageValues.add(value);
        pushViolation(
          `dosage|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${doseViolation.fact.key}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${fieldLabel}의 용량·함량 표기('${doseViolation.fact.raw}', ${value})가 원문 인용에 없거나 다릅니다.`,
            rowKey: item.rowKey ?? item.label,
            details: { ...detailsBase, value, reason: 'dosage' },
          },
          value,
        );
      }
      const allowedFormulations = formulationMentionsIn(allowedText);
      for (const token of formulationClaimsIn(item.text, knownDrugs)) {
        if (allowedFormulations.has(token)) continue;
        pushViolation(
          `formulation|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${token}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${fieldLabel}의 함량·제형 표기('${token}')가 원문 인용에 존재하지 않습니다.`,
            rowKey: item.rowKey ?? item.label,
            details: { ...detailsBase, value: token, reason: 'formulation' },
          },
          token,
        );
      }
    }
    // 약물별 복합제 함량 대응이 뒤바뀐 경우는 개별 필드 위반으로 이미 잡히지 않았을 때만 보고한다.
    for (const mismatch of findCompoundPairingMismatches(source, allOutputText)) {
      const values = mismatch.items.map((entry) => normalizeDosageToken(entry.raw)).filter(Boolean);
      if (values.length > 0 && values.every((value) => reportedDosageValues.has(value))) continue;
      const value = values[0] ?? normalizeDosageToken(mismatch.actual);
      pushViolation(
        `dosage-pairing|${mismatch.drugKey}|${values.join(',')}`,
        {
          code: 'V3',
          severity: 'error',
          message: `원문의 ${mismatch.drugLabel} 함량(${mismatch.expected})과 다른 함량(${mismatch.actual})이 출력되었습니다.`,
          rowKey: mismatch.drugLabel,
          details: { kind: 'output', reason: 'dosage_pairing', value, expected: mismatch.expected },
        },
        value,
      );
    }
  }

  // 3) 날짜: 원문·인용 스팬·명시적 기준일+상대 간격으로 확인되는 날짜만 허용한다.
  if (sourceCorpus.trim()) {
    const dateRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
    // 날짜·상대 기간 근거는 중복 없이 문서 원문 하나만 사용한다(스팬을 이어 붙여 만든 가짜 인접 관계 금지).
    const dateCorpus = source.trim()
      ? source
      : Array.from(new Set(spanList.map(spanText).filter(Boolean))).join('\n');
    const sourceDates = new Set<string>(Array.from(dateCorpus.matchAll(dateRe), (m) => normalizeDate(m[1], m[2], m[3])));
    for (const derived of deriveAnchoredDates(dateCorpus)) sourceDates.add(derived);
    const sourceRelativeDates = new Set(normalizedRelativeDates(dateCorpus, true));
    for (const item of sources) {
      for (const match of item.text.matchAll(dateRe)) {
        const normalized = normalizeDate(match[1], match[2], match[3]);
        if (sourceDates.has(normalized)) continue;
        pushViolation(
          `date|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${normalized}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${item.label}${item.field ? `.${item.field}` : ''}에 원문·인용 스팬에 없는 날짜(${normalized})가 생성되었습니다.`,
            rowKey: item.rowKey ?? item.label,
            details: {
              kind: item.kind,
              ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
              ...(item.rowKey ? { rowKey: item.rowKey } : {}),
              ...(item.rowSignature ? { rowSignature: item.rowSignature } : {}),
              ...(item.field ? { field: item.field } : {}),
              citedSpanIds: item.citedSpanIds,
              date: normalized,
              reason: 'date',
            },
          },
          normalized,
        );
      }
      for (const relativeEntry of relativeDateEntries(item.text)) {
        const relative = relativeEntry.value;
        const beforeText = item.text.slice(Math.max(0, relativeEntry.index - 48), relativeEntry.index);
        const afterText = item.text.slice(relativeEntry.end, relativeEntry.end + 40);
        const relativeContext = {
          beforeText,
          afterText,
          ...(item.kind === 'adr' && item.rowKey ? { rowKey: item.rowKey } : {}),
        };
        if ((sourceRelativeDates.has(relative) && sourceRelativeSupportsEvent(dateCorpus, relative, relativeContext))
          || datePairSupportsRelative(dateCorpus, relative, relativeContext)) continue;
        const message = `${item.label}${item.field ? `.${item.field}` : ''}의 상대 날짜 표현('${relative}')이 원문 근거와 일치하지 않습니다.`;
        pushViolation(
          `relative-date|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${relative}`,
          {
            code: 'V3',
            severity: 'error',
            message,
            rowKey: item.rowKey ?? item.label,
            details: {
              kind: item.kind,
              ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
              ...(item.rowKey ? { rowKey: item.rowKey } : {}),
              ...(item.rowSignature ? { rowSignature: item.rowSignature } : {}),
              ...(item.field ? { field: item.field } : {}),
              citedSpanIds: item.citedSpanIds,
              value: relative,
              reason: 'relative_date',
            },
          },
          relative,
        );
      }
    }
  }

  return {
    code: 'V3',
    ok: violations.length === 0,
    violations,
    warnings,
    needsTargetedRepair: violations.length > 0,
    tamperedTokens: Array.from(new Set(tamperedTokens)),
  };
}

export function verifyV3NumericFormulation(input: NumericFormulationInput): NumericFormulationResult {
  return verifyNumericFormulationGuard(input);
}
