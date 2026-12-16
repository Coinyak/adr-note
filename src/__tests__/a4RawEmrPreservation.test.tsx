import { act, renderHook } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import { applyA4WritingDraft } from '../utils/a4Writing';
import { loadEmrIndexLocal } from '../domain/emrIndex/index';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { useA4DetailCommit, isRawEmrLocked } from '../workspace/useA4DetailCommit';
import {
  preserveChatRawEmr,
  resolveChatEmrSource,
  withPreservedChatEmr,
} from '../workspace/ai/chatEmrPreserve';
import { prepareEmptyA4EditProofread } from '../workspace/ai/chatEmptyA4';
import { stampForRawEmr } from '../workspace/emrIndexSync';
import { makeCase, setup as setupWorkflow } from './support/useAiWorkflowHarness';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('C6 — rawEmr latest typing, debounce indexing, and lock after AI draft', () => {
  test('blank A4 typing keeps updating rawEmr and debounces indexing to the latest text', async () => {
    vi.useFakeTimers();
    const blank = { ...createBlankCase(), id: 'case_raw_typing', dept: '내과', dateSort: '2026-12-16' };
    const { result } = renderHook(() => {
      const [cur, setCur] = useState<AdrCase>(blank);
      const modeRef = useRef<'write' | 'proofread'>('write');
      const { commitDisplayedDetail } = useA4DetailCommit({
        curCase: cur,
        curStep: 1,
        editingDetailModeRef: modeRef,
        onUpdateCase: (updater) => setCur((prev) => updater(prev)),
      });
      return { cur, setCur, modeRef, commitDisplayedDetail };
    });
    act(() => result.current.commitDisplayedDetail('첫'));
    expect(result.current.cur.rawEmr).toBe('첫');
    act(() => result.current.commitDisplayedDetail('첫 글자'));
    expect(result.current.cur.rawEmr).toBe('첫 글자');
    expect(result.current.cur.detail).toBe('첫 글자');
    expect(loadEmrIndexLocal(blank.id)).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await act(async () => { await Promise.resolve(); });
    expect(loadEmrIndexLocal(blank.id)?.source.rawText).toBe('첫 글자');
    expect(result.current.cur.emrSourceId).toBeTruthy();

    const drafted = applyA4WritingDraft(result.current.cur, 'AI 요약 본문');
    expect(drafted.rawEmr).toBe('첫 글자');
    expect(drafted.rawEmrLocked).toBe(true);
    expect(isRawEmrLocked(drafted)).toBe(true);
    act(() => result.current.setCur(drafted));
    act(() => result.current.commitDisplayedDetail('AI 요약 본문 수정'));
    expect(result.current.cur.rawEmr).toBe('첫 글자');
    expect(result.current.cur.detail).toBe('AI 요약 본문 수정');
  });

  test('lock heuristic distinguishes blank/synced originals from AI summaries', () => {
    const blank = createBlankCase();
    expect(isRawEmrLocked({ rawEmr: '', detail: '', rawEmrLocked: undefined })).toBe(false);
    expect(isRawEmrLocked({ rawEmr: '같은 원문', detail: '같은 원문', rawEmrLocked: undefined })).toBe(false);
    expect(isRawEmrLocked({ rawEmr: '원문', detail: '요약본', rawEmrLocked: undefined })).toBe(true);
    expect(isRawEmrLocked(blank)).toBe(false);
  });
});

describe('C6 — chat write / .txt attachment / adopt_emr_write preserve rawEmr and index', () => {
  test('resolveChatEmrSource selects pasted EMR, attached text, and adopt candidate only for empty A4 write', () => {
    const empty = makeCase({ id: 'case_chat_raw', isBlank: true, title: '', detail: '', rawEmr: '' });
    const base = {
      targetCaseId: empty.id, targetCaseSnap: empty, requestText: '', attachedTexts: [] as string[],
      intent: 'report' as const, effectiveScope: 'write', readOnlyRequest: false,
      updateCaseById: vi.fn(),
    };
    const longEmr = [
      '2026-12-01 합성약 A 10mg 투여 후 전신 발진 및 가려움 발생.',
      '2026-12-02 합성약 A 중단 후 증상 호전됨. 추가 처치 없음.',
      '2026-12-03 외래 경과 관찰 중이며 위 EMR 기록을 바탕으로 보고서 초안을 작성해줘.',
    ].join('\n');
    expect(resolveChatEmrSource({ ...base, requestText: longEmr })).toContain('합성약 A 10mg');
    expect(resolveChatEmrSource({ ...base, requestText: '정리해줘', attachedTexts: ['합성 첨부 EMR 원문'] }))
      .toBe('합성 첨부 EMR 원문');
    expect(resolveChatEmrSource({
      ...base, requestText: '채팅 내용으로 초안', options: { choiceId: 'adopt_emr_write', emrCandidateText: '합성 후보 EMR' },
    })).toBe('합성 후보 EMR');
    expect(resolveChatEmrSource({ ...base, requestText: longEmr, effectiveScope: 'edit' })).toBe('');
    expect(resolveChatEmrSource({
      ...base, requestText: longEmr, effectiveScope: 'edit',
      options: { choiceId: 'adopt_emr_edit', emrCandidateText: '합성 후보 EMR' },
    })).toBe('');
    expect(resolveChatEmrSource({
      ...base, targetCaseSnap: { ...empty, detail: '이미 본문' }, requestText: longEmr,
    })).toBe('');
  });

  test('chat write and .txt attachment preserve user EMR in rawEmr with index stamp', async () => {
    const empty = makeCase({ id: 'case_chat_write', isBlank: true, title: '', detail: '', rawEmr: '' });
    const reply = '```adr-update\n' + JSON.stringify({ title: '합성 보고서', detail: 'AI 합성 본문' }) + '\n```';
    const parsed = parseAdrUpdateResponse(reply);
    expect(parsed.ok).toBe(true);
    const updated: AdrCase[] = [];
    const setupCase = () => setupWorkflow({
      curCase: empty,
      curStep: 1,
      chatScope: 'write',
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true as const, data: { reply, providerUsed: 'test', phiMasked: false } },
        parsed,
      })),
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
        updated.push(updater(updated[updated.length - 1] ?? empty));
      }),
    });
    const longEmr = [
      '2026-12-01 합성약 A 10mg 투여 후 전신 발진 및 가려움 발생.',
      '2026-12-02 합성약 A 중단 후 증상 호전됨. 추가 처치 없음.',
      '2026-12-03 외래 경과 관찰 중이며 위 EMR 기록을 바탕으로 보고서 초안을 작성해줘.',
    ].join('\n');
    let harness = setupCase();
    await act(async () => { await harness.result.current.handleSendChat(longEmr, []); });
    let committed = updated[updated.length - 1];
    expect(committed.rawEmr).toContain('합성약 A 10mg');
    expect(committed.rawEmrLocked).toBe(true);
    expect(committed.detail).toBe('AI 합성 본문');
    expect(committed.emrSourceId).toBeTruthy();
    expect(loadEmrIndexLocal(empty.id)?.source.rawText).toContain('합성약 A 10mg');
    harness.unmount();

    updated.length = 0;
    harness = setupCase();
    await act(async () => {
      await harness.result.current.handleSendChat('첨부 EMR로 보고서를 작성해줘', ['파일: note.txt'], [], ['합성 첨부 EMR 원문']);
    });
    committed = updated[updated.length - 1];
    expect(committed.rawEmr).toBe('합성 첨부 EMR 원문');
    expect(committed.rawEmrLocked).toBe(true);
    expect(loadEmrIndexLocal(empty.id)?.source.rawText).toBe('합성 첨부 EMR 원문');
    harness.unmount();

    updated.length = 0;
    const adoptEmpty = makeCase({ id: 'case_chat_adopt_write', isBlank: true, title: '', detail: '', rawEmr: '' });
    harness = setupWorkflow({
      curCase: adoptEmpty,
      curStep: 1,
      chatScope: 'write',
      callAiWithAdrJsonRetry: vi.fn(async () => ({
        live: { ok: true as const, data: { reply, providerUsed: 'test', phiMasked: false } },
        parsed,
      })),
      getCaseById: () => adoptEmpty,
      updateCaseById: vi.fn((_id: string, updater: (prev: AdrCase) => AdrCase) => {
        updated.push(updater(updated[updated.length - 1] ?? adoptEmpty));
      }),
    });
    await act(async () => {
      await harness.result.current.handleSendChat('채팅 EMR로 초안', [], [], [], {
        choiceMessageId: 'choice_adopt', choiceId: 'adopt_emr_write', emrCandidateText: '합성 채팅 EMR 후보 원문',
      });
    });
    committed = updated[updated.length - 1];
    expect(committed.rawEmr).toBe('합성 채팅 EMR 후보 원문');
    expect(committed.rawEmrLocked).toBe(true);
    expect(loadEmrIndexLocal(adoptEmpty.id)?.source.rawText).toBe('합성 채팅 EMR 후보 원문');
  });

  test('preservePastedEmr helper and adopt_emr_edit preserve+index rawEmr', () => {
    const empty = makeCase({ id: 'case_adopt_edit', isBlank: true, title: '', detail: '', rawEmr: '' });
    const stamp = stampForRawEmr(empty.id, '합성 후보 EMR', { primaryDept: '내과', referenceDate: '2026-12-16' });
    const preserved = withPreservedChatEmr(empty, '합성 후보 EMR', stamp);
    expect(preserved.rawEmr).toBe('합성 후보 EMR');
    expect(preserved.rawEmrLocked).toBe(true);
    expect(preserved.emrSourceId).toBe(stamp?.sourceId);
    expect(preserveChatRawEmr({ ...empty, rawEmr: '기존 원문' }, '새 원문').rawEmr).toBe('기존 원문');

    const updateCaseById = vi.fn();
    const result = prepareEmptyA4EditProofread({
      targetCaseId: empty.id,
      targetCaseSnap: empty,
      requestText: '아래 EMR 첨삭해줘.',
      attachedTexts: [],
      attachments: [],
      imagesBase64: [],
      options: { choiceId: 'adopt_emr_edit', emrCandidateText: '합성 채팅 EMR 원문' },
      pendingChoicePayloadsRef: { current: new Map() },
      threadId: 'thread_adopt',
      afterUser: [],
      commitMeta: {},
      commitMessagesToThread: vi.fn(),
      getCaseById: () => empty,
      updateCaseById,
      appendReplyToThread: vi.fn(),
      showToast: vi.fn(),
    });
    expect(result.handled).toBe(false);
    if (!result.handled) {
      expect(result.editSnapshotOverride?.rawEmr).toBe('합성 채팅 EMR 원문');
      expect(result.editSnapshotOverride?.rawEmrLocked).toBe(true);
      expect(result.editSnapshotOverride?.emrSourceId).toBeTruthy();
    }
    expect(updateCaseById).toHaveBeenCalledTimes(1);
    const updater = updateCaseById.mock.calls[0][1] as (prev: AdrCase) => AdrCase;
    const next = updater(empty);
    expect(next.rawEmr).toBe('합성 채팅 EMR 원문');
    expect(next.rawEmrLocked).toBe(true);
    expect(next.emrSourceId).toBeTruthy();
    expect(loadEmrIndexLocal(empty.id)?.source.rawText).toBe('합성 채팅 EMR 원문');
  });
});
