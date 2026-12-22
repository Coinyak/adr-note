import type { AdrCase } from '../../types/adr';
import type { ParsedAdrUpdate } from '../../domain/adrUpdate';
import { resolveDayKey } from '../../domain/verification/numericDayContext';
import { drugScopeOf, extractDoseFacts } from '../../domain/verification/numericDosing';
import {
  buildNumericGrounding,
  deriveKnownDrugs,
  drugKeyForRow,
  normalizeNumberToken,
  validateNumericFacts,
  type NumericGrounding,
} from '../../domain/verification/numericFacts';

const SKIP_ROW_FIELDS = new Set(['evidenceSpans', 'spanRefs', 'spanIds', 'spanId', 'meddraLabel']);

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
  const pushRow = (row: unknown, includeDrug: boolean) => {
    const record = row as unknown as Record<string, unknown>;
    const values: string[] = [];
    if (includeDrug && typeof record.drug === 'string' && record.drug.trim()) values.push(record.drug.trim());
    for (const [field, value] of Object.entries(record)) {
      if (SKIP_ROW_FIELDS.has(field)) continue;
      if (includeDrug && field === 'drug') continue;
      if (typeof value === 'string' && value.trim()) values.push(value.trim());
    }
    if (values.length > 0) parts.push(values.join(' '));
  };
  for (const row of working.adrRows) pushRow(row, false);
  for (const row of working.suspectRows) pushRow(row, true);
  for (const row of working.concomRows) pushRow(row, true);
  return parts.filter((value) => typeof value === 'string' && value.trim()).join('\n');
}

function knownDrugsOf(working: AdrCase): string[] {
  return deriveKnownDrugs([
    ...working.suspectRows.map((row) => ({ drug: row.drug, kpicQuery: row.kpicQuery })),
    ...working.concomRows.map((row) => ({ drug: row.drug })),
  ]);
}

function addMetaGrounding(working: AdrCase, grounding: NumericGrounding): void {
  for (const field of working.meta) {
    // 단위가 없는 단일 관측값에만 기본 단위를 보완한다. 비교기호·명시 단위는 공통 추출 결과를 그대로 쓴다.
    const bare = field.v.trim().match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/);
    if (!bare) continue;
    const number = normalizeNumberToken(bare[0]);
    if (/체중|몸무게|weight/i.test(field.k)) grounding.keys.add(`measure:${number}:kg`);
    if (/신장|키|height/i.test(field.k)) grounding.keys.add(`measure:${number}:cm`);
  }
}

/**
 * 행의 시작일에 다른 용량이 적혀 있고, 이 용량은 그 전 날짜에만 있을 때 어긋난 용량으로 본다.
 * 시작 뒤 용량을 바꾼 행처럼 날짜 관계가 확실하지 않으면 막지 않는다.
 */
function doseContradictsStartDate(value: string, startDate: unknown, rowDrug: string, grounding: NumericGrounding): boolean {
  const iso = String(startDate ?? '').trim().match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  const byDay = drugScopeOf(grounding.dose, rowDrug, true)?.doseDays;
  if (!iso || !byDay) return false;
  const startKey = resolveDayKey(`date:${iso}`, grounding.dose.sourceDays);
  const onStart = byDay.get(startKey);
  if (!onStart) return false;
  return extractDoseFacts(value).some((fact) => {
    if (onStart.has(fact.key)) return false;
    const evidenceDays = [...byDay].filter(([, doses]) => doses.has(fact.key)).map(([day]) => day);
    return evidenceDays.length > 0
      && evidenceDays.every((day) => day.length === startKey.length && day.startsWith('date:') && day < startKey);
  });
}

const EXPECTED_MEASURE_UNIT_RE = {
  kg: /^(?:kg|킬로(?:그램)?)(?![^가-힣()[\],.;])/,
  cm: /^(?:cm|센티(?:미터)?)(?![^가-힣()[\],.;])/,
};

/**
 * 체중·신장은 첫 숫자만 맞아도 통과시키지 않는다. 숫자 뒤가 기대한 단위(또는 단위 없음)가 아니거나
 * 비교·범위 표현이 붙으면 원문 표현과 대조한다. 다른 단위를 나열하지 않으므로 처음 보는 단위도 대조된다.
 */
function measureExpressionDiffers(value: string, expectedUnit: 'kg' | 'cm', corpus: string): boolean {
  const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const text = compact(value);
  const numbers = [...text.matchAll(/\d+(?:[.,]\d+)*/g)];
  const afterNumber = numbers.length === 1 ? text.slice((numbers[0].index ?? 0) + numbers[0][0].length) : '';
  const unitExpected = !afterNumber || /^(?:[()[\],.;]|정도|가량|쯤)/.test(afterNumber)
    || EXPECTED_MEASURE_UNIT_RE[expectedUnit].test(afterNumber);
  if (numbers.length === 1 && unitExpected && !/[<>≤≥]|미만|이하|이상|초과/.test(text)) return false;
  return !compact(corpus).includes(text);
}

export interface RuleOutputFactGuardHeldText {
  field: 'opinion' | 'detail' | 'revisedDetail';
  value: string;
  warning: string;
}

export interface RuleOutputFactGuardHeldRow {
  kind: 'adr' | 'suspect' | 'concom';
  rowKey: string;
  field: string;
  value: string;
  warning: string;
}

export interface RuleOutputFactGuardResult {
  data: ParsedAdrUpdate;
  warnings: string[];
  /** 자동 반영하지 않은 검토의견·상세내용 후보. 확인 카드에서 사유와 함께 보존한다. */
  heldTexts: RuleOutputFactGuardHeldText[];
  /** 자동 반영하지 않고 비운 행 필드 후보. */
  heldRows: RuleOutputFactGuardHeldRow[];
}

/**
 * 모델이 근거 없는 규칙을 따라 원문·기존 표에 없는 수치·용량·체중을 제안해도
 * 해당 필드·텍스트·환자 정보가 최종 문서에 반영되지 않게 한다.
 */
export function guardReviewOutputFacts(
  working: AdrCase,
  data: ParsedAdrUpdate,
): RuleOutputFactGuardResult {
  const corpus = corpusOf(working);
  const knownDrugs = knownDrugsOf(working);
  const grounding = buildNumericGrounding(corpus, knownDrugs);
  addMetaGrounding(working, grounding);
  const warnings: string[] = [];
  const heldTexts: RuleOutputFactGuardHeldText[] = [];
  const heldRows: RuleOutputFactGuardHeldRow[] = [];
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
      const rowDrug = kind === 'adr' ? '' : drugKeyForRow(rowKey);
      let changed = false;
      const held: Record<string, unknown> = { ...row };
      for (const [field, value] of Object.entries(row)) {
        if (SKIP_ROW_FIELDS.has(field) || typeof value !== 'string' || !value.trim()) continue;
        const prev = previousRow?.[field];
        // 이미 있던 같은 필드 값은 변경이 아니므로 유지한다.
        const wrongDay = kind !== 'adr' && (field === 'dose' || field === 'doseNote')
          && ((row.startDate && row.startDate !== previousRow?.startDate) || value.trim() !== String(prev ?? '').trim())
          && doseContradictsStartDate(value, row.startDate || previousRow?.startDate, rowDrug, grounding);
        if (!wrongDay && typeof prev === 'string' && prev.trim() === value.trim()) continue;
        const missing = validateNumericFacts(value, grounding, { skipReference: false, rowDrug });
        if (!wrongDay && missing.length === 0) continue;
        const prevSafe = typeof prev === 'string'
          && prev.trim()
          && !(wrongDay && prev.trim() === value.trim())
          && validateNumericFacts(prev, grounding, { skipReference: false, rowDrug }).length === 0;
        held[field] = prevSafe ? prev : '';
        changed = true;
        const warning = `${label} ${rowKey || `#${index + 1}`}.${field}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`;
        warnings.push(warning);
        heldRows.push({ kind, rowKey: rowKey || `#${index + 1}`, field, value, warning });
      }
      return changed ? held : rawRow;
    });
  };

  const guardText = (key: 'opinion' | 'detail' | 'revisedDetail'): void => {
    const value = next[key];
    if (typeof value !== 'string' || !value.trim()) return;
    if (validateNumericFacts(value, grounding, { skipReference: true }).length === 0) return;
    delete next[key];
    const warning = key === 'opinion'
      ? '검토의견에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.'
      : '상세내용에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.';
    warnings.push(warning);
    heldTexts.push({ field: key, value, warning });
  };

  // 문항 근거 없이 제시된 점수 요약은 규칙 설정과 무관하게 자동 확정하지 않는다.
  if (data.causality?.pairs?.length) {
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
      const rawNumber = value.replace(/,/g, '').match(/\d+(?:\.\d+)?/)?.[0];
      if (!rawNumber) continue;
      const expectedUnit = field === 'weight' ? 'kg' : 'cm';
      const key = `measure:${normalizeNumberToken(rawNumber)}:${expectedUnit}`;
      if (grounding.keys.has(key) && !measureExpressionDiffers(value, expectedUnit, corpus)) continue;
      delete patient[field];
      changed = true;
      warnings.push(`환자 ${field === 'weight' ? '체중' : '신장'}에 원문 근거가 없는 수치가 있어 반영하지 않았습니다.`);
    }
    if (changed) {
      if (Object.keys(patient).length === 0) delete next.patient;
      else next.patient = patient as ParsedAdrUpdate['patient'];
    }
  }

  return { data: next, warnings, heldTexts, heldRows };
}
