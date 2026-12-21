import { describe, expect, test } from 'vitest';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import type { RowWithSpans } from '../domain/verification/types';
import type { AnnotationLike, SpanLike } from '../domain/verification/types';

const spans: SpanLike[] = [
  { spanId: 'S0001', rawExcerpt: '2026-12-01 합성약 A 투여 후 발진이 발생하였다.' },
  { spanId: 'S0002', rawExcerpt: '과거 2020년 발진 병력이 있었다.' },
  { spanId: 'S0003', rawExcerpt: '발진 없음. 피부 정상.' },
  { spanId: 'S0004', rawExcerpt: '혈압 120/80 mmHg 안정.' },
];
const annotations: AnnotationLike[] = [
  { spanId: 'S0001', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
  { spanId: 'S0002', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
  { spanId: 'S0003', polarity: 'negated', temporality: 'current', adminStatus: 'unknown' },
  { spanId: 'S0004', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
];

function adrRow(refs: string[]): RowWithSpans {
  return { term: '발진', evidenceSpans: refs.map((spanId) => ({ spanId })) };
}

describe('C1 — V1 현재 사건 인용과 과거력·부정 보조 인용 분리', () => {
  test('현재 사건을 뒷받침하는 인용만 있으면 통과한다', () => {
    const result = verifySpanConTextGuard({ adrRows: [adrRow(['S0001'])], spans, annotations });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  test('과거력만 인용하거나 부정만 인용하면 활성 이상반응으로 승격하지 않는다', () => {
    const historical = verifySpanConTextGuard({ adrRows: [adrRow(['S0002'])], spans, annotations });
    expect(historical.ok).toBe(false);
    expect(historical.violations[0].message).toContain('과거력');
    expect(historical.violations[0].details).toMatchObject({ reason: 'inactive_only', inactiveSpanIds: ['S0002'] });

    const negated = verifySpanConTextGuard({ adrRows: [adrRow(['S0003'])], spans, annotations });
    expect(negated.ok).toBe(false);
    expect(negated.violations[0].message).toContain('부정');
    expect(negated.violations[0].details).toMatchObject({ reason: 'inactive_only', inactiveSpanIds: ['S0003'] });
  });

  test('과거력·부정 인용이 현재 사건 인용과 섞이면 현재 행을 살리고 보조 인용으로 분리한다', () => {
    for (const auxiliary of ['S0002', 'S0003']) {
      const result = verifySpanConTextGuard({
        adrRows: [adrRow(['S0001', auxiliary])],
        spans,
        annotations,
      });
      expect(result.ok, auxiliary).toBe(true);
      expect(result.violations, auxiliary).toEqual([]);
      expect(result.warnings.some((line) => line.includes(auxiliary) && line.includes('보조 인용'))).toBe(true);
    }
  });

  test('과거력에 무관한 현재 스팬을 붙여도 승격하지 않는다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [adrRow(['S0002', 'S0004'])],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0].message).toContain('과거력');
    expect(result.violations[0].message).toContain('S0004');
    expect(result.violations[0].message).toContain('근거로 인정하지 않습니다');
    expect(result.violations[0].details).toMatchObject({
      reason: 'mixed_without_support',
      inactiveSpanIds: ['S0002'],
      unrelatedSpanIds: ['S0004'],
    });
  });

  test('부정 인용에 무관한 현재 스팬을 붙여도 승격하지 않는다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [adrRow(['S0003', 'S0004'])],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0].message).toContain('부정');
    expect(result.violations[0].details).toMatchObject({ reason: 'mixed_without_support' });
  });

  test('미투약·예정 스팬만 인용한 의심약·병용약은 실제 투약으로 승격하지 않고 혼합 인용은 유지한다', () => {
    const drugSpans: SpanLike[] = [
      { spanId: 'S10', rawExcerpt: '합성약 A 10mg 투여 시작.' },
      { spanId: 'S11', rawExcerpt: '합성약 A 10mg 예정 오더.' },
    ];
    const drugAnnotations: AnnotationLike[] = [
      { spanId: 'S10', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'S11', polarity: 'affirmed', temporality: 'scheduled_future', adminStatus: 'scheduled_future' },
    ];
    const onlyScheduled = verifySpanConTextGuard({
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S11' }] }],
      spans: drugSpans,
      annotations: drugAnnotations,
    });
    expect(onlyScheduled.ok).toBe(false);
    expect(onlyScheduled.violations[0].message).toContain('실제 투약으로 승격');

    const mixed = verifySpanConTextGuard({
      suspectRows: [{ drug: '합성약 A', evidenceSpans: [{ spanId: 'S11' }, { spanId: 'S10' }] }],
      spans: drugSpans,
      annotations: drugAnnotations,
    });
    expect(mixed.ok).toBe(true);
    expect(mixed.warnings.some((line) => line.includes('보조 인용'))).toBe(true);
  });

  test('존재하지 않는 스팬과 인용 불일치는 그대로 오류로 차단한다', () => {
    const result = verifySpanConTextGuard({
      adrRows: [{
        term: '발진',
        evidenceSpans: [{ spanId: 'S0001', quote: '원문에 없는 문구' }, { spanId: 'S9999' }],
      }],
      spans,
      annotations,
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((item) => item.message.includes('S9999'))).toBe(true);
    expect(result.violations.some((item) => item.message.includes('일치하지 않습니다'))).toBe(true);
  });
});
