import { describe, expect, test } from 'vitest';
import {
  highlightQuestionText,
  questionHighlightTermsFromCase,
} from '../utils/questionHighlight';

describe('question highlight utility', () => {
  test('splits drug names and adverse event names while preserving the rest of the text', () => {
    expect(highlightQuestionText(
      '합성약 A 투여 후 발진이 발생했나요?',
      { drugs: ['합성약 A'], adrs: ['발진'] },
    )).toEqual([
      { text: '합성약 A', kind: 'drug' },
      { text: ' 투여 후 ' },
      { text: '발진', kind: 'adr' },
      { text: '이 발생했나요?' },
    ]);
  });

  test('prefers the longest matching term and matches case-insensitively', () => {
    expect(highlightQuestionText(
      'Zocor 20mg와 Zocor를 복용했나요?',
      { drugs: ['zocor', 'ZOCOR 20MG'] },
    )).toEqual([
      { text: 'Zocor 20mg', kind: 'drug' },
      { text: '와 ' },
      { text: 'Zocor', kind: 'drug' },
      { text: '를 복용했나요?' },
    ]);
  });

  test('escapes regex special characters and ignores empty terms', () => {
    expect(highlightQuestionText(
      '합성약 (A)+ / 발진? 확인',
      { drugs: ['', '  ', '합성약 (A)+'], adrs: ['발진?'] },
    )).toEqual([
      { text: '합성약 (A)+', kind: 'drug' },
      { text: ' / ' },
      { text: '발진?', kind: 'adr' },
      { text: ' 확인' },
    ]);
  });

  test('returns plain text for empty input or empty terms', () => {
    expect(highlightQuestionText('', { drugs: ['합성약 A'] })).toEqual([]);
    expect(highlightQuestionText('합성 질문?', {})).toEqual([{ text: '합성 질문?' }]);
    expect(highlightQuestionText('합성 질문?', { drugs: ['', '   '] })).toEqual([{ text: '합성 질문?' }]);
  });

  test('collects synthetic case drug names and adverse event terms without blanks', () => {
    expect(questionHighlightTermsFromCase({
      suspectRows: [{ drug: ' 합성약 A ' }, { drug: '' }],
      concomRows: [{ drug: '합성약 B' }],
      adrRows: [{ term: '발진' }, { term: '  ' }],
    })).toEqual({
      drugs: ['합성약 A', '합성약 B'],
      adrs: ['발진'],
    });
  });
});
