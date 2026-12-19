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

interface DateToken {
  start: number;
  end: number;
  date: string;
}

interface AnalyteToken {
  start: number;
  end: number;
  analyte: string;
  value: string;
}

function normalizeIsoDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

function collectDateTokens(text: string, referenceYear?: string): DateToken[] {
  const tokens: DateToken[] = [];
  const overlaps = (start: number, end: number) => tokens.some((token) => start < token.end && end > token.start);
  for (const m of text.matchAll(/[0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2}/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if ((start > 0 && /\d/.test(text[start - 1])) || (end < text.length && /\d/.test(text[end]))) continue;
    const parts = m[0].split(/[-/.]/);
    if (parts.length !== 3) continue;
    tokens.push({ start, end, date: normalizeIsoDate(parts[0], parts[1], parts[2]) });
  }
  for (const m of text.matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
    const start = m.index ?? 0;
    tokens.push({ start, end: start + m[0].length, date: normalizeIsoDate(m[1], m[2], m[3]) });
  }
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(start, end) || /\d{4}\s*년\s*$/.test(text.slice(0, start))) continue;
    const monthNum = Number(m[1]);
    const dayNum = Number(m[2]);
    if (monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) continue;
    const month = String(monthNum).padStart(2, '0');
    const day = String(dayNum).padStart(2, '0');
    tokens.push({ start, end, date: referenceYear ? `${referenceYear}-${month}-${day}` : `${month}-${day}` });
  }
  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})\/(\d{1,2})(?![\d./])/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(start, end)) continue;
    const monthNum = Number(m[1]);
    const dayNum = Number(m[2]);
    if (monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) continue;
    const month = String(monthNum).padStart(2, '0');
    const day = String(dayNum).padStart(2, '0');
    tokens.push({ start, end, date: referenceYear ? `${referenceYear}-${month}-${day}` : `${month}-${day}` });
  }
  tokens.sort((a, b) => a.start - b.start);
  return tokens;
}

function tokenMonthDay(date: string): string {
  return date.length === 10 ? date.slice(5) : date;
}

function collectAnalyteTokens(text: string): AnalyteToken[] {
  const tokens: AnalyteToken[] = [];
  for (const { analyte, re, compound } of ANALYTE_PATTERNS) {
    const regex = new RegExp(re.source, re.flags);
    for (const match of text.matchAll(regex)) {
      const start = match.index ?? 0;
      tokens.push({
        start,
        end: start + match[0].length,
        analyte,
        value: compound ? `${match[1]}/${match[2]}` : match[1],
      });
    }
  }
  return tokens;
}

/**
 * 날짜와 수치를 같은 절·쉼표 구간에서 연결한다.
 * 날짜만 있는 줄/머리표는 다음 수치 줄로 이어 주고, 한 구간에 날짜가 둘이면 가까운 날짜만 쓴다.
 */
function collectDatedAnalyteValues(text: string, referenceYear?: string): Map<string, Map<string, Set<string>>> {
  const out = new Map<string, Map<string, Set<string>>>();
  const add = (analyte: string, date: string, value: string) => {
    if (!out.has(analyte)) out.set(analyte, new Map());
    const byDate = out.get(analyte)!;
    if (!byDate.has(date)) byDate.set(date, new Set());
    byDate.get(date)!.add(value);
  };
  let pendingDate = '';
  for (const clause of text.split(/[\n\r;。；]+|\.(?!\d)/)) {
    if (!clause.trim()) continue;
    let activeDate = '';
    for (const chunk of clause.split(/,(?!\d)\s*/)) {
      if (!chunk.trim()) continue;
      const dates = collectDateTokens(chunk, referenceYear);
      const analytes = collectAnalyteTokens(chunk);
      if (dates.length > 0) {
        if (analytes.length > 0) {
          for (const token of analytes) {
            let best: DateToken | null = null;
            let bestDistance = Infinity;
            let ambiguous = false;
            for (const date of dates) {
              const distance = token.start >= date.end
                ? token.start - date.end
                : date.start >= token.end
                  ? date.start - token.end
                  : 0;
              if (distance < bestDistance) {
                bestDistance = distance;
                best = date;
                ambiguous = false;
              } else if (distance === bestDistance) {
                ambiguous = true;
              }
            }
            if (best && !ambiguous) add(token.analyte, best.date, token.value);
          }
          activeDate = dates[dates.length - 1].date;
          pendingDate = '';
        } else {
          activeDate = dates[dates.length - 1].date;
          pendingDate = activeDate;
        }
        continue;
      }
      if (analytes.length > 0) {
        const targetDate = activeDate || pendingDate;
        if (!targetDate) continue;
        for (const token of analytes) add(token.analyte, targetDate, token.value);
      }
    }
  }
  return out;
}

function mergeDatedAnalyteValues(
  target: Map<string, Map<string, Set<string>>>,
  incoming: Map<string, Map<string, Set<string>>>,
): void {
  for (const [analyte, byDate] of incoming) {
    if (!target.has(analyte)) target.set(analyte, new Map());
    const targetByDate = target.get(analyte)!;
    for (const [date, values] of byDate) {
      if (!targetByDate.has(date)) targetByDate.set(date, new Set());
      values.forEach((value) => targetByDate.get(date)!.add(value));
    }
  }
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
    const dateRe = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g;
    const normalizeDate = normalizeIsoDate;
    const referenceYear = source.match(/\b((?:19|20)\d{2})\b/)?.[1];
    const sourceTokens = [
      ...collectDateTokens(source, referenceYear),
      ...spanList.flatMap((span) => collectDateTokens(spanText(span), referenceYear)),
    ];
    const sourceDates = new Set(sourceTokens.map((token) => token.date).filter((date) => date.length === 10));
    const sourceMonthDays = new Set(sourceTokens.map((token) => tokenMonthDay(token.date)));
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
      for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
        const start = m.index ?? 0;
        if (/\d{4}\s*년\s*$/.test(text.slice(0, start))) continue;
        const monthDay = `${String(Number(m[1])).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`;
        if (sourceMonthDays.has(monthDay)) continue;
        const display = referenceYear ? normalizeDate(referenceYear, m[1], m[2]) : `${Number(m[1])}월 ${Number(m[2])}일`;
        const reportKey = `monthday:${monthDay}`;
        if (reported.has(reportKey)) continue;
        reported.add(reportKey);
        violations.push({
          code: 'V3',
          severity: 'error',
          message: `${label}에 원문·인용 스팬에 없는 날짜(${display})가 생성되었습니다.`,
          rowKey: label,
          details: { date: display },
        });
      }
    }
    const sourceDatedValues = new Map<string, Map<string, Set<string>>>();
    mergeDatedAnalyteValues(sourceDatedValues, collectDatedAnalyteValues(source, referenceYear));
    for (const span of spanList) {
      mergeDatedAnalyteValues(sourceDatedValues, collectDatedAnalyteValues(spanText(span), referenceYear));
    }
    const reportedBindings = new Set<string>();
    for (const { label, text } of outputTexts) {
      const outputDatedValues = collectDatedAnalyteValues(text, referenceYear);
      for (const [analyte, byDate] of outputDatedValues) {
        const sourceByDate = sourceDatedValues.get(analyte);
        if (!sourceByDate || sourceByDate.size === 0) continue;
        const allSourceValues = new Set<string>();
        sourceByDate.forEach((values) => values.forEach((value) => allSourceValues.add(value)));
        const sourceDateList = [...sourceByDate.entries()]
          .map(([date, values]) => `${date}(${[...values].join(', ')})`)
          .join(', ');
        for (const [date, values] of byDate) {
          const monthDay = tokenMonthDay(date);
          let allowed = sourceByDate.get(date);
          if (!allowed) {
            const monthMatches = [...sourceByDate.entries()].filter(([key]) => tokenMonthDay(key) === monthDay);
            if (monthMatches.length > 0) {
              allowed = new Set<string>();
              monthMatches.forEach(([, matchedValues]) => matchedValues.forEach((value) => allowed!.add(value)));
            }
          }
          const dateKnown = sourceDates.has(date)
            || sourceMonthDays.has(monthDay)
            || [...sourceByDate.keys()].some((key) => tokenMonthDay(key) === monthDay);
          for (const value of values) {
            const bindingKey = `${label}|${analyte}|${value}|${date}`;
            if (reportedBindings.has(bindingKey)) continue;
            if (allowed) {
              if (allowed.has(value) || !allSourceValues.has(value)) continue;
              reportedBindings.add(bindingKey);
              violations.push({
                code: 'V3',
                severity: 'error',
                message: `${label}의 ${analyte} 수치(${value})가 날짜(${date})의 원문 수치와 일치하지 않습니다. 원문: ${sourceDateList}`,
                rowKey: label,
                details: { analyte, value, date, expected: [...allowed] },
              });
            } else if (dateKnown && allSourceValues.has(value)) {
              reportedBindings.add(bindingKey);
              violations.push({
                code: 'V3',
                severity: 'error',
                message: `${label}의 ${analyte} 수치(${value})가 원문에서 날짜(${date})에 측정된 기록과 연결되지 않습니다. 원문: ${sourceDateList}`,
                rowKey: label,
                details: { analyte, value, date, expected: [...allSourceValues] },
              });
            }
          }
        }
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
