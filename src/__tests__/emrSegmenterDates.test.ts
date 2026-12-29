import { describe, expect, test } from 'vitest';
import { segmentEmr } from '../domain/emrIndex/segmenter';

describe('EMR segmenter header date vs inline body date (#240-4)', () => {
  test('does not overwrite document date with past date mentioned inside Past History', () => {
    const raw = [
      '입원초진 작성과: 합성내과 (2026-09-08)',
      '',
      'Past History',
      '합성질환, s/p 합성시술(2026.03.17)',
      '',
      'Family History',
      '없음',
      '',
      'Assessment',
      '#합성질환',
    ].join('\n');

    const { spans } = segmentEmr(raw, 'src_synth', 'case_synth');
    const familySpan = spans.find((span) => span.rawExcerpt.includes('Family History'));
    const assessmentSpan = spans.find((span) => span.rawExcerpt.includes('Assessment'));
    expect(familySpan?.eventDate).toBe('2026-09-08');
    expect(assessmentSpan?.eventDate).toBe('2026-09-08');
  });

  test('switches eventDate when a new document header appears', () => {
    const raw = [
      '외래경과 작성과: 합성내과 (2026-12-01)',
      '소견',
      '2024-05-10 과거 시술 이력 확인.',
      '',
      '외래경과 작성과: 합성내과 (2026-12-08)',
      '소견',
      '발진 호전.',
    ].join('\n');

    const { spans, docCount } = segmentEmr(raw, 'src_multi', 'case_multi');
    expect(docCount).toBe(2);
    const firstNote = spans.find((span) => span.rawExcerpt.includes('과거 시술'));
    const secondNote = spans.find((span) => span.rawExcerpt.includes('발진 호전'));
    expect(firstNote?.eventDate).toBe('2026-12-01');
    expect(secondNote?.eventDate).toBe('2026-12-08');
  });
});
