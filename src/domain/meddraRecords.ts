import type { ChatMessage, MeddraChatRecord } from '../types/adr';

/** Reads a MedDRA execution record only from an AI reply; user quotes are not records. */
export function inferMeddraRecordFromMessage(message: ChatMessage): MeddraChatRecord | null {
  // Only an AI reply can be an execution record. A user message may quote the
  // result phrase without any lookup having run.
  if (message.sender !== 'ai') return null;
  if (message.meddraLookup) return message.meddraLookup;
  const meta = message.meta || '';
  const text = message.text || '';
  // "실행 안내"는 실제 조회 기록이 아니라 설명 메시지다. 이 메시지만 보고 성공/실패를
  // 추정하면 두 번째 "왜 조회가 안 되지?"가 조회 성공으로 둔갑한다.
  if (/로컬 MedDRA 실행 안내/.test(meta)) return null;
  if (/로컬 MedDRA 미임포트/.test(meta) || (/llt\.asc/.test(text) && /등록되어 있지/.test(text))) {
    return { outcome: 'no-index', terms: [] };
  }
  if (/로컬 MedDRA 안내/.test(meta) || /웹 미리보기 모드에서는 로컬 MedDRA/.test(text)) {
    return { outcome: 'unavailable', terms: [] };
  }
  // DB 연결 안내만 하고 실제 검색을 하지 않은 경우. 검색 후 0건(no-match)과 구분한다.
  if (/조회할 증상이나 질환명/.test(text)) {
    return { outcome: 'no-terms', terms: [] };
  }
  if (/로컬 MedDRA/.test(meta) || /로컬 MedDRA DB 조회 결과/.test(text)) {
    const noMatch = /로컬 DB 일치 항목 없음/.test(text) && !/→[^\n]*LLT\s*\d/.test(text);
    return { outcome: noMatch ? 'no-match' : 'matched', terms: [] };
  }
  return null;
}
