import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import type { MeddraSearchHit } from '../services/tauri/meddra';
import * as tauriMeddra from '../services/tauri/meddra';
import * as tauriAi from '../services/tauri/ai';
import { MeddraStandardTermsPanel } from '../components/meddra/MeddraStandardTermsPanel';
import { A4SuspectTable } from '../components/a4/A4SuspectTable';
import { A4ConcomTable } from '../components/a4/A4ConcomTable';

const DB: MeddraSearchHit[] = [
  { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
  { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
  { code: '10012601', term: '당뇨병', ptCode: '10012601', currency: 'Y', lang: 'ko' },
  { code: '10012601', term: 'Diabetes mellitus', ptCode: '10012601', currency: 'Y', lang: 'en' },
  { code: '10003050', term: '위염', ptCode: '10003050', currency: 'Y', lang: 'ko' },
  { code: '10003050', term: 'Gastritis', ptCode: '10003050', currency: 'Y', lang: 'en' },
  { code: '10012401', term: '두드러기', ptCode: '10012401', currency: 'Y', lang: 'ko' },
  { code: '10012401', term: 'Urticaria', ptCode: '10012401', currency: 'Y', lang: 'en' },
  { code: '10000003', term: '심부전', ptCode: '10000003', currency: 'Y', lang: 'ko' },
  { code: '10000003', term: 'Cardiac failure', ptCode: '10000003', currency: 'Y', lang: 'en' },
];

function mockClipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

function reviewCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'review_panel_synth',
    isBlank: false,
    title: '합성 리뷰 패널',
    lastStep: 3,
    dx: '고혈압, 당뇨병',
    detail: '과거력: 고혈압으로 치료 중.\n가상약 A는 위염 목적으로 투여.\n가상약 B는 당뇨병 목적으로 투여.\n두드러기 발생.',
    rawEmr: '',
    suspectRows: [{
      drug: '가상약 A 10mg PO', kpicQuery: '가상약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '위염', meddraCode: '', action: '', rechallenge: '', lot: '',
    }],
    concomRows: [{
      drug: '가상약 B 5mg PO', kpicQuery: '가상약 B', dose: '1', doseNote: '', freq: '1', interval: '1',
      startDate: '', endDate: '', indication: '당뇨병', meddraCode: '', action: '', note: '',
    }],
    adrRows: [{
      term: '두드러기', meddra: '10012401', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
    }],
    meddraReviewTerms: [{
      original: '과거력: 고혈압으로 치료 중.',
      role: 'history',
      decision: 'lookup',
      code: '10020772',
      koName: '고혈압',
      enName: 'Hypertension',
      status: 'confirmed',
      sourceLabel: '상세내용',
    }],
    ...over,
  };
}

function setupBackend(rows: MeddraSearchHit[] = DB, status = { koCount: rows.length / 2, enCount: rows.length / 2, totalCount: rows.length }) {
  vi.spyOn(tauriMeddra, 'isMeddraBackendAvailable').mockReturnValue(true);
  vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue(status);
  vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('review MedDRA standard terms panel', () => {
  test('groups diagnosis, history, suspect/concom indications and ADR with the same original/Korean/English rows', async () => {
    setupBackend();
    const writeText = mockClipboard();
    const onApply = vi.fn();
    render(<MeddraStandardTermsPanel curCase={reviewCase()} onApplyMeddraTerm={onApply} onOpenRefModal={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('MedDRA 표준 용어 (6)')).toBeInTheDocument());

    const diagnosis = screen.getByRole('region', { name: '진단명 MedDRA 표준 용어' });
    const history = screen.getByRole('region', { name: '과거력 MedDRA 표준 용어' });
    const suspect = screen.getByRole('region', { name: '의심약 투여목적 MedDRA 표준 용어' });
    const concom = screen.getByRole('region', { name: '병용약 투여목적 MedDRA 표준 용어' });
    const adr = screen.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });

    expect(diagnosis.textContent).toContain('고혈압');
    expect(diagnosis.textContent).toContain('고혈압 (10020772)');
    expect(diagnosis.textContent).toContain('Hypertension');
    expect(diagnosis.textContent).toContain('당뇨병 (10012601)');
    expect(diagnosis.textContent).toContain('Diabetes mellitus');
    expect(history.textContent).toContain('과거력: 고혈압으로 치료 중.');
    expect(history.textContent).toContain('고혈압 (10020772)');
    expect(history.textContent).toContain('Hypertension');
    expect(suspect.textContent).toContain('대상 약물: 가상약 A 10mg PO');
    expect(suspect.textContent).toContain('위염 (10003050)');
    expect(suspect.textContent).toContain('Gastritis');
    expect(concom.textContent).toContain('대상 약물: 가상약 B 5mg PO');
    expect(concom.textContent).toContain('당뇨병 (10012601)');
    expect(adr.textContent).toContain('두드러기 (10012401)');
    expect(adr.textContent).toContain('Urticaria');

    // Only ADR group exposes the existing apply-to-ADR-table action.
    expect(within(adr).getByRole('button', { name: '두드러기 (10012401) 이상반응 표에 적용' })).toBeInTheDocument();
    for (const group of [diagnosis, history, suspect, concom]) {
      expect(within(group).queryByRole('button', { name: /이상반응 표에 적용/ })).toBeNull();
    }
    fireEvent.click(within(adr).getByRole('button', { name: '두드러기 (10012401) 이상반응 표에 적용' }));
    expect(onApply).toHaveBeenCalledWith('두드러기', '10012401', 0);

    // Per-row copy uses only Korean LLT name (code).
    await act(async () => {
      fireEvent.click(within(suspect).getByRole('button', { name: '위염 (10003050) 복사' }));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('위염 (10003050)'));

    // Group-level list and table copies include group/role and target drug, never originals.
    const diagnosisList = within(diagnosis).getByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' });
    await act(async () => {
      fireEvent.click(diagnosisList);
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('고혈압 (10020772)\n당뇨병 (10012601)'));
    const suspectTable = within(suspect).getByRole('button', { name: '확정한 MedDRA 표 복사' });
    await act(async () => {
      fireEvent.click(suspectTable);
    });
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith([
      '구분\t대상 약물\t한글명 (코드)\t영문 LLT명',
      '의심약 투여목적\t가상약 A 10mg PO\t위염 (10003050)\tGastritis',
    ].join('\n')));
    expect(writeText.mock.calls[writeText.mock.calls.length - 1]?.[0]).not.toContain('가상약 A는 위염 목적으로 투여');
  });

  test('keeps rows current after editing diagnosis/history text, deleting a drug row and reopening saved JSON', async () => {
    setupBackend();
    mockClipboard();
    const { rerender } = render(
      <MeddraStandardTermsPanel curCase={reviewCase()} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByText('MedDRA 표준 용어 (6)')).toBeInTheDocument());

    const reopened = JSON.parse(JSON.stringify({
      ...reviewCase(),
      dx: '심부전',
      detail: '두드러기 발생.',
      concomRows: [],
    })) as AdrCase;
    rerender(<MeddraStandardTermsPanel curCase={reopened} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('MedDRA 표준 용어 (3)')).toBeInTheDocument());
    const diagnosis = screen.getByRole('region', { name: '진단명 MedDRA 표준 용어' });
    expect(diagnosis.textContent).toContain('심부전 (10000003)');
    expect(diagnosis.textContent).not.toContain('10020772');
    expect(screen.queryByRole('region', { name: '과거력 MedDRA 표준 용어' })).toBeNull();
    expect(screen.queryByRole('region', { name: '병용약 투여목적 MedDRA 표준 용어' })).toBeNull();
    const suspect = screen.getByRole('region', { name: '의심약 투여목적 MedDRA 표준 용어' });
    // 구조화된 indication 필드는 모델 근거 문장이 사라져도 유지된다.
    expect(suspect.textContent).toContain('위염 (10003050)');
  });

  test('renders stored/structured rows without dictionary backend and never calls AI on render or copy', async () => {
    const writeText = mockClipboard();
    const send = vi.spyOn(tauriAi, 'sendLlmChatSafe');
    const cur = reviewCase({
      meddraReviewTerms: undefined,
      dx: '고혈압',
      detail: '두드러기 발생.',
      concomRows: [],
    });
    render(<MeddraStandardTermsPanel curCase={cur} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    expect(screen.getByText(/MedDRA 표준 용어/)).toBeInTheDocument();
    const adr = screen.getByRole('region', { name: '이상반응 MedDRA 표준 용어' });
    expect(adr.textContent).toContain('10012401');
    expect(adr.textContent).toContain('MedDRA 사전 미연결');
    const diagnosis = screen.getByRole('region', { name: '진단명 MedDRA 표준 용어' });
    expect(diagnosis.textContent).toContain('고혈압');
    expect(diagnosis.textContent).toContain('MedDRA 사전 미연결');
    const copy = within(adr).getByRole('button', { name: '10012401 복사 불가 — 공식 한글명 미등록' });
    expect(copy).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  test('one-language DB shows existing English name and disables hospital input copy for missing Korean name', async () => {
    const enOnly = DB.filter((row) => row.lang === 'en');
    setupBackend(enOnly, { koCount: 0, enCount: enOnly.length, totalCount: enOnly.length });
    mockClipboard();
    const cur = reviewCase({
      meddraReviewTerms: undefined,
      dx: '고혈압',
      detail: '두드러기 발생.',
      concomRows: [],
      suspectRows: [],
      adrRows: [],
    });
    render(<MeddraStandardTermsPanel curCase={cur} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('MedDRA 표준 용어 (1)')).toBeInTheDocument());
    const diagnosis = screen.getByRole('region', { name: '진단명 MedDRA 표준 용어' });
    expect(diagnosis.textContent).toContain('한글명 미등록 (10020772)');
    expect(diagnosis.textContent).toContain('Hypertension');
    expect(within(diagnosis).getByRole('button', { name: '10020772 복사 불가 — 공식 한글명 미등록' })).toBeDisabled();
    expect(within(diagnosis).getByText('한글명 미등록 1건 제외')).toBeInTheDocument();
  });

  test('editing a drug indication clears its stale code while whitespace-only edits keep it', () => {
    let suspectCase = reviewCase({
      suspectRows: [{
        drug: '가상약 A 10mg PO', kpicQuery: '가상약 A', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '위염', meddraCode: '10003050', action: '', rechallenge: '', lot: '',
      }],
    });
    const onUpdateSuspect = vi.fn((updater: (prev: AdrCase) => AdrCase) => { suspectCase = updater(suspectCase); });
    const suspectView = render(<A4SuspectTable curCase={suspectCase} onUpdateCase={onUpdateSuspect} />);
    const suspectInput = screen.getByLabelText('의심약 투여 목적 1');
    fireEvent.change(suspectInput, { target: { value: '위염 ' } });
    expect(suspectCase.suspectRows[0].meddraCode).toBe('10003050');
    fireEvent.change(suspectInput, { target: { value: '두통' } });
    expect(suspectCase.suspectRows[0].meddraCode).toBe('');
    suspectView.unmount();

    let concomCase = reviewCase({
      concomRows: [{
        drug: '가상약 B 5mg PO', kpicQuery: '가상약 B', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '당뇨병', meddraCode: '10012601', action: '용량변경없음', note: '',
      }],
    });
    const onUpdateConcom = vi.fn((updater: (prev: AdrCase) => AdrCase) => { concomCase = updater(concomCase); });
    render(<A4ConcomTable curCase={concomCase} onUpdateCase={onUpdateConcom} />);
    const concomInput = screen.getByLabelText('병용약 투여 목적 1');
    fireEvent.change(concomInput, { target: { value: '당뇨병 ' } });
    expect(concomCase.concomRows[0].meddraCode).toBe('10012601');
    fireEvent.change(concomInput, { target: { value: '위염' } });
    expect(concomCase.concomRows[0].meddraCode).toBe('');
  });

  test('clears old rows while revalidating after a case edit so stale copy or apply is unavailable', async () => {
    vi.spyOn(tauriMeddra, 'isMeddraBackendAvailable').mockReturnValue(true);
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: DB.length / 2, enCount: DB.length / 2, totalCount: DB.length });
    let releaseGate: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
      const q = query.trim().toLowerCase();
      if (q.includes('당뇨병')) await gate;
      return DB.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
    });
    const cur = reviewCase({
      meddraReviewTerms: undefined,
      dx: '고혈압',
      detail: '두드러기 발생.',
      suspectRows: [],
      concomRows: [],
      adrRows: [],
    });
    const { rerender } = render(
      <MeddraStandardTermsPanel curCase={cur} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '고혈압 (10020772) 복사' })).toBeInTheDocument());
    rerender(
      <MeddraStandardTermsPanel curCase={{ ...cur, dx: '당뇨병' }} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: '고혈압 (10020772) 복사' })).toBeNull();
    expect(screen.queryByRole('button', { name: '확정한 한글 LLT명 (코드) 목록 복사' })).toBeNull();
    await act(async () => {
      releaseGate?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '당뇨병 (10012601) 복사' })).toBeInTheDocument());
  });

  test('revalidates rows when dictionary revision changes even if curCase and record count stay identical', async () => {
    let activeRows: MeddraSearchHit[] = [
      { code: '10020772', term: '고혈압', ptCode: '10020772', currency: 'Y', lang: 'ko' },
    ];
    vi.spyOn(tauriMeddra, 'isMeddraBackendAvailable').mockReturnValue(true);
    vi.spyOn(tauriMeddra, 'getMeddraStatusSafe').mockResolvedValue({ koCount: 1, enCount: 0, totalCount: 1 });
    vi.spyOn(tauriMeddra, 'searchMeddraSafe').mockImplementation(async (query) => {
      const q = query.trim().toLowerCase();
      return activeRows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
    });
    const cur = reviewCase({
      meddraReviewTerms: undefined,
      dx: '고혈압',
      detail: '',
      suspectRows: [],
      concomRows: [],
      adrRows: [],
    });
    render(<MeddraStandardTermsPanel curCase={cur} onApplyMeddraTerm={vi.fn()} onOpenRefModal={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '고혈압 (10020772) 복사' })).toBeInTheDocument());

    activeRows = [
      { code: '10020772', term: 'Hypertension', ptCode: '10020772', currency: 'Y', lang: 'en' },
    ];
    await act(async () => {
      tauriMeddra.notifyMeddraDictionaryChanged();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '10020772 복사 불가 — 공식 한글명 미등록' })).toBeDisabled());
  });
});
