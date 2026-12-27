import { buildAnalyteMap, extractAnalyteEntries } from './numericAnalytes';
import { isReferenceNumericContext, type AnalyteEntry } from './numericEvidence';
import type { SpanLike } from './types';

function addEntriesBySpanOffset(
  fullText: string,
  ranges: ReadonlyArray<{ id: string; start: number; end: number }>,
  spanEntries: Map<string, Map<string, AnalyteEntry[]>>,
): void {
  for (const [analyte, list] of extractAnalyteEntries(fullText, true)) {
    for (const entry of list) {
      if (isReferenceNumericContext(fullText, entry.start, entry.end)) continue;
      const owner = ranges.find((range) => entry.start >= range.start && entry.start < range.end);
      if (!owner) continue;
      const map = spanEntries.get(owner.id);
      if (!map) continue;
      if (!map.has(analyte)) map.set(analyte, []);
      map.get(analyte)!.push(entry);
    }
  }
}

/** 표 머리글이 2,000자 스팬 경계에서 끊기지 않게 원문 전체에서 읽고 셀의 문자 위치로 스팬에 연결한다. */
export function buildSourceSpanEntries(
  original: string,
  sourceSpans: readonly SpanLike[],
): Map<string, Map<string, AnalyteEntry[]>> {
  const spanEntries = new Map<string, Map<string, AnalyteEntry[]>>();
  const indexed = sourceSpans.map((span, idx) => ({
    span,
    id: String(span.spanId ?? span.span_id ?? '') || String(idx),
    text: String(span.rawExcerpt ?? span.raw_excerpt ?? ''),
  }));
  for (const { id, text } of indexed) {
    if (text.trim()) spanEntries.set(id, new Map());
  }
  if (original.trim()) {
    const resolved: Array<{ id: string; start: number; end: number }> = [];
    const unresolved: Array<{ id: string; text: string }> = [];
    let cursor = 0;
    for (const item of indexed) {
      if (!item.text.trim()) continue;
      const startOpt = item.span.charStart ?? item.span.char_start;
      const endOpt = item.span.charEnd ?? item.span.char_end;
      if (typeof startOpt === 'number' && typeof endOpt === 'number' && startOpt >= 0 && startOpt < endOpt && endOpt <= original.length) {
        resolved.push({ id: item.id, start: startOpt, end: endOpt });
        cursor = Math.max(cursor, endOpt);
        continue;
      }
      const found = original.indexOf(item.text, cursor);
      if (found >= 0) {
        resolved.push({ id: item.id, start: found, end: found + item.text.length });
        cursor = found + item.text.length;
      } else {
        unresolved.push({ id: item.id, text: item.text });
      }
    }
    if (resolved.length > 0) addEntriesBySpanOffset(original, resolved, spanEntries);
    for (const item of unresolved) spanEntries.set(item.id, buildAnalyteMap(item.text));
    return spanEntries;
  }
  const nonEmpty = indexed.filter((item) => item.text.trim());
  if (nonEmpty.length === 0) return spanEntries;
  const ranges: Array<{ id: string; start: number; end: number }> = [];
  let joined = '';
  for (let i = 0; i < nonEmpty.length; i += 1) {
    if (i > 0 && !nonEmpty[i - 1].text.endsWith('\n')) joined += '\n\n';
    const start = joined.length;
    joined += nonEmpty[i].text;
    ranges.push({ id: nonEmpty[i].id, start, end: joined.length });
  }
  addEntriesBySpanOffset(joined, ranges, spanEntries);
  return spanEntries;
}
