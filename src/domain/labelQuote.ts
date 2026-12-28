import type { LabelQuotePick, LiteratureItem } from '../types/adr';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';

type LabelItem = Pick<LiteratureItem, 'role' | 'status' | 'quote' | 'reactionQuotes'>;

/** 표가 한 줄로 이어진 영문 라벨은 문장이 1,500자를 넘기도 한다. 이보다 길면 공백에서 나눈다. */
const LONG_SENTENCE_CHARS = 400;

/** 이상반응 본문을 읽어 온 허가사항·라벨인지 본다. 링크, DUR 안내, 논문 제목, 라벨 제목은 아니다. */
export function isLabelItem(item: LabelItem): boolean {
  return !isLinkOnlyLiteratureItem(item)
    && Boolean(item.quote.trim())
    && (item.role.includes('FDA 라벨') || (item.role.includes('1순위') && !item.role.includes('DUR')));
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

function wholeSentences(quote: string): string[] {
  const text = quote.trim().replace(/^“|”$/g, '');
  const segmenter = new Intl.Segmenter(/[가-힣]/.test(text) ? 'ko' : 'en', { granularity: 'sentence' });
  return text.split('\n')
    .flatMap((line) => Array.from(segmenter.segment(line), ({ segment }) => segment.trim()))
    .filter(Boolean);
}

/** 라벨 원문을 문장으로 나눈다. AI가 고를 번호와 화면에 보여 줄 문장이 여기서 나온다. */
export function labelSentences(quote: string): string[] {
  return wholeSentences(quote).flatMap(splitLong);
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
  for (const term of isLabelItem(item) ? new Set(terms.map((value) => value.trim())) : []) {
    const picks = item.reactionQuotes?.[term];
    if (picks?.length === 0) missing.push(term);
    ranked.push(...(picks ?? []).map((pick) => ({ pick, exact: isSameWord(pick.word, term) })));
  }
  const quotes = new Map<string, LabelQuote>();
  for (const { pick } of [...ranked.filter((entry) => entry.exact), ...ranked.filter((entry) => !entry.exact)]) {
    const quote = quotes.get(pick.sentence) ?? { sentence: pick.sentence, words: [] };
    if (!quote.words.includes(pick.word)) quote.words.push(pick.word);
    quotes.set(pick.sentence, quote);
  }
  return { quotes: [...quotes.values()], missing };
}

/** 밖으로 내보내는 글에 쓸 문장. 긴 문장을 나눈 조각은 `위약군에서만` 같은 조건이 떨어져 나갔을 수 있어 뺀다. */
export function exportableLabelSentences(item: LabelItem, terms: readonly string[]): string[] {
  const whole = new Set(wholeSentences(item.quote));
  return matchLabelReactions(item, terms).quotes.map(({ sentence }) => sentence).filter((sentence) => whole.has(sentence));
}

/** 다시 조회한 라벨의 원문이 같으면 앞서 고른 문장을 이어 쓴다. */
export function carryReactionQuotes(next: readonly LiteratureItem[], previous: readonly LiteratureItem[]): LiteratureItem[] {
  const known = new Map<string, LiteratureItem['reactionQuotes']>();
  for (const { quote, reactionQuotes } of previous) {
    if (reactionQuotes) known.set(quote, { ...known.get(quote), ...reactionQuotes });
  }
  return next.map((item) => {
    const carried = known.get(item.quote);
    return carried ? { ...item, reactionQuotes: { ...carried, ...item.reactionQuotes } } : item;
  });
}

/** 근거가 바뀌었는지 비교할 값. 나중에 채워지는 문장 표시는 근거 변경이 아니다. */
export function evidenceFingerprint(evidence: readonly LiteratureItem[]): string {
  return JSON.stringify(evidence, (key, value: unknown) => (key === 'reactionQuotes' ? undefined : value));
}
