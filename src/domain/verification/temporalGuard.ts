import type { EditQuestionItem } from '../../types/adr';
import { comparePartialDates, isDatePlaceholderValue } from '../../utils/dateValidation';
import { hasExplicitLastDoseDate } from '../../utils/clinicalRowGuardrails';
import { previousRowsFor, previousTable, type DrugTables, type RowRecord } from './previousRows';
import { rowLabel } from './spanGuard';
import type {
  AnnotationLike,
  RowWithSpans,
  VerificationResult,
  VerificationViolation,
} from './types';

function timeFrom(value?: string): string {
  return (value ?? '').match(/(?:^|\s)(\d{1,2}):(\d{2})(?!\d)/)?.[0]?.trim() ?? '';
}

function compareClock(a: string, b: string): number | null {
  const parse = (value: string) => {
    const match = value.match(/^(\d{1,2}):(\d{2})$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (left === null || right === null) return null;
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface FullTemporalInput {
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  rawText?: string;
  sourceText?: string;
  spanAnnotations?: readonly AnnotationLike[];
  /** 평가자가 적어 둔 표. 여기 적힌 종료일은 AI가 추정한 값이 아니다. */
  confirmed?: DrugTables;
}

export interface FullTemporalResult extends VerificationResult {
  isolatedRowKeys: string[];
  questions: EditQuestionItem[];
}

/**
 * V2. Full Temporal Guard: 의심약·병용약 전체와 이상반응의 날짜·시각 선후를 대조하고
 * 다중 쌍 시간 역전, 발현 후 시작된 병용약, 외래 ordered_only 종료일 추정을 검출한다.
 */
export function verifyFullTemporalGuard(input: FullTemporalInput): FullTemporalResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const isolated = new Set<string>();
  const questions: EditQuestionItem[] = [];
  const adrs = (input.adrRows ?? []).filter((row) => String(row.term ?? '').trim());
  const suspects = (input.suspectRows ?? []).filter((row) => String(row.drug ?? '').trim());
  const concoms = (input.concomRows ?? []).filter((row) => String(row.drug ?? '').trim());
  const source = String(input.rawText ?? input.sourceText ?? '');

  const checkPair = (kind: 'suspect' | 'concom', drugRow: RowWithSpans, adrRow: RowWithSpans) => {
    const start = String(drugRow.startDate ?? '').trim();
    const onset = String(adrRow.startDate ?? '').trim();
    if (!start || !onset || isDatePlaceholderValue(start) || isDatePlaceholderValue(onset)) return;
    const cmp = comparePartialDates(start, onset);
    if (cmp === null) return;
    const drugTime = timeFrom(String(drugRow.startTime ?? drugRow.timeNote ?? '')) || timeFrom(start);
    const onsetTime = timeFrom(String(adrRow.startTime ?? adrRow.timeNote ?? '')) || timeFrom(onset);
    let reversed = cmp > 0;
    if (!reversed && cmp === 0 && drugTime && onsetTime) {
      const clock = compareClock(drugTime, onsetTime);
      reversed = clock === 1;
    }
    if (!reversed) return;
    const label = rowLabel(drugRow);
    const term = String(adrRow.term ?? '');
    isolated.add(`${kind}:${label}`);
    violations.push({
      code: 'V2',
      severity: 'error',
      message:
        kind === 'concom'
          ? `병용약 '${label}'의 시작일(${start})이 ${term} 발현일(${onset})보다 늦어 발현 당시 병용약으로 볼 수 없습니다.`
          : `의심약 '${label}'의 시작일(${start})이 ${term} 발현일(${onset})보다 늦어 시간 역전입니다.`,
      rowKey: label,
      pairKey: `${label}::${term}`,
      details: { kind, term, start, onset },
    });
    questions.push({
      id: '',
      question: `${label}의 투여 시작일(${start})과 ${term} 발현일(${onset})의 선후관계를 원문 기록으로 확인해 주세요.`,
      reason: '시간 역전이 확인되어 시간관계 평가를 보류했습니다.',
      options: [
        { label: '투여 시작일 수정', value: '투여 시작일 수정' },
        { label: '발현일 수정', value: '발현일 수정' },
        { label: '원문 기록 그대로', value: '원문 기록 그대로' },
      ],
      status: 'open',
      resolved: false,
      slot: 'record_gap',
      purpose: '시간 선후관계 확인',
      impact: 'safety',
      targetDrug: kind === 'suspect' ? label : undefined,
      targetAdr: term,
      derived: true,
    });
  };

  for (const suspect of suspects) {
    for (const adr of adrs) checkPair('suspect', suspect, adr);
  }
  for (const concom of concoms) {
    for (const adr of adrs) checkPair('concom', concom, adr);
  }

  if (/외래경과|정규\s*오더|외래\s*처방/.test(source)) {
    for (const [kind, list] of [['suspect', suspects], ['concom', concoms]] as const) {
      const rows = list as unknown as RowRecord[];
      rows.forEach((row, index) => {
        const endDate = String(row.endDate ?? '').trim();
        if (!endDate || isDatePlaceholderValue(endDate)) return;
        const written = previousRowsFor(rows, index, 'endDate', previousTable(input.confirmed, kind, row));
        if (written.some((mate) => String(mate.endDate ?? '').trim() === endDate)) return;
        const drug = String(row.drug ?? '');
        if (hasExplicitLastDoseDate(source, drug, endDate)) return;
        violations.push({
          code: 'V2',
          severity: 'error',
          message: `외래 기록에서 '${drug}'의 명시적 마지막 복용일 없이 endDate(${endDate})를 추정했습니다.`,
          rowKey: drug,
          details: { endDate },
        });
      });
    }
  }

  return {
    code: 'V2',
    ok: violations.length === 0,
    violations,
    warnings,
    isolatedRowKeys: Array.from(isolated),
    questions,
  };
}

export function verifyV2FullTemporal(input: FullTemporalInput): FullTemporalResult {
  return verifyFullTemporalGuard(input);
}
