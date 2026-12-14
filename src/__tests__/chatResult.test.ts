import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { ChatScope } from '../types/adr';
import { shouldRetryEmptyDetail } from '../workspace/ai/chatResult';
import { prepareChatReport } from '../workspace/chatReport';
import { prepareReviewedCase } from '../workspace/reviewResult';

describe('chat result application', () => {
  test('retries only a write request whose response has no detail', () => {
    expect(shouldRetryEmptyDetail({
      scope: 'write',
      forceLongPasteWrite: false,
      prompt: '보고서를 작성해줘',
      text: '보고서를 작성해줘',
      detail: '',
    })).toBe(true);
    expect(shouldRetryEmptyDetail({
      scope: 'review',
      forceLongPasteWrite: false,
      prompt: '보고서를 작성해줘',
      text: '보고서를 작성해줘',
      detail: '',
    })).toBe(false);
    expect(shouldRetryEmptyDetail({
      scope: 'write',
      forceLongPasteWrite: false,
      prompt: '안녕',
      text: '안녕',
      detail: '이미 반영된 본문',
    })).toBe(false);
  });

  test('derives the empty-detail retry from the one write-request rule', () => {
    const base = { scope: 'write' as const, forceLongPasteWrite: false, prompt: '보고서를 작성해줘', text: '보고서를 작성해줘' };
    const retry = (over: Partial<{
      scope: ChatScope;
      forceLongPasteWrite: boolean;
      prompt: string;
      text: string;
      detail: string;
    }> = {}) => shouldRetryEmptyDetail({ ...base, detail: '', ...over });
    expect(retry()).toBe(true);
    expect(retry({ detail: '반영된 본문' })).toBe(false);
    expect(retry({ scope: 'review' })).toBe(false);
    expect(retry({ text: '안녕', prompt: '안녕' })).toBe(false);
    expect(retry({ forceLongPasteWrite: true, text: '안녕', prompt: '안녕' })).toBe(true);
    expect(retry({ text: '안녕', prompt: '가'.repeat(300) })).toBe(true);
  });

  test('prepares write drafts without touching causality/timeline while review builds timeline', () => {
    const source = {
      ...createBlankCase(),
      suspectRows: [{
        drug: '합성약 A',
        kpicQuery: '',
        dose: '10mg',
        doseNote: '',
        freq: '1',
        interval: '1',
        startDate: '2026-11-01',
        endDate: '',
        indication: '',
        meddraCode: '',
        action: '',
        rechallenge: '',
        lot: '',
      }],
    };
    const written = prepareChatReport(source, {
      ok: true,
      data: { title: '합성 제목', detail: '합성 초안', opinion: '무시될 의견' },
      cleanReply: '',
      warnings: [],
    });
    expect(written.working.evalSummary).toBe(source.evalSummary);
    expect(written.working.timeline).toBe(source.timeline);
    expect(written.working.opinion).toBe(source.opinion);

    const reviewed = prepareReviewedCase(source, [], '2026-12-03T00:00:00Z', '2026-12-03');
    expect(reviewed.timeline).toHaveLength(1);
    expect(reviewed.timeline[0]?.label).toBe('합성약 A');
  });
});
