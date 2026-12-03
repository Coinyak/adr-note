import { describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { buildAiProofreading, buildLocalProofreading } from '../workspace/proofreading';
import { captureReviewSnapshot } from '../workspace/reviewSnapshot';
import { planChatHistory } from '../workspace/chatHistory';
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
    expect(changed({ ...source, title: '사용자가 변경' })).toBe(true);
    expect(changed({ ...source, evidence: [{ id: 'new' }] as unknown as typeof source.evidence })).toBe(true);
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

