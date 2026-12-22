import {
  comparatorAround,
  analyteEntriesMatch,
  extractAnalyteEntries,
  isReferenceNumericContext,
  normalizeNumberToken,
  type AnalyteEntry,
  type EvidenceComparator,
} from './numericEvidence';
import {
  buildDoseGrounding,
  extractDoseFacts,
  validateDoseText,
  type DoseGrounding,
} from './numericDosing';

export { deriveKnownDrugs, drugKeyForRow, normalizeNumberToken } from './numericEvidence';

export interface NumericFact {
  key: string;
  kind: 'analyte' | 'dose' | 'measure';
  start: number;
  end: number;
  raw: string;
  comparator: EvidenceComparator;
  normalized: string;
  reference: boolean;
  /** 검사 항목 수치일 때의 항목 이름과 값. */
  analyte?: { name: string; entry: AnalyteEntry };
}

const MEASURE_UNIT_PATTERN =
  '(?:mg|mcg|ug|µg|μg|g|kg|ml|l|dl|iu|mmhg|bpm|µl|ul|μl|mm3|mm³|℃|°c|u\\/l|iu\\/l|mg\\/dl|g\\/dl|ng\\/ml|meq\\/l|mmol\\/l|µmol\\/l|umol\\/l|cm)';
const MEASURE_TOKEN_RE = new RegExp(
  `(?<![\\d.])((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)\\s*\\/?\\s*(${MEASURE_UNIT_PATTERN})(?![A-Za-z])`,
  'gi',
);

function normalizeFactUnit(raw: string): string {
  const unit = String(raw || '').trim().toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3').replace(/^\//, '');
  if (!unit) return '';
  if (unit === 'ug' || unit === 'mcg') return 'mcg';
  if (unit === 'mm3' || unit === 'ul') return '/ul';
  if (unit === 'l') return '/l';
  if (unit === 'dl') return '/dl';
  if (unit === 'ml') return '/ml';
  if (unit === 'iu/l') return 'u/l';
  if (unit === 'mcg/l' || unit === 'ug/l') return 'mcg/l';
  if (unit === '℃' || unit === '°c') return '°c';
  return unit;
}

export function extractNumericFacts(text: string): NumericFact[] {
  const facts: NumericFact[] = [];
  for (const [analyte, entries] of extractAnalyteEntries(text)) {
    for (const entry of entries) {
      facts.push({
        key: `analyte:${analyte}:${entry.comparator}${entry.value}${entry.unit}`,
        kind: 'analyte',
        start: entry.start,
        end: entry.end,
        raw: entry.raw,
        comparator: entry.comparator,
        normalized: `${entry.value}${entry.unit}`,
        reference: isReferenceNumericContext(text, entry.start, entry.end),
        analyte: { name: analyte, entry },
      });
    }
  }
  for (const fact of extractDoseFacts(text)) {
    facts.push({
      key: `dose:${fact.key}`,
      kind: 'dose',
      start: fact.start,
      end: fact.end,
      raw: fact.raw,
      comparator: fact.comparator,
      normalized: fact.normalized,
      reference: fact.reference,
    });
  }
  for (const match of text.matchAll(MEASURE_TOKEN_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const end = start + raw.trimEnd().length;
    const number = normalizeNumberToken(match[1]);
    const unit = normalizeFactUnit(match[2]);
    if (!number || !unit) continue;
    const comparator = comparatorAround(text, start, end);
    facts.push({
      key: `measure:${comparator}${number}:${unit}`,
      kind: 'measure',
      start,
      end,
      raw: raw.trim(),
      comparator,
      normalized: `${number}:${unit}`,
      reference: isReferenceNumericContext(text, start, end),
    });
  }
  return facts.sort((a, b) => a.start - b.start || a.end - b.end);
}

export interface NumericGrounding {
  knownDrugs: string[];
  keys: Set<string>;
  analytes: Array<{ name: string; entry: AnalyteEntry }>;
  dose: DoseGrounding;
}

export function buildNumericGrounding(source: string, knownDrugs: readonly string[] = []): NumericGrounding {
  const keys = new Set<string>();
  const analytes: NumericGrounding['analytes'] = [];
  const facts = extractNumericFacts(source);
  const references = facts.filter((fact) => fact.reference);
  for (const fact of facts) {
    if (fact.reference || fact.kind === 'dose') continue;
    // '정상 참고 ANC <500/µL'의 '500/µL'처럼 참고 수치와 겹치는 일반 수치도 관측값 근거로 쓰지 않는다.
    if (references.some((item) => fact.start < item.end && item.start < fact.end)) continue;
    keys.add(fact.key);
    if (fact.analyte) analytes.push(fact.analyte);
  }
  return {
    knownDrugs: [...knownDrugs],
    keys,
    analytes,
    dose: buildDoseGrounding(source, [...knownDrugs]),
  };
}

export interface NumericFactViolation {
  key: string;
  raw: string;
  kind: NumericFact['kind'];
  reason: 'ungrounded' | 'dose_attribution' | 'total_ungrounded' | 'total_attribution';
}

export function validateNumericFacts(
  text: string,
  grounding: NumericGrounding,
  opts?: { skipReference?: boolean; rowDrug?: string },
): NumericFactViolation[] {
  const violations: NumericFactViolation[] = [];
  const seen = new Set<string>();
  const facts = extractNumericFacts(text);
  const doseSpans = facts.filter((fact) => fact.kind === 'dose').map((fact) => [fact.start, fact.end] as const);
  const groundedAnalyteSpans = facts.filter(({ analyte }) => analyte && grounding.analytes.some((source) => (
    source.name === analyte.name && analyteEntriesMatch(analyte.entry, source.entry)
  )));
  for (const fact of facts) {
    if (opts?.skipReference && fact.reference) continue;
    if (fact.kind === 'dose') continue;
    // 근거가 확인된 검사값과 그 안의 '420/µL' 같은 일반 수치는 따로 막지 않는다.
    if (groundedAnalyteSpans.some((item) => fact.start >= item.start && fact.end <= item.end)) continue;
    if (fact.kind === 'measure' && doseSpans.some(([start, end]) => fact.start < end && start < fact.end)) continue;
    if (grounding.keys.has(fact.key)) continue;
    const id = `${fact.kind}:${fact.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    violations.push({ key: fact.key, raw: fact.raw, kind: fact.kind, reason: 'ungrounded' });
  }
  for (const violation of validateDoseText(text, grounding.dose, {
    ...(opts?.skipReference ? { skipReference: true } : {}),
    ...(opts?.rowDrug ? { rowDrug: opts.rowDrug } : {}),
  })) {
    const id = `dose:${violation.fact.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    violations.push({
      key: `dose:${violation.fact.key}`,
      raw: violation.fact.raw,
      kind: 'dose',
      reason: 'ungrounded',
    });
  }
  return violations;
}
