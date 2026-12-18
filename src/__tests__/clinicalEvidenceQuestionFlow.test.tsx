import { describe, expect, test } from 'vitest';
import { render } from '@testing-library/react';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, AdrRow, SuspectRow } from '../types/adr';
import { deriveDateGapQuestions } from '../utils/dateGaps';
import {
  deferClarificationQuestion,
  markClarificationUnknown,
  normalizeClarificationQuestions,
  clarificationQueue,
} from '../workspace/clarification';
import { prepareReviewedCase } from '../workspace/reviewResult';
import { collectCaseDateAndFieldWarnings } from '../domain/adrUpdate';
import { buildLocalProofreading } from '../workspace/proofreading';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';

const suspect = (over: Partial<SuspectRow> = {}): SuspectRow => ({
  drug: '합성알파정', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '',
  startDate: '2026-05-01', endDate: '', indication: '', meddraCode: '',
  action: '투여중지', rechallenge: '모름', lot: '', ...over,
});

const adr = (over: Partial<AdrRow> = {}): AdrRow => ({
  term: '합성두통', meddra: '', startDate: '2026-05-03', endDate: '', timeNote: '',
  outcome: '알 수 없음', sae: '비중대', action: '', ...over,
});

const makeCase = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(),
  id: 'synthetic_question_flow',
  isBlank: false,
  dateSort: '2026-07-13',
  ...over,
});

const unknownDetail =
  '외래경과. 2026-05-01 합성알파정과 합성베타정 복용 시작. 2026-05-03 합성두통 발생. 증상으로 두 약을 모두 중단했다. 환자는 마지막 복용일은 기억하지 못한다. 이후 경과 미상.';

const unknownCase = (): AdrCase => makeCase({
  detail: unknownDetail,
  rawEmr: unknownDetail,
  suspectRows: [
    suspect({ drug: '합성알파정', endDate: '' }),
    suspect({ drug: '합성베타정', endDate: '' }),
  ],
  adrRows: [adr({ endDate: '', outcome: '알 수 없음' })],
});

describe('공란 감사와 사용자 질문 분리', () => {
  test('원문이 기억하지 못한다고 밝힌 마지막 복용일은 질문으로 다시 묻지 않고 공란 감사에는 남긴다', () => {
    const c = unknownCase();
    expect(normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-07-13'))).toHaveLength(0);
    const prepared = prepareReviewedCase(c, [], '2026-07-13T00:00:00.000Z', '2026-07-13');
    expect(prepared.editQuestionItems).toEqual([]);
    expect(clarificationQueue(prepared.editQuestionItems || [], [], null).ids).toHaveLength(0);
    const reviewedAgain = prepareReviewedCase(prepared, [], '2026-07-13T01:00:00.000Z', '2026-07-13');
    expect(reviewedAgain.editQuestionItems).toEqual([]);
    expect(collectCaseDateAndFieldWarnings(c, '2026-07-13').some((warning) => warning.includes('합성알파정'))).toBe(true);
    expect(buildLocalProofreading(c.detail, c, [], '2026-07-13').questions.some((q) => q.derived && q.dateField === 'endDate')).toBe(false);
  });

  test('원문에 없는 결정적 날짜는 질문으로 남기되 미상·보류로 확인한 질문은 재리뷰에서 다시 열지 않는다', () => {
    const c = makeCase({
      detail: '외래경과. 2026-05-01 합성알파정 복용 시작. 2026-05-03 합성두통 발생. 합성알파정은 중단하였다.',
      suspectRows: [suspect()],
      adrRows: [adr()],
    });
    const first = normalizeClarificationQuestions(deriveDateGapQuestions(c, '2026-07-13'));
    const endQuestion = first.find((q) => q.dateField === 'endDate');
    expect(endQuestion).toBeTruthy();
    const deferred = markClarificationUnknown([endQuestion!], endQuestion!.id, '미상');
    c.editQuestionItems = deferred;
    const prepared = prepareReviewedCase(c, [], '2026-07-13T00:00:00.000Z', '2026-07-13');
    expect(prepared.editQuestionItems?.[0].status).toBe('unknown');
    expect(clarificationQueue(prepared.editQuestionItems || [], [], null).ids).toHaveLength(0);

    const afterDeferCase = { ...c, editQuestionItems: deferClarificationQuestion([endQuestion!], endQuestion!.id) };
    const { container } = render(
      <VerificationSummaryCard summary={null} curCase={afterDeferCase} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
