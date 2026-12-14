import { describe, expect, test } from 'vitest';
import { createBlankCase, SAMPLE_CASES } from '../data/seedCases';
import { resolveChatIntent } from '../workspace/ai/chatIntent';
import { formatChatContextBlock, visibleChatAppliedChange, withChatContext } from '../workspace/ai/chatContext';
import { summarizeChatProposalChange } from '../workspace/chatProposals';
import { prepareChatRequestContext } from '../workspace/ai/chatRequestContext';
import type { AdrCase } from '../types/adr';

const structuredContext = {
  selection: {
    caseId: 'synthetic_case', source: 'detail' as const, text: '합성약 A를 중단한 뒤 발진이 호전되었다.', start: 4, end: 28,
    capturedAt: '2026-12-14T00:00:00.000Z',
  },
  lastAppliedChange: {
    actionId: 'apply_2',
    caseId: 'synthetic_case',
    threadId: 'thread_synthetic',
    label: '확인후 → 확인 후',
    summaryBefore: '확인후',
    summaryAfter: '확인 후',
    undoAvailable: true,
    targetFields: ['detail'],
    appliedAt: '2026-12-14T00:01:00.000Z',
  },
  mentionedDrugs: ['합성약 A', '합성약 B', '합성약 C'],
  mentionedConditions: ['신장기능 저하', '간기능 저하'],
  document: {
    title: '합성 보고서', stage: 2 as const, detailLength: 64,
    suspectCount: 3, adrCount: 2, concomCount: 1, reviewStale: false,
  },
};

const cases = [
  ['이거 왜 이렇게 판단했어?', 'explain_reasoning'],
  ['아까 말한 약 말고 그 전에 먹던 약.', 'previous_drug'],
  ['두 번째 것만 적용해줘.', 'apply_ordinal'],
  ['방금 수정한 거 다시 돌려줘.', 'undo_last_change'],
  ['내용은 그대로 두고 읽기 편하게만 해줘.', 'style_only'],
  ['내가 드래그한 부분만 다시 봐줘.', 'selected_scope'],
  ['아까 조건은 이번에는 빼고 해봐.', 'exclude_condition'],
  ['그럼 다른 약 때문일 가능성은?', 'alternative_drug'],
  ['저 문장 너무 AI가 쓴 것 같아.', 'humanize'],
] as const;

describe('Phase 4 structured chat context', () => {
  test.each(cases)('%s is resolved from structured context', (text, action) => {
    const intent = (resolveChatIntent as unknown as (params: unknown) => {
      contextPlan?: { primaryAction?: string; usesSelection?: boolean; usesAppliedChange?: boolean };
    })({
      text,
      chatScope: 'edit',
      detail: SAMPLE_CASES[0].detail,
      options: { structuredContext },
    });
    expect(intent.contextPlan?.primaryAction).toBe(action);
  });

  test('selection is an explicit structured slot when the request scopes the edit', () => {
    const intent = (resolveChatIntent as unknown as (params: unknown) => {
      contextPlan?: { usesSelection?: boolean; editScope?: string };
    })({
      text: '내가 드래그한 부분만 다시 봐줘.',
      chatScope: 'edit',
      detail: SAMPLE_CASES[0].detail,
      options: { structuredContext },
    });
    expect(intent.contextPlan).toMatchObject({ usesSelection: true, editScope: 'selection' });
  });

  test('prompt block carries selection, undo target, entities, and document state', () => {
    const intent = resolveChatIntent({
      text: '방금 수정한 거 다시 돌려줘.',
      chatScope: 'edit',
      detail: SAMPLE_CASES[0].detail,
      options: { structuredContext },
    });
    const block = formatChatContextBlock(structuredContext, intent.contextPlan);
    expect(block).toContain('합성약 A를 중단한 뒤 발진이 호전되었다.');
    expect(block).toContain('확인후 → 확인 후');
    expect(block).toContain('되돌리기 가능: 예');
    expect(block).toContain('신장기능 저하, 간기능 저하');
    expect(block).toContain('의심약 3 · 이상반응 2 · 병용약 1');
  });

  test('recent thread messages are folded into the structured entity state', () => {
    const intent = resolveChatIntent({
      text: '그 약은 언제까지 투여했어?',
      chatScope: 'ask',
      detail: SAMPLE_CASES[0].detail,
      messages: [{
        id: 'm1', sender: 'user', text: '합성약 D 복용 뒤 발진이 발생했어.', meta: '',
      }],
      options: { structuredContext: { mentionedDrugs: [], mentionedConditions: [] } },
    });
    expect(intent.structuredContext.mentionedDrugs).toContain('합성약 D');
  });

  test('selected-range actions keep entities from the allowed thread history', () => {
    const intent = resolveChatIntent({
      text: '내가 드래그한 부분만 다시 봐줘.',
      chatScope: 'edit',
      detail: SAMPLE_CASES[0].detail,
      messages: [{ id: 'm1', sender: 'user', text: '합성약 E 복용 뒤 발진이 발생했어.', meta: '' }],
      options: { structuredContext },
    });
    expect(intent.contextPlan.primaryAction).toBe('selected_scope');
    expect(intent.structuredContext.mentionedDrugs).toContain('합성약 E');
  });

  test('applied change is visible only for the same document and conversation branch', () => {
    const change = {
      actionId: 'apply_1', caseId: 'case_a', threadId: 'thread_a', label: '합성 변경',
      summaryBefore: '이전', summaryAfter: '이후', undoAvailable: true,
      targetFields: ['detail'], appliedAt: '2026-12-14T00:00:00Z',
    };
    expect(visibleChatAppliedChange(change, { caseId: 'case_a', threadId: 'thread_a' })).toBe(change);
    expect(visibleChatAppliedChange(change, { caseId: 'case_b', threadId: 'thread_a' })).toBeUndefined();
    expect(visibleChatAppliedChange(change, { caseId: 'case_a', threadId: 'thread_b' })).toBeUndefined();
    expect(visibleChatAppliedChange(change, { caseId: 'case_a', threadId: 'thread_a', edited: true })).toBeUndefined();
  });

  test('proofreading and review branches can receive the same structured context block', () => {
    const intent = resolveChatIntent({
      text: '방금 수정한 거 다시 돌려줘.',
      chatScope: 'edit',
      detail: SAMPLE_CASES[0].detail,
      options: { structuredContext },
    });
    const prompt = withChatContext('원래 요청', structuredContext, intent.contextPlan);
    expect(prompt).toContain('원래 요청');
    expect(prompt).toContain('[구조화된 대화 맥락]');
    expect(prompt).toContain('확인후 → 확인 후');
  });

  test('applied-change summary keeps only changed fields and never serializes raw EMR, checkpoints, or history', () => {
    const blank = createBlankCase();
    const before = {
      ...blank,
      detail: '원문',
      title: '이전 제목',
      rawEmr: 'RAW_EMR_SECRET_MARKER',
      checkpoints: [{
        id: 'checkpoint_secret', caseId: blank.id, createdAt: '2026-12-14T00:00:00Z',
        label: '이전 복원 지점', reason: 'manual' as const, snapshot: blank,
      }],
      evaluationHistory: [{
        id: 'eval_secret', evaluatedAt: '2026-12-14T00:00:00Z',
        model: { provider: 'rules', model: 'local' },
        ruleSet: { commonRuleIds: [], caseRules: [], profileRuleIds: [] },
        pairs: [], severity: '미평가', opinion: '이전 의견',
      }],
    } as AdrCase;
    const after = {
      ...before,
      detail: '수정된 본문',
      title: '새 제목',
    };
    const summary = summarizeChatProposalChange(
      before,
      after,
      ['detail', 'title', 'rawEmr', 'checkpoints', 'evaluationHistory'],
    );
    expect(summary.targetFields).toEqual(['detail', 'title']);
    expect(summary.summaryBefore).toContain('상세내용: 2자');
    expect(summary.summaryAfter).toContain('상세내용: 6자');
    expect(summary.summaryBefore).toContain('제목: 변경됨');
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('RAW_EMR_SECRET_MARKER');
    expect(serialized).not.toContain('checkpoint_secret');
    expect(serialized).not.toContain('eval_secret');
    expect(serialized).not.toContain('이전 의견');
  });
});


test('fallback change is visible after filtering for a normal same-thread request', () => {
  const curCase = createBlankCase();
  const thread = { id: 'thread_visibility', caseId: curCase.id, title: '합성', updatedAt: '', messages: [] };
  const prepared = prepareChatRequestContext({
    text: '현재 보고서 내용을 세 줄로 요약해줘',
    chatScope: 'write',
    curCase,
    activeThreadId: thread.id,
    selectedThread: thread,
    fallbackAppliedChange: {
      actionId: 'apply_visible', caseId: curCase.id, threadId: thread.id,
      label: '적용한 변경', summaryBefore: '이전', summaryAfter: '이후', undoAvailable: true,
      targetFields: ['detail'], appliedAt: '2026-12-14T00:00:00Z',
    },
  });
  expect(prepared.structuredContext.lastAppliedChange?.label).toBe('적용한 변경');
  const contextBlock = formatChatContextBlock(prepared.structuredContext, prepared.intent.contextPlan);
  expect(contextBlock).toContain('변경 후: 이후');
});

test('visibility filtering happens before intent planning for an edited request', () => {
  const curCase = createBlankCase();
  const thread = { id: 'thread_visibility', caseId: curCase.id, title: '합성', updatedAt: '', messages: [] };
  const prepared = prepareChatRequestContext({
    text: '방금 수정한 거 다시 돌려줘',
    options: {
      editedMessageId: 'message_previous',
      structuredContext: {
        lastAppliedChange: {
          actionId: 'apply_visibility', caseId: curCase.id, threadId: thread.id,
          label: '숨겨질 변경', summaryBefore: '이전', summaryAfter: '이후', undoAvailable: true,
          targetFields: ['detail'], appliedAt: '2026-12-14T00:00:00Z',
        },
        mentionedDrugs: [], mentionedConditions: [],
      },
    },
    chatScope: 'ask',
    curCase,
    activeThreadId: thread.id,
    selectedThread: thread,
  });
  expect(prepared.structuredContext.lastAppliedChange).toBeUndefined();
  expect(prepared.intent.contextPlan.primaryAction).not.toBe('undo_last_change');
});
