import { expect, it } from 'vitest';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { mergeClarificationQuestions, normalizeClarificationQuestions, setClarificationAnswer } from '../workspace/clarification';
import type { EditQuestionItem } from '../types/adr';

const question: EditQuestionItem = { id: 'q', question: '의심약은?', slot: 'attribution', allowMultiple: true, options: [{ label: '합성약 A', value: '합성약 A' }, { label: '합성약 B', value: '합성약 B' }] };
it('saves only validated attribution candidates and preserves them when questions merge', () => {
 const [answered] = setClarificationAnswer([question], 'q', '합성약 A, 합성약 B', undefined, ['합성약 A', '합성약 B', '가짜']);
 expect(answered.selectedOptions).toEqual(['합성약 A', '합성약 B']);
 expect(mergeClarificationQuestions([answered], [question])[0].selectedOptions).toEqual(['합성약 A', '합성약 B']);
 expect(setClarificationAnswer([{ ...question, slot: 'withdrawal' }], 'q', 'A', undefined, ['합성약 A'])[0].selectedOptions).toBeUndefined();
});
it('parses individual candidate fields in place of legacy combined choices', () => {
 const result = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({questions:[{question:'의심약은?',slot:'attribution',candidates:['합성약 A','합성약 B'],options:['A만','B만','모두','보류']}]}) + '\n```');
 expect(result.ok && result.data.questionItems?.[0].options.map(x => x.value)).toEqual(['합성약 A', '합성약 B']);
 expect(result.ok && result.data.questionItems?.[0].allowMultiple).toBe(true);
});
import { createBlankCase } from '../data/seedCases';
import { buildAiProofreading } from '../workspace/proofreading';
it('withholds overlapping role-table proposals while an attribution question is open', () => {
 const c = createBlankCase(); c.detail = '합성약 A와 합성약 B 투여';
 const result = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({questions:[question],suspectRows:[{drug:'합성약 A'}],concomRows:[{drug:'합성약 B'}],title:'합성 제목'}) + '\n```');
 expect(result.ok).toBe(true);
 if (!result.ok) return;
 const patch = buildAiProofreading(c.detail, c, [], result);
 expect(patch.proposals.map(p => p.kind)).toEqual(['title']);
 expect(c.suspectRows).toEqual([]);
});

it('does not propose an explicitly selected suspect as concomitant on rerun', () => {
 const c = createBlankCase(); c.detail = '합성약 A와 합성약 B 투여';
 c.editQuestionItems = [{ ...question, status: 'answered', resolved: true, selectedOption: '합성약 A', selectedOptions: ['합성약 A'] }];
 const result = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({concomRows:[{drug:'합성약 A'}],suspectRows:[{drug:'합성약 B'}]}) + '\n```');
 if (!result.ok) throw new Error('invalid synthetic response');
 expect(buildAiProofreading(c.detail, c, [], result).proposals.map(p => p.kind)).toEqual(['suspect']);
});

it('keeps role proposals blocked for an unconfirmed free-text answer', () => {
 const c = createBlankCase(); c.detail = '합성약 A와 합성약 B 투여';
 c.editQuestionItems = [{ ...question, status: 'answered', resolved: true, selectedOption: '잘 모르겠음' }];
 const result = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({suspectRows:[{drug:'합성약 A'}],concomRows:[{drug:'합성약 B'}]}) + '\n```');
 if (!result.ok) throw new Error('invalid synthetic response');
 expect(buildAiProofreading(c.detail, c, [], result).proposals).toEqual([]);
});
it('removes model and saved direct-entry commands while retaining a saved answer', () => {
 const result = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({questions:[{question:'확인?',options:['예','직접 입력',{label:'기타 (직접 입력)',value:'other'}]}]}) + '\n```');
 if (!result.ok) throw new Error('invalid synthetic response');
 expect(result.data.questionItems?.[0].options.map(x => x.value)).toEqual(['예']);
 const legacy = { ...question, options: [...question.options, {label:'직접 입력',value:'직접 입력'}], status:'answered' as const, selectedOption:'직접 입력' };
 const [restored] = normalizeClarificationQuestions([legacy]);
 expect(restored.options.map(x => x.value)).toEqual(['합성약 A','합성약 B']);
 // '직접 입력'은 UI 동작이므로 저장 답변으로 복원하지 않고 다시 열어 둔다.
 expect(restored.selectedOption).toBeUndefined();
 expect(restored.status).toBe('open');
});
it('recognizes one exact target candidate without guessing ambiguous options', () => {
 const parse = (options: string[]) => parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({questions:[{question:'의심약?',slot:'attribution',targetDrug:'합성약 A',options}]}) + '\n```');
 const single = parse(['합성약 A','직접 입력']);
 const ambiguous = parse(['합성약 A만','모두']);
 expect(single.ok && single.data.questionItems?.[0].allowMultiple).toBe(true);
 expect(ambiguous.ok && ambiguous.data.questionItems?.[0].allowMultiple).toBeUndefined();
});
