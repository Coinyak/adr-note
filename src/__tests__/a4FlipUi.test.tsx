import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { A4FlipFrame } from '../components/a4/A4FlipFrame';
import { A4Workspace } from '../components/A4Workspace';
import { useA4Flip } from '../workspace/useA4Flip';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { DEFAULT_UI_SETTINGS } from '../utils/aiEffects';
import { resolveOriginText } from '../utils/a4Origin';

const emrFlipCss = readFileSync('src/styles/emrFlip.css', 'utf8');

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
    expect(stage).toHaveAttribute('data-transition', 'deck');
    const back = await screen.findByRole('region', { name: '원문 · AI 반영 현황' });
    expect(back).toBeInTheDocument();
    expect(within(back).queryByRole('button', { name: /보고서로 돌아가기/ })).toBeNull();
    const toggle = screen.getByRole('button', { name: '보고서로 돌아가기' });
    expect(toggle).toHaveClass('is-back');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(toggle);
    expect(stage).not.toHaveClass('is-flipped');
    expect(screen.queryByRole('region', { name: '원문 · AI 반영 현황' })).toBeNull();
    expect(stage).toHaveAttribute('data-motion', 'to-front');
    fireEvent.animationEnd(stage.querySelector('.a4-flip-face--front') as HTMLElement);
    expect(stage).toHaveAttribute('data-motion', 'idle');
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
      <A4FlipFrame
        rawEmr={nextCase.rawEmr}
        flipped={false}
        onFlipToBack={vi.fn()}
        onFlipToFront={vi.fn()}
        back={<div>뒷면</div>}
      >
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

  test('작성·첨삭·리뷰 단계 모두에서 A4 바깥 상단 정중앙 토글 하나만 표시한다', () => {
    for (const step of [1, 2, 3] as const) {
      const { container, unmount } = renderWorkspace(workspaceCase(), { curStep: step });
      const topbar = container.querySelector('.a4-flip-topbar') as HTMLElement;
      expect(topbar).not.toBeNull();
      expect(topbar.parentElement).toHaveClass('a4-flip-stage');
      expect(topbar.nextElementSibling).toHaveClass('a4-flip-inner');
      expect(within(topbar).getAllByRole('button', { name: '원문 보기' })).toHaveLength(1);
      unmount();
    }
  });

  test('rawEmr이 비어도 첨삭·리뷰 단계에서는 originalDetail을 원문으로 표시한다', () => {
    const preserved = workspaceCase({ rawEmr: '', originalDetail: '보존된 합성 원문' });
    expect(resolveOriginText(preserved, 1)).toBe('');
    expect(resolveOriginText(preserved, 2)).toBe('보존된 합성 원문');
    expect(resolveOriginText(preserved, 3)).toBe('보존된 합성 원문');

    const writeView = renderWorkspace(preserved, { curStep: 1 });
    expect(screen.queryByRole('button', { name: '원문 보기' })).toBeNull();
    writeView.unmount();

    const editView = renderWorkspace(preserved, { curStep: 2 });
    expect(screen.getByRole('button', { name: '원문 보기' })).toBeInTheDocument();
    expect(editView.container.querySelector('.a4-flip-stage')).toHaveClass('has-origin');
  });

  test('선택한 원문 전환 모션을 렌더링하고 단일 토글로 앞뒤를 전환한다', () => {
    const onFlipToBack = vi.fn();
    const onFlipToFront = vi.fn();
    const { container, rerender } = render(
      <A4FlipFrame
        rawEmr="합성 원문"
        flipped={false}
        transition="peel"
        onFlipToBack={onFlipToBack}
        onFlipToFront={onFlipToFront}
        back={<div>뒷면</div>}
      >
        <div>앞면</div>
      </A4FlipFrame>,
    );
    const stage = container.querySelector('.a4-flip-stage') as HTMLElement;
    expect(stage).toHaveAttribute('data-transition', 'peel');
    fireEvent.click(screen.getByRole('button', { name: '원문 보기' }));
    expect(onFlipToBack).toHaveBeenCalledOnce();

    rerender(
      <A4FlipFrame
        rawEmr="합성 원문"
        flipped
        transition="hinge"
        onFlipToBack={onFlipToBack}
        onFlipToFront={onFlipToFront}
        back={<div>뒷면</div>}
      >
        <div>앞면</div>
      </A4FlipFrame>,
    );
    const flippedStage = container.querySelector('.a4-flip-stage') as HTMLElement;
    expect(flippedStage).toHaveAttribute('data-transition', 'hinge');
    expect(flippedStage).toHaveAttribute('data-motion', 'to-back');
    fireEvent.click(screen.getByRole('button', { name: '보고서로 돌아가기' }));
    expect(onFlipToFront).toHaveBeenCalledOnce();

    const { container: workspaceContainer } = renderWorkspace(workspaceCase(), {
      uiSettings: { ...DEFAULT_UI_SETTINGS, originTransition: 'lift' },
    });
    expect(workspaceContainer.querySelector('.a4-flip-stage')).toHaveAttribute('data-transition', 'lift');
  });

  test('peel 전환은 마지막 프레임에서 앞면을 투명하게 정리하고 애니메이션 종료 뒤 idle로 복귀한다', () => {
    const peelEnd = emrFlipCss.match(/@keyframes originPeelUnder\s*\{[\s\S]*?100%\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(peelEnd).toMatch(/opacity:\s*0\s*;/);
    expect(emrFlipCss).not.toContain('rotateY(180deg)');

    const frame = (flipped: boolean) => (
      <A4FlipFrame
        rawEmr="합성 원문"
        flipped={flipped}
        transition="peel"
        onFlipToBack={vi.fn()}
        onFlipToFront={vi.fn()}
        back={<div>뒷면</div>}
      >
        <div>앞면</div>
      </A4FlipFrame>
    );
    const { container, rerender } = render(frame(false));
    rerender(frame(true));
    const stage = container.querySelector('.a4-flip-stage') as HTMLElement;
    const front = container.querySelector('.a4-flip-face--front') as HTMLElement;
    const back = container.querySelector('.a4-flip-face--back') as HTMLElement;
    expect(stage).toHaveAttribute('data-motion', 'to-back');
    fireEvent.animationEnd(front);
    expect(stage).toHaveAttribute('data-motion', 'to-back');
    expect(container.querySelector('[data-testid="a4-origin-back-face"]')).toHaveAttribute('aria-hidden', 'false');
    fireEvent.animationEnd(back);
    expect(stage).toHaveAttribute('data-motion', 'idle');

    rerender(frame(false));
    expect(stage).toHaveAttribute('data-motion', 'to-front');
    expect(screen.queryByText('뒷면')).toBeNull();
    expect(container.querySelector('[data-testid="a4-origin-back-face"]')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.animationEnd(front);
    expect(stage).toHaveAttribute('data-motion', 'idle');
  });
});
