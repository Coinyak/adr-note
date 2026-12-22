import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import type { AdrCase, StructuredProposal } from '../types/adr';
import { applyBulkProposals } from '../workspace/proposalApplyActions';
import { applyParsedReview } from '../workspace/reviewResult';

const adrRow = (outcome: string) => ({ term: '발진', meddra: '', startDate: '', endDate: '', timeNote: '', outcome, sae: '비중대', action: '' });
const caseWith = (over: Partial<AdrCase>): AdrCase => ({
  ...createBlankCase(), id: 'numeric_followup', isBlank: false,
  rawEmr: '합성약 A 투여 후 발진 발생.', detail: '합성약 A 투여 후 발진 발생.', ...over,
});
const review = (working: AdrCase, data: Record<string, unknown>) => {
  const parsed = parseAdrUpdateResponse(`\`\`\`adr-update\n${JSON.stringify(data)}\n\`\`\``);
  if (!parsed.ok) throw new Error('parse failed');
  return applyParsedReview({
    working, parsed, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined,
  });
};

describe('재리뷰는 남아 있는 수치 보류 카드만 사용자 편집의 비교 기준으로 쓴다', () => {
  const outcomeAfter = (proposal: Partial<StructuredProposal>) => {
    const pending = {
      id: 'sp_adr_chat_1', kind: 'adr', label: '', summary: '', applied: false,
      payload: { adrRows: [adrRow('알 수 없음')] }, ...proposal,
    } as StructuredProposal;
    const working = caseWith({ adrRows: [adrRow('회복됨')], pendingProposals: [pending] });
    return review(working, { adrRows: [adrRow('회복중')] }).working.adrRows[0].outcome;
  };

  test('채팅의 일반 표 제안이나 처리한 카드는 새 리뷰 결과를 막지 않는다', () => {
    expect(outcomeAfter({})).toBe('회복중');
    expect(outcomeAfter({ id: 'sp_numeric_adr_1', applied: true })).toBe('회복중');
    expect(outcomeAfter({ id: 'sp_numeric_adr_1', rejected: true })).toBe('회복중');
  });

  test('남아 있는 수치 보류 카드가 있으면 보류 뒤 사용자가 고친 값을 지킨다', () => {
    expect(outcomeAfter({ id: 'sp_numeric_adr_1' })).toBe('회복됨');
  });
});

test('환자 항목이 모두 근거 없는 수치여도 받은 응답 객체는 바꾸지 않는다', () => {
  const working = caseWith({});
  const parsed = parseAdrUpdateResponse('```adr-update\n{"opinion":"발진이 발생하였다."}\n```');
  if (!parsed.ok) throw new Error('parse failed');
  const data = { ...parsed.data, patient: { weight: '70' } as typeof parsed.data.patient };
  applyParsedReview({
    working, parsed: { ...parsed, data }, sourceDetail: working.detail, sourceRawEmr: working.rawEmr, reportProgress: () => undefined,
  });
  expect(data.patient).toEqual({ weight: '70' });
});

describe('일괄 적용은 실제로 바뀐 것이 있을 때만 되돌리기 기록을 남긴다', () => {
  const run = (current: AdrCase) => {
    const deps = { current, createCheckpoint: vi.fn(), update: vi.fn(), showToast: vi.fn() };
    applyBulkProposals(deps);
    return deps;
  };
  const opinion = (text: string) => ({
    id: 'sp_opinion_1', kind: 'opinion', label: '', summary: '', payload: { opinion: text }, applied: false,
  } as StructuredProposal);

  test('모두 보류되면 체크포인트와 Undo 없이 보류 상태와 안내만 남긴다', () => {
    const deps = run(caseWith({ pendingProposals: [opinion('ANC 240/µL로 감소하였다.')], rawEmr: 'ANC 420/µL 확인.', detail: 'ANC 420/µL 확인.' }));
    expect(deps.createCheckpoint).not.toHaveBeenCalled();
    expect(deps.update).toHaveBeenCalledWith(expect.any(Function), false);
    expect(deps.showToast.mock.calls[0][0]).toContain('보류 1건');
  });

  test('하나라도 반영되면 기록을 남긴다', () => {
    const deps = run(caseWith({ pendingProposals: [opinion('합성약 A 투여 후 발진이 발생하였다.')] }));
    expect(deps.createCheckpoint).toHaveBeenCalledOnce();
    expect(deps.update).toHaveBeenCalledWith(expect.any(Function), true);
  });
});
