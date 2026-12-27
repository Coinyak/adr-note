import { refId, spanIdOf, spanText } from './spanGuard';
import type { SpanLike, SpanRefLike } from './types';

const quoteOf = (ref: SpanRefLike) => (typeof ref.quote === 'string' ? ref.quote.trim() : '');
const numberOf = (id: string) => Number(id.replace(/\D/g, ''));

const IGNORABLE_RE = /[\p{P}\p{S}\s]/u;
/** 숫자 사이의 구두점(`1.5`, `12~16`, `2026-01-10`)은 값의 일부다. 줄표 모양만 하나로 맞추고 지우지 않는다. */
const inNumber = (value: string, start: number, end: number) => /\d/.test(value[start - 1] ?? '') && /\d/.test(value[end] ?? '');

function stripIgnorableWithMap(value: string): { compact: string; starts: number[]; ends: number[] } {
  let compact = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < value.length; ) {
    const codePoint = value.codePointAt(i)!;
    const ch = String.fromCodePoint(codePoint);
    const next = i + ch.length;
    const kept = !IGNORABLE_RE.test(ch) ? ch
      : /\S/.test(ch) && inNumber(value, i, next) ? (/\p{Pd}/u.test(ch) ? '-' : ch) : '';
    if (kept) {
      compact += kept;
      starts.push(i);
      ends.push(next);
    }
    i = next;
  }
  return { compact, starts, ends };
}

/** 공백·구두점·기호를 다르게 옮긴 인용을 찾아 원문에 적힌 글자 그대로 돌려준다. 글자나 숫자가 다르면 null이다. */
function sourceQuote(text: string, quote: string): string | null {
  if (text.includes(quote)) return quote;
  if (!quote) return null;
  if (/\s/.test(quote)) {
    const words = quote.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const wsMatch = text.match(new RegExp(words.join('\\s+')))?.[0];
    if (wsMatch) return wsMatch;
  }
  const needle = stripIgnorableWithMap(quote);
  if (!needle.compact) return null;
  const target = stripIgnorableWithMap(text);
  const pos = target.compact.indexOf(needle.compact);
  if (pos < 0) return null;
  let start = target.starts[pos];
  let end = target.ends[pos + needle.compact.length - 1];
  const lead = quote.slice(0, needle.starts[0]);
  const tail = quote.slice(needle.ends[needle.ends.length - 1]);
  if (lead && text.slice(Math.max(0, start - lead.length), start) === lead) start -= lead.length;
  if (tail && text.slice(end, end + tail.length) === tail) end += tail.length;
  return text.slice(start, end);
}

/**
 * AI가 구간 번호를 틀리게 적은 인용을, 원문에서 같은 문구가 있고 번호가 가장 가까운 구간으로 바로잡는다.
 * 원문에 없는 인용은 맞는 인용이 하나라도 있으면 그 인용만 뺀다. 맞는 인용이 없는 행은 그대로 두어 V1이 판단하게 한다.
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
