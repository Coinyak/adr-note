import type { EditQuestionItem } from '../../types/adr';
import { comparePartialDates, isDatePlaceholderValue } from '../../utils/dateValidation';
import { extractAdminClock, extractOnsetClock, dayKeyOf } from '../temporalCompare';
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
  spanAnnotations?: readonly AnnotationLike[];
}

export interface FullTemporalResult extends VerificationResult {
  isolatedRowKeys: string[];
  questions: EditQuestionItem[];
}

const V2_ONSET_PAREN_RE = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s*\(([^()]+)\)$/;

function extractV2OnsetClock(value: string, expectedDay: string | null, term: string): string {
  const strict = extractOnsetClock(value, expectedDay);
  if (strict) return strict;
  const match = value.normalize('NFKC').trim().match(V2_ONSET_PAREN_RE);
  if (!match) return '';
  const cleanTerm = term.normalize('NFKC').trim();
  if (!cleanTerm) return '';
  const termRe = cleanTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  // 괄호 전체가 해당 행 증상명의 명시적 양성 발생·발현 표현일 때만 허용한다(부정·타증상·추정 목록 미사용).
  const fullPositiveRe = new RegExp(`^(?:(?:전신|국소)\\s+)?${termRe}\\s*(?:발현|발생|시작|onset)$`, 'i');
  return fullPositiveRe.test(match[3].trim()) ? `${match[1].padStart(2, '0')}:${match[2]}` : '';
}

/**
 * V2. Full Temporal Guard: 의심약·병용약 전체와 이상반응의 날짜·시각 선후를 대조하고
 * 다중 쌍 시간 역전, 발현 후 시작된 병용약을 검출한다.
 */
export function verifyFullTemporalGuard(input: FullTemporalInput): FullTemporalResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const isolated = new Set<string>();
  const questions: EditQuestionItem[] = [];
  const adrs = (input.adrRows ?? []).filter((row) => String(row.term ?? '').trim());
  const suspects = (input.suspectRows ?? []).filter((row) => String(row.drug ?? '').trim());
  const concoms = (input.concomRows ?? []).filter((row) => String(row.drug ?? '').trim());

  const checkPair = (kind: 'suspect' | 'concom', drugRow: RowWithSpans, adrRow: RowWithSpans) => {
    const start = String(drugRow.startDate ?? '').trim();
    const onset = String(adrRow.startDate ?? '').trim();
    if (!start || !onset || isDatePlaceholderValue(start) || isDatePlaceholderValue(onset)) return;
    const cmp = comparePartialDates(start, onset);
    if (cmp === null) return;
    const term = String(adrRow.term ?? '');
    const drugTime = extractAdminClock(String(drugRow.startTime ?? drugRow.timeNote ?? ''), dayKeyOf(start)) || timeFrom(start);
    const onsetTime = extractV2OnsetClock(String(adrRow.startTime ?? adrRow.timeNote ?? ''), dayKeyOf(onset), term) || timeFrom(onset);
    let reversed = cmp > 0;
    if (!reversed && cmp === 0 && drugTime && onsetTime) {
      const clock = compareClock(drugTime, onsetTime);
      reversed = clock === 1;
    }
    if (!reversed) return;
    // 같은 날이면 날짜만으로는 무엇이 늦은지 알 수 없어 시각까지 적는다.
    const at = (date: string, clock: string) => (cmp === 0 && !date.includes(':') ? `${date} ${clock}` : date);
    const [startAt, onsetAt] = [at(start, drugTime), at(onset, onsetTime)];
    const label = rowLabel(drugRow);
    isolated.add(`${kind}:${label}`);
    // 기록에 실제로 적힌 순서일 수 있다. 오류로 넘기면 AI가 순서를 맞추려고 약을 표에서 지운다.
    violations.push({
      code: 'V2',
      severity: 'warning',
      message:
        kind === 'concom'
          ? `병용약 '${label}'의 시작일(${startAt})이 ${term} 발현일(${onsetAt})보다 늦어 발현 당시 병용약으로 볼 수 없습니다.`
          : `의심약 '${label}'의 시작일(${startAt})이 ${term} 발현일(${onsetAt})보다 늦어 시간 역전입니다.`,
      rowKey: label,
      pairKey: `${label}::${term}`,
      details: { kind, term, start, onset },
    });
    questions.push({
      id: '',
      question: `${label}의 투여 시작일(${startAt})과 ${term} 발현일(${onsetAt})의 선후관계를 원문 기록으로 확인해 주세요.`,
      reason: '시간 역전이 확인되어 시간관계 평가를 보류했습니다.',
      options: [
        { label: '투여 시작일 수정 (선행 투여 시 첫 투여일로 수정)', value: '투여 시작일 수정' },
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

  return {
    code: 'V2',
    ok: violations.length === 0,
    violations,
    warnings,
    isolatedRowKeys: Array.from(isolated),
    questions,
  };
}
