import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CtcaeGuidelinePanel } from '../components/CtcaeGuidelinePanel';
import { CTCAE_V6_COMMON_ADR_EXAMPLES, deriveSaeStatus, formatCtcaeSummary } from '../constants/ctcaeGuideline';

const RASH_TERM = '반구진성 발진 (Rash maculo-papular)';

describe('CTCAE v6.0 rash maculo-papular guide', () => {
  it('matches the official v6.0 row without an ADL criterion', () => {
    const row = CTCAE_V6_COMMON_ADR_EXAMPLES.find((item) => item.term === RASH_TERM);
    expect(row).toBeDefined();
    expect(row?.g1).toBe('무증상');
    expect(row?.g2).toBe('경미한 증상');
    expect(row?.g3).toBe('체표면적(BSA) >50% 또는 중등도·중증 증상');
    expect(row?.g2).not.toContain('ADL');
    expect(row?.g3).not.toContain('ADL');
  });

  it('renders both grades in the guide table', () => {
    render(<CtcaeGuidelinePanel />);
    const termCell = screen.getByText(RASH_TERM);
    const tr = termCell.closest('tr');
    expect(tr).not.toBeNull();
    const cells = within(tr as HTMLElement).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('무증상');
    expect(cells[2].textContent).toBe('경미한 증상');
    expect(cells[2]).not.toHaveTextContent('ADL');
    expect(cells[3].textContent).toBe('체표면적(BSA) >50% 또는 중등도·중증 증상');
    expect(cells[3]).not.toHaveTextContent('ADL');
  });
});

describe('SAE input status', () => {
  it('distinguishes an untouched new row from an explicitly non-serious row', () => {
    expect(deriveSaeStatus([{ sae: '' }])).toBe('unconfirmed');
    expect(deriveSaeStatus([{ sae: '' }, { sae: '비중대' }])).toBe('unconfirmed');
    expect(deriveSaeStatus([{ sae: '비중대' }, { sae: '비중대' }])).toBe('non-serious');
    expect(deriveSaeStatus([])).toBe('unconfirmed');
  });

  it('keeps serious evidence and explicit serious selections ahead of an empty row', () => {
    expect(deriveSaeStatus([{ sae: '' }], true)).toBe('serious');
    expect(deriveSaeStatus([{ sae: '' }, { sae: '중대 (입원/연장)' }])).toBe('serious');
  });

  it('formats unconfirmed SAE without relying on suffix replacement', () => {
    expect(formatCtcaeSummary(0, 'unconfirmed')).toBe('CTCAE 미평가 · SAE 미확인');
    expect(formatCtcaeSummary(2, 'unconfirmed')).toBe('CTCAE G2 · SAE 미확인');
    expect(formatCtcaeSummary(2, 'non-serious')).toBe('CTCAE G2 · 비중대');
    expect(formatCtcaeSummary(0, 'serious', '중대성(SAE) 해당')).toBe('CTCAE 미평가 · 중대성(SAE) 해당');
    // 기존 boolean 호출부와도 호환한다.
    expect(formatCtcaeSummary(1, false)).toBe('CTCAE G1 · 비중대');
  });
});
