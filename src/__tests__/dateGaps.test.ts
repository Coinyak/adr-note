import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import {
  collectCaseDateAndFieldWarnings,
  isEndBeforeStart,
  isValidDrugDate,
} from '../domain/adrUpdate';
import { isAfterToday, deriveDateGapQuestions } from '../utils/dateGaps';
import { formatDateDigits } from '../utils/ruleEngine';
import { resolveLocalChatAction } from '../domain/chatActions';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import {
  markClarificationNotApplicable,
  markClarificationUnknown,
  mergeClarificationQuestions,
  normalizeClarificationQuestions,
  reconcileClarificationsForDocumentChange,
} from '../workspace/clarification';
import { clarificationBasis, reconcileCaseClarifications } from '../workspace/reviewSnapshot';
import { prepareReviewedCase } from '../workspace/reviewResult';
import { buildLocalProofreading } from '../workspace/proofreading';

const suspectRow = (overrides: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성약A',
  kpicQuery: '',
  dose: '10mg',
  doseNote: '',
  freq: '1',
  interval: '1',
  startDate: '2026-05-01',
  endDate: '',
  indication: '합성 적응증',
  meddraCode: '10000001',
  action: '용량변경없음',
  rechallenge: '재투여하지 않음',
  lot: '',
  ...overrides,
});

const adrRow = (overrides: Partial<AdrRow> = {}): AdrRow => ({
  term: '합성 발진',
  meddra: '10000002',
  startDate: '2026-05-02',
  endDate: '',
  timeNote: '',
  outcome: '회복중',
  sae: '비중대',
  action: '합성 처치',
  ...overrides,
});

const makeCase = (): AdrCase => {
  const c = createBlankCase();
  c.title = '합성 보고서';
  c.meta = [
    { k: '보고일', v: '2026-12-05' },
    { k: '보고자', v: '합성약사' },
  ];
  c.detail = '합성약A 투여 후 합성 발진이 발생했다.';
  c.rawEmr = c.detail;
  c.suspectRows = [suspectRow()];
  c.adrRows = [adrRow()];
  return c;
};

const dateQuestion = (questions: ReturnType<typeof normalizeClarificationQuestions>, kind: 'suspect' | 'adr', field: 'startDate' | 'endDate') =>
  questions.find((q) => q.targetRowKind === kind && q.dateField === field);

describe('date gap classification and questions', () => {
  test('accepts year-only drug dates and compares at common precision', () => {
    expect(isValidDrugDate('2026')).toBe(true);
    expect(formatDateDigits('2026')).toBe('2026');
    expect(isValidDrugDate('0000')).toBe(false);
    expect(isEndBeforeStart('2026', '2026-05')).toBe(false);
    expect(isEndBeforeStart('2027', '2026-12')).toBe(true);
    expect(isEndBeforeStart('2026-05', '2026')).toBe(false);
    expect(isEndBeforeStart('2026-05', '2027')).toBe(false);
    expect(isEndBeforeStart('2026-05', '2025-12-31')).toBe(true);
    expect(isAfterToday('2027', '2026-12-05')).toBe(true);
    expect(isAfterToday('2026', '2026-12-05')).toBe(false);
    expect(isAfterToday('2026-12', '2026-12-05')).toBe(false);
  });

  test('confirmed unknown or not-applicable dates pass the audit and blank surfaces', () => {
    const c = makeCase();
    c.suspectRows[0] = suspectRow({ startDate: '' });
    c.adrRows[0] = adrRow({ outcome: '회복됨' });

    const openAudit = auditKaersCompleteness(c, '2026-12-05');
    expect(openAudit.items.find((i) => i.id === 'suspect_regimen')?.status).toBe('partial');
    expect(openAudit.items.find((i) => i.id === 'adr_timeline_outcome')?.status).toBe('partial');

    const questions = normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05'));
    const startQ = dateQuestion(questions, 'suspect', 'startDate');
    const endQ = dateQuestion(questions, 'suspect', 'endDate');
    const adrEndQ = dateQuestion(questions, 'adr', 'endDate');
    expect(startQ).toBeTruthy();
    expect(endQ).toBeTruthy();
    expect(adrEndQ).toBeTruthy();

    c.editQuestionItems = [
      ...markClarificationUnknown([startQ!], startQ!.id, '미상'),
      ...markClarificationUnknown([endQ!], endQ!.id, '미상'),
      ...markClarificationNotApplicable([adrEndQ!], adrEndQ!.id, '지속·회복 중'),
    ];

    const confirmed = auditKaersCompleteness(c, '2026-12-05');
    expect(confirmed.items.find((i) => i.id === 'suspect_regimen')?.status).toBe('present');
    expect(confirmed.items.find((i) => i.id === 'adr_timeline_outcome')?.status).toBe('present');

    const blanks = resolveLocalChatAction('이 보고서에서 빈칸만 알려줘.', [], c, [], '2026-12-05');
    expect(blanks?.reply).not.toContain('합성약A): 투여 시작일');
    expect(blanks?.reply).not.toContain('합성 발진): 종료일');
    const warnings = collectCaseDateAndFieldWarnings(c, '2026-12-05');
    expect(warnings).not.toContain('합성약A 투여 시작일이 비어 있고 확인이 필요합니다.');
    expect(warnings).not.toContain('합성 발진 종료일이 비어 있고 확인이 필요합니다.');
  });

  test('does not pass a blank suspect end date until continued use is confirmed', () => {
    const c = makeCase();
    c.adrRows[0] = adrRow({ endDate: '2026-05-03' });

    expect(auditKaersCompleteness(c, '2026-12-05').items.find((i) => i.id === 'suspect_regimen')?.status).toBe('partial');
    expect(
      normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05')).some(
        (q) => q.targetRowKind === 'suspect' && q.dateField === 'endDate'
      )
    ).toBe(true);

    c.editQuestionItems = [{
      id: 'continued',
      question: '복용 중인가요?',
      options: [{ label: '계속', value: '계속', structuredValue: { kind: 'drug_action', value: 'continued' } }],
      selectedOption: '계속',
      selectedOptions: undefined,
      status: 'answered',
      answerValue: { kind: 'drug_action', value: 'continued' },
      resolved: true,
      slot: 'drug_action',
      targetDrug: '합성약A',
      targetAdr: '합성 발진',
    }];

    expect(auditKaersCompleteness(c, '2026-12-05').items.find((i) => i.id === 'suspect_regimen')?.status).toBe('present');
    expect(
      normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05')).some(
        (q) => q.targetRowKind === 'suspect' && q.dateField === 'endDate'
      )
    ).toBe(false);
  });

  test('passes unresolved outcomes, asks for recovered or fatal outcomes, and flags fatal SAE mismatch', () => {
    for (const outcome of ['회복중', '회복되지 않음', '알 수 없음']) {
      const c = makeCase();
      c.adrRows[0] = adrRow({ outcome, endDate: '' });
      expect(auditKaersCompleteness(c, '2026-12-05').items.find((i) => i.id === 'adr_timeline_outcome')?.status).toBe('present');
      expect(
        normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05')).some(
          (q) => q.targetRowKind === 'adr' && q.dateField === 'endDate'
        )
      ).toBe(false);
    }

    for (const outcome of ['회복됨', '회복되었으나 후유증 남음', '치명적(사망)']) {
      const c = makeCase();
      c.adrRows[0] = adrRow({ outcome, endDate: '' });
      expect(auditKaersCompleteness(c, '2026-12-05').items.find((i) => i.id === 'adr_timeline_outcome')?.status).toBe('partial');
      expect(
        normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05')).some(
          (q) => q.targetRowKind === 'adr' && q.dateField === 'endDate'
        )
      ).toBe(true);
    }

    const death = makeCase();
    death.adrRows[0] = adrRow({ outcome: '치명적(사망)', sae: '비중대', endDate: '' });
    const deathQuestion = normalizeClarificationQuestions(deriveDateGapQuestions(death, '2026-12-05')).find((q) => q.slot === 'sae');
    expect(deathQuestion?.impact).toBe('safety');
    expect(collectCaseDateAndFieldWarnings(death, '2026-12-05').some((w) => w.includes('사망'))).toBe(true);
  });

  test('keeps concomitant date blanks out of date-gap questions and audit errors', () => {
    const c = makeCase();
    c.suspectRows[0] = suspectRow({ endDate: '2026-05-10' });
    c.adrRows[0] = adrRow({ endDate: '2026-05-03' });
    c.concomRows = [{
      drug: '합성병용약',
      kpicQuery: '',
      dose: '1',
      doseNote: '',
      freq: '1',
      interval: '1',
      startDate: '',
      endDate: '',
      indication: '합성 적응증',
      meddraCode: '',
      action: '투여중지',
      note: '',
    }];

    const questions = normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05'));
    expect(questions.every((q) => (q.targetRowKind as string) !== 'concom')).toBe(true);
    expect(auditKaersCompleteness(c, '2026-12-05').items.some((i) => i.summary.includes('병용'))).toBe(false);
    expect(collectCaseDateAndFieldWarnings(c, '2026-12-05').some((w) => w.includes('병용'))).toBe(false);
  });

  test('keeps duplicate-row keys distinct and preserves a confirmed answer when evidence changes', () => {
    const c = makeCase();
    c.suspectRows = [
      suspectRow({ drug: '합성약A', startDate: '2026-05-01', endDate: '' }),
      suspectRow({ drug: '합성약A', startDate: '2026-06-01', endDate: '' }),
    ];
    const questions = normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05'));
    const endQuestions = questions.filter((q) => q.targetRowKind === 'suspect' && q.dateField === 'endDate');
    expect(endQuestions).toHaveLength(2);
    expect(new Set(endQuestions.map((q) => q.id)).size).toBe(2);

    const confirmed = markClarificationUnknown([endQuestions[0]], endQuestions[0].id, '미상');
    const merged = mergeClarificationQuestions(confirmed, [{ ...endQuestions[0], evidenceQuote: '나중에 바뀐 근거 문장' }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe('unknown');
  });

  test('carries not-applicable answers into the prompt and basis, and reopens on row or document changes', () => {
    const c = makeCase();
    c.suspectRows[0] = suspectRow({ startDate: '2026-05-01', endDate: '' });
    c.adrRows[0] = adrRow({ endDate: '2026-05-03' });
    const question = dateQuestion(normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-12-05')), 'suspect', 'endDate')!;
    c.editQuestionItems = markClarificationNotApplicable([question], question.id, '현재까지 복용 중');

    const basis = clarificationBasis(c);
    const answeredBasis = clarificationBasis({
      ...c,
      editQuestionItems: [{ ...c.editQuestionItems![0], status: 'answered' }],
    });
    expect(answeredBasis).not.toBe(basis);

    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: c,
      confirmedAnswers: c.editQuestionItems,
    });
    expect(prompt).toContain('현재까지 복용 중');
    expect(prompt).toContain('합성약A');

    const rowChanged = { ...c, suspectRows: [suspectRow({ endDate: '2026-05-10' })] };
    expect(reconcileCaseClarifications(c, rowChanged).editQuestionItems?.[0].status).toBe('reopened');

    const afterText = `${c.detail} 합성약A를 2026-05-10에 중단하였다.`;
    const documentChanged = reconcileClarificationsForDocumentChange(c.editQuestionItems!, c.detail, afterText);
    expect(documentChanged.questions[0].status).toBe('reopened');
  });

  test('asks about future dates and detects suspect/ADR start-order inversions across multiple pairs', () => {
    const future = makeCase();
    future.suspectRows[0] = suspectRow({ startDate: '2027-01-01' });
    future.adrRows[0] = adrRow({ startDate: '2027-01-02' });
    const futureQuestions = normalizeClarificationQuestions(deriveDateGapQuestions(future, '2026-12-05'));
    expect(futureQuestions.some((q) => q.key?.includes('future') && q.impact === 'safety')).toBe(true);

    const inverted = makeCase();
    inverted.suspectRows[0] = suspectRow({ startDate: '2026-05-10', endDate: '2026-05-10' });
    inverted.adrRows[0] = adrRow({ startDate: '2026-05-05', endDate: '2026-05-06' });
    const pairQuestions = normalizeClarificationQuestions(deriveDateGapQuestions(inverted, '2026-12-05'));
    expect(pairQuestions.some((q) => q.key?.includes('order') && q.impact === 'safety')).toBe(true);

    const ambiguous = {
      ...inverted,
      suspectRows: [...inverted.suspectRows, suspectRow({ drug: '합성약B', startDate: '2026-05-11', endDate: '2026-05-11' })],
    };
    const ambiguousQuestions = normalizeClarificationQuestions(deriveDateGapQuestions(ambiguous, '2026-12-05')).filter((q) => q.key?.includes('order'));
    expect(ambiguousQuestions.length).toBeGreaterThan(0);
    expect(ambiguousQuestions.some((q) => q.targetDrug === '합성약B')).toBe(true);
  });

  test('merges derived date questions in proofreading and review completion', () => {
    const c = makeCase();
    const local = buildLocalProofreading(c.detail, c, [], '2026-12-05');
    expect(local.questions.some((q) => q.derived && q.targetRowKind === 'suspect' && q.dateField === 'endDate')).toBe(true);

    const prepared = prepareReviewedCase(c, [], '2026-12-05T00:00:00.000Z', '2026-12-05');
    expect(prepared.editQuestionItems?.some((q) => q.derived && q.dateField === 'endDate')).toBe(true);
    expect(prepared.pendingProposals).toEqual(c.pendingProposals ?? []);
  });

  test('allows ICH E2B(R3) partial YYYY and YYYY-MM dates on ADR rows while flagging future partial dates', () => {
    const partialOk = makeCase();
    partialOk.adrRows[0] = adrRow({ startDate: '2026-05', endDate: '2026-06', outcome: '회복됨' });
    const okQuestions = normalizeClarificationQuestions(deriveDateGapQuestions(partialOk, '2026-12-05'));
    expect(okQuestions.some((q) => q.targetRowKind === 'adr')).toBe(false);

    const futureAdr = makeCase();
    futureAdr.adrRows[0] = adrRow({ startDate: '2027-01', outcome: '회복중' });
    const futureQuestions = normalizeClarificationQuestions(deriveDateGapQuestions(futureAdr, '2026-12-05'));
    expect(futureQuestions.some((q) => q.targetRowKind === 'adr' && q.key?.includes('future'))).toBe(true);
  });
});

describe('A4 한글 부분 날짜 입력과 타임라인 정렬', () => {
  test('6월·2025년 6월은 보존하고 2월 31일은 거부한다', async () => {
    const { formatDateInputValue } = await import('../utils/ruleEngine');
    expect(formatDateInputValue('6월', '')).toBe('6월');
    expect(formatDateInputValue('2025년 6월', '')).toBe('2025년 6월');
    expect(formatDateInputValue('2028년 2월 29일', '')).toBe('2028년 2월 29일');
    expect(formatDateInputValue('2월 31일', '2월 3')).toBe('2월 3');
    expect(formatDateInputValue('2025년 2월 31일', '2025년 2월 3')).toBe('2025년 2월 3');
    expect(formatDateInputValue('6/15', '')).toBe('6/15');
    expect(formatDateInputValue('2/31', '2/3')).toBe('2/3');
    expect(formatDateInputValue('2025년 6', '')).toBe('2025년 6');
    expect(formatDateInputValue('2025년 6월 초', '')).toBe('2025년 6월 초');
    expect(formatDateInputValue('2025년 6월 중순', '')).toBe('2025년 6월 중순');
    expect(formatDateInputValue('2025년 6월 말', '')).toBe('2025년 6월 말');
    expect(formatDateInputValue('6/', '6')).toBe('6/');
    expect(formatDateInputValue('6/15', '6/1')).toBe('6/15');
    expect(formatDateInputValue('6월 3이', '6월 3')).toBe('6월 3이');
    expect(formatDateInputValue('2025년 13월 말', '2025년 6월')).toBe('2025년 6월');

    const { parseKoreanDateValue, isValidDrugDate, normalizeKoreanDateToIso } = await import('../utils/dateValidation');
    expect(parseKoreanDateValue('2025년 6월 초')).toEqual({ year: 2025, month: 6, precision: 7 });
    expect(parseKoreanDateValue('2025년 6월 중순')).toEqual({ year: 2025, month: 6, precision: 7 });
    expect(isValidDrugDate('2025년 6월 말')).toBe(true);
    expect(normalizeKoreanDateToIso('2025년 6월 초')).toBe('2025-06');
  });

  test('한글 연·월 부분 날짜도 공통 정밀도로 비교한다', async () => {
    const { comparePartialDates } = await import('../utils/dateValidation');
    expect(comparePartialDates('2025년 6월', '2025-06-15')).toBe(0);
    expect(comparePartialDates('2025년 6월', '2025-07')).toBe(-1);
    expect(comparePartialDates('2025년 6월', '6월')).toBeNull();
    expect(comparePartialDates('12월 31일', '1월 1일')).toBeNull();
  });

  test('이상반응 부분 날짜 경고는 adrUpdate와 dateGaps에서 한 번만 나온다', () => {
    const c = makeCase();
    c.suspectRows[0] = suspectRow({ startDate: '2026-05-01' });
    c.adrRows[0] = adrRow({ startDate: '6월', endDate: '' });
    const warnings = collectCaseDateAndFieldWarnings(c, '2026-12-05');
    expect(warnings.filter((warning) => warning.includes('연도')).length).toBe(1);
  });

  test('연도 없는 날짜가 섞여도 타임라인 정렬이 날짜 순서를 유지한다', async () => {
    const { buildTimelineFromCase } = await import('../domain/timeline');
    const c = makeCase();
    c.suspectRows[0] = suspectRow({ drug: '합성약 B', startDate: '2026-07-01' });
    c.adrRows[0] = adrRow({ term: '발진', startDate: '6월' });
    const timeline = buildTimelineFromCase(c);
    expect(timeline.map((event) => event.time)).toEqual(['2026-07-01', '6월']);
    expect(timeline.every((event) => Number.isFinite(event.pct))).toBe(true);
  });
});
