import { alignEvidenceRefs } from '../../domain/verification/evidenceRefs';

/** AI가 원문에서 찾은 사건 하나. 시각을 모르면 time이 날짜뿐이거나 비어 있다. */
export interface TimelineEvent { time: string; event: string; quote: string }

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * 사건을 찾는 일은 AI가 하고, 앱은 인용이 원문에 있는지 확인해 시각순으로 늘어놓기만 한다.
 * 시각을 모르는 사건도 버리지 않고 뒤에 둔다. 인용이 원문에 없는 사건만 뺀다.
 */
export function normalizeTimeline(raw: unknown, source: string): TimelineEvent[] {
  const found = (Array.isArray(raw) ? raw : []).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({ time: textOf(item.time), event: textOf(item.event), evidenceSpans: [{ spanId: 'source', quote: textOf(item.quote) }] }));
  return alignEvidenceRefs(found, [{ spanId: 'source', rawExcerpt: source }])
    .map(({ time, event, evidenceSpans: [{ quote }] }) => ({ time, event, quote }))
    .filter(({ quote }) => quote && source.includes(quote))
    .sort((a, b) => Number(!a.time) - Number(!b.time) || a.time.localeCompare(b.time));
}

/** 날짜 칸에 시각까지 적힌 답은 날짜만 남기고 시각을 시각 칸으로 옮긴다. 보고서의 날짜 칸은 날짜만 받는다. */
export function splitClock<T extends { startDate: string; endDate: string }>(row: T, clockField: 'timeNote' | 'startTime'): T {
  const [startDate, clock = ''] = row.startDate.split(/(?<=^\d{4}-\d{2}-\d{2})[T\s]+(?=\d{1,2}:\d{2})/);
  const written = (row as Record<string, unknown>)[clockField];
  return { ...row, startDate, endDate: row.endDate.replace(/(?<=^\d{4}-\d{2}-\d{2})[T\s]+\d{1,2}:\d{2}.*$/, ''), ...(clock && !written ? { [clockField]: clock } : {}) };
}

/** AI에게 보여 줄 사건표. 등급이나 해석은 넣지 않는다. */
export function formatTimeline(events: readonly TimelineEvent[]): string {
  const when = (time: string) => (!time ? '시각 불명' : /\d:\d/.test(time) ? time : `${time} (시각 미상)`);
  return events.map(({ time, event, quote }) => `- ${when(time)} | ${event} | "${quote.replace(/\s+/g, ' ')}"`).join('\n');
}
