import type { ExpectedPair, PartialReviewIntegrityOutput, ReviewIntegrityCaseSpec } from './types';

export function isRecordList(value: unknown): boolean {
  return Array.isArray(value) && value.every((v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v));
}

function records<T>(value: T, field: string, malformed: string[]): T {
  if (value === undefined || isRecordList(value)) return value;
  malformed.push(field);
  return (Array.isArray(value) ? value.filter((v) => isRecordList([v])) : []) as T;
}

/** 모델이 낸 표·평가 쌍에서 객체가 아닌 값을 걸러내고, 형식이 깨진 필드 이름을 돌려준다. */
export function readEvalOutput(raw: PartialReviewIntegrityOutput) {
  const malformed: string[] = [];
  const output: PartialReviewIntegrityOutput = {
    ...raw,
    suspectRows: records(raw.suspectRows, 'suspectRows', malformed),
    concomRows: records(raw.concomRows, 'concomRows', malformed),
    adrRows: records(raw.adrRows, 'adrRows', malformed),
    ...(raw.evalSummary
      ? { evalSummary: { ...raw.evalSummary, pairEvals: records(raw.evalSummary.pairEvals, 'pairEvals', malformed) } }
      : {}),
  };
  return { output, malformed };
}

/** spec.expectedPairs가 있으면 그것만, 없으면 기대 약물 × 기대 이상반응 전부. */
export function expectedPairsOf(spec: ReviewIntegrityCaseSpec): ExpectedPair[] {
  if (spec.expectNoEvent) return [];
  return spec.expectedPairs
    ?? spec.expectedDrugs.flatMap((d) => spec.expectedEvents.map((e) => ({ drug: d.name, event: e.term })));
}
