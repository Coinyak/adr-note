import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ChatMessage } from '../types/adr';
import type { EmrSpanSearchHit } from '../types/emrIndex';
import { indexEmrLocal, loadEmrIndexLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { EmrSourceDrawer } from '../components/emr/EmrSourceDrawer';
import { EmrRepullHitList } from '../components/emr/EmrRepullHitList';
import { ChatMessageList } from '../components/chat/ChatMessageList';
import { A4AdrTable } from '../components/a4/A4AdrTable';
import { A4SuspectTable } from '../components/a4/A4SuspectTable';
import { A4ConcomTable } from '../components/a4/A4ConcomTable';
import { assembleChatPrompt } from '../workspace/ai/chatPromptAssembly';
import { useEmrRepullUi } from '../workspace/useEmrRepullUi';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function hitFor(caseId: string, raw: string, marker: string): EmrSpanSearchHit {
  const doc = indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' });
  saveEmrIndexLocal(doc);
  const span = doc.spans.find((item) => item.rawExcerpt.includes(marker))!;
  const annotation = doc.annotations.find((item) => item.spanId === span.spanId)!;
  return { span, annotation, pool: 'folded', snippet: span.rawExcerpt.trim().slice(0, 120) };
}

describe('M5/M7 — drawer reindex, focus jump, evidence chips, and re-pull promote UI', () => {
  test('drawer re-indexes when rawText changes for the same caseId', async () => {
    const caseId = 'case_drawer_raw_change';
    const firstRaw = '원문 첫 내용 합성 기록\n';
    saveEmrIndexLocal(indexEmrLocal(firstRaw, caseId));
    const { rerender } = render(
      <EmrSourceDrawer caseId={caseId} rawText={firstRaw} initialOpen />,
    );
    await screen.findByText(/원문 첫 내용/);
    const secondRaw = 'ROS: 새 원문 발진 없음\n';
    rerender(<EmrSourceDrawer caseId={caseId} rawText={secondRaw} initialOpen />);
    await waitFor(() => expect(loadEmrIndexLocal(caseId)?.source.rawText).toBe(secondRaw));
    await waitFor(() => expect(screen.getByRole('region', { name: '원문 풀 드로어' })).toHaveTextContent('새 원문'));
  });

  test('external focusSpanId opens the drawer, selects and scrolls the span', async () => {
    const caseId = 'case_drawer_focus';
    const raw = '첫 번째 스팬 내용\n\nROS: FOCUS_SECOND_SPAN 발진 없음\n';
    saveEmrIndexLocal(indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' }));
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      render(
        <EmrSourceDrawer caseId={caseId} rawText={raw} initialOpen={false} focusSpanId="S0002" focusSpanNonce={1} />,
      );
      const drawer = screen.getByRole('region', { name: '원문 풀 드로어' });
      await waitFor(() => expect(within(drawer).getByRole('button', { name: /원문 풀/ })).toHaveAttribute('aria-expanded', 'true'));
      await waitFor(() => expect(drawer.querySelector('[data-span-id="S0002"]')).toHaveClass('is-selected'));
      expect(drawer.querySelector('[data-span-id="S0002"]')).toHaveAttribute('aria-current', 'true');
      expect(within(drawer).getByRole('region', { name: /원문 스팬 \[S0002\]/ })).toHaveTextContent('FOCUS_SECOND_SPAN');
      expect(scrollSpy).toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  test('table rows render SpanEvidenceChip and jump to the drawer span', () => {
    const curCase: AdrCase = {
      ...createBlankCase(),
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
        evidenceSpans: [{ spanId: 'S0003', quote: '발진 발생' }],
      }],
    };
    const onOpenSpan = vi.fn();
    render(
      <A4AdrTable
        curCase={curCase}
        onUpdateCase={vi.fn()}
        pairEvals={[]}
        expandedAdrEval={null}
        setExpandedAdrEval={vi.fn()}
        onOpenSpan={onOpenSpan}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /원문 근거 \[S0003\]/ }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0003');
  });

  test('suspect and concomitant rows also render evidence chips', () => {
    const curCase: AdrCase = {
      ...createBlankCase(),
      suspectRows: [{
        drug: '합성약 A', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '',
        evidenceSpans: [{ spanId: 'S0004', quote: '합성약 A 투여' }],
      }],
      concomRows: [{
        drug: '합성약 B', kpicQuery: '', dose: '1', doseNote: '', freq: '1', interval: '1',
        startDate: '', endDate: '', indication: '', meddraCode: '', action: '용량변경없음', note: '',
        evidenceSpans: [{ spanId: 'S0005', quote: '합성약 B 복용' }],
      }],
    };
    const onOpenSpan = vi.fn();
    render(
      <>
        <A4SuspectTable curCase={curCase} onUpdateCase={vi.fn()} onOpenSpan={onOpenSpan} />
        <A4ConcomTable curCase={curCase} onUpdateCase={vi.fn()} onOpenSpan={onOpenSpan} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /원문 근거 \[S0004\]/ }));
    fireEvent.click(screen.getByRole('button', { name: /원문 근거 \[S0005\]/ }));
    expect(onOpenSpan).toHaveBeenNthCalledWith(1, 'S0004');
    expect(onOpenSpan).toHaveBeenNthCalledWith(2, 'S0005');
  });

  test('useEmrRepullUi promotes a folded hit and queues a drawer focus request', async () => {
    const caseId = 'case_repull_hook';
    const hit = hitFor(caseId, 'ROS: HOOK_PROMOTE_MARKER 없음\n', 'HOOK_PROMOTE_MARKER');
    const showToast = vi.fn();
    const { result } = renderHook(() => useEmrRepullUi({ caseId, showToast }));
    act(() => result.current.openEmrSpan('S0001'));
    expect(result.current.focusRequest).toEqual({ spanId: 'S0001', nonce: 1 });
    expect(result.current.docVersion).toBe(0);
    await act(async () => { await result.current.promoteRepulledSpan(hit); });
    expect(result.current.docVersion).toBe(1);
    expect(loadEmrIndexLocal(caseId)?.curation.find((item) => item.spanId === 'S0001')?.pool).toBe('active');
    expect(showToast).toHaveBeenCalledWith('S0001 원문을 보고서에 편입했습니다.');
  });

  test('EmrRepullHitList exposes span chip and one-click promote, and chat message list renders it', async () => {
    const caseId = 'case_repull_ui';
    const raw = 'ROS: REPULL_UI_MARKER 발진 없음\n';
    const hit = hitFor(caseId, raw, 'REPULL_UI_MARKER');
    const onOpenSpan = vi.fn();
    const onPromote = vi.fn(async () => {});
    const message: ChatMessage = {
      id: 'm_repull', sender: 'ai', text: '재조회 결과입니다.', meta: 'AI',
      emrRepullHits: [hit],
    };
    render(
      <ChatMessageList
        messages={[message]}
        messagesRef={{ current: null }}
        expandedMessages={{}}
        setExpandedMessages={vi.fn()}
        editingMessageId={null}
        onResolveChoice={vi.fn()}
        onOpenSpan={onOpenSpan}
        onPromoteRepullSpan={onPromote}
        onOpenRules={vi.fn()}
        beginEditing={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /원문 근거 \[S0001\]/ }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0001');
    fireEvent.click(screen.getByRole('button', { name: '보고서에 편입' }));
    await waitFor(() => expect(onPromote).toHaveBeenCalledWith('m_repull', hit));
    await waitFor(() => expect(screen.getByText('편입됨')).toBeInTheDocument());
  });

  test('assembleChatPrompt returns repulled hits for long EMR chat', async () => {
    let raw = '';
    while (raw.length < 9_500) raw += '외래경과 작성과: 내과 (2026-12-01)\nBP 120/80\n\n';
    raw += 'ROS: CHAT_REPULL_UI_MARKER 발진 없음\n';
    const curCase = { ...createBlankCase(), id: 'case_chat_repull_ui', isBlank: false, rawEmr: raw, detail: '합성 본문' };
    saveEmrIndexLocal(indexEmrLocal(raw, curCase.id, { primaryDept: '내과', referenceDate: '2026-12-16' }));
    const result = await assembleChatPrompt({
      text: 'CHAT_REPULL_UI_MARKER 내용 설명해줘',
      intent: 'question',
      readOnlyRequest: true,
      caseContextQuestion: true,
      effectiveScope: 'ask',
      reportConfig: DEFAULT_REPORT_CONFIG,
      policy: 'clinical',
      caseReportRules: [],
      targetCaseSnap: curCase,
      currentMessages: [],
      medicalTerms: { medical: false },
      userRefs: [],
      pathBCases: [],
      fetchLiteratureSafe: async () => [],
      signal: new AbortController().signal,
      llmConfig: { provider: 'auto', model: '', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '', maskPhiForCloud: true },
      providerStatuses: [],
      hasImages: false,
      contextPrompt: '',
      shouldContinue: () => true,
    });
    expect(result?.repullHits.length).toBeGreaterThan(0);
    expect(result?.repullHits.some((hit) => hit.span.rawExcerpt.includes('CHAT_REPULL_UI_MARKER'))).toBe(true);
  });

  test('standalone hit list marks promoted span', async () => {
    const hit = hitFor('case_repull_ui_2', 'ROS: STANDALONE_MARKER 없음\n', 'STANDALONE_MARKER');
    const onPromote = vi.fn(async () => {});
    render(<EmrRepullHitList hits={[hit]} onPromoteSpan={onPromote} />);
    fireEvent.click(screen.getByRole('button', { name: '보고서에 편입' }));
    await waitFor(() => expect(onPromote).toHaveBeenCalledWith(hit));
    expect(screen.getByText('편입됨')).toBeInTheDocument();
  });
});
