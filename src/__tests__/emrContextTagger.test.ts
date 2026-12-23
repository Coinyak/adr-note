import { describe, expect, test } from 'vitest';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { initialSpanPool, tagEmrSpan } from '../domain/emrIndex/contextTagger';

describe('EMR ConText/MAR tagger false-positive fixes (TS mirror)', () => {
  const docOf = (raw: string, referenceDate = '2026-12-16') =>
    indexEmrLocal(raw, 'case_ctx', { referenceDate });

  test('a plain bullet adverse reaction is affirmed, while explicit negative wording stays negated', () => {
    const doc = docOf('- 전신 발진 발생\n');
    const span = doc.spans[0];
    const annotation = tagEmrSpan(span, undefined, '2026-12-16');
    expect(annotation.polarity).toBe('affirmed');
    expect(initialSpanPool(annotation).pool).toBe('active');

    const negativeDoc = docOf('- 발진 없음\n');
    const negativeAnnotation = tagEmrSpan(negativeDoc.spans[0], undefined, '2026-12-16');
    expect(negativeAnnotation.polarity).toBe('negated');
  });

  test('worsening compared with the previous visit stays current; past-history context is historical', () => {
    const currentDoc = docOf('이전 방문 대비 악화\n');
    expect(tagEmrSpan(currentDoc.spans[0], undefined, '2026-12-16').temporality).toBe('current');

    const historyDoc = docOf('과거력: 2024년 고혈압 진단\n');
    expect(tagEmrSpan(historyDoc.spans[0], undefined, '2026-12-16').temporality).toBe('historical');
  });

  test('a not-administered line without drug tokens is not paired with an unrelated order', () => {
    const doc = docOf('08:00 미투약\n\n정규 오더 >\n  (1) 합성약B 5mg tab\n');
    const marIdx = doc.spans.findIndex((span) => span.rawExcerpt.includes('미투약'));
    const orderIdx = doc.spans.findIndex((span) => span.rawExcerpt.includes('정규 오더'));
    expect(doc.annotations[marIdx].adminStatus).toBe('not_administered');
    expect(doc.annotations[orderIdx].adminStatus).toBe('ordered_only');
    expect(doc.annotations[marIdx].riskSignals).not.toContain('mar_conflict');
    expect(doc.annotations[orderIdx].riskSignals).not.toContain('mar_conflict');
  });

  test.each([
    'BP 120/80 HR 80. 합성약 A 투약 중 전신 발진 발생하여 중단함.', '전신 발진 발생함. 호흡곤란 부인.',
    '합성약 A 투여함\n다음 방문일 시행 예정', '전신 발진 발생함.\n서명: 합성', '작성자: 합성의사\n서명: 합성',
  ])('단어로 추측해 문단을 숨기지 않는다: %s', (raw) => {
    for (const item of docOf(raw).curation) expect(item.pool).not.toBe('folded');
  });

  test('same-type consecutive outpatient documents keep separate page index roots after rebuild', () => {
    const raw = '외래경과 작성과: 심장내과 (2026-12-01)\n소견\n😀 발진 발생\n\n외래경과 작성과: 심장내과 (2026-12-08)\n소견\n😀😀 호전\n';
    const doc = docOf(raw);
    expect(doc.pageIndex).toHaveLength(2);
    expect(doc.source.docCount).toBe(2);
    expect(doc.spans.every((span) => typeof span.startsDoc === 'boolean')).toBe(true);
    expect(doc.spans.filter((span) => span.startsDoc)).toHaveLength(2);
    expect(doc.spans[doc.spans.length - 1].charEnd).toBe(raw.length);
    expect(doc.spans.some((span) => span.rawExcerpt.includes('😀 발진'))).toBe(true);
  });
});
