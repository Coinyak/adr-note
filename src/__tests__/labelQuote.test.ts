import { describe, expect, test } from 'vitest';
import { copyableLabelQuote } from '../components/LabelQuote';
import { DEFAULT_REPORT_CONFIG, createBlankCase } from '../data/seedCases';
import { carryReactionQuotes, evidenceFingerprint, exportableLabelSentences, findWord, isLabelItem, labelSentences, matchLabelReactions } from '../domain/labelQuote';
import type { AdrCase, LiteratureItem } from '../types/adr';
import { formatOfficialEvidenceBlock } from '../utils/chatPrompt';
import { buildStepBContext } from '../utils/promptStages';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { buildKaersReportText } from '../workspace/kaersReportText';

const NAUSEA = '흔하게 구역이 나타날 수 있다.';
const URTICARIA = '2) 피부 : 드물게 두드러기, 매우 드물게 홍반';
const LIVER = '3) 간장 : AST, ALT의 상승';
const SECTION = [`1) 이 약은 대체로 내약성이 좋다. ${NAUSEA}`, URTICARIA, LIVER].join('\n');
const label = (over: Partial<LiteratureItem> = {}): LiteratureItem => ({
  drug: '합성약 A', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote: SECTION,
  sourceLabel: '의약품안전나라 · 합성약 A ↗', url: 'https://example.test/label', ...over,
});
const fda = (over: Partial<LiteratureItem> = {}) => label({
  role: '2순위 · FDA 라벨', status: '외부 공신력 문헌 ✓', quote: '“Nausea was common. Urticaria has been reported.”',
  sourceLabel: 'OpenFDA (synthetic) ↗', url: 'https://example.test/fda', ...over,
});
const caseWith = (terms: string[], evidence: LiteratureItem[]): AdrCase => ({
  ...createBlankCase(), id: 'synth_label_quote', isBlank: false, detail: '합성약 A 복용 후 이상반응.', evidence,
  adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' })),
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A', startDate: '', endDate: '', action: '알 수 없음', rechallenge: '모름' }],
});

describe('라벨을 문장으로 나누기', () => {
  test('국문과 영문을 문단·문장으로 나누고 글자를 바꾸지 않는다', () => {
    expect(labelSentences(SECTION)).toEqual(['1) 이 약은 대체로 내약성이 좋다.', NAUSEA, URTICARIA, LIVER]);
    expect(labelSentences(fda().quote)).toEqual(['Nausea was common.', 'Urticaria has been reported.']);
  });

  test('한 줄로 이어진 긴 표는 낱말을 자르지 않고 400자 안으로 나눈다', () => {
    const table = Array.from({ length: 200 }, (_, index) => `Nausea${index} 3.5`).join(' ');
    const parts = labelSentences(table);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 400)).toBe(true);
    expect(parts.join(' ')).toBe(table);
    const unbroken = `${'가'.repeat(399)}편두통이 발생했다.`;
    expect(labelSentences(unbroken)).toEqual([unbroken]);
  });

  test('표의 행은 나누지 않고, 고른 행에 그 표의 제목과 머리글을 붙인다', () => {
    const english = ['| Table 2: Reactions in ≥2% of Patients |', '| Reaction | Placebo N=382 % | Drug N=283 % |', '| Headache | 5.0 | 4.9 |', '| Nausea | 3.1 | 3.5 |'];
    const next = ['| Table 3: Laboratory changes |', '| Test | Drug % |', '| Liver | |', '| ALT increased | 2.2 |'];
    const korean = ['| 발현부위 | 발현빈도 | |', '| 발현부위 | 흔하게 | 드물게 |', '| 피부 | 가려움증 | 두드러기 |'];
    const quote = [...english, ...next, '알려지지 않음 (추정할 수 없다.)', ...korean].join('\n');
    expect(labelSentences(quote)).toEqual(quote.split('\n'));
    const picked = fda({ quote: `“${quote}”`, reactionQuotes: {
      두통: [{ sentence: english[2], word: 'Headache' }], 오심: [{ sentence: english[3], word: 'Nausea' }],
      간효소상승: [{ sentence: next[3], word: 'ALT increased' }], 가려움: [{ sentence: korean[2], word: '가려움증' }],
    } });
    expect(exportableLabelSentences(picked, ['두통', '오심', '간효소상승', '가려움'])).toEqual([
      english.slice(0, 3).join('\n'), english[3], [next[0], next[1], next[3]].join('\n'), korean.join('\n'),
    ]);
  });

  test('라벨 본문만 대상이다', () => {
    expect([label(), fda()].map(isLabelItem)).toEqual([true, true]);
    expect([
      label({ status: '직접 링크 연결됨 (본문 미추출)' }), label({ role: '1순위 · 식약처 DUR 안전정보' }),
      label({ role: '2순위 · FDA DailyMed' }), label({ role: '3순위 · PubMed (NCBI)' }),
    ].map(isLabelItem)).toEqual([false, false, false, false]);
  });
});

describe('이상반응이 적힌 문장', () => {
  test('이름이 그대로 적힌 문장을 같은 뜻의 다른 말로 적힌 문장보다 먼저 놓는다', () => {
    const picked = label({ reactionQuotes: {
      '간효소 상승': [{ sentence: LIVER, word: 'AST, ALT의 상승' }], 두드러기: [{ sentence: URTICARIA, word: '두드러기' }], 발열: [],
    } });
    expect(matchLabelReactions(picked, ['간효소 상승', '두드러기', '발열'])).toEqual({
      quotes: [{ sentence: URTICARIA, heading: [], words: ['두드러기'] }, { sentence: LIVER, heading: [], words: ['AST, ALT의 상승'] }], missing: ['발열'],
    });
  });

  test('한 문장에 여러 이상반응이 있으면 문장은 한 번만 보여 주고 말을 모두 표시한다', () => {
    const picked = label({ reactionQuotes: { 두드러기: [{ sentence: URTICARIA, word: '두드러기' }], 홍조: [{ sentence: URTICARIA, word: '홍반' }] } });
    expect(matchLabelReactions(picked, ['두드러기', '홍조']).quotes).toEqual([{ sentence: URTICARIA, heading: [], words: ['두드러기', '홍반'] }]);
  });

  test('앱은 문장을 스스로 찾지 않는다. AI가 없다고 답한 이상반응만 못 찾은 것으로 적는다', () => {
    expect(matchLabelReactions(label(), ['두드러기'])).toEqual({ quotes: [], missing: [] });
    expect(matchLabelReactions(label({ reactionQuotes: { 두드러기: [] } }), ['두드러기', '오심'])).toEqual({ quotes: [], missing: ['두드러기'] });
  });

  test.each([
    ['편두통이 보고되었다.', '두통', null], ['Gastric ulcer', 'AST', null], ['Myalgias were seen', 'myalgia', null],
    ['두통이 보고되었다.', '두통', '두통'], ['피부발진, 발진', '발진', '발진'], ['때때로 AST/ALT의 상승', 'AST/ALT의 상승', 'AST/ALT의 상승'], ['Nausea was common.', 'nausea', 'Nausea'],
  ])('AI가 답한 말이 낱말로 적혀 있는지만 확인한다: %s · %s', (sentence, word, expected) => {
    const at = findWord(sentence, word);
    expect(at && sentence.slice(at.start, at.end)).toBe(expected);
  });

  test('긴 문장을 나눈 조각은 화면에는 보여 주고 밖으로 내보내는 글에는 넣지 않는다', () => {
    const quote = `위약군에서만 ${'구역, '.repeat(98)}두통이 보고되었다.\n시판 후 두통이 보고되었다.`;
    const part = labelSentences(quote).find((sentence) => sentence.endsWith('두통이 보고되었다.') && !sentence.startsWith('시판'))!;
    const picked = label({ quote, reactionQuotes: { 두통: [{ sentence: part, word: '두통' }, { sentence: '시판 후 두통이 보고되었다.', word: '두통' }] } });
    expect(part).not.toContain('위약군');
    expect(matchLabelReactions(picked, ['두통']).quotes).toHaveLength(2);
    expect(exportableLabelSentences(picked, ['두통'])).toEqual(['시판 후 두통이 보고되었다.']);
    expect(copyableLabelQuote(picked, ['두통'])).toBe('시판 후 두통이 보고되었다.');
    expect(copyableLabelQuote({ ...picked, reactionQuotes: { 두통: [{ sentence: part, word: '두통' }] } }, ['두통'])).toBe(quote);
  });

  test('같은 라벨을 다시 조회하면 앞서 고른 문장을 이어 쓰고, 원문이 바뀌면 버린다', () => {
    const reactionQuotes = { 두드러기: [{ sentence: URTICARIA, word: '두드러기' }] };
    expect(carryReactionQuotes([label()], [label({ reactionQuotes })])[0].reactionQuotes).toEqual(reactionQuotes);
    expect(carryReactionQuotes([label({ quote: LIVER })], [label({ reactionQuotes })])[0].reactionQuotes).toBeUndefined();
    expect(carryReactionQuotes([label()], [label({ reactionQuotes }), label()])[0].reactionQuotes).toEqual(reactionQuotes);
  });

  test('유효한 LiverTox 인용만 재사용하고 원문·약·이상반응이 어긋나면 남기지 않는다', () => {
    const liverTox = (over: Partial<LiteratureItem> = {}): LiteratureItem => ({
      drug: 'Synthetic (LiverTox)',
      role: '2순위 · NIH LiverTox',
      status: '외부 공신력 문헌 ✓',
      quote: 'Synthetic aminotransferase elevations occurred.',
      sourceLabel: 'LiverTox (Synthetic) ↗',
      url: 'https://example.test/livertox/synthetic',
      ...over,
    });
    const liverQuote = { '간효소 상승': [{ sentence: 'Synthetic aminotransferase elevations occurred.', word: 'aminotransferase elevations' }] };
    const valid = new Map([['https://example.test/livertox/synthetic', 'Synthetic aminotransferase elevations occurred.']]);
    const previous = [label(), liverTox({ reactionQuotes: liverQuote })];

    const kept = carryReactionQuotes([label()], previous, { terms: ['간효소 상승'], validLiverTox: valid });
    expect(kept.map((entry) => entry.url)).toEqual([label().url, 'https://example.test/livertox/synthetic']);
    expect(kept[1].reactionQuotes).toEqual(liverQuote);

    expect(carryReactionQuotes([label()], previous, { terms: ['난청'], validLiverTox: valid })).toEqual([label()]);
    expect(carryReactionQuotes([label()], previous, { terms: ['간효소 상승'], validLiverTox: new Map() })).toEqual([label()]);
    expect(carryReactionQuotes([label()], previous, {
      terms: ['간효소 상승'],
      validLiverTox: new Map([['https://example.test/livertox/synthetic', 'Changed text']]),
    })).toEqual([label()]);
    expect(carryReactionQuotes(
      [label(), liverTox({ reactionQuotes: { 난청: [] } })],
      [label(), liverTox({ reactionQuotes: { 난청: [] } })],
      { terms: ['난청'], validLiverTox: valid },
    )).toEqual([label()]);
    expect(carryReactionQuotes(
      [label({ quote: 'Synthetic aminotransferase elevations occurred.' })],
      [liverTox({ reactionQuotes: liverQuote })],
      { terms: ['간효소 상승'], validLiverTox: valid },
    )[0].reactionQuotes).toBeUndefined();
  });

  test('문장 표시가 채워져도 근거가 바뀐 것으로 보지 않는다', () => {
    expect(evidenceFingerprint([label({ reactionQuotes: { 두드러기: [] } })])).toBe(evidenceFingerprint([label()]));
    expect(evidenceFingerprint([label({ quote: LIVER })])).not.toBe(evidenceFingerprint([label()]));
  });
});

describe('다른 글에 미치는 영향', () => {
  const refsOf = (terms: string[], evidence: LiteratureItem[]) => buildKaersReportText(caseWith(terms, evidence), DEFAULT_REPORT_CONFIG).sections.find((s) => s.title === '참고문헌')!.text;

  test('의견을 쓰는 AI에게는 짧은 원문과 긴 원문 모두 라벨 전체를 주고, 고른 문장은 알리지 않는다', () => {
    const quote = '다음은 위약군에서만 관찰된 이상반응이다.\n두드러기 3건, 두통 2건.';
    for (const build of [(item: LiteratureItem) => buildStepBContext({ evidence: [item] }), (item: LiteratureItem) => formatOfficialEvidenceBlock([item])]) {
      expect(build(label({ quote }))).toContain(quote);
      expect(build(label({ quote, reactionQuotes: { 두통: [{ sentence: '두드러기 3건, 두통 2건.', word: '두통' }] } }))).toBe(build(label({ quote })));
    }
  });

  test('앱이 대신 쓰는 의견은 허가사항에 적혀 있다고 말하지 않는다', () => {
    const opinion = buildLocalProseOpinion(caseWith(['두드러기'], [label({ reactionQuotes: { 두드러기: [{ sentence: URTICARIA, word: '두드러기' }] } })]), DEFAULT_REPORT_CONFIG);
    expect(opinion).toContain('두드러기');
    expect(opinion).not.toMatch(/허가사항|문헌|기재/);
  });

  test('참고문헌 복사 글에는 국내·해외 모두 AI가 고른 문장을 넣고, 없으면 출처 링크만 남긴다', () => {
    expect(refsOf(['간효소 상승', '오심'], [
      label({ reactionQuotes: { '간효소 상승': [{ sentence: LIVER, word: 'AST, ALT의 상승' }], 오심: [{ sentence: NAUSEA, word: '구역' }] } }),
      fda({ reactionQuotes: { '간효소 상승': [], 오심: [{ sentence: 'Nausea was common.', word: 'Nausea' }] } }),
    ])).toBe(`[합성약 A] 의약품안전나라 · 합성약 A ↗: ${LIVER}\n${NAUSEA}\n[합성약 A] OpenFDA (synthetic) ↗: Nausea was common.`);
    expect(refsOf(['두드러기'], [label(), fda()])).toBe('[합성약 A] 의약품안전나라 · 합성약 A ↗: https://example.test/label\n[합성약 A] OpenFDA (synthetic) ↗: https://example.test/fda');
  });
});
