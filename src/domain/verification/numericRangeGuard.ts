import { isReferenceNumericContext, type AnalyteEntry } from './numericEvidence';
import type { OwnRowEvidence } from './numericOwnRow';
import { unreadNumericMessage, type UnreadNumericIndex } from './numericUnread';
import type { VerificationViolation } from './types';

interface RangeCheckItem {
  kind: string;
  label: string;
  rowIndex?: number;
  rowKey?: string;
  field?: string;
  text: string;
}

interface EvaluateRangeEntryInput {
  item: RangeCheckItem;
  fieldLabel: string;
  analyte: string;
  entry: AnalyteEntry;
  rangeBounds: readonly [string, string];
  base: Record<string, unknown>;
  usableSpanCount: number;
  allowedLabels: readonly string[];
  rangeIndex: UnreadNumericIndex;
  ownEvidence: OwnRowEvidence;
}

interface RangeEntryEvaluation {
  key: string;
  violation: VerificationViolation;
  token?: string;
}

/** 출력의 검사 범위(`a~b`)를 관측 양 끝, 동일 참고범위 쌍, 해당 위치의 참고범위 문맥, 평가자 행 근거와 대조한다. */
export function evaluateAnalyteRangeEntry({
  item,
  fieldLabel,
  analyte,
  entry,
  rangeBounds,
  base,
  usableSpanCount,
  allowedLabels,
  rangeIndex,
  ownEvidence,
}: EvaluateRangeEntryInput): RangeEntryEvaluation | null {
  const rangeUnit = entry.rangeUnit ?? entry.unit;
  const observed = (bound: string) => rangeIndex.hasAnalyteRangeBound(analyte, bound, rangeUnit);
  if (rangeBounds.every(observed)) return null;
  // 참고범위인지는 낱말로 짐작한 것이라 막지 않되, 같은 검사·단위의 동일 범위 쌍일 때만 경고로 낮춘다.
  const referenceHit = rangeIndex.hasReferenceRangePair(analyte, rangeBounds, rangeUnit);
  if (referenceHit && isReferenceNumericContext(item.text, entry.start, entry.rangeEnd ?? entry.end)) return null;
  // 모르는 단위가 붙은 숫자(`2~3tab`)는 이 검사의 값인지 모른다. 막지 않되 표시 없이 넘기지도 않는다.
  const unreadHit = !referenceHit
    && rangeBounds.every((bound) => observed(bound) || rangeIndex.hasUncertainRangeBound(analyte, bound, rangeUnit));
  const ownHit = ownEvidence.hasRange(analyte, rangeBounds, rangeUnit);
  if (ownHit && usableSpanCount === 0) return null;
  const rangeText = `${rangeBounds[0]}~${rangeBounds[1]}${rangeUnit}`;
  const advisory = ownHit || referenceHit || unreadHit || (item.kind === 'opinion' && usableSpanCount === 0);
  const message = ownHit
    ? `${item.label}에 평가자가 적은 ${analyte} 범위(${rangeText})가 원문(${allowedLabels.join(', ')})과 다릅니다. 확인하세요.`
    : referenceHit
      ? `${fieldLabel}의 ${analyte} 범위(${rangeText})는 원문에 참고범위로 적힌 숫자로 보입니다. 환자의 값이 맞는지 확인해 주세요.`
      : unreadHit ? unreadNumericMessage(fieldLabel, `${analyte} ${rangeText}`)
      : `${fieldLabel}의 ${analyte} 범위(${rangeText})${advisory ? '를 원문에서 찾지 못했습니다. 맞는지 확인해 주세요.' : '에 대한 원문 근거가 없습니다.'}`;
  return {
    key: `range|${item.kind}|${item.rowIndex ?? ''}|${item.field ?? ''}|${analyte}|${rangeText}`,
    violation: {
      code: 'V3',
      severity: advisory ? 'warning' : 'error',
      message,
      rowKey: item.rowKey ?? item.label,
      details: { ...base, expected: ownHit ? [...allowedLabels] : [], reason: usableSpanCount === 0 ? 'missing_evidence' : 'contradiction' },
    },
    ...(advisory ? {} : { token: rangeText }),
  };
}
