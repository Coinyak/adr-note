import { refId, spanIdOf, spanText } from './spanGuard';
import type { SpanLike, SpanRefLike } from './types';

const quoteOf = (ref: SpanRefLike) => (typeof ref.quote === 'string' ? ref.quote.trim() : '');
const numberOf = (id: string) => Number(id.replace(/\D/g, ''));

/** 원문의 탭·줄바꿈·겹친 빈칸을 다르게 옮긴 인용을 원문에 적힌 글자로 돌려준다. 글자가 하나라도 다르면 null이다. */
function sourceQuote(text: string, quote: string): string | null {
  if (text.includes(quote)) return quote;
  if (!quote || !/\s/.test(quote)) return null;
  const words = quote.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.match(new RegExp(words.join('\\s+')))?.[0] ?? null;
}

/**
 * AI가 구간 번호를 틀리게 적은 인용을, 원문에서 같은 문구가 있고 번호가 가장 가까운 구간으로 바로잡는다.
 * 원문에 없는 인용은 맞는 인용이 하나라도 있으면 그 인용만 뺀다. 맞는 인용이 없는 행은 그대로 두어 V1이 판단하게 한다.
 */
export function alignEvidenceRefs<T extends object>(rows: readonly T[], spans: readonly SpanLike[]): T[] {
  const byId = new Map(spans.map((span) => [spanIdOf(span), spanText(span)]));
  const align = (ref: SpanRefLike): SpanRefLike | null => {
    const quote = quoteOf(ref);
    const own = sourceQuote(byId.get(refId(ref)) ?? '', quote);
    if (own !== null && byId.has(refId(ref))) return own === quote ? ref : { ...ref, quote: own };
    const cited = numberOf(refId(ref));
    const [nearest] = (quote ? [...byId] : []).flatMap(([spanId, text]) => {
      const found = sourceQuote(text, quote);
      return found === null ? [] : [{ quote: found, spanId }];
    }).sort((a, b) => Math.abs(numberOf(a.spanId) - cited) - Math.abs(numberOf(b.spanId) - cited));
    return nearest ?? null;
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
