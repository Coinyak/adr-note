import { expect, test } from 'vitest';
import { clarificationBasis, invalidateChangedClarificationFacts, reviewClarificationGaps } from '../workspace/reviewSnapshot';
import { applyScopedAnswers } from '../workspace/clarificationApply';
import { applyWritingDraftWithClarifications as applyA4WritingDraft } from '../workspace/writingDraft';
import { createBlankCase } from '../data/seedCases';
import { applyClarificationPreview } from '../workspace/clarificationApply';
import { mergeClarificationQuestions } from '../workspace/clarification';

test('rerun retains the selected option preview when omitted from the new response', () => {
 const preview = { target: 'detail' as const, field: 'detail', before: '약 A', after: '약 B' };
 const previous = [{ id: 'q', question: '약물?', options: [{ label: '약 B', value: '약 B', preview }], selectedOption: '약 B', status: 'answered' as const, resolved: true }];
 expect(mergeClarificationQuestions(previous, [{ id: 'new', question: '약물?', options: [] }])[0].options[0].preview).toEqual(preview);
});

test('applies only an unchanged unique preview and preserves original text', () => {
 const c = createBlankCase(); c.detail = '합성약 A 투여';
 const p = { target: 'detail' as const, field: 'detail', before: '합성약 A', after: '합성약 B' };
 const applied = applyClarificationPreview(c, p);
 expect(applied.detail).toBe('합성약 B 투여');
 expect(applied.originalDetail).toBe('합성약 A 투여');
 expect(applyClarificationPreview({ ...c, detail: '이미 변경' }, p).detail).toBe('이미 변경');
 expect(applyClarificationPreview({ ...c, detail: '합성약 A 합성약 A' }, p).detail).toBe('합성약 A 합성약 A');
});

test('writing draft retains and reopens affected answers', () => {
 const c = createBlankCase(); c.detail = '약 A 투여 후 발진.'; c.originalDetail = c.detail;
 c.editQuestionItems = [{ id: 'q', question: '중단?', options: [], slot: 'withdrawal', targetDrug: '약 A', evidenceQuote: c.detail, status: 'answered', selectedOption: '예' }];
 const next = applyA4WritingDraft(c, '약 A 투여 후 발진. 이후 중단함.');
 expect(next.editQuestionItems?.[0].status).toBe('reopened');
});

test('applies only uniquely scoped and typed answers to pair facts', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A' } as typeof c.suspectRows[number]]; c.adrRows = [{ term: '발진' } as typeof c.adrRows[number]];
 c.editQuestionItems = [{ id: 'q', question: '호전?', options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }], selectedOption: '예', status: 'answered', slot: 'dechallenge', targetDrug: '합성약 A', targetAdr: '발진', answerValue: { kind: 'dechallenge', value: 'yes' } }];
 expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: null }).dechallengeImproved).toBe(true);
 expect(applyScopedAnswers(c, '다른 약', '발진', { dechallengeImproved: null }).dechallengeImproved).toBe(null);
});

test('unknown is acknowledged while open and deferred questions remain gaps', () => {
 const c = createBlankCase(); c.detail = '합성 본문';
 expect(reviewClarificationGaps(c)).not.toHaveLength(0);
 c.editQuestionItems = [{ id: 'q', question: '중단?', options: [], status: 'unknown', resolved: true }];
 c.clarificationCoverage = { review: { basis: clarificationBasis(c), status: 'present' } };
 expect(reviewClarificationGaps(c)).toEqual([]);
 c.editQuestionItems[0] = { ...c.editQuestionItems[0], status: 'deferred', resolved: false };
 c.clarificationCoverage.review!.basis = clarificationBasis(c);
 expect(reviewClarificationGaps(c)).toContain('중단?');
 c.editQuestionItems[0].status = 'open';
 expect(reviewClarificationGaps(c)).toContain('중단?');
});

test('unresolved scoped contradiction cannot supply a definite dechallenge fact', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A' } as typeof c.suspectRows[number]]; c.adrRows = [{ term: '발진' } as typeof c.adrRows[number]];
 c.editQuestionItems = [{ id: 'q', question: '호전 여부 충돌', options: [], status: 'open', slot: 'dechallenge', targetDrug: '합성약 A', targetAdr: '발진' }];
 expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBe(null);
});

test('table previews require a unique matching row and unchanged field', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A', action: '미상' } as typeof c.suspectRows[number]];
 const p = { target: 'suspect' as const, field: 'action', rowKey: '합성약 A', before: '미상', after: '중단' };
 expect(applyClarificationPreview(c, p).suspectRows[0].action).toBe('중단');
 expect(applyClarificationPreview({ ...c, suspectRows: [...c.suspectRows, ...c.suspectRows] }, p).suspectRows[0].action).toBe('미상');
});

test('report and table edits invalidate facts while fresh review facts survive', () => {
 const c = createBlankCase();
 c.clarificationFacts = [{ slot: 'exposure', value: 'yes', source: 'recorded', evidence: '합성 본문' }];
 expect(invalidateChangedClarificationFacts(c, { ...c, title: '제목' }).clarificationFacts).toEqual(c.clarificationFacts);
 expect(invalidateChangedClarificationFacts(c, { ...c, detail: '합성 본문 변경' }).clarificationFacts).toBeUndefined();
 expect(invalidateChangedClarificationFacts(c, { ...c, suspectRows: [{ drug: '합성약' } as typeof c.suspectRows[number]] }).clarificationFacts).toBeUndefined();
 const fresh = [...c.clarificationFacts];
 expect(invalidateChangedClarificationFacts(c, { ...c, detail: '새 보고서', clarificationFacts: fresh }).clarificationFacts).toBe(fresh);
});

test('continued action suppresses unresolved dependent question only for its unique pair and restores it on revision', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A', action: '알 수 없음' } as typeof c.suspectRows[number]]; c.adrRows = [{ term: '발진' } as typeof c.adrRows[number]];
 c.editQuestionItems = [{ id: 'a', question: '조치?', slot: 'drug_action', targetDrug: '합성약 A', targetAdr: '발진', status: 'answered', selectedOption: '계속', answerValue: { kind: 'drug_action', value: 'continued' }, options: [{ label: '계속', value: '계속', structuredValue: { kind: 'drug_action', value: 'continued' } }] }, { id: 'b', question: '중단 뒤 호전?', slot: 'dechallenge_result', targetDrug: '합성약 A', targetAdr: '발진', status: 'open', options: [] }];
 c.clarificationCoverage = { review: { basis: clarificationBasis(c), status: 'present' } };
 expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBeNull();
 expect(reviewClarificationGaps(c)).not.toContain('중단 뒤 호전?');
 c.editQuestionItems[0].status = 'unknown'; c.clarificationCoverage.review!.basis = clarificationBasis(c);
 expect(reviewClarificationGaps(c)).toContain('중단 뒤 호전?');
 c.editQuestionItems[0].status = 'answered'; c.suspectRows.push({ ...c.suspectRows[0] }); c.clarificationCoverage.review!.basis = clarificationBasis(c);
 expect(reviewClarificationGaps(c)).toContain('중단 뒤 호전?');
});

test('contradictory continued action and documented stop or positive withdrawal stay visible and unconfirmed', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A', action: '투여중지' } as typeof c.suspectRows[number]]; c.adrRows = [{ term: '발진' } as typeof c.adrRows[number]];
 const action = { id: 'a', question: '조치?', slot: 'drug_action', targetDrug: '합성약 A', targetAdr: '발진', status: 'answered' as const, selectedOption: '계속', answerValue: { kind: 'drug_action' as const, value: 'continued' as const }, options: [{ label: '계속', value: '계속', structuredValue: { kind: 'drug_action' as const, value: 'continued' as const } }] };
 c.editQuestionItems = [action]; c.clarificationCoverage = { review: { basis: clarificationBasis(c), status: 'present' } };
 expect(reviewClarificationGaps(c).some(g => g.includes('충돌'))).toBe(true); expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBeNull();
 c.suspectRows[0].action = '알 수 없음'; c.editQuestionItems.push({ id: 'b', question: '호전?', slot: 'dechallenge_result', targetDrug: '합성약 A', targetAdr: '발진', status: 'answered', selectedOption: '예', answerValue: { kind: 'dechallenge', value: 'yes' }, options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }] });
 c.clarificationCoverage.review!.basis = clarificationBasis(c); expect(reviewClarificationGaps(c).some(g => g.includes('충돌'))).toBe(true); expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBeNull();
});

test('opposing confirmed stop and continue answers remain a visible unresolved conflict', () => {
 const c = createBlankCase(); c.suspectRows = [{ drug: '합성약 A', action: '알 수 없음' } as typeof c.suspectRows[number]]; c.adrRows = [{ term: '발진' } as typeof c.adrRows[number]];
 c.editQuestionItems = (['continued', 'stopped'] as const).map(value => ({ id: value, question: value, slot: 'drug_action', targetDrug: '합성약 A', targetAdr: '발진', status: 'answered' as const, selectedOption: value, answerValue: { kind: 'drug_action' as const, value }, options: [{ label: value, value, structuredValue: { kind: 'drug_action' as const, value } }] }));
 c.clarificationCoverage = { review: { basis: clarificationBasis(c), status: 'present' } };
 expect(reviewClarificationGaps(c).some(g => g.includes('충돌'))).toBe(true);
 expect(applyScopedAnswers(c, '합성약 A', '발진', { dechallengeImproved: true }).dechallengeImproved).toBeNull();
});
