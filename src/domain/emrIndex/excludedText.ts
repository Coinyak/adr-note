import type { EmrIndexDocument } from '../../types/emrIndex';
import { concatEmrSpans, indexEmrLocal, keepUserChoices } from './index';

const plain = (text = '') => text.replace(/\r\n?/g, '\n').trim();
const compact = (text = '') => text.replace(/\s+/g, ' ').trim();
const linesOf = (text: string) => plain(text).split('\n').map((line) => line.trim()).filter(Boolean);

function splitByPool(doc: EmrIndexDocument) {
  const folded = new Set(doc.curation.filter((item) => item.pool === 'folded').map((item) => item.spanId));
  return { excluded: doc.spans.filter((span) => folded.has(span.spanId)), kept: doc.spans.filter((span) => !folded.has(span.spanId)) };
}

/** 빈 줄을 건너뛰며 같은 줄이 이어지는 구간을 찾는다. */
function findLineRun(lines: readonly string[], target: readonly string[], from = 0): [number, number] | null {
  for (let start = from; start < lines.length; start += 1) {
    let at = start;
    let matched = 0;
    while (at < lines.length && matched < target.length) {
      const line = lines[at].trim();
      if (line && line !== target[matched]) break;
      if (line) matched += 1;
      else if (matched === 0) break;
      at += 1;
    }
    if (target.length > 0 && matched === target.length) return [start, at];
  }
  return null;
}

/**
 * 평가자가 제외한 문단을 뺀 글. 저장된 글과 인덱스는 바꾸지 않으며, 뺄 문단이 없으면 받은 글 그대로다.
 * 글이 원문과 다르면 문단 내용으로 맞춘다. 빈 줄이 지워져 앞뒤 문단과 붙은 경우는 원문에 한 번만 나오는 문단일 때 줄로 찾아 뺀다.
 */
export function textWithoutExcluded(text: string, doc: EmrIndexDocument): string {
  const same = plain(doc.source.rawText) === plain(text);
  const view = splitByPool(same ? doc : keepUserChoices(indexEmrLocal(text, doc.source.caseId), doc));
  let rest = view.excluded.length === 0 ? text : concatEmrSpans(view.kept);
  if (same) return rest;
  const source = doc.source.rawText.split('\n');
  for (const { rawExcerpt } of splitByPool(doc).excluded) {
    const target = linesOf(rawExcerpt);
    const first = findLineRun(source, target);
    if (!first || findLineRun(source, target, first[0] + 1)) continue;
    const lines = rest.split('\n');
    const run = findLineRun(lines, target);
    if (run) rest = [...lines.slice(0, run[0]), ...lines.slice(run[1])].join('\n');
  }
  return rest;
}

/** 표의 근거 인용 가운데 제외한 문단에만 있는 것을 뺀다. */
export function rowsWithoutExcludedQuotes<T extends { evidenceSpans?: Array<{ spanId: string; quote?: string }> }>(
  rows: T[],
  doc: EmrIndexDocument,
): T[] {
  const { excluded, kept } = splitByPool(doc);
  const within = (spans: typeof kept, quote: string) => spans.some((span) => compact(span.rawExcerpt).includes(quote));
  const hidden = (ref: { spanId: string; quote?: string }) => {
    const quote = compact(ref.quote);
    return quote ? within(excluded, quote) && !within(kept, quote) : excluded.some((span) => span.spanId === ref.spanId);
  };
  return rows.map((row) => (row.evidenceSpans?.some(hidden) ? { ...row, evidenceSpans: row.evidenceSpans.filter((ref) => !hidden(ref)) } : row));
}
