import type { EmrIndexDocument } from '../../types/emrIndex';
import { concatEmrSpans, indexEmrLocal, keepUserChoices } from './index';

const plain = (text = '') => text.replace(/\r\n?/g, '\n').trim();
const compact = (text = '') => text.replace(/\s+/g, ' ').trim();
/** 띄어쓰기만 고친 줄은 같은 줄로 본다. */
const squeeze = (text: string) => text.replace(/\s+/g, '');
const linesOf = (text: string) => plain(text).split('\n').map(squeeze).filter(Boolean);
/** '호전됨'처럼 짧은 줄은 다른 곳에 새로 쓴 말일 수 있어 한 줄만으로 판단하지 않는다. */
const MIN_LINE = 6;

function splitByPool(doc: EmrIndexDocument) {
  const folded = new Set(doc.curation.filter((item) => item.pool === 'folded').map((item) => item.spanId));
  return { excluded: doc.spans.filter((span) => folded.has(span.spanId)), kept: doc.spans.filter((span) => !folded.has(span.spanId)) };
}

/** 띄어쓰기를 없앤 줄들에서, 이어 붙이면 찾는 글과 같아지는 구간을 찾는다. 빈 줄·줄바꿈이 바뀐 것은 무시한다. */
function findLineRun(lines: readonly string[], target: string, from = 0): [number, number] | null {
  for (let start = from; target && start < lines.length; start += 1) {
    if (!lines[start]) continue;
    let joined = '';
    for (let at = start; at < lines.length && joined.length < target.length; at += 1) {
      joined += lines[at];
      if (joined === target) return [start, at + 1];
      if (!target.startsWith(joined)) break;
    }
  }
  return null;
}

/** 제외한 문단에만 있는 줄. */
function hiddenLines(doc: EmrIndexDocument): Set<string> {
  const { excluded, kept } = splitByPool(doc);
  const shown = new Set(kept.flatMap((span) => linesOf(span.rawExcerpt)));
  return new Set(excluded.flatMap((span) => linesOf(span.rawExcerpt)).filter((line) => line.length >= MIN_LINE && !shown.has(line)));
}

/**
 * 평가자가 제외한 문단을 뺀 글. 저장된 글과 인덱스는 바꾸지 않으며, 뺄 문단이 없으면 받은 글 그대로다.
 * 글이 원문과 다르면 문단 내용으로 맞추고, 문단 모양이 바뀌었어도 제외한 문단에만 있던 줄이 남아 있으면 뺀다.
 */
export function textWithoutExcluded(text: string, doc: EmrIndexDocument): string {
  const same = plain(doc.source.rawText) === plain(text);
  const view = splitByPool(same ? doc : keepUserChoices(indexEmrLocal(text, doc.source.caseId), doc));
  const rest = view.excluded.length === 0 ? text : concatEmrSpans(view.kept);
  if (same) return rest;
  const source = doc.source.rawText.split('\n').map(squeeze);
  const lines = rest.split('\n');
  const bare = lines.map(squeeze);
  const before = lines.length;
  for (const { rawExcerpt } of splitByPool(doc).excluded) {
    const target = squeeze(rawExcerpt);
    const first = findLineRun(source, target);
    // 원문에 여러 번 나오는 문단은 어느 쪽인지 알 수 없어 건드리지 않는다.
    if (!first || findLineRun(source, target, first[0] + 1)) continue;
    const run = findLineRun(bare, target);
    if (run) [lines, bare].forEach((list) => list.splice(run[0], run[1] - run[0]));
  }
  const hidden = hiddenLines(doc);
  const shown = lines.filter((_, i) => !hidden.has(bare[i]));
  return shown.length === before ? rest : shown.join('\n');
}

const pairsOf = (line: string) => new Set(Array.from({ length: line.length - 1 }, (_, i) => line.slice(i, i + 2)));

/**
 * 제외한 문단을 고친 것으로 보이는 줄. 비슷하다는 추측이므로 빼지 않고 평가자에게 알리는 데만 쓴다.
 * 원문에 그대로 있는 줄은 보지 않는다.
 */
export function rewrittenExcludedLines(text: string, doc: EmrIndexDocument): string[] {
  const hidden = [...hiddenLines(doc)].map((line) => ({ line, pairs: pairsOf(line) }));
  if (hidden.length === 0) return [];
  const known = new Set(linesOf(doc.source.rawText));
  return textWithoutExcluded(text, doc).split('\n').map((line) => line.trim()).filter((raw) => {
    const line = squeeze(raw);
    if (line.length < MIN_LINE || known.has(line)) return false;
    const pairs = pairsOf(line);
    return hidden.some((item) => {
      if (line.includes(item.line)) return true;
      const shared = [...item.pairs].filter((pair) => pairs.has(pair)).length;
      return (2 * shared) / (item.pairs.size + pairs.size) >= 0.6;
    });
  });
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
