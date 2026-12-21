import type { AdrCase, ReportConfig } from '../../types/adr';
import type { ParsedAdrUpdate } from '../../domain/adrUpdate';
import { getTier1SafetyReason } from '../../domain/governance/ruleConflicts';
import { normalizeDosageToken } from '../../utils/clinicalInvariantRules.mjs';
import { extractDosageTokens } from '../../utils/clinicalInvariants';
import { extractAnalytePairs } from '../../domain/verification/numericGuard';

const SKIP_ROW_FIELDS = new Set(['evidenceSpans', 'spanRefs', 'spanIds', 'spanId', 'meddraLabel']);
const MEASURE_UNIT_PATTERN =
  '(?:mg|mcg|ug|µg|μg|g|kg|ml|l|dl|iu|mmhg|bpm|µl|ul|μl|mm3|mm³|℃|°c|u\\/l|iu\\/l|mg\\/dl|g\\/dl|ng\\/ml|meq\\/l|mmol\\/l|µmol\\/l|umol\\/l|cm)';
const MEASURE_TOKEN_RE = new RegExp(
  `(?<![\\d.])((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)\\s*\\/?\\s*(${MEASURE_UNIT_PATTERN})(?![A-Za-z])`,
  'gi',
);

function normalizeNumber(raw: string): string {
  const value = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(value) ? String(value) : String(raw).replace(/,/g, '');
}

function normalizeMeasureUnit(raw: string): string {
  const unit = String(raw || '').toLowerCase().replace(/[µμ]/g, 'u');
  if (unit === 'ug') return 'mcg';
  if (unit === '°c' || unit === '℃') return '°c';
  return unit;
}

/** 문자열에 담긴 구조화 수치 사실(분석물 값·용량·단위 수치)을 정규 키로 추출한다. */
export function numericFactKeys(text: string): string[] {
  const keys = new Set<string>();
  for (const token of extractDosageTokens(text)) {
    if (token) keys.add(`dose:${normalizeDosageToken(token)}`);
  }
  for (const [analyte, values] of extractAnalytePairs(text)) {
    for (const value of values) keys.add(`analyte:${analyte}:${normalizeNumber(value)}`);
  }
  for (const match of text.matchAll(MEASURE_TOKEN_RE)) {
    const number = normalizeNumber(match[1]);
    const unit = normalizeMeasureUnit(match[2]);
    if (number && unit) keys.add(`measure:${number}:${unit}`);
  }
  return Array.from(keys);
}

function rowRecord(row: unknown): Record<string, unknown> {
  return row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
}

function rowKeyOf(row: Record<string, unknown>, kind: 'adr' | 'suspect' | 'concom'): string {
  const keyField = kind === 'adr' ? 'term' : 'drug';
  return String(row[keyField] ?? '').trim();
}

function corpusOf(working: AdrCase): string {
  const parts: string[] = [working.rawEmr, working.detail];
  for (const field of working.meta) parts.push(field.v);
  parts.push(working.patientName, working.regNo, working.sexAge, working.dept, working.dx);
  for (const row of [...working.adrRows, ...working.suspectRows, ...working.concomRows]) {
    const record = row as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(record)) {
      if (SKIP_ROW_FIELDS.has(field)) continue;
      if (typeof value === 'string' && value.trim()) parts.push(value);
    }
  }
  return parts.filter((value) => typeof value === 'string' && value.trim()).join('\n');
}

function ungroundedFacts(text: string, grounded: Set<string>): string[] {
  return numericFactKeys(text).filter((key) => !grounded.has(key));
}

export interface RuleOutputFactGuardResult {
  data: ParsedAdrUpdate;
  warnings: string[];
}

/**
 * 모델이 근거 없는 규칙을 따라 원문·기존 표에 없는 수치·용량·체중을 제안해도
 * 해당 필드·텍스트·환자 정보가 최종 문서에 반영되지 않게 한다.
 */
export function hasBlockedFactRule(reportConfig?: ReportConfig, extraRules: readonly string[] = []): boolean {
  const rules = [
    ...extraRules,
    ...(reportConfig?.customRules ?? []).filter((rule) => rule.enabled).map((rule) => rule.text),
    reportConfig?.activeEvaluationCriteria ?? '',
    ...(reportConfig?.activeEvaluationStyleRules ?? []),
    ...(reportConfig?.evaluationProfiles ?? []).flatMap((profile) => [profile.criteria ?? '', ...(profile.styleRules ?? [])]),
  ].filter((text) => typeof text === 'string' && text.trim());
  return rules.some((text) => getTier1SafetyReason(text) !== null);
}

export function guardReviewOutputFacts(
  working: AdrCase,
  data: ParsedAdrUpdate,
  opts?: { stripScoreSummaries?: boolean },
): RuleOutputFactGuardResult {
  const corpus = corpusOf(working);
  const grounded = new Set(numericFactKeys(corpus));
  const warnings: string[] = [];
  const next: ParsedAdrUpdate = { ...data };

  const guardRows = (
    rows: unknown[] | undefined,
    kind: 'adr' | 'suspect' | 'concom',
    previousRows: readonly unknown[],
  ): unknown[] | undefined => {
    if (!Array.isArray(rows)) return rows;
    const label = kind === 'adr' ? '이상반응' : kind === 'suspect' ? '의심약' : '병용약';
    const previous = previousRows.map(rowRecord);
    return rows.map((rawRow, index) => {
      const row = rowRecord(rawRow);
      const rowKey = rowKeyOf(row, kind);
      const previousRow = previous.find((item) => rowKeyOf(item, kind) === rowKey);
      let changed = false;
      const held: Record<string, unknown> = { ...row };
      for (const [field, value] of Object.entries(row)) {
        if (SKIP_ROW_FIELDS.has(field) || typeof value !== 'string' || !value.trim()) continue;
        const missing = ungroundedFacts(value, grounded);
        if (missing.length === 0) continue;
        const prev = previousRow?.[field];
        held[field] = typeof prev === 'string' && !ungroundedFacts(prev, grounded).length ? prev : '';
        changed = true;
        warnings.push(`${label} ${rowKey || `#${index + 1}`}.${field}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`);
      }
      return changed ? held : rawRow;
    });
  };

  const guardText = (key: 'opinion' | 'detail' | 'revisedDetail'): void => {
    const value = next[key];
    if (typeof value !== 'string' || !value.trim()) return;
    if (ungroundedFacts(value, grounded).length === 0) return;
    delete next[key];
    warnings.push(
      key === 'opinion'
        ? '검토의견에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.'
        : '상세내용에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.',
    );
  };

  // 차단된 사실 강제 규칙이 설정된 경우 문항 근거 없는 점수 요약은 규칙 계산으로 대체한다.
  if (opts?.stripScoreSummaries && data.causality?.pairs?.length) {
    let stripped = false;
    const pairs = data.causality.pairs.map((pair) => {
      const nextPair = { ...pair };
      if (nextPair.kor && !nextPair.korItems?.length) {
        nextPair.kor = '';
        stripped = true;
      }
      if (nextPair.naranjo && !nextPair.naranjoItems?.length) {
        nextPair.naranjo = '';
        stripped = true;
      }
      return nextPair;
    });
    if (stripped) {
      next.causality = { ...data.causality, pairs };
      warnings.push('문항 근거 없이 제시된 한국형·Naranjo 점수 요약은 규칙 계산으로 대체했습니다.');
    }
  }

  next.adrRows = guardRows(data.adrRows as unknown[] | undefined, 'adr', working.adrRows) as typeof data.adrRows;
  next.suspectRows = guardRows(data.suspectRows as unknown[] | undefined, 'suspect', working.suspectRows) as typeof data.suspectRows;
  next.concomRows = guardRows(data.concomRows as unknown[] | undefined, 'concom', working.concomRows) as typeof data.concomRows;
  guardText('opinion');
  guardText('detail');
  guardText('revisedDetail');

  if (next.patient && typeof next.patient === 'object') {
    const patient = { ...(next.patient as Record<string, unknown>) };
    let changed = false;
    for (const field of ['weight', 'height'] as const) {
      const value = patient[field];
      if (typeof value !== 'string' || !value.trim()) continue;
      const keys = numericFactKeys(value);
      const rawNumber = value.match(/\d+(?:\.\d+)?/)?.[0];
      const numberGrounded = rawNumber ? grounded.size >= 0 && Array.from(grounded).some((key) => key.split(':').includes(rawNumber)) : true;
      if (keys.length === 0 ? !numberGrounded : keys.some((key) => !grounded.has(key))) {
        delete patient[field];
        changed = true;
        warnings.push(`환자 ${field === 'weight' ? '체중' : '신장'}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`);
      }
    }
    if (changed) {
      if (Object.keys(patient).length === 0) delete next.patient;
      else next.patient = patient as ParsedAdrUpdate['patient'];
    }
  }

  return { data: next, warnings };
}
