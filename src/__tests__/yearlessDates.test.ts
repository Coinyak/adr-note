import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { buildStructuredProposals, collectCaseDateAndFieldWarnings } from '../domain/adrUpdate';
import { applyYearAnswer, isUnreadYearAnswer, withYearNotice } from '../domain/yearlessDates';
import type { AdrCase } from '../types/adr';
import { deriveDateGapQuestions } from '../utils/dateGaps';

const TODAY = '2027-01-02';
type Dates = [start: string, end: string];

const caseOf = (source: string, patch: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(), id: 'year_case', isBlank: false, dateSort: TODAY, detail: source, rawEmr: source, ...patch,
});
/** AI가 낸 날짜가 표에 어떻게 들어가는지. */
const tableDates = (c: AdrCase, [startDate, endDate]: Dates, todayIso = TODAY): Dates => {
  const proposals = buildStructuredProposals({ adrRows: [{ term: '발진', startDate, endDate }] } as never, c, [], { todayIso });
  const [row] = proposals.find((item) => item.kind === 'adr')!.payload.adrRows as Array<{ startDate: string; endDate: string }>;
  return [row.startDate, row.endDate];
};
const withTables = (c: AdrCase, adr: Dates, drug: Dates, concom: Dates = ['', '']): AdrCase => ({
  ...c,
  adrRows: [{ term: '발진', meddra: '', startDate: adr[0], endDate: adr[1], timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
  suspectRows: [{ drug: 'amoxicillin', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: drug[0], endDate: drug[1], indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '' }],
  concomRows: [{ drug: 'amlodipine', dose: '', freq: '', interval: '', startDate: concom[0], endDate: concom[1], indication: '', action: '', note: '' } as AdrCase['concomRows'][number]],
});
const yearQuestions = (c: AdrCase) => deriveDateGapQuestions(c, TODAY).filter((q) => q.key?.startsWith('date-partial:'));
const notices = (c: AdrCase, before = caseOf(c.detail)) => withYearNotice(c, before, TODAY).evalSummary.doubts.map(({ text }) => text);

describe('연도가 없는 날짜', () => {
  test('연초에 지난해 기록을 넣어도 오지 않은 날짜가 되지 않는다', () => {
    expect(tableDates(caseOf('11/20 amoxicillin 시작. 11/23 발진.'), ['11/20', '11/23'])).toEqual(['2026-11-20', '2026-11-23']);
    expect(tableDates(caseOf('12/28 amoxicillin 시작. 1/1 발진.'), ['12/28', '1/1'])).toEqual(['2026-12-28', '2027-01-01']);
    expect(tableDates(caseOf('11/20 amoxicillin 시작. 11/23 발진.'), ['2026-11-20', '2026-11-23'])).toEqual(['2026-11-20', '2026-11-23']);
  });

  test('보고서를 만든 뒤에 적은 경과는 지난해로 밀리지 않는다', () => {
    const c = caseOf('11/23 발진. 12/3 호전.', { dateSort: '2026-11-29' });
    expect(tableDates(c, ['11/23', '12/3'], '2026-12-04')).toEqual(['2026-11-23', '2026-12-03']);
  });

  test('기록의 날짜로 한 해뿐이면 그 해를 쓰고 알리지 않는다', () => {
    const c = caseOf('2026-04-03 입원\n4/4 amoxicillin 시작. 4/5 발진.');
    expect(tableDates(c, ['4/4', '4/5'])).toEqual(['2026-04-04', '2026-04-05']);
    expect(notices(withTables(c, ['2026-04-05', ''], ['2026-04-04', '']))).toEqual([]);
  });

  test('지난 방문이 섞여 있어도 바로 앞뒤에 적힌 날짜와 한 달 안이면 그 해이고 알리지 않는다', () => {
    const c = caseOf('2023-06-23 외래\n2024-05-25 외래\n[간호 정보 조사 2026-06-01]\n[간호 06-02] celecoxib 투여함.\n[간호 06-05] 발진.\n[안내문] 2026-06-01\n2024-06-24 외래');
    expect(tableDates(c, ['06-02', '06-05'])).toEqual(['2026-06-02', '2026-06-05']);
    expect(notices(withTables(c, ['2026-06-05', ''], ['2026-06-02', '']))).toEqual([]);
  });

  test('떨어진 곳의 날짜로 고른 해는 추정이라고 한 줄로 알린다', () => {
    const c = caseOf('2024-08-10 외래\n11/20 발진.\n2025-06-01 외래\n2026-11-18 입원');
    expect(tableDates(c, ['11/20', ''])[0]).toBe('2026-11-20');
    expect(notices(withTables(c, ['2026-11-20', ''], ['', '']))).toEqual(['원문에 연도가 없어 추정한 날짜입니다: 발진 발현일 2026-11-20']);
  });

  test('원문에 없는 월일은 AI가 계산한 날짜일 수 있어 그대로 둔다', () => {
    expect(tableDates(caseOf('2026.03.10 방문. 2주 전부터 기침.'), ['2026-02-24', ''])[0]).toBe('2026-02-24');
  });

  test('알린 추정은 다시 리뷰해도 남고, 확인한 상태를 지킨다', () => {
    const first = withYearNotice(withTables(caseOf('11/20 amoxicillin 시작. 11/23 발진.'), ['2026-11-23', ''], ['2026-11-20', '']), caseOf(''), TODAY);
    const [told] = first.evalSummary.doubts;
    expect(told.text).toContain('2026-11-23');
    const checked = { ...first, evalSummary: { ...first.evalSummary, doubts: [{ ...told, resolved: true }] } };
    expect(withYearNotice(checked, checked, TODAY).evalSummary.doubts).toEqual([{ ...told, resolved: true }]);
  });

  test('여러 해가 가능하면 월일만 남기고, 몇 해 전 일을 올해로 바꾸지 않는다', () => {
    const c = caseOf('2020-02-20 외래\n2021-02-25 외래\n3/2 amoxicillin 시작. 3/6 발진.\n2022-03-20 외래');
    expect(tableDates(c, ['3/2', '3/6'])).toEqual(['3/2', '3/6']);
    expect(tableDates(c, ['2026-03-02', '2026-03-06'])).toEqual(['3/2', '3/6']);
    expect(tableDates(c, ['2021-03-02', '2021-03-06'])).toEqual(['2021-03-02', '2021-03-06']);
    expect(notices(withTables(c, ['2021-03-06', ''], ['2021-03-02', '']))[0]).toContain('발진 발현일 2021-03-06, amoxicillin 시작일 2021-03-02');
  });

  test('원문에 적힌 연도와 AI가 읽은 지난해는 바꾸지 않는다', () => {
    expect(tableDates(caseOf('2019-03-05 수술\n2026-03-05 외래'), ['2019-03-05', ''])[0]).toBe('2019-03-05');
    expect(tableDates(caseOf('2015년 접종 시작\n2016-05-01 외래\n작년 3/2 발진'), ['2015-03-02', ''])[0]).toBe('2015-03-02');
    expect(tableDates(caseOf('2026-04-03 입원\n5/2 외래 예정'), ['5/2', ''], '2026-04-20')[0]).toBe('5/2');
  });

  test('전체 날짜 없이 연도만 적혀 있어도 AI가 읽은 그 해를 올해로 바꾸지 않는다', () => {
    for (const source of ['2021년 amoxicillin 복용. 3/2 발진.', '2021년 3월 amoxicillin 시작. 3/2 발진.', "'21.3월 amoxicillin 시작. 3/2 발진.", '21년 3월 amoxicillin 시작. 3/2 발진.']) {
      expect(tableDates(caseOf(source), ['2021-03-02', ''])[0]).toBe('2021-03-02');
    }
    // 기간은 연도가 아니고, 적힌 해라도 아직 오지 않은 날짜는 쓰지 않는다.
    expect(tableDates(caseOf('amlodipine 21년간 복용. 3/2 발진.'), ['2021-03-02', ''])[0]).toBe('2026-03-02');
    expect(tableDates(caseOf('2027년 1월 내원. 11/20 발진.'), ['2027-11-20', ''])[0]).toBe('2026-11-20');
  });

  test('과거력 옆에 적힌 이번 일을 과거의 해로 정하지 않는다', () => {
    const c = caseOf('과거력: 2024-05-10 조영제 두드러기. 금번 입원 중 5/12 항생제 투여 후 발진.', { dateSort: '2026-05-13' });
    expect(tableDates(c, ['5/12', ''], '2026-05-15')[0]).toBe('5/12');
    expect(tableDates(c, ['2026-05-12', ''], '2026-05-15')[0]).toBe('2026-05-12');
  });

  test('월일 앞에 따로 적힌 연도를 읽고, 시각의 분은 연도로 읽지 않는다', () => {
    const long = caseOf('2024년 5/10 알로푸리놀 시작. 2026-05-12 발진으로 내원.', { dateSort: '2026-05-13' });
    expect(tableDates(long, ['5/10', ''], '2026-05-15')[0]).toBe('2024-05-10');
    const clock = caseOf('2026-05-09 입원\n10:25\n5/10 발진.', { dateSort: '2026-05-11' });
    expect(tableDates(clock, ['2025-05-10', ''], '2026-05-12')[0]).toBe('5/10');
  });

  test('평가자가 표에 적어 둔 해를 다시 리뷰할 때도 따른다', () => {
    const source = '11/20 amoxicillin 시작. 11/23 발진.';
    const edited = withTables(caseOf(source), ['2021-11-23', ''], ['2021-11-20', '']);
    expect(tableDates(edited, ['11/23', ''])[0]).toBe('2021-11-23');
    expect(tableDates(edited, ['2026-11-23', ''])[0]).toBe('2021-11-23');
  });
});

describe('연도 질문', () => {
  const source = '2020-02-20 외래\n2021-02-25 외래\n12/28 amoxicillin 시작. 1/1 발진.\n2022-03-20 외래';
  const open = withTables(caseOf(source), ['1/1', '1/5'], ['12/28', '1/2'], ['12/30', '']);

  test('칸이 여럿이어도 한 번만 묻고, 병용약까지 함께 다룬다', () => {
    const [question, ...rest] = yearQuestions(open);
    expect(rest).toEqual([]);
    expect(question.question).toContain('발진 발현일 1/1');
    expect(question.question).toContain('외 2곳');
    expect(question.options.map(({ label }) => label)).toContain('2021년');
    expect(collectCaseDateAndFieldWarnings(open, TODAY).filter((text) => text.includes('연도'))).toHaveLength(1);
  });

  test('답한 해를 모든 칸에 넣고 해가 바뀌는 구간은 앞뒤를 맞춘다', () => {
    const [question] = yearQuestions(open);
    const filled = applyYearAnswer(open, question, '2021년');
    expect(filled.adrRows[0]).toMatchObject({ startDate: '2021-01-01', endDate: '2021-01-05' });
    expect(filled.suspectRows[0]).toMatchObject({ startDate: '2020-12-28', endDate: '2021-01-02' });
    expect(filled.concomRows[0].startDate).toBe('2020-12-30');
    expect(yearQuestions(filled)).toEqual([]);
    // 답한 뒤 다시 리뷰해도 평가자가 정한 해를 추정이라고 알리지 않는다.
    expect(notices(filled, filled)).toEqual([]);
  });

  test('모른다고 답하면 다시 묻지 않고, 그사이 고친 칸은 건드리지 않는다', () => {
    const [question] = yearQuestions(open);
    expect(yearQuestions({ ...open, editQuestionItems: [{ ...question, id: 'q', status: 'unknown' }] })).toEqual([]);
    const edited = { ...open, suspectRows: [{ ...open.suspectRows[0], startDate: '2018-12-28' }] };
    const filled = applyYearAnswer(edited, question, '2021년');
    expect([filled.adrRows[0].startDate, filled.suspectRows[0].startDate]).toEqual(['2021-01-01', '2018-12-28']);
    expect(applyYearAnswer(open, question, '잘 모르겠음')).toBe(open);
  });

  test('두 자리 연도 답을 읽고, 해를 읽지 못한 답으로는 질문을 닫지 않는다', () => {
    const [question] = yearQuestions(open);
    for (const answer of ['21년', "'21", '2021']) {
      expect(isUnreadYearAnswer(question, answer)).toBe(false);
      expect(applyYearAnswer(open, question, answer).adrRows[0].startDate).toBe('2021-01-01');
    }
    for (const answer of ['잘 모르겠음', '21', '작년']) expect(isUnreadYearAnswer(question, answer)).toBe(true);
    expect(isUnreadYearAnswer({ ...question, key: 'other' }, '잘 모르겠음')).toBe(false);
  });

  test('날짜 칸이 없는 예전 저장 문서에서도 멈추지 않는다', () => {
    const old = { ...caseOf(source), adrRows: [{ term: '발진' }], suspectRows: [{ drug: 'amoxicillin' }], concomRows: undefined } as unknown as AdrCase;
    expect(withYearNotice(old, old, TODAY)).toBe(old);
    expect(applyYearAnswer(old, yearQuestions(open)[0], '2021년')).toBe(old);
  });

  test('달력에 없는 날짜는 만들지 않는다', () => {
    const leap = withTables(caseOf('2020-02-20 외래\n2021-02-25 외래\n2/29 발진.'), ['2/29', '3/1'], ['', '']);
    const [question] = yearQuestions(leap);
    expect(applyYearAnswer(leap, question, '2021년').adrRows[0]).toMatchObject({ startDate: '2/29', endDate: '2021-03-01' });
  });
});
