import { describe, expect, test } from 'vitest';
import { SAMPLE_CASES } from '../data/seedCases';
import { resolveChatIntent } from '../workspace/ai/chatIntent';
import { formatChatContextBlock } from '../workspace/ai/chatContext';

const structuredContext = {
  selection: {
    caseId: 'synthetic_case', source: 'detail' as const, text: '합성약 A를 중단한 뒤 발진이 호전되었다.', start: 4, end: 28,
    capturedAt: '2026-12-14T00:00:00.000Z',
  },
  lastAppliedChange: {
    actionId: 'apply_2',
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
});
