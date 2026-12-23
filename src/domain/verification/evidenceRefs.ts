import { refId, spanIdOf, spanText } from './spanGuard';
import type { SpanLike, SpanRefLike } from './types';

/**
 * AI가 구간 번호를 틀리게 적은 인용을, 원문에서 같은 문구가 있는 가장 가까운 구간으로 바로잡는다.
 * 원문에 없는 인용은 맞는 인용이 하나라도 있으면 그 인용만 뺀다. 맞는 인용이 없는 행은 그대로 두어 V1이 판단하게 한다.
 */
export function alignEvidenceRefs<T extends object>(rows: readonly T[], spans: readonly SpanLike[]): T[] {
  const texts = spans.map(spanText);
  const ids = spans.map(spanIdOf);
  const align = (ref: SpanRefLike): SpanRefLike | null => {
    const quote = (ref.quote ?? '').trim();
    const cited = ids.indexOf(refId(ref));
    if (cited >= 0 && texts[cited].includes(quote)) return ref;
    const found = quote ? texts.flatMap((text, at) => (text.includes(quote) ? [at] : [])) : [];
    if (found.length === 0) return null;
    const nearest = found.reduce((best, at) => (Math.abs(at - cited) < Math.abs(best - cited) ? at : best));
    return { quote: ref.quote, spanId: ids[nearest] };
  };
  return rows.map((row) => {
    const refs = (row as { evidenceSpans?: SpanRefLike[] }).evidenceSpans;
    if (!Array.isArray(refs)) return row;
    const aligned = refs.map(align).filter((ref) => ref !== null);
    const lostAllQuotes = refs.some((ref) => (ref.quote ?? '').trim()) && !aligned.some((ref) => (ref.quote ?? '').trim());
    return aligned.length > 0 && !lostAllQuotes ? { ...row, evidenceSpans: aligned } : row;
  });
}
