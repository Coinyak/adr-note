import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { A4SuspectTable } from '../components/a4/A4SuspectTable';
import { DEFAULT_REPORT_CONFIG, createBlankCase } from '../data/seedCases';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import type { AdrCase } from '../types/adr';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { lltLabel, lltText } from '../utils/lltNames';
import { buildStepAPrompt } from '../utils/promptStages';
import { buildKaersReportText } from '../workspace/kaersReportText';
import { parseReviewMeddraTermsFromReply } from '../workspace/meddraReviewExtraction';
import { nameTableTerms } from '../workspace/meddraTableNames';

/** 합성 사전. `고혈압`은 같은 한글 이름에 코드가 둘이고, `오심`은 한글 사전에 없다. */
const DICTIONARY = ([
  ['10020772', '고혈압', 'Hypertension'], ['10020800', '고혈압', 'Hypertension vascular'], ['10028813', '구역', 'Nausea'],
  ['10046735', '두드러기', 'Urticaria'], ['10012735', '설사', 'Diarrhoea'], ['10017885', '위 식도 역류 질환', 'Gastrooesophageal reflux disease'],
] as const).flatMap(([code, ko, en]) => [{ code, term: ko, lang: 'ko' }, { code, term: en, lang: 'en' }])
  .map((row) => ({ ...row, ptCode: row.code, currency: 'Y' }) as MeddraSearchHit);
const search = async (query: string) => DICTIONARY.filter(({ code, term }) => (
  code === query || term.toLowerCase().replace(/\s/g, '').includes(query.toLowerCase().replace(/\s/g, ''))
));
const caseOf = (terms: string[], indications: string[], concom: string[] = []): AdrCase => {
  const blank = createBlankCase();
  const drug = {
    drug: '합성약', kpicQuery: '', dose: '', doseNote: '', freq: '', interval: '', startDate: '', endDate: '', indication: '', meddraCode: '', action: '', rechallenge: '', lot: '',
  };
  return {
    ...blank, id: 'synth_llt', isBlank: false,
    adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' })),
    suspectRows: indications.map((indication) => ({ ...drug, indication })),
    concomRows: concom.map((indication) => ({ ...drug, note: '', indication })),
  };
};
const ai = (quote: string, ...llt: string[]) => ({ quote, role: 'context', queries: [], llt });

describe('이상반응과 투여 목적의 한글 LLT명과 코드', () => {
  test('AI가 붙인 영문 이름을 사전에서 확인해 이름과 코드를 채운다', async () => {
    const named = await nameTableTerms(
      caseOf(['오심', '두드러기'], ['고혈압'], ['위식도역류질환']),
      [ai('오심', 'Nausea'), ai('고혈압', 'Not in dictionary', 'Hypertension'), ai('위식도역류질환', 'Gastro-oesophageal reflux disease')], undefined, search,
    );
    expect(named.adrRows.map(({ meddra }) => meddra)).toEqual(['10028813', '10046735']);
    expect(named.suspectRows[0].meddraCode).toBe('10020772');
    expect(lltLabel(named, '오심', '10028813')).toBe('오심 · 구역(10028813)');
    expect(lltLabel(named, '고혈압', '10020772')).toBe('고혈압(10020772)');
    expect(lltLabel(named, '위식도역류질환', '10017885')).toBe('위 식도 역류 질환(10017885)');
    const { allText } = buildKaersReportText(named);
    expect(allText).toContain('투여목적:고혈압(10020772)');
    expect(allText).toContain('투여목적:위 식도 역류 질환(10017885)');
  });

  test('사전에 없는 이름과 코드가 여럿인 이름은 짐작하지 않고, 이미 적힌 코드는 바꾸지 않는다', async () => {
    const unknown = caseOf(['오심'], ['고혈압']);
    expect(await nameTableTerms(unknown, [ai('오심', '10028813'), ai('다른 말', 'Nausea')], undefined, search)).toBe(unknown);
    expect(await nameTableTerms(unknown, [], undefined, async () => null)).toBe(unknown);
    const chosen = caseOf(['구역'], ['고혈압']);
    chosen.suspectRows[0].meddraCode = '10020800';
    const kept = await nameTableTerms(chosen, [ai('고혈압', 'Hypertension')], undefined, search);
    expect(kept.suspectRows[0].meddraCode).toBe('10020800');
    expect(lltText(kept, '고혈압', '10020800')).toBe('고혈압(10020800)');
  });

  test('같은 한글 이름에 코드가 여럿이면 AI가 짚은 코드를 쓰고, 다른 이름을 대면 적힌 말과 같은 이름을 지킨다', async () => {
    const codeOf = async (...names: string[]) => (await nameTableTerms(caseOf([], ['고혈압']), names.length ? [ai('고혈압', ...names)] : [], undefined, search)).suspectRows[0].meddraCode;
    expect(await codeOf('Nausea', 'Hypertension vascular')).toBe('10020800');
    expect(await codeOf('Nausea')).toBe('10020772');
    expect(await codeOf()).toBe('');
  });

  test('한 칸에 여러 개면 말마다 붙이고, 찾지 못한 말은 그대로 둔다', async () => {
    const text = '설사, 두드러기, 합성증상';
    const named = await nameTableTerms(caseOf([text], []), [], undefined, search);
    expect(named.adrRows[0].meddra).toBe('');
    expect(lltText(named, text)).toBe('설사(10012735), 두드러기(10046735), 합성증상');
  });

  test('앞 글자만 같은 다른 공식 LLT명은 원문과 함께 표시하고 대체 표기 중복은 막는다', () => {
    const prefixCase: AdrCase = {
      ...caseOf(['발열', '오심'], ['발진']),
      lltNames: {
        발열: { code: '10016288', ko: '발열성 호중구 감소증' },
        오심: { code: '10028817', ko: '오심 및 구토' },
        발진: { code: '10037868', ko: '발진 · 홍반' },
        위식도역류질환: { code: '10017885', ko: '위 식도 역류 질환' },
      },
      adrRows: [
        { ...caseOf(['발열'], []).adrRows[0], meddra: '10016288' },
        { ...caseOf(['오심'], []).adrRows[0], meddra: '10028817' },
      ],
    };
    expect(lltLabel(prefixCase, '발열', '10016288')).toBe('발열 · 발열성 호중구 감소증(10016288)');
    expect(lltLabel(prefixCase, '오심', '10028817')).toBe('오심 · 오심 및 구토(10028817)');
    expect(lltLabel(prefixCase, '발진', '10037868')).toBe('발진 · 발진 · 홍반(10037868)');
    expect(lltLabel(prefixCase, '위식도역류질환', '10017885')).toBe('위 식도 역류 질환(10017885)');

    const fallbackCase = caseOf(['가려움증'], []);
    expect(lltLabel(fallbackCase, '가려움증', '발진 (10037844)')).toBe('가려움증 · 발진(10037844)');
    expect(lltLabel(fallbackCase, '', '발진 (10037844)')).toBe('발진(10037844)');

    const { allText } = buildKaersReportText(prefixCase);
    expect(allText).toContain('발열 · 발열성 호중구 감소증(10016288)');
    expect(allText).toContain('오심 · 오심 및 구토(10028817)');
  });

  test('이름이 같으면 한 줄로 보이고, 누르면 적힌 말만 남아 고칠 수 있으며, 고치면 예전 코드가 사라진다', async () => {
    const start = await nameTableTerms(caseOf(['오심'], ['고혈압']), [ai('오심', 'Nausea'), ai('고혈압', 'Hypertension')], undefined, search);
    const Tables = () => {
      const [current, setCurrent] = useState(start);
      return (
        <>
          <A4AdrTable curCase={current} onUpdateCase={setCurrent} pairEvals={[]} expandedAdrEval={null} setExpandedAdrEval={vi.fn()} />
          <A4SuspectTable curCase={current} onUpdateCase={setCurrent} />
        </>
      );
    };
    render(<Tables />);
    const reaction = screen.getByLabelText('이상반응명 1');
    expect(reaction).toHaveValue('오심');
    expect(screen.getByText('구역(10028813)')).toBeInTheDocument();
    const purpose = screen.getByLabelText('의심약 투여 목적 1');
    expect(purpose).toHaveValue('고혈압(10020772)');
    fireEvent.focus(purpose);
    expect(purpose).toHaveValue('고혈압');
    fireEvent.change(purpose, { target: { value: '합성질환' } });
    fireEvent.blur(purpose);
    expect(purpose).toHaveValue('합성질환');
    expect(screen.queryByText(/10020772/)).toBeNull();
  });

  test('의견 글에 줄바꿈이 그대로 섞인 답에서도 용어를 읽는다', () => {
    const reply = '```adr-update\n{"opinion": "첫 줄\n둘째 줄", "meddraTerms": [{"quote": "오심", "llt": ["Nausea"]}]}\n```';
    expect(parseReviewMeddraTermsFromReply(reply)).toEqual([{ quote: '오심', llt: ['Nausea'] }]);
  });

  test('짧은 리뷰와 긴 원문 추출이 표의 말마다 영문 LLT명을 묻는다', () => {
    const review = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
    for (const prompt of [review, buildStepAPrompt({ spans: [] })]) {
      expect(prompt).toContain('하나도 빠뜨리지 말고 meddraTerms에 각각 한 항목으로 담고');
      expect(prompt).toContain('"llt":["영문 LLT명"]');
    }
  });
});
