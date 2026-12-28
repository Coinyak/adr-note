import { deriveSaeStatus } from '../constants/ctcaeGuideline';
import { describe, expect, it } from 'vitest';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { clarificationQueue, mergeClarificationQuestions, reconcileClarificationsForDocumentChange } from '../workspace/clarification';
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
