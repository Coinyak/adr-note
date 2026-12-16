import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { A4FlipFrame } from '../components/a4/A4FlipFrame';
import { A4Workspace } from '../components/A4Workspace';
import { useA4Flip } from '../workspace/useA4Flip';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const docStyle = { font: 'gothic' as const, size: 13.5, lineHeight: 1.85, align: 'left' as const };

function workspaceCase(over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: 'case_flip_synthetic',
    isBlank: false,
    simpleWrite: false,
    title: '합성 보고서',
    rawEmr: '외래경과 작성과: 내과 (2026-12-01)\nBP 120/80\nAST 412\n',
    detail: '합성 상세내용',
    ...over,
  };
}

function renderWorkspace(curCase: AdrCase, extra: Partial<React.ComponentProps<typeof A4Workspace>> = {}) {
  return render(
    <A4Workspace
      toolbarHost={null}
      curCase={curCase}
      curStep={2}
      setStep={vi.fn()}
      showRuby={false}
      setShowRuby={vi.fn()}
      reportConfig={DEFAULT_REPORT_CONFIG}
      patientTableRef={{ current: null }}
      onOpenPatientInfoSets={vi.fn()}
      docStyle={docStyle}
      onChangeDocStyle={vi.fn()}
      writingSettings={DEFAULT_WRITING_SETTINGS}
      onAddWritingNote={vi.fn()}
      onSaveWritingSettings={vi.fn()}
      onGenerateWritingDraft={vi.fn(async () => ({ ok: true as const, text: '초안' }))}
      onApplyWritingDraft={vi.fn(() => true)}
      onUpdateCase={vi.fn()}
      onRunEdit={vi.fn()}
      onRunReview={vi.fn()}
      onAnswerEditQuestion={vi.fn()}
      onApplyAnswer={vi.fn(() => true)}
      onOpenReportConfig={vi.fn()}
      onOpenEvidence={vi.fn()}
      onParsePatientInfo={vi.fn()}
      onFetchLiveLiterature={vi.fn()}
      onCopyText={vi.fn()}
      {...extra}
    />,
  );
}

describe('A4 3D 원문 보기 뒤집기', () => {
  test('빈 원문의 백지 문서에서는 원문 보기 버튼과 뒷면을 렌더링하지 않는다', () => {
    const blank = { ...createBlankCase(), id: 'blank_flip', rawEmr: '', detail: '' };
    const { container } = renderWorkspace(blank, { curStep: 1 });
    expect(screen.queryByRole('button', { name: '원문 보기' })).toBeNull();
    expect(container.querySelector('.emr-origin-back')).toBeNull();
    expect(container.querySelector('.a4-flip-stage')).not.toHaveClass('has-origin');
    expect(document.getElementById('a4Sheet')).toHaveClass('blank-mode');
  });

  test('원문이 있으면 원문 보기 버튼이 하나만 보이고 클릭하면 뒷면으로 뒤집힌다', async () => {
    const { container } = renderWorkspace(workspaceCase());
    const buttons = screen.getAllByRole('button', { name: '원문 보기' });
    expect(buttons).toHaveLength(1);
    expect(screen.queryByRole('region', { name: '원문 · AI 반영 현황' })).toBeNull();

    fireEvent.click(buttons[0]);
    const stage = container.querySelector('.a4-flip-stage') as HTMLElement;
    expect(stage).toHaveClass('is-flipped');
    expect(stage).toHaveAttribute('data-flipped', 'true');
    const back = await screen.findByRole('region', { name: '원문 · AI 반영 현황' });
    expect(back).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /보고서로 돌아가기/ }));
    expect(stage).not.toHaveClass('is-flipped');
    expect(screen.queryByRole('region', { name: '원문 · AI 반영 현황' })).toBeNull();
  });

  test('표의 원문 링크를 누르면 A4가 뒤집히고 외부 focusSpanId 요청도 뒤집기를 연다', async () => {
    const curCase = workspaceCase({
      adrRows: [{
        term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '', sae: '', action: '',
        evidenceSpans: [{ spanId: 'S0001', quote: 'AST 412' }],
      }],
    });
    const onOpenSpan = vi.fn();
    const { container, rerender } = renderWorkspace(curCase, { onOpenSpan });
    fireEvent.click(screen.getByRole('button', { name: '원문 보기: AST 412' }));
    expect(onOpenSpan).toHaveBeenCalledWith('S0001');
    expect(container.querySelector('.a4-flip-stage')).toHaveClass('is-flipped');
    fireEvent.click(screen.getByRole('button', { name: /보고서로 돌아가기/ }));

    const nextCase = workspaceCase({ ...curCase, id: 'case_flip_synthetic' });
    rerender(
      <A4FlipFrame rawEmr={nextCase.rawEmr} flipped={false} onFlipToBack={vi.fn()} back={<div>뒷면</div>}>
        <div>앞면</div>
      </A4FlipFrame>,
    );
    const hook = renderHook(
      ({ focusSpanId }: { focusSpanId: string | null }) => useA4Flip({
        caseId: 'case_flip_hook', rawEmr: '합성 원문', focusSpanId, focusSpanNonce: 1,
      }),
      { initialProps: { focusSpanId: null as string | null } },
    );
    hook.rerender({ focusSpanId: 'S0002' });
    expect(hook.result.current.flipped).toBe(true);
    act(() => hook.result.current.flipToFront());
    expect(hook.result.current.flipped).toBe(false);
    act(() => hook.result.current.openOriginSpan('S0003'));
    expect(hook.result.current.flipped).toBe(true);
  });

  test('뒷면이 열린 상태에서 원문이 비거나 사례가 바뀌면 앞면으로 돌아간다', async () => {
    const curCase = workspaceCase();
    const { rerender } = renderWorkspace(curCase);
    fireEvent.click(screen.getByRole('button', { name: '원문 보기' }));
    await waitFor(() => expect(screen.getByRole('region', { name: '원문 · AI 반영 현황' })).toBeInTheDocument());
    rerender(
      <A4Workspace
        toolbarHost={null}
        curCase={{ ...curCase, rawEmr: '' }}
        curStep={2}
        setStep={vi.fn()}
        showRuby={false}
        setShowRuby={vi.fn()}
        reportConfig={DEFAULT_REPORT_CONFIG}
        patientTableRef={{ current: null }}
        onOpenPatientInfoSets={vi.fn()}
        docStyle={docStyle}
        onChangeDocStyle={vi.fn()}
        writingSettings={DEFAULT_WRITING_SETTINGS}
        onAddWritingNote={vi.fn()}
        onSaveWritingSettings={vi.fn()}
        onGenerateWritingDraft={vi.fn(async () => ({ ok: true as const, text: '초안' }))}
        onApplyWritingDraft={vi.fn(() => true)}
        onUpdateCase={vi.fn()}
        onRunEdit={vi.fn()}
        onRunReview={vi.fn()}
        onAnswerEditQuestion={vi.fn()}
        onApplyAnswer={vi.fn(() => true)}
        onOpenReportConfig={vi.fn()}
        onOpenEvidence={vi.fn()}
        onParsePatientInfo={vi.fn()}
        onFetchLiveLiterature={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: '원문 보기' })).toBeNull());
    expect(document.querySelector('.a4-flip-stage')).not.toHaveClass('is-flipped');
  });
});
