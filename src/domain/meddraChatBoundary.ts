import type { ChatMessage, MeddraChatRecord } from '../types/adr';

const MEDDRA_CODE_GLOBAL_RE = /(?<![\d-])(10\d{6})(?![\d-])/g;
const MEDDRA_CODE_RE = /(?<![\d-])(10\d{6})(?![\d-])/;
const MEDDRA_DIRECT_TOPIC_RE = /(?:meddra|메드라|\bllt\s*코드|\bpt\s*코드|표준\s*용어\s*코드)/i;
const MEDDRA_CONTEXT_CUE_RE =
  /(?:메드라|meddra|llt|pt|코드|후보|등재|계층|상위\s*pt|둘\s*중|어느\s*쪽|어떤\s*걸|어떤\s*게|비슷|유사|추천|대체|대신|어울리|다른\s*(?:거|것|표현|용어)|(?:직전|아까|이전|방금|앞서)\s*(?:조회|검색)|조회|검색)/i;
const OTHER_SOURCE_RE = /(?:문헌|논문|pubmed|openfda|dailymed|식약처|라벨)/i;
const MEDDRA_INSTRUCTION_ONLY_RE =
  /^(?:meddra|메드라|llt|pt|코드|표준|용어|항목|목록|아래|다음|위|이|현재|해당|보고서|문서|사례|케이스|이상반응|증상|질환|조회|검색|알려|찾아|매핑|변환|보여|확인|해주세요|해줘|주세요|줘|만|좀|들|의|은|는|가|을|를|에|에서|대한|및|와|과|\s|[?？.,:~!()[\]])+$/i;

/** A direct topic mention, used where long-paste heuristics are not needed. */
export function isDirectMeddraTopic(text: string): boolean {
  return MEDDRA_DIRECT_TOPIC_RE.test(text) || MEDDRA_CODE_RE.test(text);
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

/** True when the message names a non-MedDRA medical source such as literature. */
export function mentionsOtherMedicalSource(text: string): boolean {
  return OTHER_SOURCE_RE.test(text);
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

/** Extracts unique 8-digit MedDRA codes (`10xxxxxx`) in appearance order. */
export function extractMeddraCodes(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(MEDDRA_CODE_GLOBAL_RE)) {
    if (!seen.has(match[1])) {
      seen.add(match[1]);
      found.push(match[1]);
    }
  }
  return found;
}

const MEDDRA_FOLLOWUP_GENERIC_TERM_RE =
  /^(?:이거|이것|그거|그것|저거|저것|이건|그건|뭐|무엇|어떤|이\s*검사|이\s*약|그\s*약)$/;

const MEDDRA_FOLLOWUP_REQUEST_SUFFIX_RE =
  /\s*(?:을|를|이|가|은|는|의|에|에서|으로|로|도|좀)?\s*(?:확인\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|보라고|보라니까|보세요)|해줘|해주세요|좀)?|찾아\s*(?:봐|봐줘|줘|주세요|주십시오)?|조회\s*(?:해\s*(?:봐|줘|주세요|주십시오)|해줘|해주세요)?|검색\s*(?:해\s*(?:봐|줘|주세요|주십시오)|해줘|해주세요)?|알려\s*(?:줘|주세요|주십시오)?|보여\s*(?:줘|주세요)?|매핑\s*(?:해\s*)?(?:줘|주세요)?|변환\s*(?:해\s*)?(?:줘|주세요)?|뭐야|뭔가요|무엇인가요|어때|코드)?\s*[?？!.]*$/;
const MEDDRA_FOLLOWUP_RECHECK_RE =
  /^(?:(?:직접|다시|한\s*번|좀|제대로|그럼)\s+)*(?:확인|조회|검색|찾아)\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|보라고|보라니까|보세요)|해줘|해주세요|좀)?\s*[?？!.]*$/;

const LIST_ITEM_PREFIX_RE =
  /^\s*(?:#\s*(?:\d{1,2}[.)]?|[.)])(?:\s*\.)*\s*|\d{1,2}[.)](?:\s*\.)*\s*|[①-⑳]\s*|[-•*]\s+)/;

// Separate a trailing instruction from its operands before stripping particles.
// Keep an inline clinical term (e.g. "약물 금단 증상") before the explicit MedDRA cue.
export function splitMeddraInstruction(line: string) {
  const words = line.trim().split(/\s+/);
  let topicIdx = -1;
  for (let i = words.length - 1; i >= 0; i -= 1) {
    if (MEDDRA_DIRECT_TOPIC_RE.test(words[i])) {
      topicIdx = i;
      break;
    }
  }
  if (topicIdx < 0) return { hasDirective: false, content: line };
  const tailIsInstructionOnly = words.slice(topicIdx).every(isMeddraInstructionOnly);
  if (!tailIsInstructionOnly) return { hasDirective: false, content: line };
  return { hasDirective: true, content: words.slice(0, topicIdx).join(' ') };
}

export function stripMeddraBoilerplate(line: string): string {
  const { content } = splitMeddraInstruction(line);
  return content
    .replace(LIST_ITEM_PREFIX_RE, '')
    .replace(
      /^(?:기타|과거력|기저\s*질환|병력|진단명?|주호소|현병력|Past\s+Medical\s+History|Past\s+History|PMHx?|Medical\s+History|History|Other|Etc)\s*[:：-]?\s+(?=\S)/i,
      '',
    )
    .replace(/^(?:(?:근데|그런데|혹시|잠깐|아니|그럼|그러면)\s+)+/, '')
    .replace(/(?:우리\s*(?:자료|DB|디비|데이터|사전|인덱스)|로컬\s*(?:자료|DB|디비|사전|인덱스)|앱\s*(?:자료|DB|인덱스))(?:에|에서|에는|에도)?\s*/gi, '')
    .replace(
      /\s*(?:의|에\s*대한)?\s*(?:(?:정확한|공식|로컬)\s*)?(?:meddra|메드라)(?:\s*(?:llt|pt))?(?:\s*표준\s*용어)?(?:\s*숫자)?\s*코드.*$/i,
      '',
    )
    .replace(/\s*(?:의|에\s*대한)?\s*(?:llt|pt)\s*코드.*$/i, '')
    .replace(
      /^(?:(?:아래|다음|위)\s*(?:항목(?:들)?|목록|증상(?:들)?|질환(?:들)?|용어(?:들)?|기저질환(?:들)?)(?:의|에\s*대한)?\s*|(?:이|현재|해당)\s*(?:보고서|문서|사례|케이스)(?:의|에\s*있는|에\s*적힌)?\s*(?:이상반응|증상|항목)?(?:의|에\s*대한)?\s*)/,
      '',
    )
    .replace(
      /\s*(?:이|가|은|는|도)?\s*(?:있지\s*않(?:아|나요|을까|을까요)?|있(?:어|나|나요|는지|을까|을까요)|맞(?:아|나|나요)|등재(?:되어\s*있어|돼\s*있어|됐어)?|들어가\s*있어|나와|뜨나|떠)\s*[?？!.]*$/,
      '',
    )
    .replace(
      /\s*(?:이거|이것|그거|그것|저거|저것|이건|그건)(?:는|은|이|가|도|좀)?\s*[?？!.]*$/,
      '',
    )
    .replace(
      /\s*(?:를|을|좀|만)?\s*(?:조회|검색|알려|찾아|매핑|변환|보여|확인)\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|줄래|보라고|보라니까|보세요)|해줘|해주세요|줘|주세요|주십시오|줄래)?[?？!.\s]*$/,
      '',
    )
    .trim();
}

/**
 * 직전 MedDRA 조회를 이어받는 짧은 후속 질문에서 새 검색어만 뽑는다.
 * "오심은?" → "오심", "구역 찾아봐" → "구역"처럼 조사와 요청 표현을 제거한다.
 */
export function extractMeddraFollowupTerms(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const content = stripMeddraBoilerplate(normalized);
  const stem = content.replace(MEDDRA_FOLLOWUP_REQUEST_SUFFIX_RE, '').trim();
  // A lone final syllable can be part of an unmarked dictionary entry.
  // Strip a particle only with a request or question to attach it to.
  const stripped = content === normalized && content.length === stem.length + 1 &&
    !/[?？!.]$/.test(content) ? content : stem;
  const terms = stripped
    .split(/[,;·]+|\s+\/\s+/)
    .map((part) => part.replace(/^(?:그리고|또|그럼|그러면)\s+/, '').trim())
    .filter((part) => part.length >= 2 && !isMeddraInstructionOnly(part) && !MEDDRA_FOLLOWUP_GENERIC_TERM_RE.test(part));
  return Array.from(new Set(terms));
}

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
    const noMatch = /로컬 DB 일치 항목 없음/.test(text) && !/→[^\n]*(?:LLT\s*\d|\(\d{8}\))/.test(text);
    return { outcome: noMatch ? 'no-match' : 'matched', terms: [] };
  }
  return null;
}

export function meddraExplainReply(record: MeddraChatRecord | null): { reply: string; meta: string } {
  const terms = record?.terms?.filter(Boolean) ?? [];
  const termText = terms.length > 0 ? `검색어: ${terms.join(', ')}\n` : '';
  if (!record) {
    return {
      reply: '이 대화에서 로컬 MedDRA 조회가 실행된 기록을 찾지 못했습니다. 증상이나 질환명과 함께 `메드라 코드 알려줘`처럼 요청하면 로컬 DB 조회를 실행합니다.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-index') {
    return {
      reply: '직전 MedDRA 조회는 로컬 DB에 공식 `llt.asc`가 등록되어 있지 않아 검색을 실행하지 못했습니다.\n상단 `[참고자료 · 사전 → MedDRA]`에서 한국어/영문 `llt.asc`를 임포트한 뒤 다시 요청해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'unavailable') {
    return {
      reply: '직전 MedDRA 조회는 웹 미리보기 환경이라 로컬 SQLite에 접근하지 못해 실행되지 않았습니다. 데스크톱 앱에서 다시 요청해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-terms') {
    return {
      reply: '직전 MedDRA 요청은 로컬 DB가 연결되어 있었지만 조회할 검색어가 없어 실제 검색을 실행하지 않았습니다.\n증상이나 질환명을 함께 입력해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-match') {
    return {
      reply: `직전 MedDRA 조회는 실행됐지만 로컬 DB에서 일치 항목을 찾지 못했습니다.\n${termText}용어를 더 짧게 줄이거나 공식 한국어/영문 LLT 표기로 다시 조회해 주세요.`,
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  return {
    reply: `직전 MedDRA 조회는 실행되어 결과가 있었습니다.\n${termText}결과가 보이지 않으면 어떤 용어의 결과가 빠졌는지 알려 주세요.`,
    meta: '로컬 MedDRA 실행 안내',
  };
}

export function findRecheckMeddraTerms(messages: readonly ChatMessage[], record: MeddraChatRecord | null): string[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    const trimmed = message.text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    if (message.sender === 'user') {
      if (MEDDRA_FOLLOWUP_RECHECK_RE.test(trimmed)) continue;
      const codes = extractMeddraCodes(trimmed);
      const terms = extractMeddraFollowupTerms(trimmed);
      if (terms.length > 0) {
        const missingCodes = codes.filter((code) => !terms.some((term) => term.includes(code)));
        return [...terms, ...missingCodes];
      }
      if (codes.length > 0) return codes;
    }
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.sender !== 'ai') continue;
    const codes = extractMeddraCodes(message.text);
    if (codes.length > 0) return codes;
  }
  return (record?.terms ?? []).filter(Boolean);
}

/**
 * True when the latest AI turn is not a MedDRA result and the user request that
 * produced it named another source (literature, PubMed, ...). A bare "확인해봐"
 * then refers to that source, not to an older MedDRA lookup.
 */
export function latestTurnUsesOtherSource(messages: readonly ChatMessage[]): boolean {
  let lastAiIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].sender === 'ai') {
      lastAiIndex = i;
      break;
    }
  }
  if (lastAiIndex < 0) return false;
  if (inferMeddraRecordFromMessage(messages[lastAiIndex])) return false;
  for (let i = lastAiIndex - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.sender !== 'user') continue;
    const text = message.text.replace(/\s+/g, ' ').trim();
    if (MEDDRA_FOLLOWUP_RECHECK_RE.test(text)) continue;
    return mentionsOtherMedicalSource(text) && !isDirectMeddraTopic(text);
  }
  return false;
}

export function isMeddraRecheckRequest(text: string): boolean {
  return MEDDRA_FOLLOWUP_RECHECK_RE.test(text);
}

/** Chooses the MedDRA source path for a chat request without swallowing literature questions. */
export function decideMeddraSource(
  text: string,
  messages: readonly ChatMessage[],
): { meddraTopic: boolean; refersToEarlierLookup: boolean } {
  const recentMeddra = hasRecentMeddraMessages(messages);
  const otherSource = mentionsOtherMedicalSource(text);
  const refersToEarlierLookup = !otherSource && refersToPreviousMeddraLookup(text) &&
    messages.some((message) => Boolean(message.meddraLookup) || /로컬 MedDRA/.test(message.meta || ''));
  const meddraTopic = refersToEarlierLookup || meddraTopicForRequest(text, {
    directTopic: isDirectMeddraTopic(text),
    recentMeddra,
  });
  return { meddraTopic, refersToEarlierLookup };
}
