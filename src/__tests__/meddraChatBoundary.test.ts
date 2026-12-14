import { describe, expect, test } from 'vitest';
import { SAMPLE_CASES } from '../data/seedCases';
import { extractMeddraLookupTerms, resolveMeddraFollowUp } from '../domain/chatActions';
import type { ChatMessage } from '../types/adr';

function lookupMessage(): ChatMessage {
  return {
    id: 'a_lookup',
    sender: 'ai',
    text: '로컬 MedDRA DB 조회 결과\n\n1. **가려움** → 가려움 (10023084) | Itching',
    meta: '로컬 MedDRA 조회',
    meddraLookup: { outcome: 'matched', terms: ['가려움'] },
  };
}

describe('MedDRA chat topic boundary', () => {
  test('splits multiple standalone codes into independent lookup terms', () => {
    const cur = SAMPLE_CASES[0];
    expect(extractMeddraLookupTerms('10023084랑 10037087 조회해줘', cur).terms).toEqual(['10023084', '10037087']);
    expect(extractMeddraLookupTerms('10023084, 10037087 조회해줘', cur).terms).toEqual(['10023084', '10037087']);
  });

  test('does not answer an unrelated literature question with an older MedDRA record', () => {
    const unrelated: ChatMessage[] = Array.from({ length: 8 }, (_, index) => ({
      id: `filler_${index}`,
      sender: index % 2 === 0 ? 'user' : 'ai',
      text: index % 2 === 0 ? '오늘 날씨 어때?' : '일반 답변입니다.',
      meta: '',
    }));
    const messages = [lookupMessage(), ...unrelated];
    expect(resolveMeddraFollowUp('왜 문헌 검색이 안 돼?', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('ibuprofen과 aspirin 부작용 차이를 알려줘', messages, { sameCase: true })).toBeNull();
    expect(resolveMeddraFollowUp('왜 메드라 조회가 안 되지?', messages, { sameCase: true })).toMatchObject({ kind: 'explain' });
  });

  test('does not infer an execution record from a user quote', () => {
    const messages: ChatMessage[] = [
      { id: 'u1', sender: 'user', text: '로컬 MedDRA DB 조회 결과 (한국어 100건)', meta: '나 · 방금' },
      { id: 'a1', sender: 'ai', text: '알겠습니다.', meta: '' },
    ];
    const result = resolveMeddraFollowUp('왜 조회가 안 되지?', messages, { sameCase: true });
    expect(result).toMatchObject({ kind: 'explain' });
    expect((result as { reply: string }).reply).toContain('실행된 기록을 찾지 못했습니다');
  });

  test('explains an explicitly referenced older lookup beyond the recent window', () => {
    const unrelated: ChatMessage[] = Array.from({ length: 8 }, (_, index) => ({
      id: `filler_${index}`,
      sender: index % 2 === 0 ? 'user' : 'ai',
      text: index % 2 === 0 ? '오늘 날씨 어때?' : '일반 답변입니다.',
      meta: '',
    }));
    const result = resolveMeddraFollowUp(
      '왜 이전 조회가 실패한 것처럼 보여?',
      [lookupMessage(), ...unrelated],
      { sameCase: true },
    );
    expect(result).toMatchObject({ kind: 'explain', record: { outcome: 'matched' } });
  });

  function literatureFailureConversation(): ChatMessage[] {
    const messages: ChatMessage[] = [lookupMessage()];
    for (let i = 0; i < 4; i += 1) {
      messages.push({
        id: `u_lit_${i}`,
        sender: 'user',
        text: '문헌을 검색해줘',
        meta: '',
      });
      messages.push({
        id: `a_lit_${i}`,
        sender: 'ai',
        text: '문헌을 찾지 못했어요.',
        meta: '',
      });
    }
    return messages;
  }

  test.each([
    '왜 아까 검색한 문헌 조회가 실패했어?',
    '왜 이전 검색에서 논문 조회가 안 돼?',
  ])('keeps an explicit literature question on its own path: %s', (question) => {
    expect(resolveMeddraFollowUp(question, literatureFailureConversation(), { sameCase: true })).toBeNull();
  });

  test('does not look up "문헌" as a MedDRA term for a bare recheck after literature failures', () => {
    const result = resolveMeddraFollowUp('확인해봐', literatureFailureConversation(), { sameCase: true });
    expect(result).toBeNull();
  });

  test('keeps rechecking right after a real MedDRA result', () => {
    const messages: ChatMessage[] = [
      lookupMessage(),
      { id: 'u_recheck', sender: 'user', text: '가려움증', meta: '' },
      lookupMessage(),
    ];
    expect(resolveMeddraFollowUp('확인해봐', messages, { sameCase: true })).toMatchObject({ kind: 'lookup' });
  });
});
