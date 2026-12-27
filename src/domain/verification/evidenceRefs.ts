import { refId, spanIdOf, spanText } from './spanGuard';
import type { SpanLike, SpanRefLike } from './types';

const quoteOf = (ref: SpanRefLike) => (typeof ref.quote === 'string' ? ref.quote.trim() : '');
const numberOf = (id: string) => Number(id.replace(/\D/g, ''));

/** 옮겨 적을 때 바뀌어도 뜻이 같은 글자. 부등호·부호·줄표·물결표처럼 값이나 판정을 바꾸는 기호는 넣지 않는다. */
const COSMETIC_RE = /[\s"'“”‘’`「」『』()[\]{}.,:;·•*…]/u;
const DASH_RE = /[\p{Pd}\u2212]/u;
const isDigit = (ch: string | undefined) => ch !== undefined && /\d/.test(ch);

/** 비교할 글자만 남기고 원문 위치를 함께 적는다. 숫자 사이에서 뺀 글자는 빈칸으로 남겨 `1, 5`가 `15`가 되지 않게 한다. */
function comparable(value: string): { compact: string; starts: number[]; ends: number[] } {
  let compact = '';
  const starts: number[] = [];
  const ends: number[] = [];
  const push = (text: string, start: number, end: number) => {
    compact += text;
    for (let unit = 0; unit < text.length; unit += 1) { starts.push(start); ends.push(end); }
  };
  for (let i = 0; i < value.length; ) {
    const ch = String.fromCodePoint(value.codePointAt(i)!);
    const next = i + ch.length;
    const inNumber = isDigit(value[next]) && (ch === '.' || (/[,:]/.test(ch) && isDigit(value[i - 1])));
    if (!COSMETIC_RE.test(ch) || inNumber) {
      if (isDigit(ch) && isDigit(compact[compact.length - 1]) && !isDigit(value[i - 1])) push(' ', i, i);
      push(DASH_RE.test(ch) ? '-' : /[∼～〜]/.test(ch) ? '~' : ch, i, next);
    }
    i = next;
  }
  return { compact, starts, ends };
}

/** 찾은 자리가 더 긴 숫자의 일부이면 같은 값이 아니다. */
const cutsNumber = (text: string, start: number, end: number) =>
  (isDigit(text[start]) && /(?:[\d.]|\d[,:/\p{Pd}]|\d\s*[~∼～〜]\s*)$/u.test(text.slice(Math.max(0, start - 8), start)))
  || (isDigit(text[end - 1]) && /^(?:\d|[.,:/\p{Pd}]\d|\s*[~∼～〜]\s*\d)/u.test(text.slice(end, end + 8)));

/** 공백·따옴표·쉼표·줄표 모양을 다르게 옮긴 인용을 찾아 원문에 적힌 글자 그대로 돌려준다. 글자·숫자·부등호·부호가 다르면 null이다. */
function sourceQuote(text: string, quote: string): string | null {
  if (text.includes(quote)) return quote;
  if (!quote) return null;
  if (/\s/.test(quote)) {
    const words = quote.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const wsMatch = text.match(new RegExp(words.join('\\s+')))?.[0];
    if (wsMatch) return wsMatch;
  }
  const needle = comparable(quote);
  if (!needle.compact) return null;
  const target = comparable(text);
  const last = needle.compact.length - 1;
  let pos = target.compact.indexOf(needle.compact);
  while (pos >= 0 && cutsNumber(text, target.starts[pos], target.ends[pos + last])) pos = target.compact.indexOf(needle.compact, pos + 1);
  if (pos < 0) return null;
  let start = target.starts[pos];
  let end = target.ends[pos + last];
  const lead = quote.slice(0, needle.starts[0]);
  const tail = quote.slice(needle.ends[needle.ends.length - 1]);
  if (lead && text.slice(Math.max(0, start - lead.length), start) === lead) start -= lead.length;
  if (tail && text.slice(end, end + tail.length) === tail) end += tail.length;
  return text.slice(start, end);
}

/**
 * AI가 구간 번호를 틀리게 적은 인용을, 원문에서 같은 문구가 있고 번호가 가장 가까운 구간으로 바로잡는다.
 * 인용은 화면에 근거로 보이므로, 맞는 인용이 하나라도 있으면 원문에 없는 인용만 뺀다. 맞는 인용이 없는 행은 그대로 두어 V1이 확인 표시를 하게 한다.
 */
export function alignEvidenceRefs<T extends object>(rows: readonly T[], spans: readonly SpanLike[]): T[] {
  const byId = new Map(spans.map((span) => [spanIdOf(span), spanText(span)]));
  const align = (ref: SpanRefLike): SpanRefLike | null => {
    const quote = quoteOf(ref);
    if (byId.get(refId(ref))?.includes(quote)) return ref;
    const cited = numberOf(refId(ref));
    const [best] = (quote ? [...byId] : []).flatMap(([spanId, text]) => {
      const found = sourceQuote(text, quote);
      return found === null ? [] : [{ quote: found, spanId, exact: found === quote }];
    }).sort((a, b) => Number(!a.exact) - Number(!b.exact) || Math.abs(numberOf(a.spanId) - cited) - Math.abs(numberOf(b.spanId) - cited));
    return best ? { quote: best.quote, spanId: best.spanId } : null;
  };
  return rows.map((row) => {
    const raw = (row as { evidenceSpans?: unknown }).evidenceSpans;
    if (!Array.isArray(raw)) return row;
    // AI가 null이나 숫자를 섞어 보내도 나머지 행까지 버리지 않는다.
    const refs = raw.filter((ref): ref is SpanRefLike => Boolean(ref) && typeof ref === 'object')
      .map((ref) => (typeof ref.quote === 'string' || ref.quote === undefined ? ref : { ...ref, quote: quoteOf(ref) }));
    const aligned = refs.map(align).filter((ref) => ref !== null);
    const lostAllQuotes = refs.some(quoteOf) && !aligned.some(quoteOf);
    return { ...row, evidenceSpans: aligned.length > 0 && !lostAllQuotes ? aligned : refs };
  });
}
