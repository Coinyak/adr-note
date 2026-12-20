import type { MeddraSourceSegment } from '../types/meddra';

export interface MeddraSourceInput {
  label: string;
  text: string;
}

/**
 * Splits source texts into line-addressed evidence segments. Blank lines are ignored so
 * blank-line-only variants keep the same segment IDs.
 */
export function buildMeddraSourceSegments(sources: readonly MeddraSourceInput[]): MeddraSourceSegment[] {
  const segments: MeddraSourceSegment[] = [];
  let counter = 0;
  const seen = new Set<string>();
  for (const source of sources) {
    const lines = source.text.replace(/\r\n?/g, '\n').split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const key = `${source.label}\u241f${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      counter += 1;
      segments.push({
        id: `S${String(counter).padStart(4, '0')}`,
        quote: line,
        sourceLabel: source.label,
      });
    }
  }
  return segments;
}

export function buildMeddraReviewSourceInputs(args: {
  detail?: string;
  rawEmr?: string;
  originalDetail?: string;
}): MeddraSourceInput[] {
  const sources: MeddraSourceInput[] = [];
  const detail = args.detail?.trim() ?? '';
  const rawEmr = args.rawEmr?.trim() ?? '';
  const original = args.originalDetail?.trim() ?? '';
  if (detail) sources.push({ label: '상세내용', text: args.detail as string });
  if (rawEmr && rawEmr !== detail) sources.push({ label: '원시 EMR', text: args.rawEmr as string });
  if (original && original !== detail && original !== rawEmr) {
    sources.push({ label: '원본 본문', text: args.originalDetail as string });
  }
  return sources;
}
