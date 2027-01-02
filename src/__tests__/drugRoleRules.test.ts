import { expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { buildReportSystemPrompt } from '../utils/chatPrompt';

const editPrompt = () => buildReportSystemPrompt({
  history: '', scope: 'edit', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [],
  curCase: { ...createBlankCase(), detail: '합성약 A 투여 후 발진' },
});

/** 첨삭은 이상반응을 치료한 약을 병용약 표에 넣으라고 해 식약처 서식과 반대였다(대조표 D2~D4). */
test('첨삭은 치료약을 약 표에 넣지 않고 상호작용한 약을 모두 의심약에 적게 한다', () => {
  const text = editPrompt();
  expect(text).toContain('concomRows는 의심약을 쓰는 동안이나 이상반응이 나타났을 때 함께 쓰던 다른 약이다.');
  expect(text).toContain('이상반응을 치료하려고 쓴 약은 약 표에 넣지 말고 adrRows.action에 적는다.');
  expect(text).toContain('상호작용을 의심하면 관련된 약을 모두 suspectRows에 적는다.');
  expect(text).toContain('이상반응 전에 투여가 끝났거나');
  expect(text).not.toContain('처치약은 concomRows');
});
