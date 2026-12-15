import { expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { collectCaseDateAndFieldWarnings } from '../domain/adrUpdate';

test('연도 없는 부분 날짜("6월")는 임의 추정·형식 오류 대신 원문 보존과 연도 확인 안내·질문으로 처리한다', async () => {
  const dateValMod = await import('../utils/dateValidation');
  const isYearlessPartialDate = (dateValMod as Record<string, unknown>).isYearlessPartialDate as
    | ((val: string) => boolean)
    | undefined;
  expect(typeof isYearlessPartialDate).toBe('function');
  expect(isYearlessPartialDate!('6월')).toBe(true);
  expect(isYearlessPartialDate!('6월 15일')).toBe(true);
  expect(isYearlessPartialDate!('06-15')).toBe(true);
  expect(isYearlessPartialDate!('2026-06')).toBe(false);
  expect(isYearlessPartialDate!('20261345')).toBe(false);
  expect(isYearlessPartialDate!('13월')).toBe(false);

  const partialCase: AdrCase = {
    ...createBlankCase(),
    id: 'partial_month_case',
    dateSort: '2026-11-29',
    suspectRows: [
      {
        drug: '합성약 M', kpicQuery: '합성약 M', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '6월', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
      },
    ],
    adrRows: [
      { term: '발진', meddra: '', startDate: '2026-06-15', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' },
    ],
  };

  const warnings = collectCaseDateAndFieldWarnings(partialCase);
  expect(warnings.some((w) => w.includes('연도') && w.includes('6월'))).toBe(true);
  expect(warnings.some((w) => w.includes('형식이 유효하지 않습니다'))).toBe(false);

  const { deriveDateGapQuestions } = await import('../utils/dateGaps');
  const questions = deriveDateGapQuestions(partialCase, '2026-11-29');
  expect(questions.some((q) => q.key?.startsWith('date-partial:') && q.question.includes('6월'))).toBe(true);
});
