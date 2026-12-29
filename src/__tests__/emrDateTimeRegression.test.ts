import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { segmentEmr, verifyLosslessSpans } from '../domain/emrIndex/segmenter';
import { buildTimelineFromCase } from '../domain/timeline';

describe('EMR segmenter date/time regression (#241)', () => {
  test.each([
    ['plain', '2026-09-08 발진 발생'],
    ['hyphen bullet', '- 2026-09-08 발진 발생'],
    ['middle-dot bullet', '· 2026-09-08 발진 발생'],
  ])('updates eventDate on a new block starting with %s date and clears previous time', (_label, blockLine) => {
    const raw = [
      '간호일지 (2026-09-01 08:00)',
      '특이 소견 없음.',
      '',
      blockLine,
      '경과 관찰.',
    ].join('\n');

    const { spans } = segmentEmr(raw, 'src_block', 'case_block');
    expect(verifyLosslessSpans(raw, spans)).toBe(true);
    const rashSpan = spans.find((span) => span.rawExcerpt.includes('발진 발생'));
    expect(rashSpan?.eventDate).toBe('2026-09-08');
    expect(rashSpan?.eventTime).toBeNull();
  });

  test('does not overwrite document date when date line sits directly beneath 소견', () => {
    const raw = [
      '외래경과 작성과: 합성내과 (2026-12-01)',
      '소견',
      '2024-05-10 과거 시술 이력 확인.',
    ].join('\n');

    const { spans } = segmentEmr(raw, 'src_inline', 'case_inline');
    expect(verifyLosslessSpans(raw, spans)).toBe(true);
    const noteSpan = spans.find((span) => span.rawExcerpt.includes('과거 시술'));
    expect(noteSpan?.eventDate).toBe('2026-12-01');
  });

  test('supports 작성일자 label without leaking previous time and bracketed date-time header', () => {
    const raw = [
      '간호일지 (2026-12-01 08:00)',
      '',
      '09:30 합성약 투여',
      '',
      '작성일자: 2026-12-08',
      '증상 확인.',
      '',
      '[2026-12-08 09:30]',
      '발진 관찰.',
    ].join('\n');

    const { spans } = segmentEmr(raw, 'src_headers', 'case_headers');
    expect(verifyLosslessSpans(raw, spans)).toBe(true);
    const nursingNote = spans.find((span) => span.rawExcerpt.includes('09:30 합성약 투여'));
    const labelSpan = spans.find((span) => span.rawExcerpt.includes('작성일자: 2026-12-08'));
    const bracketSpan = spans.find((span) => span.rawExcerpt.includes('[2026-12-08 09:30]'));

    expect(nursingNote?.eventDate).toBe('2026-12-01');
    expect(nursingNote?.eventTime).toBe('09:30');
    expect(labelSpan?.eventDate).toBe('2026-12-08');
    expect(labelSpan?.eventTime).toBeNull();
    expect(bracketSpan?.eventDate).toBe('2026-12-08');
    expect(bracketSpan?.eventTime).toBe('09:30');
  });

  test('does not let dates after blank lines inside Past History or 과거력 override document date', () => {
    const enRaw = [
      '입원초진 작성과: 합성내과 (2026-09-08)',
      'Past History',
      '합성질환',
      '',
      '2024-05-10 합성시술 시행.',
      '',
      'Assessment',
    ].join('\n');
    const { spans: enSpans } = segmentEmr(enRaw, 'src_ph_en', 'case_ph_en');
    expect(verifyLosslessSpans(enRaw, enSpans)).toBe(true);
    expect(enSpans.find((span) => span.rawExcerpt.includes('2024-05-10'))?.eventDate).toBe('2026-09-08');
    expect(enSpans.find((span) => span.rawExcerpt.includes('Assessment'))?.eventDate).toBe('2026-09-08');

    const koRaw = [
      '입원초진 작성과: 합성내과 (2026-09-08)',
      '과거력',
      '합성질환',
      '',
      '2024-05-10 합성시술 시행.',
      '',
      'Assessment',
      '',
      '2026-09-09 발진 관찰.',
    ].join('\n');
    const { spans: koSpans } = segmentEmr(koRaw, 'src_ph_ko', 'case_ph_ko');
    expect(verifyLosslessSpans(koRaw, koSpans)).toBe(true);
    expect(koSpans.find((span) => span.rawExcerpt.includes('2024-05-10'))?.eventDate).toBe('2026-09-08');
    expect(koSpans.find((span) => span.rawExcerpt.includes('Assessment'))?.eventDate).toBe('2026-09-08');
    expect(koSpans.find((span) => span.rawExcerpt.includes('2026-09-09'))?.eventDate).toBe('2026-09-09');
  });

  test('preserves eventDate when a dateless line matches a document keyword such as 응급실 방문력', () => {
    const raw = [
      '간호일지 (2026-09-08)',
      '09:00 상태 확인.',
      '응급실 방문력 있다고 함.',
      '10:00 발진 관찰.',
    ].join('\n');

    const { spans } = segmentEmr(raw, 'src_keep_date', 'case_keep_date');
    expect(verifyLosslessSpans(raw, spans)).toBe(true);
    const visitSpan = spans.find((span) => span.rawExcerpt.includes('응급실 방문력'));
    const rashSpan = spans.find((span) => span.rawExcerpt.includes('10:00 발진 관찰'));
    expect(visitSpan?.eventDate).toBe('2026-09-08');
    expect(rashSpan?.eventDate).toBe('2026-09-08');
    expect(rashSpan?.eventTime).toBeNull();
  });
});

describe('timeline clock extraction regression (#241)', () => {
  const makeCase = (detail: string, extraDrugs: string[] = []) => {
    const base = createBlankCase();
    return {
      ...base,
      isBlank: false,
      suspectRows: [
        {
          drug: '합성약 A',
          kpicQuery: '',
          dose: '10mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-09-08',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '',
          rechallenge: '',
          lot: '',
        },
        ...extraDrugs.map((drug) => ({
          drug,
          kpicQuery: '',
          dose: '20mg',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '2026-09-08',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '',
          rechallenge: '',
          lot: '',
        })),
      ],
      adrRows: [
        {
          term: '발진',
          meddra: '',
          startDate: '2026-09-08',
          endDate: '',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '',
        },
      ],
      detail,
    };
  };

  test('preserves clocks when a single-clock sentence contains a comma', () => {
    const events = buildTimelineFromCase(makeCase('09:00 합성약 A, 10mg 투여함. 10:00 발진 발생.'));
    const drug = events.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시');
    const adr = events.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현');
    expect(drug?.time).toBe('2026-09-08 09:00');
    expect(adr?.time).toBe('2026-09-08 10:00');
  });

  test('does not attach clocks from past history record review or prevention education to adr onset', () => {
    const historyEvents = buildTimelineFromCase(
      makeCase('과거력: 08:00 상담함, 09:00 발진 발생 기록을 확인함.'),
    );
    const historyAdr = historyEvents.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현');
    expect(historyAdr?.time).toBe('2026-09-08');

    const eduEvents = buildTimelineFromCase(
      makeCase('환자에게 09:00 발진 예방 교육을 시행함. 10:00 귀가 안내함.'),
    );
    const eduAdr = eduEvents.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현');
    expect(eduAdr?.time).toBe('2026-09-08');

    const unrelated = buildTimelineFromCase(makeCase('환자가 09:00에 발진 관련 자료를 수령함. 10:00 귀가함.'));
    expect(unrelated.find((ev) => ev.tag === '이상반응 발현')?.time).toBe('2026-09-08');

    const recorded = buildTimelineFromCase(makeCase('09:00 발진 발생 기록. 11:20 발진 회복.'));
    expect(recorded.find((ev) => ev.tag === '이상반응 발현')?.time).toBe('2026-09-08 09:00');
  });

  test('preserves single leading clock on trailing sentence and across multiple drugs below a time header', () => {
    const singleLineEvents = buildTimelineFromCase(
      makeCase('09:00 활력징후 안정적임. 합성약 A 10mg 투여함.'),
    );
    expect(
      singleLineEvents.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time,
    ).toBe('2026-09-08 09:00');

    const headerEvents = buildTimelineFromCase(
      makeCase('2026-09-08 09:00 환자 입실. 특이 소견 없음.\n- 합성약 A\n· 합성약 B', ['합성약 B']),
    );
    expect(
      headerEvents.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time,
    ).toBe('2026-09-08 09:00');
    expect(
      headerEvents.find((ev) => ev.label === '합성약 B' && ev.tag === '의심약 · 투약 개시')?.time,
    ).toBe('2026-09-08 09:00');

    const bareHeaderEvents = buildTimelineFromCase(
      makeCase('09:00\n- 합성약 A 10mg 투여함. 특이 반응 없음.\n· 합성약 B', ['합성약 B']),
    );
    expect(
      bareHeaderEvents.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time,
    ).toBe('2026-09-08 09:00');
    expect(
      bareHeaderEvents.find((ev) => ev.label === '합성약 B' && ev.tag === '의심약 · 투약 개시')?.time,
    ).toBe('2026-09-08 09:00');
  });

  test('uses only each unit own clock when a line contains multiple distinct clocks', () => {
    const events = buildTimelineFromCase(
      makeCase('09:00 합성약 A 투여함. 10:00 확인함. 발진 발생.'),
    );
    const drug = events.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시');
    const adr = events.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현');
    expect(drug?.time).toBe('2026-09-08 09:00');
    expect(adr?.time).toBe('2026-09-08');
  });

  test('leaves subsequent adr event time unknown after a drug administration sentence', () => {
    for (const detail of [
      '09:00 합성약 A 10mg 투여함. 이후 발진 발생.',
      '09:00 합성약 A 10mg 투여함. 발진 발생하여 처치함.',
    ]) {
      const events = buildTimelineFromCase(makeCase(detail));
      expect(events.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time).toBe('2026-09-08 09:00');
      expect(events.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08');
    }
  });

  test('extracts explicit onset clocks for observed or appeared rash while rejecting education clocks', () => {
    const observed = buildTimelineFromCase(makeCase('10:00 발진 관찰됨. 담당의에게 알림.'));
    expect(observed.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08 10:00');

    const appeared = buildTimelineFromCase(makeCase('09:00 합성약 A 투여함. 10:00 전신 발진 나타남.'));
    expect(appeared.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time).toBe('2026-09-08 09:00');
    expect(appeared.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08 10:00');

    const singleEdu = buildTimelineFromCase(makeCase('09:00 발진 예방 교육을 시행함.'));
    expect(singleEdu.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08');

    const negatedAppear = buildTimelineFromCase(makeCase('10:00 발진 나타나지 않음.'));
    expect(negatedAppear.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08');
  });

  test('splits clause commas without breaking drug-dose commas and keeps recovery time unknown', () => {
    const holdEvents = buildTimelineFromCase(
      makeCase('09:00 합성약 A 10mg 투여함, 다른 약은 보류함. 특이사항 없음.'),
    );
    expect(holdEvents.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time).toBe('2026-09-08 09:00');

    const recoveryCase = makeCase('09:00 합성약 A 투여함. 10:00 발진 발생, 처치 후 호전됨.');
    recoveryCase.adrRows[0].endDate = '2026-09-08';
    const recoveryEvents = buildTimelineFromCase(recoveryCase);
    expect(recoveryEvents.find((ev) => ev.label === '합성약 A' && ev.tag === '의심약 · 투약 개시')?.time).toBe('2026-09-08 09:00');
    expect(recoveryEvents.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08 10:00');
    expect(recoveryEvents.find((ev) => ev.label === '발진' && ev.tag === '회복됨')?.time).toBe('2026-09-08');

    const repeatedRecoveryCase = makeCase('10:00 발진 발생, 처치 후 발진 호전됨.');
    repeatedRecoveryCase.adrRows[0].endDate = '2026-09-08';
    const repeatedEvents = buildTimelineFromCase(repeatedRecoveryCase);
    expect(repeatedEvents.find((ev) => ev.label === '발진' && ev.tag === '이상반응 발현')?.time).toBe('2026-09-08 10:00');
    expect(repeatedEvents.find((ev) => ev.label === '발진' && ev.tag === '회복됨')?.time).toBe('2026-09-08');
  });
});
