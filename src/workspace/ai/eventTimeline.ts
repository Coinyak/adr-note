import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';
import { buildTimelinePrompt, splitEmrIntoChunks } from '../../utils/promptStages';

/** AI가 원문에서 찾은 사건 하나. 시각을 모르면 time이 날짜뿐이거나 비어 있다. */
export interface TimelineEvent { time: string; event: string; quote: string }

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const pad2 = (value: string) => value.padStart(2, '0');

/** 날짜·시각 표기를 비교 가능한 형태로 맞춘다. 비날짜 문자열("미상" 등)은 빈 문자열로 둔다. */
function normalizeEventTime(raw: string): string {
  const trimmed = raw.trim();
  const dated = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?/);
  if (dated) {
    const date = `${dated[1]}-${pad2(dated[2])}-${pad2(dated[3])}`;
    return dated[4] ? `${date} ${pad2(dated[4])}:${dated[5]}` : date;
  }
  const clockOnly = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  return clockOnly ? `${pad2(clockOnly[1])}:${clockOnly[2]}` : '';
}

const timeBucket = (time: string) => (/^\d{4}-/.test(time) ? 0 : /^\d{2}:\d{2}$/.test(time) ? 1 : 2);

/**
 * 사건을 찾는 일은 AI가 하고, 앱은 인용이 원문에 있는지 확인해 시각순으로 늘어놓기만 한다.
 * 시각을 모르는 사건도 버리지 않고 뒤에 둔다. 인용이 원문에 없거나 사실이 빈 사건만 뺀다.
 */
export function normalizeTimeline(raw: unknown, source: string): TimelineEvent[] {
  const found = (Array.isArray(raw) ? raw : []).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({ time: normalizeEventTime(textOf(item.time)), event: textOf(item.event), evidenceSpans: [{ spanId: 'source', quote: textOf(item.quote) }] }));
  const seen = new Set<string>();
  return alignEvidenceRefs(found, [{ spanId: 'source', rawExcerpt: source }])
    .map(({ time, event, evidenceSpans: [{ quote }] }) => ({ time, event, quote }))
    .filter(({ time, event, quote }) => {
      if (!event || !quote || !source.includes(quote)) return false;
      const key = `${time}\0${event}\0${quote}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => timeBucket(a.time) - timeBucket(b.time) || a.time.localeCompare(b.time));
}

/** 사건 하나를 잘못 적어 JSON이 깨져도 나머지 사건은 살린다. */
function eventsIn(reply: string, extractJson: (reply: string) => Record<string, unknown> | null): unknown[] {
  const events = extractJson(reply)?.timeline;
  if (Array.isArray(events)) return events;
  return Array.from(reply.matchAll(/\{[^{}]*\}/g)).flatMap(([text]) => {
    try {
      return [JSON.parse(text) as unknown];
    } catch {
      return [];
    }
  });
}

/** 청크별로 사건표 응답을 모아 인용 확인·중복 제거·정렬을 수행한다. */
export async function collectEventTimeline(params: {
  sentText: string;
  wholeSource: boolean;
  callMap: (prompt: string, signal?: AbortSignal) => Promise<string>;
  extractJson: (reply: string) => Record<string, unknown> | null;
  onCall?: () => void;
  concurrency?: number;
}): Promise<TimelineEvent[]> {
  const chunks = splitEmrIntoChunks(params.sentText, params.wholeSource ? params.sentText.length : undefined);
  const limit = Math.max(1, Math.min(Math.floor(params.concurrency ?? 1) || 1, chunks.length || 1));
  const perChunk: unknown[][] = new Array(chunks.length);
  const abort = new AbortController();
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown = null;
  let rejectFirst: (error: unknown) => void = () => {};
  const firstFailure = new Promise<never>((_, reject) => { rejectFirst = reject; });
  const worker = async () => {
    while (!hasError) {
      const index = nextIndex;
      if (index >= chunks.length) return;
      nextIndex += 1;
      const chunk = chunks[index];
      try {
        params.onCall?.();
        const reply = await params.callMap(buildTimelinePrompt(chunk, chunks.length, params.sentText.slice(0, 300)), abort.signal);
        perChunk[index] = eventsIn(reply, params.extractJson);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
          abort.abort();
          rejectFirst(error);
        }
        return;
      }
    }
  };
  await Promise.race([Promise.all(Array.from({ length: limit }, () => worker())), firstFailure]);
  if (hasError) throw firstError;
  const found = perChunk.flatMap((items) => items ?? []);
  return normalizeTimeline(found, params.sentText);
}

/** 날짜 칸에 시각까지 적힌 답은 날짜만 남기고 시각을 시각 칸으로 옮긴다. 보고서의 날짜 칸은 날짜만 받는다. */
export function splitClock<T extends { startDate: string; endDate: string }>(row: T, clockField: 'timeNote' | 'startTime'): T {
  const [startDate, rawClock = ''] = row.startDate.split(/(?<=^\d{4}-\d{2}-\d{2})[T\s]+(?=\d{1,2}:\d{2})/);
  const [endDate, rawEndClock = ''] = row.endDate.split(/(?<=^\d{4}-\d{2}-\d{2})[T\s]+(?=\d{1,2}:\d{2})/);
  const clock = rawClock.match(/^(\d{1,2}:\d{2})/)?.[1] ?? rawClock;
  const endClock = rawEndClock.match(/^(\d{1,2}:\d{2})/)?.[1] ?? rawEndClock;
  const record = row as Record<string, unknown>;
  const written = textOf(record[clockField]);
  const writtenEnd = textOf(record.endTime);
  const mergedClock = !clock || /\d{1,2}:\d{2}/.test(written)
    ? undefined
    : written ? `${clock} (${written})` : clock;
  return {
    ...row,
    startDate,
    endDate,
    ...(mergedClock ? { [clockField]: mergedClock } : {}),
    ...(endClock && !writtenEnd ? { endTime: endClock } : {}),
  };
}

/** AI에게 보여 줄 사건표. 등급이나 해석은 넣지 않는다. */
export function formatTimeline(events: readonly TimelineEvent[]): string {
  const when = (time: string) => (!time ? '시각 불명' : /\d:\d/.test(time) ? time : `${time} (시각 미상)`);
  return events.map(({ time, event, quote }) => `- ${when(time)} | ${event} | "${quote.replace(/\s+/g, ' ')}"`).join('\n');
}
