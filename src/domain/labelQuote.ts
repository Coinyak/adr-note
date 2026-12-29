import type { LabelQuotePick, LiteratureItem } from '../types/adr';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';

type LabelItem = Pick<LiteratureItem, 'role' | 'status' | 'quote' | 'abstractText' | 'reactionQuotes'>;

/** 표가 한 줄로 이어진 영문 라벨은 문장이 1,500자를 넘기도 한다. 이보다 길면 공백에서 나눈다. */
const LONG_SENTENCE_CHARS = 400;

/** 이상반응 본문을 읽어 온 허가사항·라벨인지 본다. 링크, DUR 안내, 논문 제목, 라벨 제목은 아니다. */
export function isLabelItem(item: LabelItem): boolean {
  return !isLinkOnlyLiteratureItem(item)
    && Boolean(item.quote.trim())
    && (item.role.includes('FDA 라벨') || isLiverTox(item) || (item.role.includes('1순위') && !item.role.includes('DUR')));
}

/** 앱에 들어 있는 간독성 자료. 보고한 이상반응이 적힌 문장을 찾았을 때만 근거에 더한다. */
export const isLiverTox = (item: Pick<LiteratureItem, 'role'>) => item.role.includes('LiverTox');

/** AI가 문장을 고를 원문. 라벨은 본문, 논문은 초록이고, 둘 다 없으면 빈 글이다. */
export function quotableText(item: LabelItem): string {
  return isLabelItem(item) ? item.quote : item.abstractText?.trim() ?? '';
}

function splitLong(sentence: string): string[] {
  const parts: string[] = [];
  let rest = sentence;
  for (let space = 0; rest.length > LONG_SENTENCE_CHARS; rest = rest.slice(space + 1)) {
    space = rest.lastIndexOf(' ', LONG_SENTENCE_CHARS);
    if (space <= 0) break;
    parts.push(rest.slice(0, space));
  }
  return [...parts, rest];
}

const labelLines = (quote: string) => quote.trim().replace(/^“|”$/g, '').split('\n');
const isTableRow = (line: string) => line.startsWith('|');

function wholeSentences(quote: string): string[] {
  const segmenter = new Intl.Segmenter(/[가-힣]/.test(quote) ? 'ko' : 'en', { granularity: 'sentence' });
  return labelLines(quote)
    .flatMap((line) => isTableRow(line) ? [line.trim()] : Array.from(segmenter.segment(line), ({ segment }) => segment.trim()))
    .filter(Boolean);
}

/** 라벨 원문을 문장으로 나눈다. AI가 고를 번호와 화면에 보여 줄 문장이 여기서 나온다. */
export function labelSentences(quote: string): string[] {
  return wholeSentences(quote).flatMap(splitLong);
}

const tableCells = (row: string) => row.split('|').slice(1, -1).map((cell) => cell.trim());

/** 제목이 표 안에 없으면 표 바로 위의 줄을 준다. `위약군에서만 보고된 이상반응` 같은 제목이 여기에 있다. */
export function lineAboveTable(sentences: readonly string[], index: number): string | null {
  const above = sentences[index - 1];
  const startsTable = above !== undefined && isTableRow(sentences[index]) && !isTableRow(above);
  return startsTable && tableCells(sentences[index]).length > 1 ? above : null;
}

/**
 * 표의 행은 숫자와 칸만으로 뜻을 알 수 없으므로 그 표의 제목과 머리글 행을 원문에서 찾아 붙인다.
 * 칸이 하나뿐인 행은 제목이고, 글이 두 칸 이상인 첫 행이 머리글이다. 머리글이 여러 줄이면 병합된 첫 칸이 아래 줄에도 같은 말로 적혀 있다.
 */
function tableHeading(lines: readonly string[], row: string): string[] {
  const at = isTableRow(row) ? lines.indexOf(row) : -1;
  if (at < 0) return [];
  let first = at;
  while (first > 0 && isTableRow(lines[first - 1]) && tableCells(lines[first]).length > 1) first -= 1;
  let end = first;
  while (end < at && tableCells(lines[end]).filter(Boolean).length < 2) end += 1;
  const [name] = tableCells(lines[end]);
  do end += 1; while (end < at && tableCells(lines[end])[0] === name);
  return lines.slice(first, Math.min(end, at));
}

/** AI가 답한 말이 문장에 적힌 자리. 낱말의 앞부분부터 맞아야 한다. `AST`는 `Gastric`에, `두통`은 `편두통`에 있는 말이 아니다. */
export function findWord(sentence: string, word: string): { start: number; end: number } | null {
  const text = word.trim();
  if (!text) return null;
  const pattern = new RegExp(`(?<![a-z가-힣])${text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![a-z])`, 'i');
  const match = pattern.exec(sentence);
  return match && { start: match.index, end: match.index + match[0].length };
}

export interface LabelQuote {
  sentence: string;
  /** 문장이 표의 행이면 그 표의 제목과 머리글. 바로 앞에 보여 준 행과 같은 표이면 비운다. */
  heading: string[];
  /** 이 문장에서 보고한 이상반응에 해당하는 말. 화면에서 색으로 표시한다. */
  words: string[];
}

export interface LabelReactionMatch {
  /** 이름이 그대로 적힌 문장이 먼저, 같은 뜻의 다른 말로 적힌 문장이 그다음이다. */
  quotes: LabelQuote[];
  /** AI가 라벨에 없다고 답한 이상반응. 아직 묻지 못한 이상반응은 넣지 않는다. */
  missing: string[];
}

export const isSameWord = (left: string, right: string) => left.replace(/\s+/g, '').toLowerCase() === right.replace(/\s+/g, '').toLowerCase();

/** AI가 고른 문장을 이상반응 전체에 걸쳐 모은다. 앱은 문장을 스스로 찾지 않는다. */
export function matchLabelReactions(item: LabelItem, terms: readonly string[]): LabelReactionMatch {
  const ranked: { pick: LabelQuotePick; exact: boolean }[] = [];
  const missing: string[] = [];
  const text = quotableText(item);
  for (const term of text ? new Set(terms.map((value) => value.trim())) : []) {
    const picks = item.reactionQuotes?.[term];
    if (picks?.length === 0) missing.push(term);
    ranked.push(...(picks ?? []).map((pick) => ({ pick, exact: isSameWord(pick.word, term) })));
  }
  const quotes = new Map<string, LabelQuote>();
  for (const { pick } of [...ranked.filter((entry) => entry.exact), ...ranked.filter((entry) => !entry.exact)]) {
    const quote = quotes.get(pick.sentence) ?? { sentence: pick.sentence, heading: [], words: [] };
    if (!quote.words.includes(pick.word)) quote.words.push(pick.word);
    quotes.set(pick.sentence, quote);
  }
  const lines = labelLines(text);
  let shown = '';
  for (const quote of quotes.values()) {
    const heading = tableHeading(lines, quote.sentence);
    if (heading.join('\n') !== shown) quote.heading = heading;
    shown = heading.join('\n');
  }
  return { quotes: [...quotes.values()], missing };
}

/** 밖으로 내보내는 글에 쓸 문장. 긴 문장을 나눈 조각은 `위약군에서만` 같은 조건이 떨어져 나갔을 수 있어 뺀다. */
export function exportableLabelSentences(item: LabelItem, terms: readonly string[]): string[] {
  const whole = new Set(wholeSentences(quotableText(item)));
  return matchLabelReactions(item, terms).quotes
    .filter(({ sentence }) => whole.has(sentence))
    .map(({ heading, sentence }) => [...heading, sentence].join('\n'));
}

/** 보고 글에 실을 인용. 라벨은 고른 문장만, 논문은 제목과 고른 초록 문장을 준다. 고른 문장이 없는 라벨은 빈 글이다. */
export function citationText(item: LabelItem, terms: readonly string[]): string {
  const sentences = exportableLabelSentences(item, terms);
  return (isLabelItem(item) ? sentences : [item.quote, ...sentences]).join('\n');
}

export interface CarryReactionQuotesOptions {
  /** 지정하면 현재 이상반응 이름에 해당하는 인용만 유지한다. */
  terms?: readonly string[];
  /** 지정하면 LiverTox 항목은 이 URL→원문 맵과 일치하고 유효 인용이 남은 것만 유지·복원한다. */
  validLiverTox?: ReadonlyMap<string, string>;
}

function validPicks(picks: unknown): LabelQuotePick[] {
  if (!Array.isArray(picks)) return [];
  return picks.filter((pick): pick is LabelQuotePick => (
    Boolean(pick)
    && typeof pick === 'object'
    && typeof (pick as LabelQuotePick).sentence === 'string'
    && Boolean((pick as LabelQuotePick).sentence.trim())
    && typeof (pick as LabelQuotePick).word === 'string'
  ));
}

function filterReactionQuotes(
  reactionQuotes: LiteratureItem['reactionQuotes'],
  allowedTerms: ReadonlySet<string> | null,
  dropEmpty = false,
): LiteratureItem['reactionQuotes'] {
  if (!reactionQuotes) return undefined;
  const entries = Object.entries(reactionQuotes).flatMap(([term, picks]) => {
    if (allowedTerms && !allowedTerms.has(term.trim())) return [];
    const cleaned = validPicks(picks);
    if (dropEmpty && cleaned.length === 0) return [];
    return [[term, cleaned] as const];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const hasPositiveQuote = (reactionQuotes: LiteratureItem['reactionQuotes']) => (
  Object.values(reactionQuotes ?? {}).some((picks) => picks.length > 0)
);

function withoutReactionQuotes(item: LiteratureItem): LiteratureItem {
  const copy = { ...item };
  delete copy.reactionQuotes;
  return copy;
}

/** 다시 조회한 라벨의 원문이 같으면 앞서 고른 문장을 이어 쓰고, 조건이 주어지면 유효한 LiverTox 인용도 유지한다. */
export function carryReactionQuotes(
  next: readonly LiteratureItem[],
  previous: readonly LiteratureItem[],
  options?: CarryReactionQuotesOptions,
): LiteratureItem[] {
  const allowedTerms = options?.terms
    ? new Set(options.terms.map((term) => term.trim()).filter(Boolean))
    : null;
  const validLiverTox = options?.validLiverTox;
  const known = new Map<string, LiteratureItem['reactionQuotes']>();
  const knownLiverTox = new Map<string, { item: LiteratureItem; reactionQuotes: LiteratureItem['reactionQuotes'] }>();
  for (const prev of previous) {
    if (isLiverTox(prev)) {
      if (validLiverTox && validLiverTox.get(prev.url) !== prev.quote) continue;
      const existing = knownLiverTox.get(prev.url);
      if (existing && existing.item.quote !== prev.quote) continue;
      knownLiverTox.set(prev.url, {
        item: prev,
        reactionQuotes: prev.reactionQuotes
          ? { ...existing?.reactionQuotes, ...prev.reactionQuotes }
          : existing?.reactionQuotes,
      });
      continue;
    }
    if (prev.reactionQuotes) known.set(prev.quote, { ...known.get(prev.quote), ...prev.reactionQuotes });
  }
  const seenLiverToxUrls = new Set<string>();
  const carried = next.flatMap((item) => {
    if (isLiverTox(item)) {
      if (validLiverTox && validLiverTox.get(item.url) !== item.quote) return [];
      seenLiverToxUrls.add(item.url);
      const prevEntry = knownLiverTox.get(item.url);
      const merged = prevEntry && prevEntry.item.quote === item.quote && prevEntry.reactionQuotes
        ? { ...prevEntry.reactionQuotes, ...item.reactionQuotes }
        : item.reactionQuotes;
      const filtered = filterReactionQuotes(merged, allowedTerms);
      if (validLiverTox && !hasPositiveQuote(filtered)) return [];
      return [filtered ? { ...item, reactionQuotes: filtered } : withoutReactionQuotes(item)];
    }
    const prevQuotes = known.get(item.quote);
    const merged = prevQuotes ? { ...prevQuotes, ...item.reactionQuotes } : item.reactionQuotes;
    const filtered = filterReactionQuotes(merged, allowedTerms);
    if (!filtered) return [item.reactionQuotes ? withoutReactionQuotes(item) : item];
    return [{ ...item, reactionQuotes: filtered }];
  });
  if (!validLiverTox) return carried;
  for (const [url, { item, reactionQuotes }] of knownLiverTox) {
    if (seenLiverToxUrls.has(url) || validLiverTox.get(url) !== item.quote) continue;
    const filtered = filterReactionQuotes(reactionQuotes, allowedTerms, true);
    if (!hasPositiveQuote(filtered)) continue;
    carried.push({ ...item, reactionQuotes: filtered });
  }
  return carried;
}

/** 근거가 바뀌었는지 비교할 값. 리뷰 뒤에 채워지는 문장 표시와 간독성 자료는 근거 변경이 아니다. */
export function evidenceFingerprint(evidence: readonly LiteratureItem[]): string {
  return JSON.stringify(evidence.filter((item) => !isLiverTox(item)), (key, value: unknown) => (key === 'reactionQuotes' ? undefined : value));
}
