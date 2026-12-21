import { checkDosageInvariants } from '../../utils/clinicalInvariants';
import {
  compoundStrengthMatches,
  findCompoundPairingMismatches,
  findCompoundStrengths,
  findSingleDosages,
  normalizeDosageToken,
} from '../../utils/clinicalInvariantRules.mjs';
import { rowLabel, spanIdOf, spanText } from './spanGuard';
import type { RowWithSpans, SpanLike, VerificationResult, VerificationViolation } from './types';

const CMP_BEFORE = String.raw`(?:(<=|>=|≤|≥|<|>|이하|미만)\s*)?`;
const CMP_AFTER = String.raw`\s*(이하|미만|이상|초과)?`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)`;
const UNIT = String.raw`(?:\s*(\/µL|\/uL|\/μL|\/mm3|\/mm³|%|U\/L|IU\/L|mg\/dL|g\/dL|ng\/mL|µg\/L|ug\/L|mEq\/L|mmol\/L|µmol\/L|umol\/L|mmHg|bpm|℃|°C))?`;

function analyteRegex(prefix: string): RegExp {
  return new RegExp(`${prefix}\\s*[:=]?\\s*${CMP_BEFORE}${NUM}${CMP_AFTER}${UNIT}`, 'gi');
}

const ANALYTE_PATTERNS: Array<{ analyte: string; re: RegExp; compound?: boolean }> = [
  { analyte: 'BP', re: /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi, compound: true },
  { analyte: 'HR', re: analyteRegex(String.raw`(?:\bHR\b|\bPR\b|맥박|심박수)`) },
  { analyte: 'RR', re: analyteRegex(String.raw`(?:\bRR\b|호흡수)`) },
  { analyte: 'BT', re: analyteRegex(String.raw`(?:\bBT\b|체온)`) },
  { analyte: 'SpO2', re: analyteRegex(String.raw`(?:\bSpO2\b|산소포화도)`) },
  { analyte: 'AST', re: analyteRegex(String.raw`\b(?:AST|GOT)\b`) },
  { analyte: 'ALT', re: analyteRegex(String.raw`\b(?:ALT|GPT)\b`) },
  { analyte: 'ALP', re: analyteRegex(String.raw`\bALP\b`) },
  { analyte: 'GGT', re: analyteRegex(String.raw`\bGGT\b`) },
  { analyte: 'CK', re: analyteRegex(String.raw`\b(?:CK|CPK)\b`) },
  { analyte: 'ANC', re: analyteRegex(String.raw`(?:\bANC\b|절대\s*호중구|호중구\s*수)`) },
  { analyte: 'WBC', re: analyteRegex(String.raw`\bWBC\b`) },
  { analyte: 'PLT', re: analyteRegex(String.raw`\bPLT\b`) },
  { analyte: 'Hb', re: analyteRegex(String.raw`\b(?:Hb|Hgb)\b`) },
  { analyte: 'Cr', re: analyteRegex(String.raw`(?:\b(?:SCr|Cr)\b|크레아티닌|creatinine)`) },
  { analyte: 'T.Bil', re: analyteRegex(String.raw`(?:\bT\.?Bil\b|빌리루빈|bilirubin)`) },
  { analyte: 'CRP', re: analyteRegex(String.raw`\b(?:CRP|hs-CRP)\b`) },
  { analyte: 'LDL', re: analyteRegex(String.raw`\bLDL(?:[-\s]?C)?\b`) },
  { analyte: 'INR', re: analyteRegex(String.raw`\bINR\b`) },
];

export interface NumericFormulationInput {
  sourceText?: string;
  rawText?: string;
  outputText?: string;
  opinion?: string;
  detail?: string;
  spans?: readonly SpanLike[];
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  /** 상대 날짜 계산의 기준일이 확인된 경우에만 전달한다. */
  referenceDate?: string;
}

export interface NumericFormulationResult extends VerificationResult {
  needsTargetedRepair: boolean;
  tamperedTokens: string[];
}

export interface AnalyteEntry {
  raw: string;
  value: string;
  comparator: string;
  unit: string;
}

function normalizeNumberToken(raw: string): string {
  const cleaned = raw.replace(/,/g, '');
  const num = Number(cleaned);
  return Number.isFinite(num) ? String(num) : cleaned;
}

function normalizeComparator(raw: string): string {
  const value = raw.trim();
  if (value === '이하' || value === '≤') return '<=';
  if (value === '미만') return '<';
  if (value === '이상' || value === '≥') return '>=';
  if (value === '초과') return '>';
  if (value === '<=' || value === '>=' || value === '<' || value === '>') return value;
  return '';
}

function normalizeAnalyteUnit(raw: string): string {
  const unit = raw.trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3');
  if (unit === 'u/l') return 'u/l';
  if (unit === 'ug/l') return 'mcg/l';
  return unit;
}

function extractAnalyteEntries(text: string): Map<string, AnalyteEntry[]> {
  const out = new Map<string, AnalyteEntry[]>();
  for (const { analyte, re, compound } of ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of text.matchAll(regex)) {
      let entry: AnalyteEntry;
      if (compound) {
        entry = { raw: match[0], value: `${normalizeNumberToken(match[1])}/${normalizeNumberToken(match[2])}`, comparator: '', unit: '' };
      } else {
        const comparator = normalizeComparator(match[1] ?? '') || normalizeComparator(match[3] ?? '');
        entry = {
          raw: match[0].trim(),
          value: normalizeNumberToken(match[2]),
          comparator,
          unit: match[4] ? normalizeAnalyteUnit(match[4]) : '',
        };
      }
      if (!out.has(analyte)) out.set(analyte, []);
      out.get(analyte)!.push(entry);
    }
  }
  return out;
}

export function extractAnalytePairs(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [analyte, entries] of extractAnalyteEntries(text)) {
    out.set(analyte, new Set(entries.map((entry) => `${entry.comparator}${entry.value}${entry.unit}`)));
  }
  return out;
}

function analyteMatches(output: AnalyteEntry, source: AnalyteEntry): boolean {
  if (output.value !== source.value) return false;
  if (output.comparator !== source.comparator) return false;
  if (output.unit && source.unit && output.unit !== source.unit) return false;
  return true;
}

function formatEntry(entry: AnalyteEntry): string {
  return `${entry.comparator}${entry.value}${entry.unit}`;
}

type RowKind = 'adr' | 'suspect' | 'concom';

interface OutputSource {
  label: string;
  text: string;
  kind: 'output' | 'opinion' | 'detail' | RowKind;
  rowIndex?: number;
  rowKey?: string;
  field?: string;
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

function rowSources(rows: readonly RowWithSpans[] | undefined, kind: RowKind): OutputSource[] {
  if (!rows?.length) return [];
  const out: OutputSource[] = [];
  rows.forEach((row, rowIndex) => {
    const label = `${kind === 'adr' ? '이상반응' : kind === 'suspect' ? '의심약' : '병용약'} ${rowLabel(row)}`;
    const record = row as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(record)) {
      if (ROW_SKIP_FIELDS.has(field) || typeof value !== 'string' || !value.trim()) continue;
      out.push({
        label,
        text: value,
        kind,
        rowIndex,
        rowKey: rowLabel(row),
        field,
        citedSpanIds: citedSpanIdsOf(row),
      });
    }
  });
  return out;
}

const RELATIVE_DATE_RE = /(\d+)\s*(초|분|시간|일|주|개월|년)\s*(후|뒤|만에|전|이내|경)/g;

function normalizedRelativeDates(text: string): string[] {
  return Array.from(text.matchAll(RELATIVE_DATE_RE), (match) => `${match[1]}${match[2]}${match[3]}`.replace(/\s+/g, ''));
}

function addRelativeDays(iso: string, amount: number, unit: string, direction: 'after' | 'before'): string | null {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return null;
  const sign = direction === 'after' ? 1 : -1;
  if (unit === '초' || unit === '분' || unit === '시간') {
    date.setUTCHours(date.getUTCHours() + sign * amount * (unit === '초' ? 1 : unit === '분' ? 60 : 3600) / 3600);
  } else if (unit === '일') {
    date.setUTCDate(date.getUTCDate() + sign * amount);
  } else if (unit === '주') {
    date.setUTCDate(date.getUTCDate() + sign * amount * 7);
  } else if (unit === '개월') {
    date.setUTCMonth(date.getUTCMonth() + sign * amount);
  } else {
    date.setUTCFullYear(date.getUTCFullYear() + sign * amount);
  }
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** 원문에 명시된 절대 날짜와 상대 간격이 모두 있을 때만 파생 날짜를 허용한다. */
function deriveAnchoredDates(sourceText: string): Set<string> {
  const out = new Set<string>();
  const dateRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
  const anchors = Array.from(sourceText.matchAll(dateRe), (m) => `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  if (anchors.length === 0) return out;
  for (const match of sourceText.matchAll(RELATIVE_DATE_RE)) {
    const amount = Number(match[1]);
    const unit = match[2];
    const direction = match[3] === '전' ? 'before' : 'after';
    if (!Number.isFinite(amount)) continue;
    for (const anchor of anchors) {
      const derived = addRelativeDays(anchor, amount, unit, direction);
      if (derived) out.add(derived);
    }
  }
  return out;
}

function normalizeDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const ISO_DATE_RE = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
const FORMULATION_RE = /\b(ER|SR|XR|CR|SEMI|JR|FORTE)\b|(서방|세미|주니어)/gi;

function normalizedDatesIn(text: string): string[] {
  return Array.from(text.matchAll(ISO_DATE_RE), (m) => normalizeDate(m[1], m[2], m[3]));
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
    const expected = String(details.value ?? '');
    if (!analyte || !expected) return false;
    const entries = extractAnalyteEntries(text).get(analyte) ?? [];
    return entries.some((entry) => formatEntry(entry) === expected);
  }
  if (reason === 'dosage') {
    const expected = String(details.value ?? '');
    return Boolean(expected) && dosageTokensOf(text).includes(expected);
  }
  if (reason === 'formulation') {
    const expected = String(details.value ?? '').toLowerCase();
    if (!expected) return false;
    return Array.from(text.matchAll(FORMULATION_RE)).some((match) => (match[0] || '').toLowerCase() === expected);
  }
  if (reason === 'date') {
    const expected = String(details.date ?? '');
    return Boolean(expected) && normalizedDatesIn(text).includes(expected);
  }
  if (reason === 'relative_date') {
    const expected = String(details.value ?? '');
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
  const source = String(input.rawText ?? input.sourceText ?? '');
  const spanList = input.spans?.length
    ? input.spans
    : source.trim()
      ? [{ spanId: 'source', rawExcerpt: source }]
      : [];

  const spanEntries = new Map<string, Map<string, AnalyteEntry[]>>();
  const spanTexts = new Map<string, string>();
  for (const span of spanList) {
    const text = spanText(span);
    if (!text.trim()) continue;
    const id = spanIdOf(span) || String(spanEntries.size);
    spanEntries.set(id, extractAnalyteEntries(text));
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
      const outputEntries = extractAnalyteEntries(item.text);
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
            ...(item.field ? { field: item.field } : {}),
            citedSpanIds: item.citedSpanIds,
            analyte,
            value: formatEntry(entry),
          };
          if (usableSpans.length === 0) {
            pushViolation(
              `missing|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${formatEntry(entry)}`,
              {
                code: 'V3',
                severity: 'error',
                message: `${item.label}${item.field ? `.${item.field}` : ''}의 ${analyte} 수치(${formatEntry(entry)})에 대한 원문 근거가 없습니다.`,
                rowKey: item.rowKey ?? item.label,
                details: { ...base, expected: [], reason: 'missing_evidence' },
              },
              formatEntry(entry),
            );
            continue;
          }
          const allowedEntries = usableSpans.flatMap(([, map]) => map.get(analyte) ?? []);
          if (allowedEntries.some((allowed) => analyteMatches(entry, allowed))) continue;
          const allowedLabels = Array.from(new Set(allowedEntries.map(formatEntry)));
          pushViolation(
            `contradiction|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${formatEntry(entry)}`,
            {
              code: 'V3',
              severity: 'error',
              message: `${item.label}${item.field ? `.${item.field}` : ''}의 ${analyte} 수치(${formatEntry(entry)})가 같은 스팬 원문(${allowedLabels.join(', ')})과 일치하지 않습니다.`,
              rowKey: item.rowKey ?? item.label,
              details: { ...base, expected: allowedLabels, reason: 'contradiction' },
            },
            formatEntry(entry),
          );
        }
      }
    }
  }

  // 2) 용량·함량·제형: 인용 스팬(없으면 문서 전체)의 같은 표기만 허용하고 표기 차이는 동등하게 본다.
  const sourceCorpus = [source, ...spanList.map((span) => spanText(span))].filter(Boolean).join('\n');
  if (sourceCorpus.trim()) {
    const allOutputText = sources.map((item) => item.text).join('\n');
    const dosage = checkDosageInvariants(source, allOutputText);
    dosage.warnings.forEach((message) => warnings.push(message));
    const sourceFormulations = new Set(Array.from(sourceCorpus.matchAll(FORMULATION_RE), (m) => (m[0] || '').toLowerCase()));
    const reportedDosageValues = new Set<string>();
    for (const item of sources) {
      const scoped = item.citedSpanIds.length > 0 && Boolean(input.spans?.length);
      const allowedText = scoped
        ? item.citedSpanIds.map((id) => spanTexts.get(id) ?? '').filter(Boolean).join('\n')
        : sourceCorpus;
      const allowedSingles = new Set(findSingleDosages(allowedText).map((single) => single.token));
      const allowedCompounds = findCompoundStrengths(allowedText);
      const fieldLabel = `${item.label}${item.field ? `.${item.field}` : ''}`;
      const detailsBase = {
        kind: item.kind,
        ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
        ...(item.rowKey ? { rowKey: item.rowKey } : {}),
        ...(item.field ? { field: item.field } : {}),
        citedSpanIds: item.citedSpanIds,
      };
      for (const compound of findCompoundStrengths(item.text)) {
        if (allowedCompounds.some((allowed) => compoundStrengthMatches(allowed, compound))) continue;
        const value = normalizeDosageToken(compound.raw);
        if (!value) continue;
        reportedDosageValues.add(value);
        pushViolation(
          `dosage|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${value}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${fieldLabel}의 복합제 함량('${compound.raw}', ${value})이 원문 인용에 없거나 다릅니다.`,
            rowKey: item.rowKey ?? item.label,
            details: { ...detailsBase, value, reason: 'dosage' },
          },
          value,
        );
      }
      for (const single of findSingleDosages(item.text)) {
        if (!single.token || allowedSingles.has(single.token)) continue;
        reportedDosageValues.add(single.token);
        pushViolation(
          `dosage|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${single.token}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${fieldLabel}의 용량·함량 표기('${single.raw || single.token}', ${single.token})가 원문 인용에 없거나 다릅니다.`,
            rowKey: item.rowKey ?? item.label,
            details: { ...detailsBase, value: single.token, reason: 'dosage' },
          },
          single.token,
        );
      }
      if (sourceFormulations.size === 0) continue;
      const allowedFormulations = new Set(Array.from(allowedText.matchAll(FORMULATION_RE), (m) => (m[0] || '').toLowerCase()));
      for (const match of item.text.matchAll(FORMULATION_RE)) {
        const token = (match[0] || '').toLowerCase();
        if (!token || allowedFormulations.has(token)) continue;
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
    const sourceDates = new Set<string>(Array.from(sourceCorpus.matchAll(dateRe), (m) => normalizeDate(m[1], m[2], m[3])));
    for (const derived of deriveAnchoredDates(sourceCorpus)) sourceDates.add(derived);
    const sourceRelativeDates = new Set(normalizedRelativeDates(sourceCorpus));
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
              ...(item.field ? { field: item.field } : {}),
              citedSpanIds: item.citedSpanIds,
              date: normalized,
              reason: 'date',
            },
          },
          normalized,
        );
      }
      for (const relative of normalizedRelativeDates(item.text)) {
        if (sourceRelativeDates.has(relative)) continue;
        pushViolation(
          `relative-date|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${relative}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${item.label}${item.field ? `.${item.field}` : ''}의 상대 날짜 표현('${relative}')이 원문 근거와 일치하지 않습니다.`,
            rowKey: item.rowKey ?? item.label,
            details: {
              kind: item.kind,
              ...(item.rowIndex !== undefined ? { rowIndex: item.rowIndex } : {}),
              ...(item.rowKey ? { rowKey: item.rowKey } : {}),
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
