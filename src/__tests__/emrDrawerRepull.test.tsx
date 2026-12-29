import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, ChatMessage } from '../types/adr';
import type { EmrSpanSearchHit } from '../types/emrIndex';
import { indexEmrLocal, loadEmrIndexLocal, saveEmrIndexLocal } from '../domain/emrIndex/index';
import { excludeSpan } from './support/excludeSpan';
import { EmrOriginBackFace } from '../components/emr/EmrOriginBackFace';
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

describe('원문 · AI 반영 현황 뒷면과 절제된 원문 링크', () => {
  test('뒷면은 rawText가 바뀌면 다시 인덱싱해 새 원문을 보여 준다', async () => {
    const caseId = 'case_drawer_raw_change';
    const firstRaw = '원문 첫 내용 합성 기록\n';
    saveEmrIndexLocal(indexEmrLocal(firstRaw, caseId));
    const { rerender } = render(
      <EmrOriginBackFace caseId={caseId} rawText={firstRaw} />,
    );
    await screen.findByText(/원문 첫 내용/);
    const secondRaw = 'ROS: 새 원문 발진 없음\n';
    rerender(<EmrOriginBackFace caseId={caseId} rawText={secondRaw} />);
    await waitFor(() => expect(loadEmrIndexLocal(caseId)?.source.rawText).toBe(secondRaw));
    await waitFor(() => expect(screen.getByRole('region', { name: '원문 · AI 반영 현황' })).toHaveTextContent('새 원문'));
  });

  test('외부 focusSpanId는 해당 원문 항목을 선택하고 스크롤한다', async () => {
    const caseId = 'case_drawer_focus';
    const raw = '첫 번째 스팬 내용\n\nROS: FOCUS_SECOND_SPAN 발진 없음\n';
    saveEmrIndexLocal(indexEmrLocal(raw, caseId, { referenceDate: '2026-12-16' }));
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      render(
        <EmrOriginBackFace caseId={caseId} rawText={raw} focusSpanId="S0002" focusSpanNonce={1} />,
      );
      const back = screen.getByRole('region', { name: '원문 · AI 반영 현황' });
      await waitFor(() => expect(back.querySelector('[data-span-id="S0002"]')).toHaveClass('is-selected'));
      expect(back.querySelector('[data-span-id="S0002"]')).toHaveAttribute('aria-current', 'true');
      expect(back).toHaveTextContent('FOCUS_SECOND_SPAN');
      expect(back.textContent).not.toContain('S0002');
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  test('표 행은 [S....] 코드 대신 절제된 원문 링크만 표시하고 클릭 시 스팬을 연다', () => {
    const curCase: AdrCase = {
      ...createBlankCase(),
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
        evidenceSpans: [{ spanId: 'S0003', quote: '발진 발생' }, { spanId: 'S0009', quote: '발진 호전' }],
      }],
    };
    const onOpenSpan = vi.fn();
    const { container } = render(
      <A4AdrTable
        curCase={curCase}
        onUpdateCase={vi.fn()}
        pairEvals={[]}
        expandedAdrEval={null}
        setExpandedAdrEval={vi.fn()}
        onOpenSpan={onOpenSpan}
      />,
    );
    const link = screen.getByRole('button', { name: '원문 보기 (2곳 중 1번째): 발진 발생' });
    expect(screen.getAllByRole('button', { name: /원문 보기/ })).toHaveLength(1);
    expect(link).toHaveTextContent('원문');
    expect(container.textContent).not.toContain('S0003');
    fireEvent.click(link);
    expect(onOpenSpan).toHaveBeenLastCalledWith('S0003');
    fireEvent.click(screen.getByRole('button', { name: '원문 보기 (2곳 중 2번째): 발진 호전' }));
    expect(onOpenSpan).toHaveBeenLastCalledWith('S0009');
  });

  test('의심약·병용약 행도 같은 원문 링크로 스팬을 연다', () => {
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
    fireEvent.click(screen.getByRole('button', { name: '원문 보기: 합성약 A 투여' }));
    fireEvent.click(screen.getByRole('button', { name: '원문 보기: 합성약 B 복용' }));
    expect(onOpenSpan).toHaveBeenNthCalledWith(1, 'S0004');
    expect(onOpenSpan).toHaveBeenNthCalledWith(2, 'S0005');
  });

  test('뒷면은 영문 내부 코드를 노출하지 않고 선택한 항목에만 단일 보조 토글을 보여 준다', async () => {
    const caseId = 'case_origin_back';
    const raw = [
      '외래경과 작성과: 내과 (2026-12-01)',
      'AST 412',
      '',
      'ROS: 발진 없음',
      '',
      '안정적인 경과 기록.',
      '',
    ].join('\n');
    saveEmrIndexLocal(indexEmrLocal(raw, caseId, { primaryDept: '내과', referenceDate: '2026-12-16' }));
    const { container } = render(<EmrOriginBackFace caseId={caseId} rawText={raw} />);
    const back = screen.getByRole('region', { name: '원문 · AI 반영 현황' });
    await waitFor(() => expect(back.querySelector('[data-pool="flagged"]')).not.toBeNull());
    expect(back.textContent).not.toMatch(/\b(?:outpatient|soap_o|affirmed|historical|ordered_only|not_administered)\b/);
    expect(back.textContent).not.toMatch(/\[S\d{4}\]/);
    expect(within(back).queryByRole('button', { name: '보고서에 편입' })).toBeNull();
    expect(within(back).queryByRole('button', { name: '접기' })).toBeNull();
    const flagged = back.querySelector('[data-pool="flagged"]') as HTMLElement;
    expect(within(flagged).queryByRole('button', { name: /보고서에서 제외/ })).toBeNull();
    fireEvent.click(within(flagged).getByRole('button', { name: /원문 항목/ }));
    fireEvent.click(within(flagged).getByRole('button', { name: '보고서에서 제외' }));
    await waitFor(() => expect(loadEmrIndexLocal(caseId)?.curation.find((item) => item.spanId === flagged.dataset.spanId)?.pool).toBe('folded'));
    expect(within(back).getByRole('status')).toHaveTextContent('제외 목록으로 옮겼습니다');

    fireEvent.click(within(back).getByRole('tab', { name: /제외됨 1/ }));
    await waitFor(() => expect(back.querySelector('[data-pool="folded"]')).not.toBeNull());
    const folded = back.querySelector('[data-pool="folded"]') as HTMLElement;
    if (!within(folded).queryByRole('button', { name: '보고서에 포함' })) fireEvent.click(within(folded).getByRole('button', { name: /원문 항목/ }));
    fireEvent.click(within(folded).getByRole('button', { name: '보고서에 포함' }));
    await waitFor(() => expect(loadEmrIndexLocal(caseId)?.curation.find((item) => item.spanId === folded.dataset.spanId)?.pool).toBe('active'));
    expect(container.querySelectorAll('.emr-origin-toggle').length).toBe(1);
  });

  test('반영된 문단도 제외했다가 다시 포함하고, 또 제외할 수 있다', async () => {
    const caseId = 'case_origin_active';
    const raw = '외래경과 작성과: 내과 (2026-12-01)\nBP 120/80 HR 80\n';
    saveEmrIndexLocal(indexEmrLocal(raw, caseId, { primaryDept: '내과', referenceDate: '2026-12-16' }));
    render(<EmrOriginBackFace caseId={caseId} rawText={raw} />);
    const back = screen.getByRole('region', { name: '원문 · AI 반영 현황' });
    await waitFor(() => expect(back.querySelector('[data-pool="active"]')).not.toBeNull());
    expect(within(back).queryByRole('button', { name: '보고서에서 제외' })).toBeNull();
    fireEvent.click(within(back).getByRole('button', { name: /원문 항목/ }));
    for (const [name, pool] of [['보고서에서 제외', 'folded'], ['보고서에 포함', 'active'], ['보고서에서 제외', 'folded']]) {
      fireEvent.click(await within(back).findByRole('button', { name }));
      await waitFor(() => expect(loadEmrIndexLocal(caseId)?.curation[0]).toMatchObject({ pool, promotedBy: 'user' }));
    }
    expect(within(back).getByRole('status')).toHaveTextContent('이 문단에만 있는 약과 증상은 AI 검토에 반영되지 않습니다');
    expect(within(back).queryByRole('note')).toBeNull();
  });

  test('제외한 뒤 본문에서 그 문단을 고쳐 쓰면 전송된다고 계속 알린다', async () => {
    const caseId = 'case_origin_rewritten';
    const raw = '외래경과 작성과: 내과 (2026-12-01)\n합성정 복용 시작.\n\n합성 메모, 발목 염좌로 물리치료함.\n';
    const doc = indexEmrLocal(raw, caseId);
    saveEmrIndexLocal(excludeSpan(doc, doc.spans[1].spanId));
    const view = render(<EmrOriginBackFace caseId={caseId} rawText={raw} bodyText={raw} />);
    const back = screen.getByRole('region', { name: '원문 · AI 반영 현황' });
    await waitFor(() => expect(back.querySelector('[data-pool="folded"]')).not.toBeNull());
    expect(within(back).queryByRole('note')).toBeNull();
    view.rerender(<EmrOriginBackFace caseId={caseId} rawText={raw} bodyText={raw.replace('물리치료함', '도수치료 시행함')} />);
    expect(within(back).getByRole('note')).toHaveTextContent('합성 메모, 발목 염좌로 도수치료 시행함.');
    view.rerender(<EmrOriginBackFace caseId={caseId} rawText={raw} bodyText={raw.replace('물리치료함', '물리 치료함')} />);
    expect(within(back).queryByRole('note')).toBeNull();
  });

  test('useEmrRepullUi는 스팬 점프 요청과 재조회 편입 상태를 갱신한다', async () => {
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

  test('문서가 바뀌면 이전 문서의 스팬 점프 요청을 초기화한다', () => {
    const showToast = vi.fn();
    const { result, rerender } = renderHook(
      ({ caseId }: { caseId: string }) => useEmrRepullUi({ caseId, showToast }),
      { initialProps: { caseId: 'case_focus_a' } },
    );
    act(() => result.current.openEmrSpan('S0001'));
    expect(result.current.focusRequest).toEqual({ spanId: 'S0001', nonce: 1 });
    rerender({ caseId: 'case_focus_b' });
    expect(result.current.focusRequest).toBeNull();
  });

  test('Re-pull 목록은 요약 문구와 원문 이동 링크만 보여 주고 채팅 메시지에 표시된다', async () => {
    const caseId = 'case_repull_ui';
    const raw = 'ROS: REPULL_UI_MARKER 발진 없음\n';
    const hit = hitFor(caseId, raw, 'REPULL_UI_MARKER');
    const onOpenSpan = vi.fn();
    const message: ChatMessage = {
      id: 'm_repull', sender: 'ai', text: '재조회 결과입니다.', meta: 'AI',
      emrRepullHits: [hit],
    };
    const { container } = render(
      <ChatMessageList
        messages={[message]}
        messagesRef={{ current: null }}
        expandedMessages={{}}
        setExpandedMessages={vi.fn()}
        editingMessageId={null}
        onResolveChoice={vi.fn()}
        onOpenSpan={onOpenSpan}
        onOpenRules={vi.fn()}
        beginEditing={vi.fn()}
      />,
    );
    expect(screen.getByText('원문에서 추가로 확인한 내용 1건')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '보고서에 편입' })).toBeNull();
    expect(container.textContent).not.toContain('[S0001]');
    fireEvent.click(screen.getByRole('button', { name: '원문에서 추가로 확인한 내용 1건' }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0001');
    const item = container.querySelector('.emr-repull-item') as HTMLButtonElement;
    fireEvent.click(item);
    expect(onOpenSpan).toHaveBeenCalledTimes(2);
  });

  test('assembleChatPrompt는 장문 EMR 채팅에서 Re-pull 히트를 돌려준다', async () => {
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

  test('단독 Re-pull 목록도 원문 항목 클릭으로 스팬 이동을 요청한다', () => {
    const hit = hitFor('case_repull_ui_2', 'ROS: STANDALONE_MARKER 없음\n', 'STANDALONE_MARKER');
    const onOpenSpan = vi.fn();
    render(<EmrRepullHitList hits={[hit]} onOpenSpan={onOpenSpan} />);
    expect(screen.getByText('원문에서 추가로 확인한 내용 1건')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /원문 위치로 이동/ }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0001');
  });
});
