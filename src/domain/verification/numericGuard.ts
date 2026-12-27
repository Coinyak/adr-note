import { rowLabel, spanIdOf, spanText } from './spanGuard';
import { isReachableDate, isWrittenDate, normalizedDatesIn, readSourceDates, unmatchedIntervals } from './numericDates';
import {
  analyteEntriesMatch,
  buildAnalyteMap,
  buildSourceSpanEntries,
  entryValueCandidates,
  extractAnalyteEntries,
  formatAnalyteEntry,
  textContainsAnalyteValue,
  type AnalyteEntry,
} from './numericAnalytes';
import { buildUnreadNumericIndex, unreadNumericMessage, type UnreadNumericIndex } from './numericUnread';
import {
  buildPatientMeasureGrounding,
  confirmedCaseText,
  deriveKnownDrugs,
  formulationMentionsIn,
  isReferenceNumericContext,
  ungroundedFormulationsIn,
  type ConfirmedCase,
} from './numericEvidence';
import { buildDoseGrounding, fieldContainsDoseToken, isDirectlySupportedByRowQuote, validateDoseAgainstRowQuotes, validateDoseText } from './numericDosing';
import { citedSpanIdsOf, previousRowsFor, previousTable, type RowRecord } from './previousRows';
import { createOwnRowEvidence, rowText } from './numericOwnRow';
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
  confirmed?: ConfirmedCase;
  /** 외부 문헌·참고자료 원문 조각. 환자 원문과 절대 합치지 않고 문헌 인용 절 판별에만 사용한다. */
  externalEvidenceTexts?: readonly string[];
  /** 출력 행과 확정한 표 밖에서 이름을 아는 약. */
  knownDrugs?: readonly string[];
}

const EXTERNAL_REF_PLACEHOLDER_RE = /^(?:요약\s*미입력|미입력|없음|-)$/;
const EXTERNAL_CLAUSE_BOUNDARY_RE =
  /(?<!\d)\.|(?<=\d)\.(?!\d)|[!?。\n;]+|(?<=[가-힣])(?:이나|으나|지만|는데)(?=[,\s]|$)|(?:그러나|하지만|반면|다만)/g;
const EXTERNAL_LIT_ATTRIBUTION_RE =
  /(?:문헌(?:\s*보고)?(?:에|에서|상)|논문(?:에|에서|상)|참고자료(?:에|에서|상)|허가사항(?:에|에서|상)|첨부문서(?:에|에서|상)|증례보고(?:에|에서|상)|(?:선행|기존|외부|타)\s*(?:연구|보고|증례|문헌)(?:에|에서|상)?|\bPMID\s*[:#]?\s*\d{7,9}\b|\bDOI\s*[:#]?\s*10\.\d{4,9}\/)/i;
const EXTERNAL_LEADIN_TAIL_RE = /(?:따르면|의하면|기준으로|에서|상)$/;
const PATIENT_SUBJECT_RE =
  /(?:(?:본|이|해당)\s*(?:환자|증례)|(?<![가-힣])환자(?=$|[^가-힣]|(?:의|는|가|은|에서)(?![가-힣])))/;

/** 공식 문헌 quote와 실질적 사용자 참고자료 요약에서 외부 수치 대조용 텍스트 목록을 만든다. */
export function externalEvidenceTextsFrom(
  evidence?: ReadonlyArray<{ quote?: string }>,
  userRefs?: ReadonlyArray<{ summary?: string }>,
): string[] {
  const out: string[] = [];
  for (const item of evidence ?? []) {
    const quote = (item.quote ?? '').trim();
    if (quote) out.push(quote);
  }
  for (const ref of userRefs ?? []) {
    const summary = (ref.summary ?? '').normalize('NFKC').trim();
    if (summary && !EXTERNAL_REF_PLACEHOLDER_RE.test(summary)) out.push(summary);
  }
  return out;
}

function splitCommaSegments(text: string, clauseStart: number, clauseEnd: number): Array<{ start: number; text: string }> {
  const segs: Array<{ start: number; text: string }> = [];
  let segStart = clauseStart;
  for (const match of text.slice(clauseStart, clauseEnd).matchAll(/,(?!\d)/g)) {
    const abs = clauseStart + (match.index ?? 0);
    segs.push({ start: segStart, text: text.slice(segStart, abs) });
    segStart = abs + 1;
  }
  segs.push({ start: segStart, text: text.slice(segStart, clauseEnd) });
  return segs;
}

function isExternalLeadin(segText: string): boolean {
  const clean = segText.trim();
  return !PATIENT_SUBJECT_RE.test(clean) && EXTERNAL_LIT_ATTRIBUTION_RE.test(clean) && EXTERNAL_LEADIN_TAIL_RE.test(clean);
}

function hasLocalExternalAttribution(text: string, start: number, end: number): boolean {
  let clauseStart = 0;
  let clauseEnd = text.length;
  for (const match of text.matchAll(new RegExp(EXTERNAL_CLAUSE_BOUNDARY_RE.source, EXTERNAL_CLAUSE_BOUNDARY_RE.flags))) {
    const at = match.index ?? 0;
    const stop = at + match[0].length;
    if (stop <= start) clauseStart = stop;
    else if (at >= end) {
      clauseEnd = at;
      break;
    }
  }
  const segs = splitCommaSegments(text, clauseStart, clauseEnd);
  const idx = segs.findIndex((seg, i) => start >= seg.start && (i === segs.length - 1 || start < segs[i + 1].start));
  if (idx < 0) return false;
  const cur = segs[idx];
  if (PATIENT_SUBJECT_RE.test(cur.text)) return false;
  if (EXTERNAL_LIT_ATTRIBUTION_RE.test(cur.text)) return true;
  if (idx > 0 && isExternalLeadin(segs[idx - 1].text)) return true;
  if (cur.text.slice(0, start - cur.start).trim() !== '') return false;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = segs[i].text.trim();
    if (PATIENT_SUBJECT_RE.test(prev)) return false;
    const entries = [...extractAnalyteEntries(prev).values()].flat();
    if (entries.length === 0) return false;
    if (EXTERNAL_LIT_ATTRIBUTION_RE.test(prev)) return true;
    if (i > 0 && isExternalLeadin(segs[i - 1].text)) return true;
    if (!entries.some((e) => e.start === 0)) return false;
  }
  return false;
}

function isGroundedExternalLiteratureClause(
  text: string,
  start: number,
  end: number,
  analyte: string,
  entry: AnalyteEntry,
  externalAnalytes: Map<string, AnalyteEntry[]>,
): boolean {
  const allowed = externalAnalytes.get(analyte);
  if (!allowed?.length || !hasLocalExternalAttribution(text, start, end)) return false;
  return allowed.some((refEntry) => analyteEntriesMatch(entry, refEntry));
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
  citedSpanIds: string[];
  citedQuotes: Array<{ spanId: string; quote: string }>;
  /** 평가자가 적어 둔 같은 행. 그 행의 값은 원문에 없어도 이 행의 근거다. */
  previous?: RowRecord;
  /** 평가자의 행 중 이 행일 수 있는 것 모두. 하나로 정해지면 previous와 같다. */
  candidates?: RowRecord[];
}

const ROW_SKIP_FIELDS = new Set(['evidenceSpans', 'spanRefs', 'spanIds', 'spanId', 'meddraLabel']);

function rowSignatureOf(row: RowWithSpans): string {
  const record = row as unknown as Record<string, unknown>;
  return Object.keys(record)
    .filter((field) => !ROW_SKIP_FIELDS.has(field))
    .sort()
    .map((field) => `${field}:${typeof record[field] === 'string' ? record[field] : JSON.stringify(record[field] ?? '')}`)
    .join('|');
}

function rowSources(rows: readonly RowWithSpans[] | undefined, kind: RowKind, table: ConfirmedCase): OutputSource[] {
  if (!rows?.length) return [];
  const out: OutputSource[] = [];
  rows.forEach((row, rowIndex) => {
    const label = `${kind === 'adr' ? '이상반응' : kind === 'suspect' ? '의심약' : '병용약'} ${rowLabel(row)}`;
    const record = row as unknown as Record<string, unknown>;
    const rowSignature = rowSignatureOf(row);
    for (const [field, value] of Object.entries(record)) {
      if (ROW_SKIP_FIELDS.has(field) || typeof value !== 'string' || !value.trim()) continue;
      const [previous, ...others] = previousRowsFor(rows as unknown as RowRecord[], rowIndex, field, previousTable(table, kind, record));
      out.push({
        ...(previous && others.length === 0 ? { previous } : {}),
        candidates: previous ? [previous, ...others] : [],
        label,
        text: value,
        kind,
        rowIndex,
        rowKey: rowLabel(row),
        rowSignature,
        field,
        citedSpanIds: citedSpanIdsOf(record),
        citedQuotes: (Array.isArray(record.evidenceSpans) ? record.evidenceSpans : [])
          .flatMap((ref) => {
            if (!ref || typeof ref !== 'object') return [];
            const r = ref as { spanId?: unknown; span_id?: unknown; quote?: unknown };
            const spanId = String(r.spanId ?? r.span_id ?? '').trim();
            const quote = typeof r.quote === 'string' ? r.quote.trim() : '';
            return spanId && quote ? [{ spanId, quote }] : [];
          }),
      });
    }
  });
  return out;
}

const isNarrativeKind = (kind: OutputSource['kind']): boolean =>
  kind === 'opinion' || kind === 'detail';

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
    return textContainsAnalyteValue(text, String(details.analyte ?? ''), String(details.value ?? ''));
  }
  if (reason === 'dosage') return fieldContainsDoseToken(text, String(details.value ?? ''));
  if (reason === 'formulation') {
    const expected = String(details.value ?? '').toLowerCase();
    if (!expected) return false;
    return formulationMentionsIn(text).has(expected);
  }
  if (reason === 'date') {
    const expected = String(details.date ?? '');
    return Boolean(expected) && normalizedDatesIn(text).includes(expected);
  }
  // 구조화된 reason이 없는 구형·수동 위반은 정규화된 값 포함 여부로 보수적으로 판정한다.
  const bad = String(details.value ?? details.date ?? '').trim();
  if (!bad) return false;
  const normalize = (value: string) => value.replace(/\s+/g, '').replace(/[µμ]/g, 'u').toLowerCase();
  return normalize(text).includes(normalize(bad));
}

function outputTargetOf(item: OutputSource) {
  return {
    kind: item.kind,
    ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
    ...(item.rowKey ? { rowKey: item.rowKey } : {}),
    ...(item.rowSignature ? { rowSignature: item.rowSignature } : {}),
    ...(item.field ? { field: item.field } : {}),
    citedSpanIds: item.citedSpanIds,
  };
}

/** V3. Numeric & Formulation Guard: 같은 스팬·행의 분석물 수치, 용량·함량을 차단하고, 찾지 못한 날짜·기간을 알린다. */
export function verifyNumericFormulationGuard(input: NumericFormulationInput): NumericFormulationResult {
  const violations: VerificationViolation[] = [];
  const tamperedTokens: string[] = [];
  const seenViolations = new Set<string>();
  const original = String(input.rawText ?? input.sourceText ?? '');
  const table = original.trim() ? input.confirmed ?? {} : {};
  const confirmed = confirmedCaseText(table).trim();
  const source = [original, confirmed].filter((text) => text.trim()).join('\n');
  const sourceSpans: readonly SpanLike[] = input.spans?.length
    ? input.spans
    : original.trim() ? [{ spanId: 'source', rawExcerpt: original }] : [];
  const spanList: readonly SpanLike[] = [
    ...sourceSpans,
    ...(confirmed ? [{ spanId: 'confirmed', rawExcerpt: confirmed }] : []),
  ];

  const spanEntries = buildSourceSpanEntries(original, sourceSpans);
  const spanTexts = new Map<string, string>();
  sourceSpans.forEach((span, idx) => {
    const id = spanIdOf(span) || String(idx);
    const text = spanText(span);
    if (text.trim()) spanTexts.set(id, text);
  });
  if (confirmed) {
    spanEntries.set('confirmed', buildAnalyteMap(confirmed));
    spanTexts.set('confirmed', confirmed);
  }
  const tableDrugs = [...(table.suspectRows ?? []), ...(table.concomRows ?? [])] as Array<{ drug?: string }>;
  const inputDrugs = [...(input.suspectRows ?? []), ...(input.concomRows ?? [])] as Array<{ drug?: string }>;
  const allRowDrugs = [...tableDrugs, ...inputDrugs].map((row) => String(row.drug ?? '').trim()).filter(Boolean);
  const knownDrugs = Array.from(new Set([
    ...deriveKnownDrugs([...(input.knownDrugs ?? []).map((drug) => ({ drug })), ...tableDrugs, ...inputDrugs]),
    ...allRowDrugs,
  ]));
  const unreadCache = new Map<string, UnreadNumericIndex>();
  let wholeRangeIndex: UnreadNumericIndex | null = null;
  let rawWholeRangeIndex: UnreadNumericIndex | null = null;
  const rangeIndexFor = (item: OutputSource) => item.rowKey
    ? (rawWholeRangeIndex ??= buildUnreadNumericIndex([...spanTexts.entries()].filter(([id]) => id !== 'confirmed').map(([, t]) => t).join('\n'), knownDrugs))
    : (wholeRangeIndex ??= buildUnreadNumericIndex([...spanTexts.values()].join('\n'), knownDrugs));
  const unreadFor = (item: OutputSource, scoped: boolean, skipConfirmed = false) => {
    const skip = skipConfirmed || Boolean(item.rowKey);
    const pool = scoped ? item.citedSpanIds : [...spanTexts.keys()];
    return pool.filter((id) => spanTexts.has(id) && (!skip || id !== 'confirmed')).map((id) => {
      if (!unreadCache.has(id)) unreadCache.set(id, buildUnreadNumericIndex(spanTexts.get(id) ?? '', knownDrugs));
      return unreadCache.get(id)!;
    });
  };
  const hasStructuredRows = Boolean(input.adrRows?.length || input.suspectRows?.length || input.concomRows?.length);
  const skipJsonOutput = hasStructuredRows && Boolean(input.outputText && /^\s*\{/.test(input.outputText));
  const sources: OutputSource[] = [
    ...(!skipJsonOutput && input.outputText
      ? [{ label: '출력', text: input.outputText, kind: 'output' as const, citedSpanIds: [], citedQuotes: [] }]
      : []),
    ...(input.opinion ? [{ label: '검토의견', text: input.opinion, kind: 'opinion' as const, field: 'opinion', citedSpanIds: [], citedQuotes: [] }] : []),
    ...(input.detail ? [{ label: '상세내용', text: input.detail, kind: 'detail' as const, field: 'detail', citedSpanIds: [], citedQuotes: [] }] : []),
    ...(input.revisedDetail ? [{ label: '정리본', text: input.revisedDetail, kind: 'detail' as const, field: 'revisedDetail', citedSpanIds: [], citedQuotes: [] }] : []),
    ...rowSources(input.adrRows, 'adr', table),
    ...rowSources(input.suspectRows, 'suspect', table),
    ...rowSources(input.concomRows, 'concom', table),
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

  const externalCorpus = (input.externalEvidenceTexts ?? []).filter((text) => text.trim()).join('\n');
  const externalAnalytes = externalCorpus ? buildAnalyteMap(externalCorpus) : new Map<string, AnalyteEntry[]>();

  // 1) 분석물 수치: 같은 스팬을 근거로 삼은 값만 허용하고 부재와 모순을 구분한다.
  if (spanEntries.size > 0) {
    for (const item of sources) {
      const skipReference = isNarrativeKind(item.kind) || item.kind === 'output';
      const outputEntries = new Map<string, AnalyteEntry[]>();
      for (const [analyte, list] of extractAnalyteEntries(item.text)) {
        const filtered = skipReference
          ? list.filter((entry) => !isReferenceNumericContext(item.text, entry.start, entry.end)
            && !(item.kind === 'opinion' && isGroundedExternalLiteratureClause(item.text, entry.start, entry.end, analyte, entry, externalAnalytes)))
          : list;
        if (filtered.length > 0) outputEntries.set(analyte, filtered);
      }
      if (outputEntries.size === 0) continue;
      // 어느 행의 값인지 갈려도 평가자가 적은 값이면 지우지 않고 알리기만 한다.
      const ownEvidence = createOwnRowEvidence(item.candidates, knownDrugs);
      const cited = item.citedSpanIds.filter((id) => spanEntries.has(id));
      const scopedToCitations = item.citedSpanIds.length > 0 && Boolean(input.spans?.length);
      const fieldLabel = `${item.label}${item.field ? `.${item.field}` : ''}`;
      for (const [analyte, entries] of outputEntries) {
        // 표의 행은 원문과 비교한다. 평가자의 표('confirmed')를 원문으로 치면 다른 행의 값이나 원문과 다른 값을 알리지 못한다.
        const allSpansWithAnalyte = [...spanEntries.entries()].filter(([id, map]) => map.has(analyte) && !(item.rowKey && id === 'confirmed'));
        const citedWithAnalyte = allSpansWithAnalyte.filter(([spanId]) => cited.includes(spanId));
        // 인용 스팬을 지정한 행은 그 인용 안에 있는 값만 허용한다(다른 인용의 값으로 대체하지 않는다).
        const usableSpans = scopedToCitations
          ? citedWithAnalyte
          : citedWithAnalyte.length > 0 ? citedWithAnalyte : allSpansWithAnalyte;
        for (const entry of entries) {
          const entryLabel = formatAnalyteEntry(entry);
          const base = { ...outputTargetOf(item), analyte, value: entryLabel };
          const allowedEntries = usableSpans.flatMap(([, map]) => map.get(analyte) ?? []);
          const allowedLabels = Array.from(new Set(allowedEntries.map(formatAnalyteEntry)));
          if (entry.rangeBounds) {
            const rangeUnit = entry.rangeUnit ?? entry.unit;
            const idx = rangeIndexFor(item);
            const observed = (bound: string) => idx.hasAnalyteRangeBound(analyte, bound, rangeUnit);
            if (entry.rangeBounds.every(observed)) continue;
            // 참고범위인지는 낱말로 짐작한 것이라 막지 않는다. 의견도 참고범위라고 적었으면 환자 값이라는 주장이 아니다.
            const referenceHit = entry.rangeBounds.every((bound) => observed(bound) || idx.hasReferenceRangeBound(analyte, bound, rangeUnit));
            const written = referenceHit ? buildUnreadNumericIndex(item.text, knownDrugs) : null;
            if (written && entry.rangeBounds.every((bound) => written.hasReferenceRangeBound(analyte, bound))) continue;
            const ownHit = ownEvidence.hasRange(analyte, entry.rangeBounds, rangeUnit);
            if (ownHit && usableSpans.length === 0) continue;
            const rangeText = `${entry.rangeBounds[0]}~${entry.rangeBounds[1]}${rangeUnit}`;
            const advisory = ownHit || referenceHit || (item.kind === 'opinion' && usableSpans.length === 0);
            const message = ownHit
              ? `${item.label}에 평가자가 적은 ${analyte} 범위(${rangeText})가 원문(${allowedLabels.join(', ')})과 다릅니다. 확인하세요.`
              : referenceHit ? `${fieldLabel}의 ${analyte} 범위(${rangeText})는 원문에 참고범위로 적힌 숫자로 보입니다. 환자의 값이 맞는지 확인해 주세요.`
              : `${fieldLabel}의 ${analyte} 범위(${rangeText})${advisory ? '를 원문에서 찾지 못했습니다. 맞는지 확인해 주세요.' : '에 대한 원문 근거가 없습니다.'}`;
            pushViolation(`range|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${rangeText}`,
              { code: 'V3', severity: advisory ? 'warning' : 'error', message, rowKey: item.rowKey ?? item.label, details: { ...base, expected: ownHit ? allowedLabels : [], reason: usableSpans.length === 0 ? 'missing_evidence' : 'contradiction' } },
              advisory ? undefined : rangeText);
            continue;
          }
          const evaluators = ownEvidence.hasScalar(analyte, entry);
          const unreadCheck = () => unreadFor(item, scopedToCitations).some((idx) => idx.hasAnalyteNumber(analyte, entryValueCandidates(entry), entry.unit));
          if (usableSpans.length === 0) {
            if (evaluators) continue;
            const unreadHit = unreadCheck();
            // 검토의견에서 원문에 없는 수치는 파싱 한계나 정상범위 언급일 수 있으므로 의견을 숨기지 않고 안내만 남긴다.
            const advisory = item.kind === 'opinion' || unreadHit;
            const message = unreadHit
              ? unreadNumericMessage(fieldLabel, entryLabel)
              : advisory
                ? `${fieldLabel}의 ${analyte} 수치(${entryLabel})를 원문에서 찾지 못했습니다. 맞는지 확인해 주세요.`
                : `${fieldLabel}의 ${analyte} 수치(${entryLabel})에 대한 원문 근거가 없습니다.`;
            pushViolation(
              `missing|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${entryLabel}`,
              { code: 'V3', severity: advisory ? 'warning' : 'error', message, rowKey: item.rowKey ?? item.label, details: { ...base, expected: [], reason: 'missing_evidence' } },
              advisory ? undefined : entryLabel,
            );
            continue;
          }
          if (allowedEntries.some((allowed) => analyteEntriesMatch(entry, allowed))) continue;
          const unreadHit = !evaluators && unreadCheck();
          const advisory = evaluators || unreadHit;
          const message = evaluators
            ? `${item.label}에 평가자가 적은 ${analyte} 수치(${entryLabel})가 원문(${allowedLabels.join(', ')})과 다릅니다. 확인하세요.`
            : unreadHit ? unreadNumericMessage(fieldLabel, entryLabel) : `${fieldLabel}의 ${analyte} 수치(${entryLabel})가 같은 스팬 원문(${allowedLabels.join(', ')})과 일치하지 않습니다.`;
          pushViolation(
            `contradiction|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${entryLabel}`,
            { code: 'V3', severity: advisory ? 'warning' : 'error', message, rowKey: item.rowKey ?? item.label, details: { ...base, expected: allowedLabels, reason: 'contradiction' } },
            unreadHit ? undefined : entryLabel,
          );
        }
      }
    }
  }

  // 의견·상세내용의 체중·신장도 근거가 있어야 한다.
  const measures = buildPatientMeasureGrounding([source, ...spanTexts.values()].join('\n'));
  for (const item of source.trim() ? sources.filter(({ kind }) => isNarrativeKind(kind)) : []) {
    for (const key of buildPatientMeasureGrounding(item.text, [], { unitOnly: true })) {
      if (measures.has(key)) continue;
      const value = key.split(':').slice(1).join('');
      pushViolation(`${key}|${item.kind}|${item.field}`, {
        code: 'V3', severity: 'error', message: `${item.label}의 체중·신장 수치(${value})에 대한 원문 근거가 없습니다.`, rowKey: item.label,
        details: { kind: item.kind, field: item.field, value, reason: 'measure' },
      }, value);
    }
  }

  // 2) 용량·함량·제형: 인용 스팬(없으면 문서 전체)의 용량으로 나올 수 없는 값만 보류한다.
  const sourceCorpus = [source, ...spanList.map((span) => spanText(span))].filter(Boolean).join('\n');
  if (sourceCorpus.trim()) {
    const rawDoseText = [original, ...(input.spans ?? []).map(spanText)].filter(Boolean).join('\n');
    const doseText = [rawDoseText, confirmedCaseText({ adrRows: table.adrRows, meta: table.meta })].join('\n');
    const wholeGrounding = buildDoseGrounding(doseText, knownDrugs, tableDrugs, allRowDrugs);
    const rawWholeGrounding = buildDoseGrounding(rawDoseText, knownDrugs);
    for (const item of sources) {
      // 이상반응 처치(adrRows.action)는 증상 발생 스팬이 아닌 뒤이은 처방·응급 처치 스팬에 적히는 경우가 많아 원문 전체와 해당 행의 기존 확정값만 대조한다.
      const isAdrAction = item.kind === 'adr' && item.field === 'action';
      const scoped = item.citedSpanIds.length > 0 && Boolean(input.spans?.length) && !isAdrAction;
      const allowedText = scoped
        ? item.citedSpanIds.map((id) => spanTexts.get(id) ?? '').filter(Boolean).join('\n')
        : isAdrAction ? rawDoseText : sourceCorpus;
      const fieldLabel = `${item.label}${item.field ? `.${item.field}` : ''}`;
      const detailsBase = outputTargetOf(item);
      const rowDrug = item.kind === 'suspect' || item.kind === 'concom'
        ? (item.rowKey ?? '').trim() || undefined
        : undefined;
      const skipReference = isNarrativeKind(item.kind) || item.kind === 'output';
      // 행은 원문과 평가자가 적은 그 행만 근거로 삼는다. 다른 회차나 다른 약의 행은 근거가 아니다.
      const allowed = isAdrAction
        ? (item.previous ? buildDoseGrounding(rawDoseText, knownDrugs, [item.previous]) : rawWholeGrounding)
        : scoped || item.previous
          ? buildDoseGrounding(scoped ? allowedText : doseText, knownDrugs, item.previous ? [item.previous] : [])
          : wholeGrounding;
      const spanFindings = validateDoseText(item.text, allowed, isAdrAction ? allowed : wholeGrounding, {
        skipReference,
        knownDrugs,
        ...(rowDrug ? { rowDrug } : {}),
        ...(wholeGrounding.identity ? { identity: wholeGrounding.identity } : {}),
      });
      const verifiedQuotes = scoped && (item.kind === 'suspect' || item.kind === 'concom')
        && (item.field === 'dose' || item.field === 'doseNote' || item.field === 'drug')
        ? item.citedQuotes.filter(({ spanId, quote }) => Boolean(spanTexts.get(spanId)?.includes(quote))).map((ref) => ref.quote)
        : [];
      const quoteFindings = verifiedQuotes.length > 0
        ? validateDoseAgainstRowQuotes(item.text, verifiedQuotes, allowed, {
            knownDrugs,
            ...(rowDrug ? { rowDrug } : {}),
            ...(item.previous ? { previousGrounding: buildDoseGrounding('', knownDrugs, [item.previous]) } : {}),
            skipReference,
            ...(wholeGrounding.identity ? { identity: wholeGrounding.identity } : {}),
          })
        : [];
      const filteredSpanFindings = verifiedQuotes.length > 0
        ? spanFindings.filter((finding) => !(finding.ambiguousAttribution && isDirectlySupportedByRowQuote(
            finding.fact, verifiedQuotes, allowed, { knownDrugs, ...(rowDrug ? { rowDrug } : {}), ...(wholeGrounding.identity ? { identity: wholeGrounding.identity } : {}) },
          )))
        : spanFindings;
      for (const { fact, drug, calculation, ambiguousAttribution } of [...filteredSpanFindings, ...quoteFindings]) {
        const rawUnit = fact.raw.replace(/^[\d.,\s/]+/, '').trim();
        const unreadHit = !calculation && !ambiguousAttribution
          && unreadFor(item, scoped, isAdrAction).some((idx) => idx.hasDrugNumber(drug, fact.rawAmounts, rawUnit, wholeGrounding.identity));
        const advisory = Boolean(calculation || ambiguousAttribution || unreadHit);
        const dosageKind = calculation ? 'calculated' : ambiguousAttribution ? 'ambiguous_attribution' : undefined;
        pushViolation(
          `dosage|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${drug ?? ''}|${fact.raw.replace(/\s+/g, '').toLowerCase()}|${fact.normalized}`,
          {
            code: 'V3',
            severity: advisory ? 'warning' : 'error',
            message: calculation
              ? `${fieldLabel}의 용량('${fact.raw}')은 원문에 없는 계산값입니다(${calculation}). 계산이 맞는지 확인하세요.`
              : ambiguousAttribution
                ? `${fieldLabel}의 용량('${fact.raw}')은 원문에 있으나 같은 문맥의 다른 약물과 혼동될 수 있습니다. 값을 유지했으니 귀속을 확인하세요.`
                : unreadHit ? unreadNumericMessage(fieldLabel, fact.raw)
                  : `${fieldLabel}의 용량·함량 표기('${fact.raw}', ${fact.normalized})가 원문 인용에 없거나 다릅니다.`,
            rowKey: item.rowKey ?? item.label,
            details: {
              ...detailsBase,
              value: fact.normalized,
              reason: 'dosage',
              ...(dosageKind ? { dosageKind } : {}),
              ...(calculation ? { calculation } : {}),
            },
          },
          advisory ? undefined : fact.normalized,
        );
      }
      for (const token of ungroundedFormulationsIn(item.text, `${allowedText}\n${rowText(item.previous)}`, knownDrugs)) {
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
  }

  // 3) 날짜와 기간: 원문에서 찾거나 계산하지 못했다고 틀린 것은 아니다. 값을 지우거나 의견을 보류하지 않고 알린다.
  //    평가자가 적은 날짜가 있는 칸만 그 날짜를 남긴다.
  const dateCorpus = source.trim() ? source : sourceCorpus;
  if (dateCorpus.trim()) {
    const sourceDates = readSourceDates(dateCorpus);
    for (const item of sources) {
      const fieldLabel = `${item.label}${item.field ? `.${item.field}` : ''}`;
      const target = outputTargetOf(item);
      const written = (item.candidates ?? []).some((row) => normalizedDatesIn(String(row[item.field ?? ''] ?? '')).length > 0);
      for (const date of normalizedDatesIn(item.text)) {
        if (isWrittenDate(date, dateCorpus) || isReachableDate(date, sourceDates)) continue;
        pushViolation(`date|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${date}`, {
          code: 'V3',
          severity: written ? 'error' : 'warning',
          message: `${fieldLabel}의 날짜(${date})를 원문에서 찾지 못했습니다. ${written ? '평가자가 적은 날짜를 남겼습니다.' : '맞는지 확인해 주세요.'}`,
          rowKey: item.rowKey ?? item.label,
          details: { ...target, date, reason: 'date' },
        }, written ? date : undefined);
      }
      for (const interval of unmatchedIntervals(item.text, sourceDates)) {
        pushViolation(`interval|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${interval}`, {
          code: 'V3',
          severity: 'warning',
          message: `${fieldLabel}의 기간('${interval}')을 원문의 날짜·간격과 맞춰 보지 못했습니다. 계산이 맞는지 참고하세요.`,
          rowKey: item.rowKey ?? item.label,
          details: { ...target, value: interval, reason: 'interval' },
        });
      }
    }
  }

  return {
    code: 'V3',
    ok: !violations.some((item) => item.severity === 'error'),
    violations,
    warnings: [],
    needsTargetedRepair: violations.some((item) => item.severity === 'error'),
    tamperedTokens: Array.from(new Set(tamperedTokens)),
  };
}
