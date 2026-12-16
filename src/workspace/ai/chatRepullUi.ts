import type { ChatMessage } from '../../types/adr';
import type { EmrSpanSearchHit } from '../../types/emrIndex';

/** 채팅 응답 메시지에 온디맨드 원문 재조회 스팬을 첨부한다. */
export function withRepullHits(
  message: ChatMessage,
  hits: readonly EmrSpanSearchHit[] | undefined,
): ChatMessage {
  return hits && hits.length > 0 ? { ...message, emrRepullHits: [...hits] } : message;
}
