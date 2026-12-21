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
  const unit = String(raw || '').toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3');
  if (unit === 'ug') return 'mcg';
  if (unit === 'mm3') return 'ul';
  if (unit === 'iu/l') return 'u/l';
  if (unit === '°c' || unit === '℃') return '°c';
  return unit;
}

function normalizeAnalyteFactValue(raw: string): string {
  const value = String(raw || '').toLowerCase().replace(/[µμ]/g, 'u').replace(/³/g, '3');
  const match = value.match(/^(?:<=|>=|≤|≥|<|>)?\s*([\d,]+(?:\.\d+)?)(?:\/(.+))?$/);
  if (!match) return value;
  const number = normalizeNumber(match[1]);
  const unit = match[2] ? normalizeMeasureUnit(match[2]) : '';
  return unit ? `${number}/${unit}` : number;
}

function maskDigitsInMatch(value: string): string {
  return value.replace(/\d[\d,]*(?:\.\d+)?/g, (digits) => ' '.repeat(digits.length));
}

/**
 * 비교 기준치·정상상한(ULN)·참고범위처럼 환자 관측값이 아닌 참고 수치만 지운다.
 * 비교기호만 있다는 이유로 환자 관측값까지 지우지 않도록 기준치 문맥을 함께 확인한다.
 */
function maskReferenceFacts(text: string): string {
  let masked = text;
  const units = MEASURE_UNIT_PATTERN;
  const integerPattern = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)';
  const numeric = `${integerPattern}(?:\\.\\d+)?`;
  const dosePattern = `${numeric}(?:\\s*\\/?\\s*(?:${units}))?`;
  const referenceContextRe = /(?:CTCAE|Grade|등급|기준|정상|참고|ULN|상한|cutoff|threshold|criteria|이면|하면|경우|해당|분류|이하|미만|이상|초과)/i;
  masked = masked.replace(
    new RegExp(`(?:<=|>=|≤|≥|<|>)\\s*${dosePattern}`, 'gi'),
    (match, offset: number, whole: string) => {
      const before = whole.slice(Math.max(0, offset - 30), offset);
      const after = whole.slice(offset + match.length, offset + match.length + 30);
      return referenceContextRe.test(`${before} ${match} ${after}`) ? maskDigitsInMatch(match) : match;
    },
  );
  masked = masked.replace(
    new RegExp(`${dosePattern}\\s*(?:이하|미만|이상|초과|or\\s+(?:less|more|greater|lower|higher|below|above))`, 'gi'),
    maskDigitsInMatch,
  );
  const referenceKeyword = '(?:ULN|정상\\s*상한|정상\\s*범위|정상\\s*치|참고\\s*(?:범위|치|값)|기준\\s*(?:치|값)|cutoff|threshold)';
  const numberRange = `${numeric}(?:\\s*[-~]\\s*${numeric})?`;
  masked = masked.replace(
    new RegExp(`${referenceKeyword}\\s*(?:의|은|는|이|가|:|：|=|대비|대한)?\\s*${numberRange}(?:\\s*(?:배|%))?`, 'gi'),
    maskDigitsInMatch,
  );
  masked = masked.replace(
    new RegExp(`${numberRange}\\s*(?:배|%)\\s*${referenceKeyword}`, 'gi'),
    maskDigitsInMatch,
  );
  return masked;
}

const DOSE_UNIT_SOURCE = 'mg|mcg|ug|µg|μg|g|ml|l|iu|units?';

/** 원문에 기록된 용량과 1일 투여 횟수에서 계산 가능한 총용량 키를 근거 집합에 추가한다. */
function addDailyTotalGrounding(corpus: string, grounded: Set<string>): void {
  const masked = maskReferenceFacts(corpus);
  const numeric = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
  const doseRe = new RegExp(`(${numeric})\\s*(${DOSE_UNIT_SOURCE})(?![A-Za-z/])`, 'gi');
  for (const match of masked.matchAll(doseRe)) {
    const amount = Number(normalizeNumber(match[1]));
    if (!Number.isFinite(amount)) continue;
    const index = match.index ?? 0;
    const window = masked.slice(Math.max(0, index - 40), Math.min(masked.length, index + match[0].length + 40));
    const counts = Array.from(window.matchAll(/(\d+)\s*(?:회|번|times?)(?![A-Za-z])/gi))
      .map((item) => Number(item[1]))
      .filter((count) => Number.isFinite(count) && count > 1 && count <= 10);
    const unit = normalizeMeasureUnit(match[2]);
    for (const count of new Set(counts)) {
      const total = Number((amount * count).toFixed(4));
      grounded.add(`dose:${normalizeDosageToken(`${total}${match[2]}`)}`);
      grounded.add(`measure:${normalizeNumber(String(total))}:${unit}`);
    }
  }
}

/** 문자열에 담긴 구조화 수치 사실(분석물 값·용량·단위 수치)을 정규 키로 추출한다. */
export function numericFactKeys(text: string, opts?: { raw?: boolean }): string[] {
  const source = opts?.raw ? text : maskReferenceFacts(text);
  const keys = new Set<string>();
  for (const token of extractDosageTokens(source)) {
    if (token) keys.add(`dose:${normalizeDosageToken(token)}`);
  }
  for (const [analyte, values] of extractAnalytePairs(source)) {
    for (const value of values) keys.add(`analyte:${analyte}:${normalizeAnalyteFactValue(value)}`);
  }
  for (const match of source.matchAll(MEASURE_TOKEN_RE)) {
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

function ungroundedFacts(text: string, grounded: Set<string>, opts?: { raw?: boolean }): string[] {
  return numericFactKeys(text, opts).filter((key) => !grounded.has(key));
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
  for (const field of working.meta) {
    const numbers = field.v.match(/\d+(?:\.\d+)?/g) ?? [];
    if (/체중|몸무게|weight/i.test(field.k)) {
      for (const number of numbers) grounded.add(`measure:${normalizeNumber(number)}:kg`);
    }
    if (/신장|키|height/i.test(field.k)) {
      for (const number of numbers) grounded.add(`measure:${normalizeNumber(number)}:cm`);
    }
  }
  addDailyTotalGrounding(corpus, grounded);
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
        const prev = previousRow?.[field];
        // 이미 있던 같은 필드 값은 변경이 아니므로 유지한다.
        if (typeof prev === 'string' && prev.trim() === value.trim()) continue;
        const missing = ungroundedFacts(value, grounded, { raw: true });
        if (missing.length === 0) continue;
        held[field] = typeof prev === 'string' && !ungroundedFacts(prev, grounded, { raw: true }).length ? prev : '';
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
      const keys = numericFactKeys(value, { raw: true });
      const rawNumber = value.match(/\d+(?:\.\d+)?/)?.[0];
      const expectedUnit = field === 'weight' ? 'kg' : 'cm';
      const ungrounded = keys.length === 0
        ? Boolean(rawNumber) && !grounded.has(`measure:${normalizeNumber(rawNumber!)}:${expectedUnit}`)
        : keys.some((key) => !grounded.has(key));
      if (ungrounded) {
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
