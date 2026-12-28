import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { EvidenceModal } from '../components/modals/EvidenceModal';
import { LiteratureSection } from '../components/rightpanel/LiteratureSection';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';

const quote = '1) 이 약은 대체로 내약성이 좋다.\n2) 소화기계 : 구역, 설사\n3) 피부 : 두드러기';
const curCase: AdrCase = {
  ...createBlankCase(), id: 'synth_label_view', isBlank: false,
  adrRows: ['오심', '간효소 상승'].map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' })),
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약 A' }],
  evidence: [{ drug: '합성약 A', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote, sourceLabel: '의약품안전나라 ↗', url: 'https://example.test' }],
};

describe('허가사항 문장을 보여 주는 화면', () => {
  test.each([
    ['근거 카드', <LiteratureSection key="card" curCase={curCase} litBusy={false} citationAuditBusy={false} onCopyText={vi.fn()} />],
    ['전체 근거표', <EvidenceModal key="modal" curCase={curCase} onClose={vi.fn()} />],
  ])('%s: 문장, 찾은 이름, 못 찾은 이름, 원문을 함께 보여 준다', (_name, view) => {
    const { container } = render(view);
    expect(container.querySelector('.lit-quote')?.textContent).toBe('2) 소화기계 : 구역, 설사');
    expect(screen.getByText('오심 → ‘구역’로 적힌 문장 · 같은 이름이 적힌 문장을 찾지 못함: 간효소 상승')).toBeInTheDocument();
    expect(screen.getByText('가져온 허가사항 원문 보기').closest('details')).toHaveTextContent('두드러기');
  });
});
