import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { A4EvidenceTable } from '../components/a4/A4EvidenceTable';
import { EvidenceModal } from '../components/modals/EvidenceModal';
import { LiteratureSection } from '../components/rightpanel/LiteratureSection';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';

const quote = '1) 이 약은 대체로 내약성이 좋다.\n2) 소화기계 : 구역, 설사\n3) 피부 : 두드러기';
const curCase: AdrCase = {
  ...createBlankCase(), id: 'synth_label_view', isBlank: false,
  adrRows: ['오심', '간효소 상승'].map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' })),
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A' }],
  evidence: [{ drug: '합성약 A', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote, sourceLabel: '의약품안전나라 ↗', url: 'https://example.test', reactionQuotes: { 오심: [{ sentence: '2) 소화기계 : 구역, 설사', word: '구역' }], '간효소 상승': [] } }],
};

describe('허가사항 문장을 보여 주는 화면', () => {
  test.each([
    ['근거 카드', <LiteratureSection key="card" curCase={curCase} litBusy={false} citationAuditBusy={false} onCopyText={vi.fn()} />],
    ['전체 근거표', <EvidenceModal key="modal" curCase={curCase} onClose={vi.fn()} />],
    ['보고서의 참고 문헌', <A4EvidenceTable key="a4" curCase={curCase} />],
  ])('%s: AI가 찾은 문장과 색으로 표시한 말, 못 찾은 이름, 원문을 보여 준다', (_name, view) => {
    const { container } = render(view);
    expect(container.querySelector('.lit-quote')?.textContent).toBe('2) 소화기계 : 구역, 설사');
    expect(Array.from(container.querySelectorAll('mark.lit-word'), (mark) => mark.textContent)).toEqual(['구역']);
    expect(screen.getByText('해당 문장을 찾지 못함: 간효소 상승')).toBeInTheDocument();
    expect(screen.getByText('가져온 원문 보기').closest('details')).toHaveTextContent('두드러기');
  });

  test('영문 말은 낱말 안의 글자가 아니라 해당 낱말을 색으로 표시한다', () => {
    const sentence = 'Fasting glucose; AST elevated';
    const fda = { ...curCase.evidence[0], role: '2순위 · FDA 라벨', quote: sentence, reactionQuotes: { '간효소 상승': [{ sentence, word: 'AST elevated' }, { sentence, word: 'AST' }] } };
    const { container } = render(<EvidenceModal curCase={{ ...curCase, evidence: [fda] }} onClose={vi.fn()} />);
    expect(Array.from(container.querySelectorAll('mark.lit-word'), (mark) => mark.textContent)).toEqual(['AST elevated']);
    expect(container.querySelector('.lit-quote')?.textContent).toBe(sentence);
  });

  test('고른 문장이 없으면 보고서 본문에는 긴 라벨 원문을 접어 두고, 다른 근거는 그대로 보여 준다', () => {
    const dur = { ...curCase.evidence[0], role: '1순위 · 식약처 DUR 안전정보', quote: '[노인주의] 합성약 A', reactionQuotes: undefined };
    const { container } = render(<A4EvidenceTable curCase={{ ...curCase, evidence: [{ ...curCase.evidence[0], reactionQuotes: undefined }, dur] }} />);
    const details = container.querySelectorAll('details');
    expect(details).toHaveLength(1);
    expect(details[0].open).toBe(false);
    expect(details[0]).toHaveTextContent('구역, 설사');
    expect(screen.getByText('[노인주의] 합성약 A').closest('details')).toBeNull();
  });
});
