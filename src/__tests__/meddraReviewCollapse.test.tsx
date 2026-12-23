import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraLltRow } from '../types/meddra';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import * as tauriMeddra from '../services/tauri/meddra';
import { MeddraStandardTermsPanel } from '../components/meddra/MeddraStandardTermsPanel';
import { summarizeMeddraTerms } from '../components/meddra/meddraTermSummary';

const pair = (code: string, ko: string, en: string): MeddraSearchHit[] => [
  { code, term: ko, ptCode: code, currency: 'Y', lang: 'ko' },
  { code, term: en, ptCode: code, currency: 'Y', lang: 'en' },
];

const DB: MeddraSearchHit[] = [
  ...pair('10020772', '고혈압', 'Hypertension'),
  ...pair('10012401', '두드러기', 'Urticaria'),
  ...pair('10999991', '가상식도염', 'Reflux esophagitis'),
  ...pair('10999992', '가상식도염', 'Reflux oesophagitis'),
];

function adrRow(term: string, meddra = ''): AdrCase['adrRows'][number] {
  return { term, meddra, startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' };
}

function collapseCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'review_collapse_synth',
    isBlank: false,
    title: '합성 접힘 패널',
    lastStep: 3,
    dx: '고혈압',
    detail: '두드러기, 가상식도염, 미등록증상 발생.',
    rawEmr: '',
    suspectRows: [],
    concomRows: [],
    adrRows: [adrRow('두드러기', '10012401'), adrRow('가상식도염'), adrRow('미등록증상')],
    ...over,
  };
}

function termOf(region: HTMLElement, original: string): HTMLDetailsElement {
  const line = Array.from(region.querySelectorAll<HTMLElement>('.meddra-term-original'))
    .find((item) => item.textContent === original);
  return line!.closest('details') as HTMLDetailsElement;
}

function lineOf(term: HTMLElement): HTMLElement {
  return term.querySelector<HTMLElement>('.meddra-term-summary')!;
}

beforeEach(() => {
  vi.spyOn(tauriMeddra, 'isMeddraBackendAvailable').mockReturnValue(true);
  vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 4, enCount: 4, totalCount: DB.length });
  vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
    const q = query.trim().toLowerCase();
    return DB.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('collapsed review MedDRA terms', () => {
  test('folds every term to its evidence, Korean LLT, code and status while unresolved terms stand out', async () => {
    render(<MeddraStandardTermsPanel curCase={collapseCase()} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    const adr = await screen.findByRole('region', { name: '이상반응 MedDRA 표준 용어' });

    const confirmed = termOf(adr, '두드러기');
    expect(confirmed.open).toBe(false);
    expect(lineOf(confirmed)).toBeVisible();
    expect(lineOf(confirmed)).toHaveTextContent('두드러기 (10012401)');
    expect(within(lineOf(confirmed)).getByText('확정')).toBeVisible();
    expect(confirmed).not.toHaveClass('needs-attention');
    expect(within(confirmed).getByText('Urticaria')).not.toBeVisible();

    const choice = termOf(adr, '가상식도염');
    expect(choice.open).toBe(false);
    expect(choice).toHaveClass('needs-attention');
    expect(within(lineOf(choice)).getByText('후보 2건')).toBeVisible();
    expect(within(lineOf(choice)).getByText('선택 필요')).toBeVisible();
    expect(lineOf(choice)).not.toHaveTextContent('10999991');

    const unmatched = termOf(adr, '미등록증상');
    expect(unmatched).toHaveClass('needs-attention');
    expect(within(lineOf(unmatched)).getByText('일치 없음')).toBeVisible();
    // Copying every confirmed term never needs unfolding.
    expect(within(adr).getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeVisible();
    expect(within(adr).getByText('미확정 3건 제외')).toBeVisible();
  });

  test('unfolding a term shows its table and apply button, and a choice updates the folded line', async () => {
    const onApply = vi.fn();
    render(<MeddraStandardTermsPanel curCase={collapseCase()} onApplyMeddraTerm={onApply} onOpenRefModal={vi.fn()} />);
    const adr = await screen.findByRole('region', { name: '이상반응 MedDRA 표준 용어' });

    const confirmed = termOf(adr, '두드러기');
    fireEvent.click(lineOf(confirmed));
    await waitFor(() => expect(confirmed.open).toBe(true));
    expect(within(confirmed).getByText('Urticaria')).toBeVisible();
    expect(within(confirmed).getByRole('button', { name: '두드러기 (10012401) 복사' })).toBeVisible();
    fireEvent.click(within(confirmed).getByRole('button', { name: '두드러기 (10012401) 이상반응 표에 적용' }));
    expect(onApply).toHaveBeenCalledWith('두드러기', '10012401', 0);

    const choice = termOf(adr, '가상식도염');
    expect(choice.open).toBe(false);
    fireEvent.click(lineOf(choice));
    fireEvent.click(within(choice).getByRole('radio', { name: '후보 선택: 가상식도염 (10999992)' }));
    expect(lineOf(choice)).toHaveTextContent('가상식도염 (10999992)');
    expect(within(lineOf(choice)).getByText('확정')).toBeInTheDocument();
    expect(within(lineOf(choice)).getByText('후보 2건')).toBeInTheDocument();
    expect(choice).not.toHaveClass('needs-attention');
  });

  test('an unfolded term stays unfolded when an edit rebuilds the rows, but not in another report', async () => {
    const props = { onApplyMeddraTerm: vi.fn(), onOpenRefModal: vi.fn() };
    const { rerender } = render(<MeddraStandardTermsPanel curCase={collapseCase()} {...props} />);
    const region = () => screen.findByRole('region', { name: '이상반응 MedDRA 표준 용어' });
    const first = termOf(await region(), '두드러기');
    fireEvent.click(lineOf(first));
    await waitFor(() => expect(first.open).toBe(true));
    await act(async () => { await Promise.resolve(); });

    rerender(<MeddraStandardTermsPanel curCase={collapseCase({ dx: '' })} {...props} />);
    expect(screen.queryByRole('region', { name: '이상반응 MedDRA 표준 용어' })).toBeNull();
    const rebuilt = await region();
    expect(termOf(rebuilt, '두드러기').open).toBe(true);
    expect(termOf(rebuilt, '미등록증상').open).toBe(false);

    rerender(<MeddraStandardTermsPanel curCase={collapseCase({ id: 'other_synth' })} {...props} />);
    await waitFor(() => expect(screen.getByText('MedDRA 표준 용어 (5)')).toBeInTheDocument());
    expect(termOf(await region(), '두드러기').open).toBe(false);
  });

  test('one button unfolds and folds all terms', async () => {
    render(<MeddraStandardTermsPanel curCase={collapseCase()} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '모두 펼치기' }));
    const terms = () => Array.from(document.querySelectorAll<HTMLDetailsElement>('.meddra-term'));
    expect(terms()).toHaveLength(4);
    expect(terms().every((term) => term.open)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '모두 접기' }));
    expect(terms().some((term) => term.open)).toBe(false);
  });
});

describe('summarizeMeddraTerms', () => {
  const row = (over: Partial<MeddraLltRow>): MeddraLltRow => ({
    id: 'r', original: '합성 근거', code: '10000001', koName: '합성용어', status: 'confirmed',
    role: 'adverse_reaction', groupKey: 'same', ...over,
  });

  test('never hides a row that needs a check behind another row with the same evidence', () => {
    const terms = summarizeMeddraTerms([
      row({ id: 'a', original: '원문 확인 필요', originalMissing: true, status: 'needs-check' }),
      row({ id: 'b', original: '원문 확인 필요', originalMissing: true, status: 'needs-check', code: '10000002' }),
      row({ id: 'c' }),
    ]);
    expect(terms.map((term) => [term.rows.length, term.needsAttention])).toEqual([[1, true], [1, true], [1, false]]);
  });

  test('shows every confirmed code when the same evidence has two, and still asks for a choice', () => {
    const [term] = summarizeMeddraTerms([row({ id: 'a' }), row({ id: 'b', code: '10000002' })]);
    expect(term.shownRows.map((item) => item.code)).toEqual(['10000001', '10000002']);
    expect(term).toMatchObject({ status: 'candidate', needsAttention: true });
  });

  test('keeps an unselected single candidate visible as needing a choice', () => {
    const [term] = summarizeMeddraTerms([row({ status: 'candidate' })]);
    expect(term.shownRows).toHaveLength(1);
    expect(term).toMatchObject({ status: 'candidate', needsAttention: true });
  });
});
