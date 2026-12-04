import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildAiProofreading, buildLocalProofreading } from '../workspace/proofreading';
import { reviewOpenQuestions } from '../workspace/reviewSnapshot';
import { captureReviewSnapshot } from '../workspace/reviewSnapshot';
import { planChatHistory } from '../workspace/chatHistory';
import { prepareChatReport } from '../workspace/chatReport';
import { applyReviewResponse, prepareReviewedCase } from '../workspace/reviewResult';
import { generateWritingDraft, type WritingDraftRequest } from '../workspace/writingDraft';

describe('workflow boundaries', () => {
  test('writing request returns preview without mutating the source', async () => {
    const source = createBlankCase();
    source.detail = '합성 본문';
    const call = vi.fn(async (_request: WritingDraftRequest) => ({ live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: '', phiMasked: false } }, parsed: { ok: true as const, data: { detail: '새 초안' }, cleanReply: '', warnings: [] } }));
    const result = await generateWritingDraft(source.detail, '추가 메모', DEFAULT_WRITING_SETTINGS, source, new AbortController().signal, call);
    expect(result).toEqual({ ok: true, text: '새 초안' });
    expect(source.detail).toBe('합성 본문');
    expect(call.mock.calls[0][0].userPrompt).toContain('추가 메모');
  });

  test('proofreading keeps the original while creating confirm-only detail and table proposals', () => {
    const source = createBlankCase();
    source.detail = '합성 원문';
    const result = buildAiProofreading(source.detail, source, [], { ok: true, data: { revisedDetail: '정리된 본문', title: '새 제목' }, cleanReply: '', warnings: [] });
    expect(result.proposals.some((item) => item.kind === 'detail')).toBe(true);
    expect(source.detail).toBe('합성 원문');
    expect(buildLocalProofreading(source.detail, source, []).fixes.every((fix) => fix.type === 'spell')).toBe(true);
  });

  test('review snapshot detects later edits, proposals and evidence', () => {
    const source = createBlankCase();
    const changed = captureReviewSnapshot(source);
    expect(changed(source)).toBe(false);
    expect(changed({ ...source, editQuestionItems: [{ id: 'q', question: '확인?', options: [], status: 'answered', selectedOption: '예' }] })).toBe(true);
    expect(changed({ ...source, title: '사용자가 변경' })).toBe(true);
    expect(changed({ ...source, evidence: [{ id: 'new' }] as unknown as typeof source.evidence })).toBe(true);
  });

  test('review prepares the updated opinion and leaves structural proposals awaiting confirmation', () => {
    const source = { ...createBlankCase(), detail: '첨삭 본문', originalDetail: '쓰기 원문' };
    const response = applyReviewResponse(source, {
      ok: true,
      data: {
        opinion: '합성 검토의견',
        detail: '모델 본문',
        reportSplit: { reason: '분리 사유', events: [{ term: '발진' }, { term: '오심' }] },
      },
      cleanReply: '',
      warnings: [],
    });
    expect(response.confirmProposals.map(proposal => proposal.kind)).toContain('split');
    const reviewedAt = '2026-12-03T00:00:00Z';
    const final = prepareReviewedCase(response.working, response.confirmProposals, reviewedAt);
    expect(final).toMatchObject({ detail: '첨삭 본문', originalDetail: '쓰기 원문', opinion: '합성 검토의견', lastStep: 3 });
    expect(final.pendingProposals?.find(proposal => proposal.kind === 'split')?.applied).toBe(false);
    expect(prepareReviewedCase(final, response.confirmProposals, reviewedAt).pendingProposals).toEqual(final.pendingProposals);
  });

  test('writing chat response edits the draft without applying clinical report fields', () => {
    const source = { ...createBlankCase(), detail: '기존 본문', opinion: '기존 검토의견' };
    const result = prepareChatReport(source, 'write', {
      ok: true, data: { title: '새 제목', detail: '새 본문', opinion: '모델 검토의견' }, cleanReply: '', warnings: [],
    });
    expect(result.working).toMatchObject({ title: '새 제목', detail: '새 본문', opinion: '기존 검토의견' });
    expect(result.appliedFields).toEqual(['제목', '상세내용']);
  });

  test('chat history forks before edited message and isolates different reports', () => {
    const messages = [
      { id: 'u1', sender: 'user' as const, text: '질문', meta: '' },
      { id: 'a1', sender: 'ai' as const, text: '답', meta: '' },
      { id: 'u2', sender: 'user' as const, text: '수정 대상', meta: '' },
      { id: 'a2', sender: 'ai' as const, text: '이전 답', meta: '' },
    ];
    const thread = { id: 't1', caseId: 'c1', title: '', updatedAt: '', messages };
    expect(planChatHistory(thread, 'c1', 'u2')).toEqual({ kind: 'edited', parentThreadId: 't1', messages: messages.slice(0, 2) });
    expect(planChatHistory(thread, 'c2')).toEqual({ kind: 'new', messages: [] });
    expect(planChatHistory(thread, 'c2', 'u2')).toEqual({ kind: 'invalid-edit' });
  });
});

test('review gate distinguishes open questions from deferred or answered questions', () => {
 const items = [
  { id: 'a', question: '확인?', options: [], status: 'open' as const },
  { id: 'b', question: '보류?', options: [], status: 'deferred' as const },
  { id: 'c', question: '답변?', options: [], status: 'answered' as const },
 ];
 expect(reviewOpenQuestions(items).map(q => q.id)).toEqual(['a']);
});
