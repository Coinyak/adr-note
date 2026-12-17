export type QuestionHighlightKind = 'drug' | 'adr';

export interface QuestionHighlightTerms {
  drugs?: readonly string[];
  adrs?: readonly string[];
}

export interface QuestionHighlightSegment {
  text: string;
  kind?: QuestionHighlightKind;
}

export interface QuestionHighlightSource {
  suspectRows?: ReadonlyArray<{ drug?: string }>;
  concomRows?: ReadonlyArray<{ drug?: string }>;
  adrRows?: ReadonlyArray<{ term?: string }>;
}

export function questionHighlightTermsFromCase(
  source: QuestionHighlightSource,
): { drugs: string[]; adrs: string[] } {
  return {
    drugs: [...(source.suspectRows ?? []), ...(source.concomRows ?? [])]
      .map((row) => (row.drug ?? '').trim())
      .filter(Boolean),
    adrs: (source.adrRows ?? [])
      .map((row) => (row.term ?? '').trim())
      .filter(Boolean),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 질문·선택지 문장에서 약물명과 이상반응명만 최장 일치 우선으로 구간 분리한다. */
export function highlightQuestionText(
  text: string,
  terms: QuestionHighlightTerms = {},
): QuestionHighlightSegment[] {
  if (!text) return [];
  const byKey = new Map<string, { term: string; kind: QuestionHighlightKind }>();
  for (const raw of terms.drugs ?? []) {
    const term = String(raw ?? '').trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, { term, kind: 'drug' });
  }
  for (const raw of terms.adrs ?? []) {
    const term = String(raw ?? '').trim();
    if (!term) continue;
    byKey.set(term.toLowerCase(), { term, kind: 'adr' });
  }
  if (byKey.size === 0) return [{ text }];

  const entries = [...byKey.values()].sort((left, right) =>
    right.term.length - left.term.length ||
    (left.term < right.term ? -1 : left.term > right.term ? 1 : 0));
  const pattern = new RegExp(entries.map((entry) => escapeRegExp(entry.term)).join('|'), 'gi');
  const segments: QuestionHighlightSegment[] = [];
  let cursor = 0;
  let match = pattern.exec(text);
  while (match) {
    if (match.index > cursor) segments.push({ text: text.slice(cursor, match.index) });
    const kind = byKey.get(match[0].toLowerCase())?.kind ?? 'drug';
    segments.push({ text: match[0], kind });
    cursor = match.index + match[0].length;
    match = pattern.exec(text);
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}
