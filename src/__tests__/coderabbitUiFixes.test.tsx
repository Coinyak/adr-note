import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { EmrIndexDocument, EmrSpanSearchHit } from '../types/emrIndex';
import type { ReviewVerificationSummary } from '../workspace/ai/reviewVerification';

const emrMocks = vi.hoisted(() => ({
  indexEmrSafe: vi.fn(),
  loadEmrIndexSafe: vi.fn(),
  searchEmrSpansSafe: vi.fn(async () => []),
  updateEmrSpanPoolSafe: vi.fn(),
}));
const repullMocks = vi.hoisted(() => ({
  promoteRepulledSpan: vi.fn(),
}));
vi.mock('../services/tauri/emr', () => emrMocks);
vi.mock('../workspace/ai/emrRepull', () => repullMocks);

import { A4FlipFrame } from '../components/a4/A4FlipFrame';
import { EmrOriginBackFace } from '../components/emr/EmrOriginBackFace';
import { VerificationSummaryCard } from '../components/rightpanel/VerificationSummaryCard';
import { indexEmrLocal } from '../domain/emrIndex/index';
import { useEmrRepullUi } from '../workspace/useEmrRepullUi';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeDoc(caseId: string, rawText: string): EmrIndexDocument {
  const indexed = indexEmrLocal(rawText, caseId, { primaryDept: '내과', referenceDate: '2026-12-16' });
  return {
    ...indexed,
    curation: indexed.curation.map((item, index) => (
      index === 0 ? { ...item, pool: 'folded', reasonCode: 'USER_FOLD', reasonLabel: '사용자 접기' } : item
    )),
  };
}

describe('CodeRabbit UI fixes (synthetic)', () => {
  test('뒤집힌 앞면은 inert로 Tab 탐색에서 제외하고 전환 시 포커스를 옮긴다', () => {
    const back = <button type="button">뒤 내용</button>;
    const front = <button type="button">앞 내용</button>;
    const { container, rerender } = render(
      <A4FlipFrame rawEmr="합성 원문" flipped={false} onFlipToBack={vi.fn()} onFlipToFront={vi.fn()} back={back}>
        {front}
      </A4FlipFrame>,
    );
    const frontFace = container.querySelector('.a4-flip-face--front') as HTMLElement;
    const backFace = container.querySelector('[data-testid="a4-origin-back-face"]') as HTMLElement;
    expect(frontFace.hasAttribute('inert')).toBe(false);
    expect(backFace.hasAttribute('inert')).toBe(true);

    rerender(
      <A4FlipFrame rawEmr="합성 원문" flipped onFlipToBack={vi.fn()} onFlipToFront={vi.fn()} back={back}>
        {front}
      </A4FlipFrame>,
    );
    expect(frontFace.hasAttribute('inert')).toBe(true);
    expect(backFace.hasAttribute('inert')).toBe(false);
    expect(screen.getByRole('button', { name: '뒤 내용' })).toHaveFocus();

    rerender(
      <A4FlipFrame rawEmr="합성 원문" flipped={false} onFlipToBack={vi.fn()} onFlipToFront={vi.fn()} back={back}>
        {front}
      </A4FlipFrame>,
    );
    expect(frontFace.hasAttribute('inert')).toBe(false);
    expect(screen.getByRole('button', { name: '원문 보기' })).toHaveFocus();
  });

  test('원문 뒷면은 showInlineBack을 켠 단독 사용에서만 내부 돌아가기 버튼을 표시한다', () => {
    const onBack = vi.fn();
    render(<EmrOriginBackFace caseId="case_back_solo" rawText="합성 원문" showInlineBack onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: '보고서로 돌아가기' }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  test('검증 요약의 등급 충돌 항목은 약물과 이상반응을 함께 표시한다', () => {
    const summary: ReviewVerificationSummary = {
      caseId: 'case_ui', source: 'single', violations: [], comparisonCards: [], questions: [],
      repullHits: [], blockedRowKeys: [],
      causalityConflicts: [{
        pairKey: '합성약 A::발진', term: '발진', drug: '합성약 A', field: 'who',
        found: 'Certain', expected: 'Possible (가능함)', sentence: '문장', reason: '불일치', applied: false,
      }],
    };
    render(<VerificationSummaryCard summary={summary} />);
    expect(screen.getByText('합성약 A — 발진')).toBeInTheDocument();
  });

  test('원문 뒷면은 400개 이후 항목을 더 볼 수 있고 문서 전환 뒤 이전 편입 완료를 무시한다', async () => {
    const rawA = 'Zocor 20mg tab* (simvastatin) 1 tab [P.O] 1일 1회\n';
    const rawB = '합성약 B 10mg tab [P.O] 1일 1회\n';
    const docA = makeDoc('case_back_a', rawA);
    const docB = makeDoc('case_back_b', rawB);
    let resolveUpdate: (() => void) | null = null;
    emrMocks.updateEmrSpanPoolSafe.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveUpdate = resolve;
    }));
    const { rerender } = render(
      <EmrOriginBackFace caseId="case_back_a" rawText={rawA} doc={docA} />,
    );
    expect(screen.queryByRole('button', { name: /보고서로 돌아가기/ })).toBeNull();
    const row = await screen.findByRole('button', { name: /원문 항목:/ });
    fireEvent.click(row);
    fireEvent.click(screen.getByRole('button', { name: '보고서에 포함' }));
    expect(emrMocks.updateEmrSpanPoolSafe).toHaveBeenCalledWith(
      'case_back_a', docA.source.sourceId, docA.spans[0].spanId, 'active', 'USER_PROMOTE', '사용자 보고서 편입', 'user',
    );
    rerender(<EmrOriginBackFace caseId="case_back_b" rawText={rawB} doc={docB} />);
    await act(async () => {
      resolveUpdate?.();
      await Promise.resolve();
    });
    expect(screen.queryByText('원문을 보고서에 포함했습니다.')).toBeNull();
    expect(screen.getByRole('region', { name: '원문 · AI 반영 현황' })).toBeInTheDocument();

    const manySpans = Array.from({ length: 405 }, (_, index) => ({
      spanId: `S${index + 1}`, seq: index + 1, rawExcerpt: `합성 원문 항목 ${index + 1}`, nodeLevel: 0,
      docType: 'note', sectionKind: 'note', sourceId: 'src_many', caseId: 'case_many',
      charStart: index, charEnd: index + 1, lineStart: index + 1, lineEnd: index + 1,
    }));
    const manyDoc = {
      source: { caseId: 'case_many', sourceId: 'src_many', rawText: '합성 원문' },
      spans: manySpans,
      annotations: manySpans.map((span) => ({
        sourceId: 'src_many', spanId: span.spanId, polarity: 'affirmed', temporality: 'current',
        adminStatus: 'unknown', experiencer: 'patient', entities: [], riskSignals: [],
      })),
      curation: manySpans.map((span) => ({
        sourceId: 'src_many', spanId: span.spanId, pool: 'active', reasonCode: 'ACTIVE', reasonLabel: '핵심',
      })),
      stats: {},
      pageIndex: [],
    } as unknown as EmrIndexDocument;
    cleanup();
    render(<EmrOriginBackFace caseId="case_many" rawText="합성 원문" doc={manyDoc} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(400);
    fireEvent.click(screen.getByRole('button', { name: '원문 항목 더 보기' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(405);
  });

  test('문서 전환 뒤 이전 재조회 편입 완료는 토스트와 버전을 갱신하지 않는다', async () => {
    let resolvePromote: ((value: EmrIndexDocument) => void) | null = null;
    repullMocks.promoteRepulledSpan.mockImplementationOnce(() => new Promise<EmrIndexDocument>((resolve) => {
      resolvePromote = resolve;
    }));
    const showToast = vi.fn();
    const hit = { span: { spanId: 'S0001' } } as unknown as EmrSpanSearchHit;
    const hook = renderHook(
      ({ caseId }: { caseId: string }) => useEmrRepullUi({ caseId, showToast }),
      { initialProps: { caseId: 'case_a' } },
    );
    act(() => { void hook.result.current.promoteRepulledSpan(hit); });
    hook.rerender({ caseId: 'case_b' });
    await act(async () => {
      resolvePromote?.({} as EmrIndexDocument);
      await Promise.resolve();
    });
    expect(showToast).not.toHaveBeenCalled();
    expect(hook.result.current.docVersion).toBe(0);
  });
});
