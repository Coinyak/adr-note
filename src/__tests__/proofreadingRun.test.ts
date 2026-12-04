import { expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { runProofreading } from '../workspace/proofreadingRun';

test('cancelled proofreading never returns a document patch', async () => {
  const source = createBlankCase(); source.detail = '합성 본문';
  const controller = new AbortController();
  const call = vi.fn(async () => { controller.abort(); return { live: { ok: false as const, offlinePreview: false as const, error: 'cancel' }, parsed: null }; });
  const result = await runProofreading({ snapshot: source, dictionary: [], systemPrompt: '', signal: controller.signal }, call);
  expect(result.patch).toBeUndefined();
  expect(result.meta).toBe('중단됨');
});

test('offline proofreading supplies spelling-only suggestions without applying the source', async () => {
  const source = createBlankCase(); source.detail = '합성 원문';
  const call = vi.fn(async () => ({ live: { ok: false as const, offlinePreview: true as const }, parsed: null }));
  const result = await runProofreading({ snapshot: source, dictionary: [], systemPrompt: '', signal: new AbortController().signal }, call);
  expect(result.offlinePreview).toBe(true);
  expect(result.patch?.fixes.every((fix) => fix.type === 'spell')).toBe(true);
  expect(source.detail).toBe('합성 원문');
});

test('valid response prepares proposals without applying them', async () => {
  const source = createBlankCase(); source.detail = '합성 원문';
  const call = vi.fn(async () => ({ live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: '', phiMasked: false } }, parsed: { ok: true as const, data: { revisedDetail: '정리된 본문', title: '제안 제목' }, warnings: [], cleanReply: '' } }));
  const result = await runProofreading({ snapshot: source, dictionary: [], systemPrompt: 'sys', signal: new AbortController().signal }, call);
  expect(result.patch?.proposals.some((proposal) => proposal.kind === 'detail')).toBe(true);
  expect(result.cards).toBe('always');
  expect(source.detail).toBe('합성 원문');
});

test('malformed response falls back to local suggestions and reports a format error', async () => {
  const source = createBlankCase(); source.detail = '합성 원문';
  const call = vi.fn(async () => ({ live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: '', phiMasked: false } }, parsed: null }));
  const result = await runProofreading({ snapshot: source, dictionary: [], systemPrompt: '', signal: new AbortController().signal }, call);
  expect(result.formatError).toBe(true);
  expect(result.patch?.proposals).toEqual([]);
  expect(result.cards).toBe('none');
});

test('retains question coverage from a partial response', async () => {
  const source = createBlankCase(); source.detail = '합성 원문';
  const call = vi.fn(async () => ({ live: { ok: true as const, data: { reply: '', providerUsed: 'test', modelUsed: '', phiMasked: false } }, parsed: { ok: true as const, data: { questionsStatus: 'partial' as const }, warnings: [], cleanReply: '' } }));
  const result = await runProofreading({ snapshot: source, dictionary: [], systemPrompt: '', signal: new AbortController().signal }, call);
  expect(result.questionsStatus).toBe('partial');
});
