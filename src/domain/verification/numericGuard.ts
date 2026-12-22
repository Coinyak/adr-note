import { checkDosageInvariants } from '../../utils/clinicalInvariants';
import { rowLabel, spanIdOf, spanText } from './spanGuard';
import {
  analyteEntriesMatch,
  extractAnalyteEntries,
  formatAnalyteEntry,
  isReferenceNumericContext,
  type AnalyteEntry,
} from './numericEvidence';
import { buildNumericGrounding, deriveKnownDrugs, validateNumericFacts } from './numericFacts';
import type { RowWithSpans, SpanLike, VerificationResult, VerificationViolation } from './types';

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
}

export interface NumericFormulationResult extends VerificationResult {
  needsTargetedRepair: boolean;
  tamperedTokens: string[];
}

export function extractAnalytePairs(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [analyte, entries] of extractAnalyteEntries(text)) {
    out.set(analyte, new Set(entries.map((entry) => `${entry.comparator}${entry.value}`)));
  }
  return out;
}

const FORMULATION_RE = /\b(?:ER|SR|XR|CR|SEMI|JR|FORTE)\b|(?:서방|세미|주니어)/gi;

/** V3. Numeric & Formulation Guard: 같은 스팬의 분석물 수치, 용량·함량, 인용 가능한 날짜를 차단한다. */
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
    spanTexts.set(id, text);
    const entries = new Map<string, AnalyteEntry[]>();
    for (const [analyte, list] of extractAnalyteEntries(text)) {
      const usable = list.filter((entry) => !isReferenceNumericContext(text, entry.start, entry.end));
      if (usable.length > 0) entries.set(analyte, usable);
    }
    spanEntries.set(id, entries);
  }
  const outputTexts: Array<{ label: string; text: string; skipReference: boolean }> = [
    ...(input.outputText ? [{ label: '출력', text: input.outputText, skipReference: true }] : []),
    ...(input.opinion ? [{ label: '검토의견', text: input.opinion, skipReference: true }] : []),
    ...(input.detail ? [{ label: '상세내용', text: input.detail, skipReference: true }] : []),
    ...(input.adrRows ?? []).map((row) => ({ label: `이상반응 ${rowLabel(row)}`, text: JSON.stringify(row), skipReference: false })),
    ...(input.suspectRows ?? []).map((row) => ({ label: `의심약 ${rowLabel(row)}`, text: JSON.stringify(row), skipReference: false })),
    ...(input.concomRows ?? []).map((row) => ({ label: `병용약 ${rowLabel(row)}`, text: JSON.stringify(row), skipReference: false })),
  ].filter((item) => item.text.trim());

  const pushViolation = (key: string, violation: VerificationViolation, token?: string) => {
    if (seenViolations.has(key)) return;
    seenViolations.add(key);
    if (token) tamperedTokens.push(token);
    violations.push(violation);
  };

  if (spanEntries.size > 0) {
    for (const { label, text, skipReference } of outputTexts) {
      for (const [analyte, entries] of extractAnalyteEntries(text)) {
        const outputEntries = skipReference
          ? entries.filter((entry) => !isReferenceNumericContext(text, entry.start, entry.end))
          : entries;
        if (outputEntries.length === 0) continue;
        const matchingSpans = [...spanEntries.entries()].filter(([, map]) => map.has(analyte));
        if (matchingSpans.length === 0) continue;
        const allowedEntries = matchingSpans.flatMap(([, map]) => map.get(analyte) ?? []);
        for (const entry of outputEntries) {
          const value = formatAnalyteEntry(entry);
          const matched = allowedEntries.filter((allowed) => analyteEntriesMatch(entry, allowed));
          if (matched.length > 0) {
            // 원문에 단위가 없으면 값은 유지하고, 새로 붙은 단위만 확인하도록 안내한다.
            if (entry.unit && matched.every((allowed) => !allowed.unit)) {
              const notice = `${label}의 ${analyte} 단위(${entry.unit})가 원문에는 적혀 있지 않습니다. 확인하세요.`;
              if (!warnings.includes(notice)) warnings.push(notice);
            }
            continue;
          }
          const allowedLabels = Array.from(new Set(allowedEntries.map(formatAnalyteEntry)));
          pushViolation(
            `analyte|${label}|${analyte}|${value}`,
            {
              code: 'V3',
              severity: 'error',
              message: `${label}의 ${analyte} 수치(${value})가 같은 스팬 원문(${allowedLabels.join(', ')})과 일치하지 않습니다.`,
              rowKey: label,
              details: { analyte, value, expected: allowedLabels },
            },
            value,
          );
        }
      }
    }
  }

  const sourceCorpus = [source, ...spanTexts.values()].filter((item) => item.trim()).join('\n');
  if (sourceCorpus.trim()) {
    const allOutputText = outputTexts.map((item) => item.text).join('\n');
    const dosage = checkDosageInvariants(source, allOutputText);
    dosage.violations.forEach((message) => {
      tamperedTokens.push(message);
      pushViolation(`compound|${message}`, { code: 'V3', severity: 'error', message });
    });
    dosage.warnings.forEach((message) => warnings.push(message));

    const knownDrugs = deriveKnownDrugs([
      ...(input.suspectRows ?? []).map((row) => ({ drug: String(row.drug ?? '') })),
      ...(input.concomRows ?? []).map((row) => ({ drug: String(row.drug ?? '') })),
    ]);
    const grounding = buildNumericGrounding(sourceCorpus, knownDrugs);
    for (const { label, text, skipReference } of outputTexts) {
      for (const violation of validateNumericFacts(text, grounding, { skipReference })) {
        if (violation.kind !== 'dose') continue;
        tamperedTokens.push(violation.raw);
        pushViolation(
          `dose|${label}|${violation.key}|${violation.reason}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${label}의 용량·함량 표기('${violation.raw}')가 원문 인용에 없거나 다릅니다.`,
            rowKey: label,
            details: { value: violation.key.replace(/^dose:/, ''), reason: violation.reason },
          },
          violation.raw,
        );
      }
    }

    const allowedFormulations = new Set(
      Array.from(sourceCorpus.matchAll(FORMULATION_RE), (match) => (match[0] || '').toLowerCase()),
    );
    for (const { label, text } of outputTexts) {
      for (const match of text.matchAll(FORMULATION_RE)) {
        const token = (match[0] || '').toLowerCase();
        if (!token || allowedFormulations.has(token)) continue;
        tamperedTokens.push(token);
        pushViolation(
          `formulation|${label}|${token}`,
          {
            code: 'V3',
            severity: 'error',
            message: `${label}의 함량·제형 표기('${token}')가 원문에 존재하지 않습니다.`,
            rowKey: label,
            details: { value: token, reason: 'formulation' },
          },
          token,
        );
      }
    }

    const dateRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
    const normalizeDate = (y: string, m: string, d: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const sourceDates = new Set<string>(Array.from(source.matchAll(dateRe), (m) => normalizeDate(m[1], m[2], m[3])));
    for (const span of spanList) {
      for (const m of spanText(span).matchAll(dateRe)) {
        sourceDates.add(normalizeDate(m[1], m[2], m[3]));
      }
    }
    const reported = new Set<string>();
    for (const { label, text } of outputTexts) {
      for (const m of text.matchAll(dateRe)) {
        const normalized = normalizeDate(m[1], m[2], m[3]);
        if (reported.has(normalized) || sourceDates.has(normalized)) continue;
        reported.add(normalized);
        violations.push({
          code: 'V3',
          severity: 'error',
          message: `${label}에 원문·인용 스팬에 없는 날짜(${normalized})가 생성되었습니다.`,
          rowKey: label,
          details: { date: normalized },
        });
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
