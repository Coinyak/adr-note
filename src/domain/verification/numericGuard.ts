import { checkDosageInvariants } from '../../utils/clinicalInvariants';
import { rowLabel, spanIdOf, spanText } from './spanGuard';
import type { RowWithSpans, SpanLike, VerificationResult, VerificationViolation } from './types';

const ANALYTE_PATTERNS: Array<{ analyte: string; re: RegExp; compound?: boolean }> = [
  { analyte: 'BP', re: /(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi, compound: true },
  { analyte: 'HR', re: /(?:\bHR\b|\bPR\b|맥박|심박수)\s*[:=]?\s*(\d{2,3})/gi },
  { analyte: 'RR', re: /(?:\bRR\b|호흡수)\s*[:=]?\s*(\d{1,2})/gi },
  { analyte: 'BT', re: /(?:\bBT\b|체온)\s*[:=]?\s*(3\d(?:\.\d)?|4[0-2](?:\.\d)?)/gi },
  { analyte: 'SpO2', re: /(?:\bSpO2\b|산소포화도)\s*[:=]?\s*(\d{2,3})/gi },
  { analyte: 'AST', re: /\b(?:AST|GOT)\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'ALT', re: /\b(?:ALT|GPT)\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'ALP', re: /\bALP\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'GGT', re: /\bGGT\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'CK', re: /\b(?:CK|CPK)\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'ANC', re: /(?:\bANC\b|절대\s*호중구|호중구\s*수)\s*[:=]?\s*(?:[<≤>≥]\s*)?(\d+(?:\.\d+)?)/gi },
  { analyte: 'WBC', re: /\bWBC\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'PLT', re: /\bPLT\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'Hb', re: /\b(?:Hb|Hgb)\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'Cr', re: /(?:\b(?:SCr|Cr)\b|크레아티닌|creatinine)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'T.Bil', re: /(?:\bT\.?Bil\b|빌리루빈|bilirubin)\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'CRP', re: /\b(?:CRP|hs-CRP)\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'LDL', re: /\bLDL(?:[-\s]?C)?\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
  { analyte: 'INR', re: /\bINR\b\s*[:=]?\s*(\d+(?:\.\d+)?)/gi },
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
}

export interface NumericFormulationResult extends VerificationResult {
  needsTargetedRepair: boolean;
  tamperedTokens: string[];
}

export function extractAnalytePairs(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { analyte, re, compound } of ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of text.matchAll(regex)) {
      const value = compound ? `${match[1]}/${match[2]}` : match[1];
      if (!out.has(analyte)) out.set(analyte, new Set());
      out.get(analyte)!.add(value);
    }
  }
  return out;
}

/** V3. Numeric & Formulation Guard: 동일 스팬 분석물+수치 쌍, 함량·제형 변조, 날짜 창작을 차단한다. */
export function verifyNumericFormulationGuard(input: NumericFormulationInput): NumericFormulationResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const tamperedTokens: string[] = [];
  const source = String(input.rawText ?? input.sourceText ?? '');
  const outputTexts: Array<{ label: string; text: string }> = [
    ...(input.outputText ? [{ label: '출력', text: input.outputText }] : []),
    ...(input.opinion ? [{ label: '검토의견', text: input.opinion }] : []),
    ...(input.detail ? [{ label: '상세내용', text: input.detail }] : []),
    ...(input.adrRows ?? []).map((row) => ({ label: `이상반응 ${rowLabel(row)}`, text: JSON.stringify(row) })),
    ...(input.suspectRows ?? []).map((row) => ({ label: `의심약 ${rowLabel(row)}`, text: JSON.stringify(row) })),
    ...(input.concomRows ?? []).map((row) => ({ label: `병용약 ${rowLabel(row)}`, text: JSON.stringify(row) })),
  ].filter((item) => item.text.trim());

  const spanPairs = new Map<string, Map<string, Set<string>>>();
  const spanList = input.spans?.length
    ? input.spans
    : source.trim()
      ? [{ spanId: 'source', rawExcerpt: source }]
      : [];
  for (const span of spanList) {
    const text = spanText(span);
    if (!text.trim()) continue;
    spanPairs.set(spanIdOf(span) || String(spanPairs.size), extractAnalytePairs(text));
  }

  if (spanPairs.size > 0) {
    const sourcePairs = extractAnalytePairs(source);
    for (const { label, text } of outputTexts) {
      const outputPairs = extractAnalytePairs(text);
      for (const [analyte, values] of outputPairs) {
        const matchingSpans = [...spanPairs.entries()].filter(([, pairs]) => pairs.has(analyte));
        if (matchingSpans.length === 0) {
          const sourceValues = sourcePairs.get(analyte);
          if (!sourceValues?.size) {
            for (const value of values) {
              violations.push({
                code: 'V3',
                severity: 'error',
                message: `${label}의 ${analyte} 수치(${value})가 원문에 존재하지 않습니다.`,
                rowKey: label,
                details: { analyte, value, expected: [] },
              });
            }
          } else {
            for (const value of values) {
              if (sourceValues.has(value)) continue;
              violations.push({
                code: 'V3',
                severity: 'error',
                message: `${label}의 ${analyte} 수치(${value})가 원문(${[...sourceValues].join(', ')})과 일치하지 않습니다.`,
                rowKey: label,
                details: { analyte, value, expected: [...sourceValues] },
              });
            }
          }
          continue;
        }
        const allowed = new Set<string>();
        matchingSpans.forEach(([, pairs]) => pairs.get(analyte)?.forEach((value) => allowed.add(value)));
        for (const value of values) {
          if (!allowed.has(value)) {
            violations.push({
              code: 'V3',
              severity: 'error',
              message: `${label}의 ${analyte} 수치(${value})가 같은 스팬 원문(${[...allowed].join(', ')})과 일치하지 않습니다.`,
              rowKey: label,
              details: { analyte, value, expected: [...allowed] },
            });
          }
        }
      }
    }
  }

  if (source.trim()) {
    const dosage = checkDosageInvariants(source, outputTexts.map((item) => item.text).join('\n'));
    dosage.violations.forEach((message) => {
      tamperedTokens.push(message);
      violations.push({ code: 'V3', severity: 'error', message });
    });
    dosage.warnings.forEach((message) => warnings.push(message));
    const suffixRe = /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|ml|g))\b|(ER|SR|XR|CR|SEMI|JR|FORTE)\b|(서방|세미|주니어)/gi;
    const normalizeSuffix = (value: string) => value.toLowerCase().replace(/\s+/g, '');
    const sourceSuffixes = new Set(Array.from(source.matchAll(suffixRe), (m) => normalizeSuffix(m[0] || '')));
    for (const { label, text } of outputTexts) {
      for (const match of text.matchAll(suffixRe)) {
        const token = normalizeSuffix(match[0] || '');
        if (!token || sourceSuffixes.has(token)) continue;
        tamperedTokens.push(token);
        violations.push({
          code: 'V3',
          severity: 'error',
          message: `${label}의 함량·제형 표기('${match[0].trim()}')가 원문에 존재하지 않습니다.`,
          rowKey: label,
        });
      }
    }
    const dateRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
    const normalizeDate = (y: string, m: string, d: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const sourceDates = new Set(Array.from(source.matchAll(dateRe), (m) => normalizeDate(m[1], m[2], m[3])));
    for (const m of source.matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
      sourceDates.add(normalizeDate(m[1], m[2], m[3]));
    }
    const referenceYear = source.match(/\b((?:19|20)\d{2})\b/)?.[1];
    if (referenceYear) {
      for (const m of source.matchAll(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
        sourceDates.add(normalizeDate(referenceYear, m[1], m[2]));
      }
      for (const m of source.matchAll(/(?<![\d./-])(\d{1,2})\/(\d{1,2})(?![\d./])/g)) {
        sourceDates.add(normalizeDate(referenceYear, m[1], m[2]));
      }
    }
    for (const span of spanList) {
      for (const m of spanText(span).matchAll(dateRe)) {
        sourceDates.add(normalizeDate(m[1], m[2], m[3]));
      }
      for (const m of spanText(span).matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
        sourceDates.add(normalizeDate(m[1], m[2], m[3]));
      }
    }
    const reported = new Set<string>();
    for (const { label, text } of outputTexts) {
      const outputNormalizedDates: string[] = [];
      for (const m of text.matchAll(dateRe)) outputNormalizedDates.push(normalizeDate(m[1], m[2], m[3]));
      for (const m of text.matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
        outputNormalizedDates.push(normalizeDate(m[1], m[2], m[3]));
      }
      for (const normalized of outputNormalizedDates) {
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
    tamperedTokens,
  };
}

export function verifyV3NumericFormulation(input: NumericFormulationInput): NumericFormulationResult {
  return verifyNumericFormulationGuard(input);
}
