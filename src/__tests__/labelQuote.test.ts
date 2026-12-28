import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG, createBlankCase } from '../data/seedCases';
import { isKoreanLabelItem, matchLabelReactions } from '../domain/labelQuote';
import type { AdrCase, LiteratureItem } from '../types/adr';
import { formatOfficialEvidenceBlock } from '../utils/chatPrompt';
import { buildStepBContext } from '../utils/promptStages';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { buildKaersReportText } from '../workspace/kaersReportText';

const URTICARIA = '2) 피부 : 드물게 두드러기, 매우 드물게 홍반';
const SECTION = [
  '1) 이 약은 대체로 내약성이 좋다. 흔하게 구역이 나타날 수 있다.',
  URTICARIA,
  '3) 신경계 : 손발 진전, 두통',
  '4) 전신 : 때때로 말초 부종, 가려움',
].join('\n');
const label = (over: Partial<LiteratureItem> = {}): LiteratureItem => ({
  drug: '합성약 A', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote: SECTION,
  sourceLabel: '의약품안전나라 · 합성약 A ↗', url: 'https://example.test/label', ...over,
});
const caseWith = (terms: string[], evidence: LiteratureItem[]): AdrCase => ({
  ...createBlankCase(), id: 'synth_label_quote', isBlank: false, detail: '합성약 A 복용 후 이상반응.', evidence,
  adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '알 수 없음', sae: '비중대', action: '' })),
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A', startDate: '', endDate: '', action: '알 수 없음', rechallenge: '모름' }],
});

describe('허가사항에서 이상반응이 적힌 문장 고르기', () => {
  test.each([
    ['이름이 그대로 적힌 문장', ['두드러기'], [URTICARIA]],
    ['여럿이면 원문 순서대로', ['두통', '두드러기'], [URTICARIA, '3) 신경계 : 손발 진전, 두통']],
    ['한 문단의 여러 문장 중 해당 문장', ['구역'], ['흔하게 구역이 나타날 수 있다.']],
    ['띄어쓰기가 다른 긴 이름', ['말초부종'], ['4) 전신 : 때때로 말초 부종, 가려움']],
  ])('%s: %j', (_name, terms, expected) => {
    expect(matchLabelReactions(label(), terms)).toEqual({ sentences: expected, viaAlias: [], missing: [] });
  });

  test.each([
    ['발진', '3) 신경계 : 손발 진전'],
    ['발진', '전신성 발진성 농포증'],
    ['부종', '호흡기계 : 폐부종'],
    ['간질', '드물게 간질성 폐렴'],
    ['말초부종', '말초, 부종'],
    ['열', '혈관 파열'],
    ['간효소 상승', 'ALT 증가'],
    ['발진', '드물게 홍반'],
  ])('다른 뜻의 말로는 고르지 않는다: %s ≠ %s', (term, quote) => {
    expect(matchLabelReactions(label({ quote }), [term])).toEqual({ sentences: [], viaAlias: [], missing: [term] });
  });

  test('같은 뜻의 이름으로 찾은 문장은 무엇으로 찾았는지 남긴다', () => {
    expect(matchLabelReactions(label(), ['오심', '소양증', '간효소 상승'])).toEqual({
      sentences: ['흔하게 구역이 나타날 수 있다.', '4) 전신 : 때때로 말초 부종, 가려움'],
      viaAlias: [{ term: '오심', alias: '구역' }, { term: '소양증', alias: '가려움' }],
      missing: ['간효소 상승'],
    });
  });

  test('부정하는 문장도 고치지 않고 그대로 가져온다', () => {
    const quote = '이상반응은 경미하였다. 임상시험에서 두드러기는 보고되지 않았다.';
    expect(matchLabelReactions(label({ quote }), ['두드러기']).sentences).toEqual(['임상시험에서 두드러기는 보고되지 않았다.']);
  });

  test('링크만 있는 항목, DUR 안내, 영문 라벨은 허가사항 문장으로 다루지 않는다', () => {
    expect(isKoreanLabelItem(label({ status: '직접 링크 연결됨 (본문 미추출)' }))).toBe(false);
    expect(isKoreanLabelItem(label({ role: '1순위 · 식약처 DUR 안전정보' }))).toBe(false);
    expect(isKoreanLabelItem(label({ quote: 'Urticaria has been reported.' }))).toBe(false);
  });
});

describe('AI에게 주는 허가사항', () => {
  test('문장만 떼면 뜻이 바뀌므로 짧은 원문과 긴 원문 모두 가져온 원문 전체를 준다', () => {
    const quote = '다음은 위약군에서만 관찰된 이상반응이다.\n두드러기 3건, 두통 2건.';
    expect(buildStepBContext({ evidence: [label({ quote })] })).toContain(quote);
    expect(formatOfficialEvidenceBlock([label({ quote })])).toContain(quote);
  });
});

describe('앱이 쓰는 글', () => {
  const opinionOf = (terms: string[], evidence: LiteratureItem[]) => buildLocalProseOpinion(caseWith(terms, evidence), DEFAULT_REPORT_CONFIG);
  const refsOf = (terms: string[]) => buildKaersReportText(caseWith(terms, [label()]), DEFAULT_REPORT_CONFIG).sections.find((s) => s.title === '참고문헌')!.text;

  test('허가사항 문장을 그대로 인용한다. 뒤 문장이 앞 문장을 뒤집으면 둘 다 싣는다', () => {
    expect(opinionOf(['두드러기'], [label()])).toContain(`합성약 A 허가사항 기재: "${URTICARIA}"`);
    const quote = '임상시험에서 두드러기는 보고되지 않았다.\n시판 후 두드러기가 보고되었다.';
    expect(opinionOf(['두드러기'], [label({ quote })])).toContain('보고되지 않았다. / 시판 후 두드러기가 보고되었다.');
  });

  test('같은 허가사항을 두 곳에서 가져와도 같은 문장을 한 번만 인용한다', () => {
    const opinion = opinionOf(['두드러기'], [label(), label({ role: '1순위 · 약학정보원 / 식약처', sourceLabel: '합성약 A 상세 ↗' })]);
    expect(opinion.split(URTICARIA)).toHaveLength(2);
  });

  test('해당 문장이 없으면 기재가 확인됐다고 쓰지 않는다', () => {
    expect(opinionOf(['간효소 상승'], [label()])).not.toMatch(/허가사항|기재/);
  });

  test('참고문헌 복사 글에는 같은 뜻으로 적힌 문장까지 원문 그대로 넣고, 없으면 출처 링크만 남긴다', () => {
    expect(refsOf(['두드러기'])).toBe(`[합성약 A] 의약품안전나라 · 합성약 A ↗: ${URTICARIA}`);
    expect(refsOf(['오심'])).toBe('[합성약 A] 의약품안전나라 · 합성약 A ↗: 흔하게 구역이 나타날 수 있다.');
    expect(refsOf(['간효소 상승'])).toBe('[합성약 A] 의약품안전나라 · 합성약 A ↗: https://example.test/label');
  });
});
