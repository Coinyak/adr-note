import type { ChatMessage } from '../types/adr';

const MEDDRA_CODE_GLOBAL_RE = /(?<![\d-])(10\d{6})(?![\d-])/g;
const MEDDRA_DIRECT_TOPIC_RE = /(?:meddra|메드라|\bllt\s*코드|\bpt\s*코드|표준\s*용어\s*코드)/i;
const MEDDRA_CONTEXT_CUE_RE =
  /(?:메드라|meddra|llt|pt|코드|후보|등재|계층|상위\s*pt|둘\s*중|어느\s*쪽|어떤\s*걸|어떤\s*게|비슷|유사|추천|대체|대신|어울리|다른\s*(?:거|것|표현|용어)|(?:직전|아까|이전|방금|앞서)\s*(?:조회|검색)|조회|검색)/i;
const OTHER_SOURCE_RE = /(?:문헌|논문|pubmed|openfda|dailymed|식약처|라벨)/i;
const MEDDRA_INSTRUCTION_ONLY_RE =
  /^(?:meddra|메드라|llt|pt|코드|표준|용어|항목|목록|아래|다음|위|이|현재|해당|보고서|문서|사례|케이스|이상반응|증상|질환|조회|검색|알려|찾아|매핑|변환|보여|확인|해주세요|해줘|주세요|줘|만|좀|들|의|은|는|이|가|을|를|에|에서|대한|및|와|과|\s|[?？.,:~!()[\]])+$/i;

/** A direct topic mention, used where long-paste heuristics are not needed. */
export function isDirectMeddraTopic(text: string): boolean {
  return MEDDRA_DIRECT_TOPIC_RE.test(text) || MEDDRA_CODE_GLOBAL_RE.test(text);
}

export function isMeddraInstructionOnly(text: string): boolean {
  if (!text) return true;
  return MEDDRA_INSTRUCTION_ONLY_RE.test(text);
}

/**
 * "10023084랑 10037087 조회해줘"처럼 한 문장에 여러 8자리 코드만 나열하면
 * 코드별로 독립 조회한다. 코드 사이에 비교·설명 문장이 남아 있으면 원문을 유지한다.
 */
export function splitStandaloneMeddraCodes(value: string): string[] {
  const codes = Array.from(new Set(Array.from(value.matchAll(MEDDRA_CODE_GLOBAL_RE), (match) => match[1])));
  if (codes.length < 2) return [value];
  const residue = value
    .replace(MEDDRA_CODE_GLOBAL_RE, ' ')
    .replace(/(?:랑|이랑|하고|와|과|and|및|[,、;])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (residue && !isMeddraInstructionOnly(residue)) return [value];
  return codes;
}

/** True when the user explicitly points at an earlier lookup, even if it is old. */
export function refersToPreviousMeddraLookup(text: string): boolean {
  return /(?:이전|직전|아까|앞서|방금|마지막)\s*(?:메드라|meddra|조회|검색)/i.test(text);
}

/** True when the last messages in this conversation contain a real MedDRA lookup. */
export function hasRecentMeddraMessages(messages: readonly ChatMessage[], window = 6): boolean {
  return messages.slice(-window).some(
    (message) =>
      Boolean(message.meddraLookup) ||
      /로컬 MedDRA/.test(message.meta || '') ||
      (message.sender === 'user' &&
        isDirectMeddraTopic(message.text) &&
        /(?:코드|조회|검색|알려|찾아)/.test(message.text)),
  );
}

/**
 * A historical lookup may only steer the current request when the user names
 * MedDRA or a MedDRA-specific follow-up cue. Generic words such as "차이" or a
 * literature question keep their own path.
 */
export function meddraTopicForRequest(
  text: string,
  options: { directTopic: boolean; recentMeddra: boolean },
): boolean {
  if (options.directTopic) return true;
  if (!options.recentMeddra) return false;
  if (OTHER_SOURCE_RE.test(text)) return false;
  return MEDDRA_CONTEXT_CUE_RE.test(text);
}
