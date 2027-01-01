import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { deriveSaeStatus } from '../constants/ctcaeGuideline';
import { describe, expect, it } from 'vitest';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import {
  clarificationQueue,
  mergeClarificationQuestions,
  normalizeClarificationQuestions,
  reconcileClarificationsForDocumentChange,
  setClarificationAnswer,
} from '../workspace/clarification';
import { applyParsedReview } from '../workspace/reviewResult';
import { parseSavedCases } from '../workspace/workspaceBootstrap';
import type { EditQuestionItem } from '../types/adr';

const q: EditQuestionItem = { id: 'model', question: '중단했나요?', options: [], slot: 'withdrawal', targetDrug: '약 A', targetAdr: '발진', evidenceQuote: '약 A 투여 후 발진.', status: 'answered', selectedOption: '예' };
const parse = (value: unknown) => parseAdrUpdateResponse('```adr-update\n' + JSON.stringify(value) + '\n```');
it('keeps the answered question number pinned until advancing, then removes absent items', () => {
 const items: EditQuestionItem[] = ['a', 'b', 'c'].map(id => ({ id, question: id, options: [], status: 'open' }));
 const first = clarificationQueue(items, [], null);
 expect(first.progress).toEqual({ current: 1, total: 3 });
 const answered = [{ ...items[0], status: 'answered' as const }, ...items.slice(1)];
 expect(clarificationQueue(answered, first.ids, 'a').progress).toEqual({ current: 1, total: 3 });
 expect(clarificationQueue(answered, first.ids, null).progress).toEqual({ current: 2, total: 3 });
 expect(clarificationQueue(answered.slice(1), first.ids, null).progress).toEqual({ current: 1, total: 2 });
});
it('keeps resolved unknown and not-applicable questions pinned for review', () => {
 const items: EditQuestionItem[] = ['a', 'b', 'c'].map(id => ({ id, question: id, options: [], status: 'open' }));
 const first = clarificationQueue(items, [], null);
 const resolved = [{ ...items[0], status: 'unknown' as const }, { ...items[1], status: 'not_applicable' as const }, items[2]];
 expect(clarificationQueue(resolved, first.ids, 'a').active?.id).toBe('a');
 expect(clarificationQueue(resolved, first.ids, 'b').active?.id).toBe('b');
});
it('pins queued unanswered questions so previous and next navigation does not wait for answers', () => {
 const items: EditQuestionItem[] = ['a', 'b', 'c'].map(id => ({ id, question: id, options: [], status: 'open' }));
 const first = clarificationQueue(items, [], null);
 const third = clarificationQueue(items, first.ids, 'c');
 expect(third.active?.id).toBe('c');
 expect(third.progress).toEqual({ current: 3, total: 3 });
 expect(clarificationQueue(items, first.ids, 'b').active?.id).toBe('b');
});
it('excludes deferred questions from dock totals and previous/next navigation', () => {
 const items: EditQuestionItem[] = ['a', 'b', 'c'].map(id => ({ id, question: id, options: [], status: 'open' }));
 const first = clarificationQueue(items, [], null);
 expect(first.ids).toEqual(['a', 'b', 'c']);
 const deferred = [{ ...items[0], status: 'deferred' as const, resolved: false }, ...items.slice(1)];
 const next = clarificationQueue(deferred, first.ids, 'a');
 expect(next.ids).toEqual(['b', 'c']);
 expect(next.active?.id).toBe('b');
 expect(next.progress).toEqual({ current: 1, total: 2 });
 expect(clarificationQueue(deferred, [], null).ids).toEqual(['b', 'c']);
 expect(clarificationQueue([{ ...items[0], status: 'reopened' as const }, ...items.slice(1)], [], null).ids).toEqual(['a', 'b', 'c']);
 const answered = clarificationQueue([{ ...items[0], status: 'answered' as const, resolved: true }, ...items.slice(1)], ['a'], null);
 expect(answered.ids).toEqual(['a', 'b', 'c']);
 expect(answered.progress).toEqual({ current: 2, total: 3 });
});
describe('clarification domain', () => {
 it('distinguishes absent, empty, invalid and partial questions while retaining the report', () => {
  for (const [value, status] of [[{}, 'omitted'], [{ questions: [] }, 'explicit_empty'], [{ questions: null }, 'invalid'], [{ questions: ['질문', null], title: '보고서' }, 'partial']] as const) {
   const result = parse(value); expect(result.ok).toBe(true); if (result.ok) expect(result.data.questionsStatus).toBe(status);
  }
  const partial = parse({ questions: ['질문', null], title: '보고서' }); if (partial.ok) expect(partial.data.title).toBe('보고서');
 });
 it('merges by scope and evidence rather than model ID or order', () => {
  const merged = mergeClarificationQuestions([q], [{ ...q, id: 'different', status: 'open', selectedOption: undefined }]);
  expect(merged).toHaveLength(1); expect(merged[0].status).toBe('answered');
  expect(mergeClarificationQuestions([q], [{ ...q, evidenceQuote: '약 A 이후 두 번째 발진.' }])).toHaveLength(2);
 });
 it('preserves cosmetic and unrelated changes and reopens for scoped evidence', () => {
  const before = '약 A 투여 후 발진.';
  expect(reconcileClarificationsForDocumentChange([q], before, '약 A  투여 후 발진.').questions[0].status).toBe('answered');
  expect(reconcileClarificationsForDocumentChange([q], before, before + ' 식사는 양호.').questions[0].status).toBe('answered');
  expect(reconcileClarificationsForDocumentChange([q], before, before + ' 약 A 중단 후 발진 호전.').questions[0].status).toBe('reopened');
 });
 it('requires evidence for recorded or inferred facts', () => {
  const result = parse({ facts: [{ slot: 'exposure', value: '예', source: 'recorded' }, { slot: 'exposure', value: '예', source: 'recorded', evidence: '약 A 투여' }] });
  expect(result.ok && result.data.facts).toHaveLength(1);
 });
});

describe('safe clarification metadata', () => {
 it('rejects typed options that do not match the question slot', () => {
  const result = parse({ questions: [{ question: '중단?', slot: 'withdrawal', options: [{ label: '예', value: '예', structuredValue: { kind: 'rechallenge', value: 'yes' } }] }] });
  expect(result.ok && result.data.questionItems?.[0].options[0].structuredValue).toBeUndefined();
 });
 it('keeps a same-drug unrelated addition for review without reopening an answer', () => {
  const result = reconcileClarificationsForDocumentChange([q], '약 A 투여 후 발진.', '약 A 투여 후 발진. 약 A 색상은 파랑.');
  expect(result.questions[0].status).toBe('answered'); expect(result.needsReview).toBe(true);
 });
});

describe('review regressions', () => {
 it('preserves answers across punctuation changes and reopens a uniquely scoped adjacent update', () => {
  expect(reconcileClarificationsForDocumentChange([q], '약 A 투여 후 발진.', '약 A 투여 후 발진!').questions[0].status).toBe('answered');
  expect(reconcileClarificationsForDocumentChange([q], '약 A 투여 후 발진.', '약 A 투여 후 발진. 이후 중단함.').questions[0].status).toBe('reopened');
 });
 it('does not merge distinct purposes for the same scope', () => {
  expect(mergeClarificationQuestions([q], [{ ...q, question: '언제 중단했나요?' }])).toHaveLength(2);
 });
 it('keeps supplemental details and preview on matched questions', () => {
  const prior = { ...q, supplementalQuote: '추가 확인', options: [{ label: '예', value: '예', preview: { target: 'detail' as const, field: 'detail', before: '전', after: '후' } }] };
  const merged = mergeClarificationQuestions([prior], [{ ...q, options: [{ label: '예', value: '예' }] }]);
  expect(merged[0].supplementalQuote).toBe('추가 확인'); expect(merged[0].options[0].preview).toEqual(prior.options[0].preview);
 });
 it('rejects unevidenced user claims and marks malformed options partial', () => {
  const result = parse({ facts: [{ slot: 'withdrawal', value: '예', source: 'user' }], questions: [{ question: '중단?', options: [null, { label: '예', value: '예' }] }] });
  expect(result.ok && result.data.facts).toEqual([]); expect(result.ok && result.data.questionsStatus).toBe('partial');
 });
});

describe('scoped transition review', () => {
 it('reopens only slot-relevant ambiguous adjacent candidates on additions and removals', () => {
  const other = { ...q, id: 'b', question: '호전됐나요?', slot: 'dechallenge', selectedOption: '아니오' };
  const unrelated = { ...q, id: 'c', question: '재투여했나요?', slot: 'rechallenge' };
  const before = '약 A 투여 후 발진.', after = `${before} 이후 중단함.`;
  for (const [from, to] of [[before, after], [after, before]]) {
   const result = reconcileClarificationsForDocumentChange([q, other, unrelated], from, to);
   expect(result.needsReview).toBe(true); expect(result.staleFacts).toBe(true);
   expect(result.questions.map(item => item.status)).toEqual(['reopened', 'reopened', 'answered']);
   expect(result.questions.map(item => item.selectedOption)).toEqual(['예', '아니오', '예']);
  }
 });
 it('reopens uniquely scoped questions when adjacent evidence is removed', () => {
  const result = reconcileClarificationsForDocumentChange([q], '약 A 투여 후 발진. 이후 중단함.', '약 A 투여 후 발진.');
  expect(result.questions[0].status).toBe('reopened');
 });
 it('preserves supplemental flag if a repeated question omits it', () => {
  const previous = { ...q, supplemental: true };
  expect(mergeClarificationQuestions([previous], [{ ...q }])[0].supplemental).toBe(true);
 });
});

test('explicit unknown seriousness keeps the wording and is not read as serious', () => {
 const result = parse({ adrRows: [{ term: '발진', sae: '중대성 미상' }] });
 expect(result.ok && result.data.adrRows?.[0].sae).toBe('중대성 미상');
 expect(result.ok && deriveSaeStatus(result.data.adrRows!)).toBe('unconfirmed');
});

describe('② 확인 질문 식별·답변 승계 차단·정상 대조군', () => {
 const applyQuestions = (working: ReturnType<typeof createBlankCase>, texts: string[]) => {
  const parsed = parseAdrUpdateResponse(
   '```adr-update\n' + JSON.stringify({
    questions: texts.map((t) => ({ question: `${t} 표기가 맞습니까?`, options: ['확인', '아니오'] })),
    opinion: '검토',
   }) + '\n```',
  );
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('unexpected parse failure');
  return applyParsedReview({
   working,
   parsed,
   sourceDetail: working.detail,
   sourceRawEmr: working.rawEmr,
   reportProgress: () => {},
  }).working;
 };

 it.each([
  ['백혈구 10⁹/L', '백혈구 109/L'],
  ['CO₂', 'CO2'],
  ['1 mL', '1 ML'],
 ])('별도 key 없는 질문 %s vs %s 는 ID 분리·동시 보존·재리뷰 미응답·문서 변경 감지를 지킨다', (firstText, secondText) => {
  const both = normalizeClarificationQuestions([
   { id: 'q0', question: `${firstText} 표기가 맞습니까?`, options: [{ value: '확인', label: '확인' }] },
   { id: 'q1', question: `${secondText} 표기가 맞습니까?`, options: [{ value: '확인', label: '확인' }] },
  ]);
  expect(both).toHaveLength(2);
  expect(both[0].id).not.toBe(both[1].id);
  const answeredOne = setClarificationAnswer(both, both[0].id, '확인');
  expect(answeredOne.map((item) => item.status)).toEqual(['answered', 'open']);

  const seed = { ...createBlankCase(), id: 'clar_sep', isBlank: false, detail: '합성 검사 결과', rawEmr: '합성 검사 결과' };
  const together = applyQuestions(seed, [firstText, secondText]);
  expect(together.editQuestionItems?.map((item) => [item.question, item.status])).toEqual([
   [`${firstText} 표기가 맞습니까?`, 'open'],
   [`${secondText} 표기가 맞습니까?`, 'open'],
  ]);

  const firstRun = applyQuestions(seed, [firstText]);
  const answered = setClarificationAnswer(firstRun.editQuestionItems!, firstRun.editQuestionItems![0].id, '확인');
  const reReviewed = applyQuestions({ ...firstRun, editQuestionItems: answered }, [secondText]);
  const [reopened] = parseSavedCases([JSON.stringify(reReviewed)], DEFAULT_REPORT_CONFIG);
  expect(reopened.editQuestionItems?.map((item) => [item.question, item.status])).toEqual([
   [`${firstText} 표기가 맞습니까?`, 'answered'],
   [`${secondText} 표기가 맞습니까?`, 'open'],
  ]);

  const docState = reconcileClarificationsForDocumentChange([answered[0]], firstText, secondText);
  expect(docState.staleFacts).toBe(true);
  expect(docState.needsReview).toBe(true);
 });

 it('선택지나 대상 약물이 호환되지 않으면 기존 답변을 승계하지 않는다', () => {
  const prev: EditQuestionItem = {
   id: 'prev',
   key: 'same-key',
   question: '조치를 확인해 주세요.',
   targetDrug: '합성약 A',
   targetAdr: '발진',
   options: [{ label: '예', value: '예' }, { label: '아니오', value: '아니오' }],
   status: 'answered',
   resolved: true,
   selectedOption: '예',
  };
  const diffOptions = mergeClarificationQuestions([prev], [{
   ...prev,
   status: 'open',
   resolved: false,
   selectedOption: undefined,
   options: [{ label: '중단 후 재투여', value: '중단 후 재투여' }, { label: '용량 유지', value: '용량 유지' }],
  }]);
  expect(diffOptions[0].status).toBe('open');
  expect(diffOptions[0].selectedOption).toBeUndefined();

  const unkeyed = { ...prev, key: undefined };
  const incoming = { ...unkeyed, status: 'open' as const, resolved: false, selectedOption: undefined,
   options: [{ label: '보류', value: '보류' }] };
  const merged = mergeClarificationQuestions([unkeyed], [incoming]);
  expect(merged.map(q => q.status)).toEqual(['answered', 'open']);
  expect(new Set(merged.map(q => q.id)).size).toBe(2);
  expect(mergeClarificationQuestions(merged, [incoming])).toEqual(merged);

  const diffDrug = mergeClarificationQuestions([prev], [{
   ...prev,
   targetDrug: '합성약 B',
   status: 'open',
   resolved: false,
   selectedOption: undefined,
  }]);
  expect(diffDrug[0].status).toBe('open');
  expect(diffDrug[0].selectedOption).toBeUndefined();
 });

 it('정상 대조군: 문장부호 차이·이중 공백·동일 반복 질문은 기존 답변을 보존한다', () => {
  const punctPrev = normalizeClarificationQuestions([
   { id: 'p1', question: '백혈구 10⁹/L 표기가 맞습니까?', options: [{ value: '확인', label: '확인' }] },
  ]);
  const punctAnswered = setClarificationAnswer(punctPrev, punctPrev[0].id, '확인');
  const punctMerged = mergeClarificationQuestions(punctAnswered, [
   { id: 'p2', question: '백혈구 10⁹/L 표기가 맞습니까.', options: [{ value: '확인', label: '확인' }] },
  ]);
  expect(punctMerged).toHaveLength(1);
  expect(punctMerged[0].status).toBe('answered');

  const spacePrev = normalizeClarificationQuestions([
   { id: 's1', question: '1 mg 표기가 맞습니까?', options: [{ value: '확인', label: '확인' }] },
  ]);
  const spaceAnswered = setClarificationAnswer(spacePrev, spacePrev[0].id, '확인');
  const spaceMerged = mergeClarificationQuestions(spaceAnswered, [
   { id: 's2', question: '1  mg 표기가 맞습니까?', options: [{ value: '확인', label: '확인' }] },
  ]);
  expect(spaceMerged).toHaveLength(1);
  expect(spaceMerged[0].status).toBe('answered');
 });
});
