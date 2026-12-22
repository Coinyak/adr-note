import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { ChatMessage } from '../types/adr';
import { hasClinicalAnalysisIntent, parseChatRuleCommand } from '../domain/chatActions';
import { reconcileOpinionCausality } from '../domain/evalChecklist';
import { classifyChatIntent } from '../utils/chatPrompt';
import { planChatContext } from '../workspace/ai/chatContext';
import { buildChatWindow, formatRecentHistory } from '../workspace/ai/chatHistoryWindow';
import { formatMeddraVerificationNote, verifyMeddraCodesInReply } from '../workspace/meddraLookup';

describe('채팅 맥락·이력 윈도우', () => {
  test('영단어 일반 명사는 약물로 추출하지 않고 실제 약물명만 남긴다', () => {
    const context = planChatContext({
      text: 'Summary please. Aspirin 부작용과 Possible 등급을 알려줘.',
      context: { mentionedDrugs: [], mentionedConditions: [] },
    });
    expect(context.mentionedDrugs).toEqual(['Aspirin']);
    expect(context.mentionedDrugs).not.toContain('Summary');
    expect(context.mentionedDrugs).not.toContain('Possible');
  });

  test('짧은 후속 지시는 casual로 떨어지지 않는다', () => {
    expect(classifyChatIntent('응')).toBe('casual');
    expect(classifyChatIntent('그거 두 번째로 해줘')).toBe('question');
    expect(classifyChatIntent('아까 그 부분 다시 보여줘')).toBe('question');
  });

  test('이력이 있는 스레드에서는 짧은 후속 발화가 casual로 떨어지지 않는다', () => {
    for (const text of ['좀 더 자세히', '이어서', '더 짧게', '영어로', '근거는']) {
      expect(classifyChatIntent(text, [], { hasHistory: true })).toBe('question');
      expect(classifyChatIntent(text, [])).toBe('casual');
    }
    // 순수 인사·잡담은 이력이 있어도 casual을 유지한다.
    expect(classifyChatIntent('안녕', [], { hasHistory: true })).toBe('casual');
    expect(classifyChatIntent('응', [], { hasHistory: true })).toBe('casual');
  });

  test('최근 턴만 messages로 보내고 오래된 대화는 결정론적으로 요약한다', () => {
    const messages: ChatMessage[] = Array.from({ length: 12 }, (_, index) => ({
      id: `m${index}`,
      sender: index % 2 === 0 ? 'user' : 'ai',
      text: index === 11 ? '```adr-update\n{"detail":"x"}\n```\n마지막 답변' : `메시지 ${index}`,
      meta: '',
    }));
    const window = buildChatWindow(messages);
    expect(window.messages).toHaveLength(8);
    expect(window.messages[window.messages.length - 1].content).toBe('마지막 답변');
    expect(window.summary).toContain('이전 대화 4건');
    expect(window.messages.every((turn) => !turn.content.includes('adr-update'))).toBe(true);
    expect(formatRecentHistory(messages)).toContain('마지막 답변');
  });

  test('응답의 MedDRA 코드는 로컬 검색 결과로 사후 검증한다', async () => {
    const status = { koCount: 1, enCount: 1, totalCount: 2 };
    const checks = await verifyMeddraCodesInReply(
      '가려움 (10023084), 없는 코드 (10999999)',
      undefined,
      {
        status,
        search: async (query) =>
          query === '10023084'
            ? [{ code: '10023084', term: '가려움', ptCode: '10023084', currency: 'Y', lang: 'ko' }]
            : [],
      },
    );
    expect(checks).toEqual([
      { code: '10023084', found: true, term: '가려움' },
      { code: '10999999', found: false },
    ]);
    expect(formatMeddraVerificationNote(checks)).toContain('10999999');

    const unavailable = await verifyMeddraCodesInReply('가려움 (10023084)', undefined, {
      status: { koCount: 0, enCount: 0, totalCount: 0 },
    });
    expect(unavailable[0]?.dbUnavailable).toBe(true);
    expect(formatMeddraVerificationNote(unavailable)).toContain('임포트되지 않아');
  });

  test('복합 규칙 접속어·조회 전용 재투여 질문·동일 점수 오등급 동기화를 정확히 처리한다', () => {
    expect(parseChatRuleCommand('앞으로 모든 보고서는 간결하고 정확하게 쓰고 초안 만들어줘')).toMatchObject({
      scope: 'global',
      text: '앞으로 모든 보고서는 간결하고 정확하게',
      remainingRequest: '초안 만들어줘',
    });
    expect(parseChatRuleCommand('이번 보고서만 간결하게. 앞으로 모든 보고서는 존댓말로 쓰고 초안 만들어줘')).toMatchObject({
      scope: 'global',
      text: '앞으로 모든 보고서는 존댓말로',
      reportText: '간결하게.',
      remainingRequest: '초안 만들어줘',
    });
    expect(hasClinicalAnalysisIntent('빈칸 중 재투여 여부만 알려줘')).toBe(false);
    expect(hasClinicalAnalysisIntent('재투여 메드라 코드 알려줘')).toBe(false);
    expect(hasClinicalAnalysisIntent('재투여 가능 여부 평가해줘')).toBe(true);

    const c = createBlankCase();
    c.evalSummary = {
      ...c.evalSummary,
      who: 'Possible (가능함)',
      kor: '3점 (Possible)',
      naranjo: '4점 (Possible)',
    };
    const warnOnly = reconcileOpinionCausality('한국형 3점 (Probable), Naranjo 4점 (Probable)', c.evalSummary);
    expect(warnOnly.opinion).toBe('한국형 3점 (Probable), Naranjo 4점 (Probable)');
    expect(warnOnly.warnings.length).toBeGreaterThanOrEqual(2);
    const synced = reconcileOpinionCausality(
      '한국형 3점 (Probable), Naranjo 4점 (Probable)',
      c.evalSummary,
      { apply: true },
    );
    expect(synced.opinion).toContain('한국형 3점 (Possible)');
    expect(synced.opinion).toContain('Naranjo 4점 (Possible)');
    expect(synced.warnings.length).toBeGreaterThanOrEqual(2);
  });
});
