import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { callReviewAi } from '../workspace/ai/reviewAiCall';
import { applyParsedReview, prepareReviewedCase } from '../workspace/reviewResult';
import { ConfirmProposalCard } from '../components/rightpanel/ConfirmProposalCard';
import { proposalApplyToast, previewStructuredProposal } from '../workspace/proposalApplyPreview';
import {
  applyAllStructuredProposalsGuarded,
  applyStructuredProposalGuarded,
  guardProposalNumeric,
} from '../workspace/proposalNumericGuard';
import { runBulkApply } from '../workspace/proposalApplyActions';

afterEach(() => cleanup());

function workingCase(rawEmr: string, over: Partial<AdrCase> = {}): AdrCase {
  return {
    ...createBlankCase(),
    id: `case_prop_${Math.random().toString(36).slice(2, 8)}`,
    isBlank: false,
    rawEmr,
    detail: rawEmr,
    ...over,
  };
}

function legacyMock(reply: string) {
  return vi.fn(async () => ({
    live: { ok: true as const, data: { reply, providerUsed: 'synthetic', modelUsed: 'fixed', phiMasked: true } },
    parsed: parseAdrUpdateResponse(reply),
  }));
}

async function reviewAndPrepare(working: AdrCase, data: Record<string, unknown>): Promise<AdrCase> {
  const reply = '```adr-update\n' + JSON.stringify(data) + '\n```';
  const result = await callReviewAi({
    working,
    userPrompt: '리뷰해 주세요.',
    reportConfig: DEFAULT_REPORT_CONFIG,
    caseRules: [],
    policy: 'clinical',
    userRefs: [],
    pathBCases: [],
    evidence: [],
    confirmedAnswers: [],
    llmConfig: {
      provider: 'openAiApi', model: 'fixed', ollamaLocalUrl: '', ollamaCloudUrl: '', customBaseUrl: '',
      maskPhiForCloud: true, confirmPhiBeforeSend: false, enabledProviders: [], visibleModels: {}, reasoningEffort: 'auto',
    },
    providerStatuses: [],
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    onAttempt: () => undefined,
    callAiWithAdrJsonRetry: legacyMock(reply) as never,
  });
  expect(result.parsed?.ok).toBe(true);
  if (!result.parsed?.ok) throw new Error('parse failed');
  const applied = applyParsedReview({
    working,
    parsed: result.parsed,
    sourceDetail: working.detail,
    sourceRawEmr: working.rawEmr,
    reportProgress: () => undefined,
  });
  return prepareReviewedCase(applied.working, applied.confirmProposals, `2026-12-21T00:00:00.${Math.floor(Math.random() * 1000)}Z`);
}

const rawAnc = '2026-12-01 ANC 420/µL 확인. 합성약 A 10mg 투여 후 발진.';

describe('R07 — 재리뷰 중복 처리와 후보 이력', () => {
  test('거절한 의견 후보와 다른 새 후보는 정확히 한 번 보이고, 같은 미처리·거절 후보는 반복하지 않는다', async () => {
    const base = workingCase(rawAnc);
    const first = await reviewAndPrepare(base, { opinion: '발진은 ANC 240/µL로 확인되었습니다.' });
    const firstProposal = first.pendingProposals?.find((item) => item.kind === 'opinion' && item.id.startsWith('sp_numeric_opinion'));
    expect(firstProposal).toBeTruthy();
    if (!firstProposal) return;
    const rejected: AdrCase = {
      ...first,
      pendingProposals: first.pendingProposals!.map((item) =>
        item.id === firstProposal.id ? { ...item, rejected: true } : item),
    };

    const second = await reviewAndPrepare(rejected, { opinion: '발진은 ANC 300/µL로 확인되었습니다.' });
    const secondOpinions = (second.pendingProposals || []).filter((item) =>
      item.kind === 'opinion' && item.id.startsWith('sp_numeric_opinion') && !item.rejected);
    expect(secondOpinions).toHaveLength(1);
    expect(String(secondOpinions[0].payload.opinion)).toContain('300');

    // 같은 미처리 후보의 재전달은 중복 제거한다.
    const redelivered = await reviewAndPrepare(second, { opinion: '발진은 ANC 300/µL로 확인되었습니다.' });
    expect((redelivered.pendingProposals || []).filter((item) =>
      item.kind === 'opinion' && item.id.startsWith('sp_numeric_opinion') && !item.rejected)).toHaveLength(1);

    // 새 근거 없는 동일 거절 후보는 다시 강요하지 않는다.
    const repeatedRejected = await reviewAndPrepare(second, { opinion: '발진은 ANC 240/µL로 확인되었습니다.' });
    expect((repeatedRejected.pendingProposals || []).filter((item) =>
      item.kind === 'opinion' && item.id.startsWith('sp_numeric_opinion') && !item.rejected
      && String(item.payload.opinion).includes('240'))).toHaveLength(0);

    const reopened = JSON.parse(JSON.stringify(second)) as AdrCase;
    expect(reopened.pendingProposals?.filter((item) => item.kind === 'opinion' && !item.rejected)).toHaveLength(1);
    expect(reopened.pendingProposals?.some((item) => item.rejected)).toBe(true);
  });

  test('표·상세내용 후보도 내용·근거가 다르면 새 카드를 만들고 같은 후보는 중복하지 않는다', async () => {
    const base = workingCase(rawAnc);
    const table1 = await reviewAndPrepare(base, {
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 240/µL', outcome: '회복됨', sae: '비중대', action: '' }],
    });
    const tableCard1 = table1.pendingProposals?.find((item) => item.kind === 'adr' && item.id.startsWith('sp_numeric_adr'));
    expect(tableCard1).toBeTruthy();
    if (!tableCard1) return;
    const tableRejected: AdrCase = {
      ...table1,
      pendingProposals: table1.pendingProposals!.map((item) => item.id === tableCard1.id ? { ...item, rejected: true } : item),
    };
    const table2 = await reviewAndPrepare(tableRejected, {
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 300/µL', outcome: '회복됨', sae: '비중대', action: '' }],
    });
    const pendingTable = (table2.pendingProposals || []).filter((item) => item.kind === 'adr' && item.id.startsWith('sp_numeric_adr') && !item.rejected);
    expect(pendingTable).toHaveLength(1);
    expect(JSON.stringify(pendingTable[0].payload)).toContain('300');
    const tableAgain = await reviewAndPrepare(table2, {
      adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 300/µL', outcome: '회복됨', sae: '비중대', action: '' }],
    });
    expect((tableAgain.pendingProposals || []).filter((item) => item.kind === 'adr' && item.id.startsWith('sp_numeric_adr') && !item.rejected)).toHaveLength(1);

    const detailBase = workingCase(rawAnc);
    const detail1 = await reviewAndPrepare(detailBase, { revisedDetail: '합성약 A 투여 후 발진. ANC 240/µL 확인.' });
    const detailCard = detail1.pendingProposals?.find((item) => item.id.startsWith('sp_numeric_detail'));
    expect(detailCard).toBeTruthy();
    if (!detailCard) return;
    const detailRejected: AdrCase = {
      ...detail1,
      pendingProposals: detail1.pendingProposals!.map((item) => item.id === detailCard.id ? { ...item, rejected: true } : item),
    };
    const detail2 = await reviewAndPrepare(detailRejected, { revisedDetail: '합성약 A 투여 후 발진. ANC 300/µL 확인.' });
    const pendingDetail = (detail2.pendingProposals || []).filter((item) => item.id.startsWith('sp_numeric_detail') && !item.rejected);
    expect(pendingDetail).toHaveLength(1);
    expect(String(pendingDetail[0].payload.revisedDetail)).toContain('300');
    const detailAgain = await reviewAndPrepare(detail2, { revisedDetail: '합성약 A 투여 후 발진. ANC 300/µL 확인.' });
    expect((detailAgain.pendingProposals || []).filter((item) => item.id.startsWith('sp_numeric_detail') && !item.rejected)).toHaveLength(1);
  });
});

describe('R06 — 보류 카드·미리보기·정정·알림·일괄 집계', () => {
  const blockedOpinion: StructuredProposal = {
    id: 'sp_numeric_opinion_1',
    kind: 'opinion',
    label: '수치·날짜 보류 확인 (검토의견 제안)',
    summary: '원문과 다른 수치·날짜가 포함된 검토의견 제안을 보류했습니다.',
    payload: { opinion: '발진은 ANC 240/µL로 확인되었습니다.' },
    applied: false,
    confirmOnly: true,
    blocked: true,
    warning: '수치·날짜 근거가 원문과 달라 검토의견 제안을 보류했습니다.',
  };

  test('의견 보류 카드는 표 전용 도움말 없이 미리보기·대조·정정·거부·재검증을 제공한다', () => {
    const onApply = vi.fn();
    const onReject = vi.fn();
    render(
      <ConfirmProposalCard
        proposal={blockedOpinion}
        currentText="기존 검토의견 ANC 420/µL"
        onApplyProposal={onApply}
        onRejectProposal={onReject}
      />,
    );
    expect(screen.queryByText(/현재 표는 유지/)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/현재 표는 유지/)).not.toBeInTheDocument();
    expect(screen.getByText(/기존 검토의견/)).toBeInTheDocument();
    expect(screen.getByDisplayValue(/ANC 240/)).toBeInTheDocument();
    const applyButton = screen.getByRole('button', { name: '의견 적용' });
    expect(applyButton).toBeDisabled();
    expect(screen.getByText(/수정하거나 거부/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/검토의견 후보/), { target: { value: '발진은 ANC 420/µL로 확인되었습니다.' } });
    expect(applyButton).toBeEnabled();
    fireEvent.click(applyButton);
    expect(onApply).toHaveBeenCalledWith('sp_numeric_opinion_1', { opinion: '발진은 ANC 420/µL로 확인되었습니다.' });
    fireEvent.click(screen.getByRole('button', { name: '거부' }));
    expect(onReject).toHaveBeenCalledWith('sp_numeric_opinion_1');
  });

  test('상세내용 보류 카드는 현재 본문과 대조하고 적용 불가 사유를 표시하며 수정 후 재검증한다', () => {
    const onApply = vi.fn();
    const detailProposal: StructuredProposal = {
      id: 'sp_numeric_detail_1',
      kind: 'detail',
      label: '수치·날짜 보류 확인 (상세내용 제안)',
      summary: '원문과 다른 수치·날짜가 포함된 상세내용 제안을 보류했습니다.',
      payload: { revisedDetail: '합성약 A 투여 후 발진. ANC 240/µL 확인.' },
      applied: false,
      confirmOnly: true,
      blocked: true,
      warning: '수치·날짜 근거가 원문과 달라 상세내용 제안을 보류했습니다.',
    };
    render(
      <ConfirmProposalCard
        proposal={detailProposal}
        currentText="합성약 A 투여 후 발진. ANC 420/µL 확인."
        onApplyProposal={onApply}
        onRejectProposal={() => undefined}
      />,
    );
    expect(screen.getByText('합성약 A 투여 후 발진. ANC 420/µL 확인.')).toBeInTheDocument();
    const applyButton = screen.getByRole('button', { name: '정리본 적용' });
    expect(applyButton).toBeDisabled();
    expect(screen.getByText(/수치·날짜 근거가 원문과 달라/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/상세내용 후보/), { target: { value: '합성약 A 투여 후 발진. ANC 420/µL 확인.' } });
    expect(applyButton).toBeEnabled();
    fireEvent.click(applyButton);
    expect(onApply).toHaveBeenCalledWith('sp_numeric_detail_1', { revisedDetail: '합성약 A 투여 후 발진. ANC 420/µL 확인.' });
  });

  test('적용 불가 후보는 성공 알림을 내지 않고 표 보류 확인은 사용자 편집을 유지한다', () => {
    const blockedDetail = { ...blockedOpinion, id: 'sp_numeric_detail_2', kind: 'detail' as const, payload: { revisedDetail: 'ANC 240/µL' } };
    const preview = previewStructuredProposal(workingCase(rawAnc, { pendingProposals: [blockedDetail] }), blockedDetail.id);
    expect(preview.applied).toBe(false);
    const toast = proposalApplyToast(preview);
    expect(toast).toContain('보류');
    expect(toast).not.toContain('반영했습니다');
    const whitespaceOnly = previewStructuredProposal(
      workingCase(rawAnc, { pendingProposals: [blockedOpinion] }),
      blockedOpinion.id,
      { opinion: '발진은 ANC 240/µL로 확인되었습니다. ' },
    );
    expect(whitespaceOnly.applied).toBe(false);
    expect(whitespaceOnly.blocked).toBe(true);

    const tableHold: StructuredProposal = {
      id: 'sp_numeric_adr_2',
      kind: 'adr',
      label: '수치·함량 보류 확인 (이상반응 표)',
      summary: '발진 · timeNote',
      payload: { adrRows: [{ term: '발진', startDate: '2026-12-01', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }] },
      applied: false,
      confirmOnly: true,
      warning: '원문과 다른 수치·함량·날짜가 있어 해당 필드를 비우거나 기존 값으로 되돌렸습니다.',
    };
    const edited = workingCase(rawAnc, {
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: 'ANC 420/µL 사용자 확정', outcome: '회복중', sae: '비중대', action: '' }],
      pendingProposals: [tableHold],
    });
    const appliedTable = applyStructuredProposalGuarded(edited, tableHold);
    expect(appliedTable.adrRows[0].timeNote).toBe('ANC 420/µL 사용자 확정');
    expect(appliedTable.adrRows[0].outcome).toBe('회복중');
    expect(appliedTable.pendingProposals?.[0].applied).toBe(true);
    expect(applyAllStructuredProposalsGuarded(edited).adrRows[0].timeNote).toBe('ANC 420/µL 사용자 확정');
  });

  test('일괄 적용은 확인 전용을 제외하고 최종 상태의 반영·부분 반영·미반영·보류 건수와 알림을 계산한다', () => {
    const confirmOnly: StructuredProposal = {
      id: 'sp_numeric_adr_3', kind: 'adr', label: '수치 보류', summary: '발진', payload: {}, applied: false, confirmOnly: true,
    };
    const goodTitle: StructuredProposal = {
      id: 'sp_title_1', kind: 'title', label: '제목', summary: '정리 제목', payload: { title: '정리 제목' }, applied: false,
    };
    const blockedOpinionProp: StructuredProposal = {
      id: 'sp_opinion_bad', kind: 'opinion', label: '의견', summary: '의견', payload: { opinion: 'ANC 240/µL 확인.' }, applied: false,
    };
    const partialCase = workingCase(rawAnc, {
      detail: '합성약 A 10mg 투여 후 발진.',
      fixes: [
        { id: 'f_ok', offset: 0, orig: '발진', sugg: '피부 발진', type: 'spell', typeLabel: '문체', desc: '합성', applied: false, dictAdded: false, appliedTo: null },
        { id: 'f_missing', offset: 0, orig: '없는문장', sugg: '수정', type: 'spell', typeLabel: '문체', desc: '합성', applied: false, dictAdded: false, appliedTo: null },
      ],
      pendingProposals: [confirmOnly, goodTitle, blockedOpinionProp],
    });
    const partial = runBulkApply(partialCase);
    expect(partial.summary).toMatchObject({
      attempted: 4,
      applied: 2,
      held: 1,
      notApplied: 1,
      confirmOnlyExcluded: 1,
    });
    expect(partial.summary.message).toContain('부분 반영');
    expect(partial.summary.message).toContain('반영 2건');
    expect(partial.summary.message).toContain('보류 1건');
    expect(partial.summary.message).toContain('미반영 1건');
    expect(partial.case.pendingProposals?.find((item) => item.id === confirmOnly.id)?.applied).toBe(false);
    expect(partial.case.title).toBe('정리 제목');

    const allCase = workingCase(rawAnc, {
      detail: '합성약 A 10mg 투여 후 발진.',
      pendingProposals: [goodTitle],
    });
    const all = runBulkApply(allCase);
    expect(all.summary).toMatchObject({ attempted: 1, applied: 1, held: 0, notApplied: 0 });
    expect(all.summary.message).toContain('모두 적용');
    expect(guardProposalNumeric(partialCase, blockedOpinionProp).blocked).toBe(true);
  });
});
