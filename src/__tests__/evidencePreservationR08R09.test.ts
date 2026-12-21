import { describe, expect, test } from 'vitest';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import type { AnnotationLike, SpanLike } from '../domain/verification/types';

type RowKind = 'suspect' | 'concom';

function drugGuard(
  rowKind: RowKind,
  drug: string,
  activeSpan: { id: string; text: string },
  inactiveSpan: { id: string; text: string } = { id: 'SCHED', text: `${drug} 예정 오더.` },
) {
  const spans: SpanLike[] = [
    { spanId: 'SCHED', rawExcerpt: inactiveSpan.text },
    { spanId: activeSpan.id, rawExcerpt: activeSpan.text },
  ];
  const annotations: AnnotationLike[] = [
    { spanId: 'SCHED', polarity: 'affirmed', temporality: 'scheduled_future', adminStatus: 'scheduled_future' },
    { spanId: activeSpan.id, polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
  ];
  const row = { drug, evidenceSpans: [{ spanId: 'SCHED' }, { spanId: activeSpan.id }] };
  return verifySpanConTextGuard(rowKind === 'suspect'
    ? { suspectRows: [row], spans, annotations }
    : { concomRows: [row], spans, annotations });
}

describe('R08 — 제형·조사 결합 약물명 경계와 성분·제형·함량 구분', () => {
  test('제형 접미어와 조사가 붙어도 대상 약물명 지지를 인식한다', () => {
    for (const [rowKind, drug, text] of [
      ['suspect', '합성약', '합성약정을 투약함.'],
      ['suspect', '합성약', '합성약서방정으로 변경함.'],
      ['suspect', '합성약 A', '합성약 A를 투약함.'],
      ['concom', '합성약', '합성약정을 복용함.'],
    ] as const) {
      const result = drugGuard(rowKind, drug, { id: 'ACT', text });
      expect(result.ok, text).toBe(true);
      expect(result.violations, text).toEqual([]);
      expect(result.warnings.some((line) => line.includes('보조 인용')), text).toBe(true);
    }
  });

  test('유사 명칭·다른 성분·제형·함량은 구별하고 일치하는 현재 근거는 유지한다', () => {
    expect(drugGuard('suspect', '합성약 A', { id: 'ACT', text: '합성약 AB 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 AB', { id: 'ACT', text: '합성약 A 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A', { id: 'ACT', text: '합성약 B 10mg 투여함.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 20mg 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 10mg', { id: 'ACT', text: '합성약 A 10mg 투여 시작.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 정제 투여 시작.' }).ok).toBe(false);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A 서방정으로 투여 시작.' }).ok).toBe(true);
    expect(drugGuard('suspect', '합성약 A 서방정', { id: 'ACT', text: '합성약 A를 투여 시작.' }).ok).toBe(false);
  });
});

describe('R09 — 증상과 등급 근거 분리·안전한 보류', () => {
  const makeSpans = (currentText: string, historicalText = '과거 호중구감소증 Grade 3 병력이 있었다.') => {
    const spans: SpanLike[] = [
      { spanId: 'HIST', rawExcerpt: historicalText },
      { spanId: 'CUR', rawExcerpt: currentText },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'HIST', polarity: 'affirmed', temporality: 'historical', adminStatus: 'unknown' },
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    return { spans, annotations };
  };

  test('과거력과 현재 인용이 모두 증상과 등급을 뒷받침하면 Grade 3·G3·괄호형을 유지한다', () => {
    for (const term of ['호중구감소증 Grade 3', '호중구감소증 G3', '호중구감소증 (Grade 3)']) {
      const current = term.includes('G3') && !term.includes('Grade')
        ? '현재 호중구감소증 G3 확인.'
        : term.includes('(')
          ? '현재 호중구감소증(Grade 3) 확인.'
          : '현재 호중구감소증 Grade 3 확인.';
      const { spans, annotations } = makeSpans(current);
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId: 'HIST' }, { spanId: 'CUR' }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(true);
      expect(result.violations, term).toEqual([]);
      expect(result.warnings.some((line) => line.includes('보조 인용')), term).toBe(true);
    }
  });

  test('현재 인용에 증상만 있으면 과거 등급을 승격하지 않고 후보를 보류한다', () => {
    for (const term of ['호중구감소증 Grade 3', '호중구감소증 G3', '호중구감소증 (Grade 3)']) {
      const { spans, annotations } = makeSpans('현재 호중구감소증이 발생하였다.');
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId: 'HIST' }, { spanId: 'CUR' }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(false);
      expect(result.violations[0].details, term).toMatchObject({
        reason: 'mixed_without_support',
        inactiveSpanIds: ['HIST'],
        unrelatedSpanIds: ['CUR'],
      });
      expect(result.violations[0].message, term).toContain('등급');
      expect(result.warnings.some((line) => line.includes('CUR') || line.includes('등급')), term).toBe(true);
    }
  });

  test('과거 인용이 없어도 현재 증상만으로 등급이 붙은 행을 확정하지 않으며 상승·3일째만으로 증상을 인정하지 않는다', () => {
    const spans: SpanLike[] = [
      { spanId: 'CUR', rawExcerpt: '현재 호중구감소증이 발생하였다.' },
      { spanId: 'DAY', rawExcerpt: '현재 3일째 두통이 있다.' },
      { spanId: 'UP', rawExcerpt: '현재 AST 상승이 확인되었다.' },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'DAY', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
      { spanId: 'UP', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const symptomOnly = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'CUR' }] }],
      spans,
      annotations,
    });
    expect(symptomOnly.ok).toBe(false);
    expect(symptomOnly.violations[0].details).toMatchObject({ reason: 'grade_unconfirmed' });

    for (const [term, spanId] of [['호중구감소증 G3', 'DAY'], ['호중구감소증 (Grade 3)', 'UP']] as const) {
      const result = verifySpanConTextGuard({
        adrRows: [{ term, evidenceSpans: [{ spanId }] }],
        spans,
        annotations,
      });
      expect(result.ok, term).toBe(false);
    }
  });

  test('현재 인용이 증상과 등급 근거를 함께 담으면 과거력 없이도 인정한다', () => {
    const spans: SpanLike[] = [
      { spanId: 'CUR', rawExcerpt: '현재 호중구감소증 발생, CTCAE Grade 3 확인.' },
    ];
    const annotations: AnnotationLike[] = [
      { spanId: 'CUR', polarity: 'affirmed', temporality: 'current', adminStatus: 'administered' },
    ];
    const result = verifySpanConTextGuard({
      adrRows: [{ term: '호중구감소증 Grade 3', evidenceSpans: [{ spanId: 'CUR' }] }],
      spans,
      annotations,
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });
});
