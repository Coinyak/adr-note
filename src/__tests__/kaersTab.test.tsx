import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { KaersTabPanel } from '../components/rightpanel/KaersTabPanel';
import { createBlankCase } from '../data/seedCases';
import * as tauriClinical from '../services/tauri/clinical';
import * as tauriLiterature from '../services/tauri/literature';
import * as tauriSave from '../services/tauri/save';
import type { AdrCase } from '../types/adr';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { installWorkspaceTestHooks } from './support/workspaceTestHarness';

installWorkspaceTestHooks();
afterEach(() => { vi.restoreAllMocks(); });

const AUDIT = 'KAERS / ICH E2B(R3) 보고 완성도 감사';
const sample = (over: Partial<AdrCase> = {}): AdrCase => ({
  ...createBlankCase(), id: 'kaers_tab_synth', isBlank: false, lastStep: 3, title: '합성 보고', dateSort: '2026-12-20', detail: '합성약 A 복용 후 발진이 발생하였다.', ...over,
});

async function openReview(doc: AdrCase) {
  vi.spyOn(tauriSave, 'loadCasesSafe').mockResolvedValue([JSON.stringify(doc)]);
  vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
  vi.spyOn(tauriLiterature, 'fetchLiteratureSafe').mockResolvedValue([]);
  render(<App />);
  const card = await screen.findByTestId(`doc-card-${doc.id}`);
  fireEvent.click(card.querySelector('.doc-card-open') as HTMLButtonElement);
  return document.getElementById('rightPane') as HTMLElement;
}

describe('오른쪽 패널의 KAERS 탭', () => {
  test('맨 오른쪽 탭으로 두고, 리뷰 탭과 도구줄에는 KAERS 카드와 버튼을 두지 않는다', async () => {
    const pane = await openReview(sample());
    const tabs = within(pane).getAllByRole('tab');
    expect(tabs.map((tab) => tab.id)).toEqual(['rightTabReview', 'rightTabProofread', 'rightTabKaers']);
    expect(within(pane).queryByRole('region', { name: AUDIT })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /KAERS/ })).not.toBeInTheDocument();

    fireEvent.click(tabs[2]);
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true');
    expect(within(pane).getByRole('region', { name: AUDIT })).toBeInTheDocument();
    expect(within(pane).getByRole('region', { name: 'KAERS 8탭 복사' })).toBeInTheDocument();
    expect(within(pane).queryByText('인과성 · 중증도 판정')).not.toBeInTheDocument();
  });

  test('다른 탭을 보고 있어도 필수 누락 수를 탭에 표시하고, 표를 채우면 줄어든다', async () => {
    const doc = sample();
    const pane = await openReview(doc);
    const before = auditKaersCompleteness(doc).requiredMissingCount;
    expect(before).toBeGreaterThan(0);
    const tab = within(pane).getByRole('tab', { name: /KAERS/ });
    expect(tab).toHaveTextContent(`KAERS ${before}`);
    fireEvent.click(screen.getByRole('button', { name: '+ 이상반응 행 추가' }));
    fireEvent.change(screen.getByLabelText('이상반응명 1'), { target: { value: '두드러기' } });
    expect(tab).toHaveTextContent(`KAERS ${before - 1}`);
  });

  test('날짜 · 임상 확인은 있을 때만 리뷰 탭에 남는다', async () => {
    const doc = sample();
    const pane = await openReview({ ...doc, evalSummary: { ...doc.evalSummary, doubts: [{ id: 'd1', text: '합성 확인 항목', resolved: false }] } });
    expect(within(within(pane).getByRole('region', { name: '날짜 · 임상 확인' })).getByText('합성 확인 항목')).toBeInTheDocument();
  });

  test('화면에 보이는 글을 그대로 복사한다', () => {
    const onCopyText = vi.fn();
    const doc = sample({ opinion: '합성 검토의견' });
    render(<KaersTabPanel curCase={doc} audit={auditKaersCompleteness(doc)} onCopyText={onCopyText} />);
    const copy = screen.getByRole('region', { name: 'KAERS 8탭 복사' });
    for (const button of within(copy).getAllByRole('button', { name: /^(?:탭|참고문헌).* 복사$/ })) {
      fireEvent.click(button);
      const text = onCopyText.mock.lastCall![0] as string;
      expect(button.parentElement!.querySelector('.kaers-copy-text')!.textContent).toBe(text.trim() || '-');
    }
    expect(onCopyText).toHaveBeenCalledTimes(7);
  });
});
