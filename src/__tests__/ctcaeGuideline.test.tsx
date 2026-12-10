import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CtcaeGuidelinePanel } from '../components/CtcaeGuidelinePanel';
import { CTCAE_V6_COMMON_ADR_EXAMPLES } from '../constants/ctcaeGuideline';

const RASH_TERM = '반구진성 발진 (Rash maculo-papular)';

describe('CTCAE v6.0 rash maculo-papular guide', () => {
  it('matches the official v6.0 row without an ADL criterion', () => {
    const row = CTCAE_V6_COMMON_ADR_EXAMPLES.find((item) => item.term === RASH_TERM);
    expect(row).toBeDefined();
    expect(row?.g1).toBe('무증상');
    expect(row?.g2).toBe('경미한 증상');
    expect(row?.g3).toContain('BSA) >50%');
    expect(row?.g3).toContain('중등도·중증 증상');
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
    expect(cells[2]).toHaveTextContent('경미한 증상');
    expect(cells[2]).not.toHaveTextContent('ADL');
    expect(cells[3]).toHaveTextContent('>50%');
    expect(cells[3]).toHaveTextContent('중등도·중증 증상');
    expect(cells[3]).not.toHaveTextContent('ADL');
  });
});
