import { matchDrugPrefixInText, preferMoreSpecificDrug } from '../utils/drugNameMatch';
import { collapseSpaces } from '../utils/drugStructure';
import {
  ANCHOR_GRADE_CONNECTOR_RE,
  classifyParenContent,
  extractWhoMentions,
  koreanWhoKey,
  normalizeWhoGradeToken,
  OTHER_SCALE_ANCHOR_RE,
  parseOpinionScaleMentions,
  WHO_EN_TOKEN_SOURCE,
  WHO_KO_TOKEN_SOURCE,
  WHO_SCALE_ANCHOR_RE,
  type WhoGradeKey,
  type WhoMention,
} from './opinionGradeParser';

export { extractWhoMentions, koreanWhoKey, type WhoGradeKey };

export interface SyncPairTarget {
  drug: string;
  term: string;
}

const GENERIC_CAUSALITY_ANCHOR_RE = /인과성\s*등급/g;
const GRADE_AT_START_RE = new RegExp(`^(?:(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|(${WHO_KO_TOKEN_SOURCE}))`, 'i');
const PAIRED_GRADE_AFTER_RE = new RegExp(
  `^['"‘’“”「」『』\\]]*\\s*\\(\\s*(?:(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|(${WHO_KO_TOKEN_SOURCE}))\\s*\\)`,
  'i',
);
const CLOSING_DELIM_RE = /^['"‘’“”「」『』)\]]*/;
const CLOSING_QUOTE_RE = /^['"‘’“”「」『』]*/;
const EXPLICIT_WHO_TAIL_RE =
  /^(?:\s*(?:등급|인과성|범주|분류|수준))?(?:\s*(?:이다|입니다|임|이며|이고)|\s*(?:으로|로)\s*(?:(?:최종\s+)?(?:평가|판단|판정|분류|사료|간주|결론)(?:한다|합니다|된다|됩니다|함|됨|했다|했습니다|하였다|하였습니다|되었다|되었습니다|하며|되며|하고|되고)|본다|봅니다)|\s*에\s*해당(?:한다|합니다|함|된다|됩니다|됨))?\s*(?:$|[,.;])/;
const MULTI_SCALE_BRIDGE_RE =
  /^(?:\s*(?:등급|인과성|범주|분류|수준))?(?:\s*[,/·]\s*(?:및\s*)?|\s*(?:및|이며|이고)\s*,?\s*|\s*(?:으로|로)\s*(?:(?:최종\s+)?(?:평가|판단|판정|분류|사료|간주|결론)(?:하며|되며|하고|되고))\s*,?\s*)$/;
const TERMINAL_CONCLUSION_TAIL_RE =
  /^(?:\s*(?:등급|인과성|범주|분류|수준))?(?:\s*(?:이다|입니다|임)|\s*(?:으로|로)\s*(?:(?:최종\s+)?(?:평가|판단|판정|분류|사료|간주|결론)(?:한다|합니다|된다|됩니다|함|됨|했다|했습니다|하였다|하였습니다|되었다|되었습니다)|본다|봅니다)|\s*에\s*해당(?:한다|합니다|함|된다|됩니다|됨))?\s*$/;
const QUOTE_PAIRS: ReadonlyArray<[string, string]> = [['"', '"'], ['“', '”'], ["'", "'"], ['‘', '’']];

/** 순수 구조 기반 결론 도입부 허용목록(임의 명사구 및 시간·출처 단어 목록 없음). */
const ALLOWED_INTRO_PREFIX_RE =
  /^(?:[-•*]\s*)?(?:(?:(?:최종|종합)\s+)?(?:평가\s*결과|종합\s*평가|인과성\s*평가|결론)|최종|종합)(?:적으로|하면|로|은|는|[:：])?$|^[-•*]$/;
const EXACT_PAIR_CONNECTOR_RE = /^(?:\s*[-—–/·]\s*|\s+|\s*의\s+|\s*에\s*의한\s+)$/;

function isInsideOuterQuoteSpan(sentence: string, start: number, end: number): boolean {
  const before = sentence.slice(0, start);
  const after = sentence.slice(end);
  for (const [open, close] of QUOTE_PAIRS) {
    const openIdx = before.lastIndexOf(open);
    if (openIdx < 0) continue;
    const betweenOpen = before.slice(openIdx + 1);
    if (open !== close ? betweenOpen.includes(close) : (before.slice(0, openIdx).split(open).length % 2 === 0)) continue;
    const closeIdx = after.indexOf(close);
    if (closeIdx < 0) continue;
    if (betweenOpen.trim().length > 0 || after.slice(0, closeIdx).trim().length > 0) return true;
  }
  return false;
}

function isSpanQuotedInLine(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const rawLineEnd = text.indexOf('\n', end);
  const line = text.slice(lineStart, rawLineEnd < 0 ? text.length : rawLineEnd);
  const relStart = start - lineStart;
  const relEnd = end - lineStart;
  if (isInsideOuterQuoteSpan(line, relStart, relEnd)) return true;
  if (!/\s/.test(line.slice(relStart, relEnd))) return false;
  return QUOTE_PAIRS.some(([open, close]) => line[relStart - 1] === open && line[relEnd] === close);
}

function sentenceBounds(text: string, start: number, end: number): { sentStart: number; sentEnd: number } {
  let sentStart = 0;
  let sentEnd = text.length;
  for (const m of text.matchAll(/[.!?。]+(?=\s|$)|\r?\n+/g)) {
    const idx = m.index ?? 0;
    const after = idx + m[0].length;
    if (after <= start) sentStart = after;
    else if (idx >= end) { sentEnd = idx; break; }
  }
  return { sentStart, sentEnd };
}

/** 들여쓰기되거나 앞선 비종결 줄·콜론 헤더에 매달린 문장인지 순수 줄 구조로 판별한다. */
export function hasDetachedLineContext(text: string, pos: number): boolean {
  const lineStart = pos > 0 ? text.lastIndexOf('\n', pos - 1) + 1 : 0;
  if (/^[\t ]/.test(text.slice(lineStart))) return true;
  if (lineStart <= 0) return false;
  const prevLines = text.slice(0, lineStart).split(/\r?\n/);
  prevLines.pop();
  let sawBlankLine = false;
  for (let i = prevLines.length - 1; i >= 0; i -= 1) {
    const trimmed = prevLines[i].trim();
    if (!trimmed) {
      sawBlankLine = true;
      continue;
    }
    if (!sawBlankLine) {
      if (!/[.!?。]$/.test(trimmed)) return true;
      continue;
    }
    return /[:：]$/.test(trimmed);
  }
  return false;
}

const LEADING_BULLET_RE = /^[-•*]\s*/;
const TOPIC_HEADER_SUFFIX_RE = /(?:\s*[:：]|(?:은|는))$/;

function normalizeHeaderPart(value: string): string {
  return collapseSpaces(value.toLowerCase());
}

/** 순수 결론 도입부 허용목록에 해당하는지 확인한다(임의 명사구 제외). */
export function isAllowedIntroPrefix(prefix: string): boolean {
  const trimmed = prefix.trim();
  return !trimmed || ALLOWED_INTRO_PREFIX_RE.test(trimmed);
}

/** 문장 접두가 콜론 또는 주제 조사(`은`/`는`) 헤더로 끝나는지 판별한다. */
export function hasTopicHeaderSuffix(text: string): boolean {
  const withoutBullet = text.trim().replace(LEADING_BULLET_RE, '');
  return Boolean(withoutBullet) && TOPIC_HEADER_SUFFIX_RE.test(withoutBullet);
}

function isExactPairHeaderPrefix(trimmed: string, pair?: SyncPairTarget): boolean {
  if (!pair?.drug.trim() || !pair?.term.trim()) return false;
  const withoutBullet = trimmed.replace(LEADING_BULLET_RE, '');
  const withoutTopic = withoutBullet.replace(TOPIC_HEADER_SUFFIX_RE, '');
  const body = normalizeHeaderPart(withoutTopic);
  if (!body) return false;
  const term = normalizeHeaderPart(pair.term.normalize('NFKC'));
  const prefix = matchDrugPrefixInText(body, pair.drug, pair.term);
  if (
    !prefix
    || (prefix.kind !== 'exact'
      && !(prefix.kind === 'compatible' && preferMoreSpecificDrug(pair.drug, prefix.mention) === pair.drug))
  ) {
    return false;
  }
  const { rest } = prefix;
  if (rest.trim() === `(${term})`) return true;
  return rest.endsWith(term) && EXACT_PAIR_CONNECTOR_RE.test(rest.slice(0, rest.length - term.length));
}

/**
 * 순수 구조적 접두 허용목록:
 * 1) 빈 접두, 글머리표, 짧은 결론 도입부(`평가 결과`, `종합`, `최종`, `결론` 등)
 * 2) 대상 약물·이상반응 쌍이 명확하고 정확히 `[drug] [연결자] [term](:/은/는)` 헤더 형태인 경우
 * 그 외 임의의 명사구·자유서술은 모두 거부한다.
 */
function isAllowedSyncPrefix(prefix: string, targetPair?: SyncPairTarget): boolean {
  if (isAllowedIntroPrefix(prefix)) return true;
  return isExactPairHeaderPrefix(prefix.trim(), targetPair);
}

/**
 * 자동 동기화 허용 문장 전체 구조 검사(WHO·한국형·Naranjo 공용).
 * 독립된 줄·문장이고, 척도당 최대 1회 언급이며, 비등급 괄호·인용·쉼표/세미콜론 뒤 자유서술이 없어야 한다.
 */
function isCleanSyncSentence(
  text: string,
  sentStart: number,
  sentEnd: number,
  targetPair?: SyncPairTarget,
): boolean {
  if (hasDetachedLineContext(text, sentStart)) return false;
  const sentence = text.slice(sentStart, sentEnd);
  const parsed = parseOpinionScaleMentions(sentence);
  if (parsed.who.length > 1) return false;
  if (parsed.kor.length + parsed.korGradeOnly.length > 1) return false;
  if (parsed.naranjo.length + parsed.naranjoGradeOnly.length > 1) return false;

  const spans: Array<{ start: number; end: number }> = [];
  for (const m of parsed.who) {
    if (!m.anchored || m.sharedWithOtherScale || m.internalMismatch || m.clinicalParen || !m.canonicalKey) return false;
    if (isSpanQuotedInLine(text, sentStart + m.unitStart, sentStart + m.unitEnd)) return false;
    spans.push({ start: m.start, end: m.unitEnd });
  }
  for (const m of [...parsed.kor, ...parsed.naranjo]) {
    if (m.paren && m.paren.kind !== 'pure_grade') return false;
    if (isSpanQuotedInLine(text, sentStart + m.start, sentStart + m.end)) return false;
    spans.push({ start: m.start, end: m.end });
  }
  for (const m of [...parsed.korGradeOnly, ...parsed.naranjoGradeOnly]) {
    if (isSpanQuotedInLine(text, sentStart + m.start, sentStart + m.end)) return false;
    const raw = sentence.slice(m.start, m.end);
    const trailing = raw.match(/\(([^()]*)\)$/);
    if (trailing && classifyParenContent(trailing[1], 'scale') !== 'pure_grade') return false;
    spans.push({ start: m.start, end: m.end });
  }
  if (spans.length === 0) return false;
  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  if (!isAllowedSyncPrefix(sentence.slice(0, spans[0].start), targetPair)) return false;
  for (let i = 0; i < spans.length - 1; i += 1) {
    const gap = sentence.slice(spans[i].end, spans[i + 1].start).replace(CLOSING_QUOTE_RE, '');
    if (!MULTI_SCALE_BRIDGE_RE.test(gap)) return false;
  }
  const tail = sentence.slice(spans[spans.length - 1].end).replace(CLOSING_QUOTE_RE, '');
  return TERMINAL_CONCLUSION_TAIL_RE.test(tail);
}

/**
 * 의견 문장에서 명시적으로 WHO-UMC에 귀속된 단일 긍정 결론 등급만 보수적으로 추출한다.
 * 인용·부정·가정·임의 명사구 접두·타 척도·혼합 괄호는 null을 반환한다.
 */
export function extractExplicitOpinionWhoKey(opinion?: string): WhoGradeKey | null {
  const normalized = (opinion ?? '').normalize('NFKC');
  if (!normalized.trim()) return null;
  const affirmed = new Set<WhoGradeKey>();
  for (const sentence of normalized.split(/[.!?。]+(?=\s|$)|\n+/)) {
    if (!sentence.trim()) continue;
    const otherAnchors = [...sentence.matchAll(new RegExp(OTHER_SCALE_ANCHOR_RE.source, OTHER_SCALE_ANCHOR_RE.flags))]
      .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
    const anchors = [
      ...[...sentence.matchAll(new RegExp(WHO_SCALE_ANCHOR_RE.source, WHO_SCALE_ANCHOR_RE.flags))]
        .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length })),
      ...[...sentence.matchAll(new RegExp(GENERIC_CAUSALITY_ANCHOR_RE.source, GENERIC_CAUSALITY_ANCHOR_RE.flags))]
        .map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }))
        .filter((a) => !otherAnchors.some((o) => o.start < a.start)),
    ];
    for (const anchor of anchors) {
      if (!isAllowedSyncPrefix(sentence.slice(0, anchor.start))) continue;
      const nextOtherStart = otherAnchors.find((o) => o.start > anchor.end)?.start ?? sentence.length;
      const semicolonAt = sentence.indexOf(';', anchor.end);
      const limit = semicolonAt >= 0 && semicolonAt < nextOtherStart ? semicolonAt : nextOtherStart;
      let rest = sentence.slice(anchor.end, limit);
      const conn = rest.match(ANCHOR_GRADE_CONNECTOR_RE);
      if (conn) rest = rest.slice(conn[0].length);
      const gradeMatch = rest.match(GRADE_AT_START_RE);
      if (!gradeMatch) continue;
      const matchStart = limit - rest.length;
      const key = normalizeWhoGradeToken(gradeMatch[1] ?? gradeMatch[2]);
      rest = rest.slice(gradeMatch[0].length);
      const paired = rest.match(PAIRED_GRADE_AFTER_RE);
      if (paired) {
        const pairedKey = normalizeWhoGradeToken(paired[1] ?? paired[2]);
        if (!pairedKey || pairedKey !== key) continue;
        rest = rest.slice(paired[0].length);
      }
      if (isInsideOuterQuoteSpan(sentence, matchStart, limit - rest.length)) continue;
      rest = rest.replace(CLOSING_DELIM_RE, '');
      const localWho = parseOpinionScaleMentions(sentence.slice(anchor.start, limit)).who;
      const restHasOther = new RegExp(`(?<![A-Za-z])(${WHO_EN_TOKEN_SOURCE})(?![A-Za-z])|${WHO_KO_TOKEN_SOURCE}`, 'i').test(rest);
      if (!key || restHasOther || localWho.some((m) => (m.canonicalKey && m.canonicalKey !== key) || m.internalMismatch || m.clinicalParen?.kind === 'mixed')) {
        continue;
      }
      if (EXPLICIT_WHO_TAIL_RE.test(rest) || (limit < sentence.length && /^(?:\s*등급)?\s*\/\s*$/.test(rest))) {
        affirmed.add(key);
      }
    }
  }
  return affirmed.size === 1 ? [...affirmed][0] : null;
}

export interface AutoReplaceableWhoMatch {
  key: WhoGradeKey;
  spanStart: number;
  spanEnd: number;
  mention: WhoMention;
}

/** 수동 동기화에서 한국형·Naranjo 점수 언급을 안전하게 치환할 수 있는지 전체 문장 구조로 판정한다. */
export function canSafelySyncScaleMention(
  text: string,
  mention: { start: number; end: number; score: string; paren?: { kind: 'pure_grade' | 'mixed' | 'clinical_note' } },
  sameScaleMentions: ReadonlyArray<{ start: number; end: number; score: string }>,
  targetPair?: SyncPairTarget,
): boolean {
  if ((mention.paren && mention.paren.kind !== 'pure_grade') || isSpanQuotedInLine(text, mention.start, mention.end)) return false;
  const { sentStart, sentEnd } = sentenceBounds(text, mention.start, mention.end);
  if (sameScaleMentions.some((o) => o.start >= sentStart && o.end <= sentEnd && o.score !== mention.score)) return false;
  return isCleanSyncSentence(text, sentStart, sentEnd, targetPair);
}

/** 수동 동기화 및 AI 의견 수정에서 WHO-UMC 언급을 안전하게 치환할 수 있는지 단일 전체 문장 구조로 판정한다. */
export function canSafelySyncWhoMention(
  text: string,
  mention: WhoMention,
  sentenceWhoMentions?: ReadonlyArray<WhoMention>,
  targetPair?: SyncPairTarget,
): boolean {
  if (!mention.anchored || mention.sharedWithOtherScale || mention.internalMismatch || mention.clinicalParen || !mention.canonicalKey) {
    return false;
  }
  if (isSpanQuotedInLine(text, mention.unitStart, mention.unitEnd)) return false;
  const { sentStart, sentEnd } = sentenceBounds(text, mention.start, mention.unitEnd);
  const sameWho = sentenceWhoMentions ?? extractWhoMentions(text.slice(sentStart, sentEnd)).map((m) => ({ ...m, start: m.start + sentStart, end: m.end + sentStart }));
  if (sameWho.some((o) => o.start >= sentStart && o.end <= sentEnd && o.canonicalKey && o.canonicalKey !== mention.canonicalKey)) {
    return false;
  }
  return isCleanSyncSentence(text, sentStart, sentEnd, targetPair);
}

/** AI opinionFix 경로에서도 수동 동기화와 동일한 `canSafelySyncWhoMention` 안전 기준을 사용한다. */
export function findAutoReplaceableWhoMention(
  sentence: string,
  targetPair?: SyncPairTarget,
): AutoReplaceableWhoMatch | null {
  const trimmed = (sentence ?? '').trim();
  if (!trimmed) return null;
  const parsed = parseOpinionScaleMentions(trimmed);
  if (parsed.who.length !== 1) return null;
  const [mention] = parsed.who;
  if (!mention.canonicalKey || !canSafelySyncWhoMention(trimmed, mention, parsed.who, targetPair)) {
    return null;
  }
  return { key: mention.canonicalKey, spanStart: mention.unitStart, spanEnd: mention.unitEnd, mention };
}

export function sentenceAround(text: string, start: number, end: number): string {
  const from = text.slice(0, start).search(/[^.!?。\n;]*$/);
  const to = text.slice(end).search(/[.!?。\n;]|$/) + end;
  return text.slice(from, /[.!?。]/.test(text[to] ?? '') ? to + 1 : to).trim();
}
