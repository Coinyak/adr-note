import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { LabelQuote } from '../components/LabelQuote';
import { createBlankCase } from '../data/seedCases';
import { citationText, evidenceFingerprint, isLiverTox } from '../domain/labelQuote';
import type { AdrCase, LiteratureItem, LlmConfig } from '../types/adr';
import { carryCaseReactionQuotes, fillLabelQuotes, pickLabelQuotes } from '../workspace/ai/labelQuotePick';
import { useLabelQuoteWork } from '../workspace/ai/useLabelQuoteWork';
import type { LiveChatResult } from '../workspace/usePhiGate';

const label: LiteratureItem = { drug: '합성약정', role: '1순위 · 식약처 공공데이터 API', status: '실시간 확인됨 ✓', quote: '소화기 : 구역', sourceLabel: '의약품안전나라 ↗', url: 'https://example.test/label' };
const paper: LiteratureItem = {
  drug: 'rosuvastatin (PubMed)', role: '3순위 · PubMed (NCBI)', status: '학술 문헌', quote: 'Synthetic statin case (J Test, 2024)', sourceLabel: 'PubMed 11 ↗', url: 'https://example.test/11',
  abstractText: 'We studied one patient.\nALT rose after rosuvastatin.',
};
const caseOf = (terms: string[], evidence: LiteratureItem[]): AdrCase => ({
  ...createBlankCase(), id: 'synth_paper', isBlank: false, evidence,
  adrRows: terms.map((term) => ({ term, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '' })),
  suspectRows: [{ ...createBlankCase().suspectRows[0], drug: '합성약정' }],
});
const llmConfig = { provider: 'ollamaCloud', model: '', maskPhiForCloud: true, confirmPhiBeforeSend: false } as unknown as LlmConfig;
/** 이상반응 말이 든 줄의 번호를 찾아 답하는 AI. */
const answering = (term: string, words: string[]) => vi.fn(async ({ userPrompt }: { userPrompt: string }) => {
  const picks = userPrompt.split('\n').flatMap((line) => {
    const id = /^\d+-\d+/.exec(line)?.[0];
    const word = words.find((value) => line.includes(value));
    return id && word ? [`${id} ${word}`] : [];
  });
  return { ok: true, data: { reply: JSON.stringify({ [term]: picks }) } } as LiveChatResult;
});
const pick = (caseItem: AdrCase, send: unknown) => pickLabelQuotes({ caseItem, llmConfig, signal: new AbortController().signal, send: send as never });

describe('논문 초록과 간독성 자료', () => {
  test('라벨과 논문은 따로 묻고, 논문에는 제목과 고른 초록 문장을 싣는다', async () => {
    const send = answering('간효소 상승', ['ALT rose']);
    const evidence = await pick(caseOf(['간효소 상승'], [paper, label]), send);
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(([{ userPrompt }]) => userPrompt);
    expect(first).toContain('[라벨 1: 합성약정]');
    expect(first).not.toContain('We studied');
    expect(second).toMatch(/논문 초록에 적혀 있는 문장[\s\S]*\[논문 \d+: rosuvastatin \(PubMed\)\]/);
    const [found, domestic] = evidence ?? [];
    expect(citationText(found, ['간효소 상승'])).toBe('Synthetic statin case (J Test, 2024)\nALT rose after rosuvastatin.');
    expect(citationText(paper, ['간효소 상승'])).toBe(paper.quote);
    expect(domestic.reactionQuotes).toEqual({ '간효소 상승': [] });
  });

  test('간독성 자료는 보고한 이상반응이 적혀 있을 때만 근거에 더하고, 의견의 근거 변경으로 세지 않는다', async () => {
    let current = caseOf(['간효소 상승'], [label, paper]);
    const before = evidenceFingerprint(current.evidence);
    const fill = (send: unknown) => fillLabelQuotes({
      caseItem: current, llmConfig, signal: new AbortController().signal, send: send as never,
      updateCaseById: (_id, update) => { current = update(current); },
    });
    await fill(answering('간효소 상승', ['aminotransferase elevations']));
    const liver = current.evidence.filter(isLiverTox);
    expect(liver).toHaveLength(1);
    expect(liver[0]).toMatchObject({ drug: 'Rosuvastatin (LiverTox)', url: expect.stringContaining('/livertox/Rosuvastatin/') });
    expect(liver[0].sourceLabel).toContain('Likelihood score: A');
    expect(citationText(liver[0], ['간효소 상승'])).toMatch(/aminotransferase elevations in 1% to 3% of patients/);
    expect(evidenceFingerprint(current.evidence)).toBe(before);

    const other = await pick(caseOf(['난청'], [label, paper]), answering('난청', ['hearing loss']));
    expect(other?.some(isLiverTox)).toBe(false);
  });

  test('같은 약·이상반응 재리뷰에서는 추가 호출 없이 유효한 LiverTox 인용만 재사용하고 삭제·변경 시 제거한다', async () => {
    let first = caseOf(['간효소 상승'], [label, paper]);
    await fillLabelQuotes({
      caseItem: first, llmConfig, signal: new AbortController().signal, send: answering('간효소 상승', ['aminotransferase elevations']) as never,
      updateCaseById: (_id, update) => { first = update(first); },
    });
    expect(first.evidence.filter(isLiverTox)).toHaveLength(1);

    const sameRefetched = { ...first, evidence: [label, paper] };
    const reused = await carryCaseReactionQuotes(sameRefetched, first.evidence);
    expect(reused.filter(isLiverTox)).toHaveLength(1);
    const repeatSend = vi.fn();
    expect(await pick({ ...sameRefetched, evidence: reused }, repeatSend)).toBeNull();
    expect(repeatSend).not.toHaveBeenCalled();

    const deletedDrug = { ...first, suspectRows: [], evidence: [label, paper] };
    expect((await carryCaseReactionQuotes(deletedDrug, first.evidence)).some(isLiverTox)).toBe(false);

    const otherDrugPaper: LiteratureItem = { ...paper, drug: 'atorvastatin (PubMed)', url: 'https://example.test/22' };
    const changedDrug = { ...first, evidence: [label, otherDrugPaper] };
    expect((await carryCaseReactionQuotes(changedDrug, first.evidence)).some(isLiverTox)).toBe(false);

    const changedReaction = {
      ...first,
      adrRows: [{ ...first.adrRows[0], term: '난청' }],
      evidence: [label, paper],
    };
    expect((await carryCaseReactionQuotes(changedReaction, first.evidence)).some(isLiverTox)).toBe(false);

    const changedWhileWaiting = caseOf(['간효소 상승'], [label, paper]);
    let latest: AdrCase = { ...changedWhileWaiting, suspectRows: [] };
    await fillLabelQuotes({
      caseItem: changedWhileWaiting, llmConfig, signal: new AbortController().signal,
      send: answering('간효소 상승', ['aminotransferase elevations']) as never,
      updateCaseById: (_id, update) => { latest = update(latest); },
    });
    expect(latest.evidence.some(isLiverTox)).toBe(false);

    let reactionChanged: AdrCase = {
      ...changedWhileWaiting,
      adrRows: [{ ...changedWhileWaiting.adrRows[0], term: '난청' }],
    };
    await fillLabelQuotes({
      caseItem: changedWhileWaiting, llmConfig, signal: new AbortController().signal,
      send: answering('간효소 상승', ['aminotransferase elevations']) as never,
      updateCaseById: (_id, update) => { reactionChanged = update(reactionChanged); },
    });
    expect(reactionChanged.evidence.some(isLiverTox)).toBe(false);
  });

  test('논문을 묻다 실패해도 라벨에서 찾은 문장은 남기고, 논문은 다음에 다시 묻는다', async () => {
    const send = answering('오심', ['구역']);
    send.mockImplementationOnce(send.getMockImplementation()!).mockImplementationOnce(async () => ({ ok: false }) as unknown as LiveChatResult);
    const evidence = await pick(caseOf(['오심'], [label, paper]), send);
    expect(evidence?.[0].reactionQuotes).toEqual({ 오심: [{ sentence: '소화기 : 구역', word: '구역' }] });
    expect(evidence?.[1].reactionQuotes).toBeUndefined();
  });

  test('화면을 닫거나 새 리뷰를 시작하면 뒤에서 돌던 요청을 보내지 않는다', async () => {
    const send = answering('오심', ['구역']);
    const opts = { caseItem: caseOf(['오심'], [label]), llmConfig, updateCaseById: vi.fn(), send: send as never };
    const closed = renderHook(() => useLabelQuoteWork());
    closed.result.current.start(opts);
    closed.unmount();
    const open = renderHook(() => useLabelQuoteWork());
    open.result.current.start(opts);
    open.result.current.stop();
    open.result.current.start(opts);
    await waitFor(() => expect(opts.updateCaseById).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('논문은 제목을 늘 보이고 초록은 접어 두며, 찾지 못한 이름을 줄마다 알리지 않는다', () => {
    render(<LabelQuote item={{ ...paper, reactionQuotes: { 오심: [], '간효소 상승': [{ sentence: 'ALT rose after rosuvastatin.', word: 'ALT rose' }] } }} terms={['간효소 상승', '오심']} />);
    expect(screen.getByText(paper.quote)).toBeInTheDocument();
    expect(screen.getByText('ALT rose').tagName).toBe('MARK');
    expect(screen.getByText('초록 보기').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText(/찾지 못함/)).toBeNull();
  });
});
