import type { ChatMessage, LlmChatTurn } from '../../types/adr';

export type ChatTurnMessage = LlmChatTurn;

export interface ChatWindowPlan {
  /** 최근 턴만 담은 네이티브 messages[] 입력. */
  messages: ChatTurnMessage[];
  /** 창 밖으로 밀려난 대화를 결정론적으로 줄인 요약. */
  summary: string;
}

const MAX_WINDOW_TURNS = 8;
const MAX_WINDOW_CHARS = 6_000;
const MAX_TURN_CHARS = 1_600;
const MAX_SUMMARY_ITEMS = 4;

/** 이전 AI 답변에 붙은 적용용 JSON은 문맥으로 다시 보내지 않는다. */
function cleanTurnText(text: string): string {
  return (text || '')
    .replace(/```adr-update[\s\S]*?(?:```|$)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1).trimEnd()}…`;
}

function toTurn(message: ChatMessage): ChatTurnMessage | null {
  const content = cleanTurnText(message.text);
  if (!content) return null;
  return {
    role: message.sender === 'user' ? 'user' : 'assistant',
    content: truncate(content, MAX_TURN_CHARS),
  };
}

/**
 * 최근 대화만 네이티브 messages[]로 보내고, 밀려난 앞부분은 별도 LLM 호출 없이
 * 결정론적으로 요약한다. 로컬 안내·선택 카드처럼 모델이 만든 답이 아닌 메시지도
 * 대화 흐름 파악에는 유용하므로 텍스트만 남겨 사용한다.
 */
export function buildChatWindow(messages: ChatMessage[]): ChatWindowPlan {
  const turns = messages
    .map(toTurn)
    .filter((turn): turn is ChatTurnMessage => turn !== null);
  const selected: ChatTurnMessage[] = [];
  let usedChars = 0;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (selected.length >= MAX_WINDOW_TURNS) break;
    if (selected.length > 0 && usedChars + turn.content.length > MAX_WINDOW_CHARS) break;
    selected.unshift(turn);
    usedChars += turn.content.length;
  }
  const dropped = turns.slice(0, Math.max(0, turns.length - selected.length));
  if (dropped.length === 0) return { messages: selected, summary: '' };

  const firstUser = dropped.find((turn) => turn.role === 'user');
  const lastAssistant = [...dropped].reverse().find((turn) => turn.role === 'assistant');
  const lines = [`이전 대화 ${dropped.length}건은 길이 제한으로 요약했습니다.`];
  if (firstUser) lines.push(`- 첫 요청: ${truncate(firstUser.content, 180)}`);
  if (lastAssistant) lines.push(`- 이전 답변 요지: ${truncate(lastAssistant.content, 220)}`);
  const recentDropped = dropped.slice(-MAX_SUMMARY_ITEMS);
  for (const turn of recentDropped) {
    if (turn === firstUser || turn === lastAssistant) continue;
    lines.push(`- ${turn.role === 'user' ? '사용자' : 'AI'}: ${truncate(turn.content, 120)}`);
  }
  return { messages: selected, summary: lines.join('\n') };
}

/** edit·review처럼 단일 보고서 요청의 시스템 프롬프트에 넣을 최근 대화 블록. */
export function formatRecentHistory(
  messages: ChatMessage[],
  maxTurns = 6,
  maxChars = 2_400,
): string {
  const lines: string[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0 && lines.length < maxTurns; index -= 1) {
    const content = cleanTurnText(messages[index].text);
    if (!content) continue;
    const line = `${messages[index].sender === 'user' ? '사용자' : 'AI'}: ${truncate(content, 480)}`;
    if (lines.length > 0 && used + line.length > maxChars) break;
    lines.unshift(line);
    used += line.length;
  }
  return lines.join('\n');
}
