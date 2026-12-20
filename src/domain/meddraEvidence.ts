/**
 * Shared evidence rules for confirmation: dictionary spelling, safe qualifiers, negation,
 * partial quotes, and sentence context. Used by chat, review and proofreading paths.
 */

export const MEDDRA_QUALIFIER_WORD_RE =
  /^(?:minimal|mild|moderate|severe|grade\s+[a-z0-9-]+|stage\s+[ivx0-9a-z-]+|class\s+[a-z0-9-]+|type\s+[a-z0-9-]+|well[- ]controlled|poorly[- ]controlled|controlled|uncontrolled|active|inactive|resolved|improving|worsening|recurrent|persistent|intermittent|경미|경도|중등도|중증|최소|활동성|비활동성)$/i;

const MEDDRA_QUALIFIER_SUFFIX_RE =
  /(?:,\s*|\s+)(?:minimal|mild|moderate|severe|grade\s+[A-Za-z0-9-]+|stage\s+[IVX0-9A-Za-z-]+|class\s+[A-Za-z0-9-]+|type\s+[A-Za-z0-9-]+|well[- ]controlled|poorly[- ]controlled|controlled|uncontrolled|active|inactive|resolved|improving|worsening|recurrent|persistent|intermittent|경미|경도|중등도|중증|최소|활동성|비활동성)\s*$/i;

const MEDDRA_LEADING_QUALIFIER_RE =
  /^(?:severe|mild|moderate|minimal|acute|chronic|persistent|recurrent|intermittent|suspected|probable|possible)\s+/i;

const MEDDRA_TEST_RESULT_RE =
  /(?:^|[\s,;(])(?:[A-Z]{2,10}|H\.?\s*pylori|CLO)\s+(?:negative|positive|neg|pos)\b/;

const MEDDRA_NEGATION_OR_UNCERTAIN_RE = new RegExp(
  [
    '^(?:no|not|without|negative\\s+for|absence\\s+of|denies|denied|rule\\s*out|r\\/o|ro|suspected|suspicious\\s+for|possible|probable|questionable)\\b',
    '(?:^|[\\s,;(])(?:no|without)\\s+[a-z0-9\\-]+(?:\\s+[a-z0-9\\-]+){0,6}\\s+(?:seen|noted|found|evidence|present|identified|detected)\\b',
    '\\b(?:r\\/o|rule\\s*out)\\b',
    '(?:^|[\\s,;(])가족력\\s*[:：]?',
    '(?:^|\\s)(?:R\\/O|의증|의심|부정|배제|제외)\\b',
    '(?:없음|아님|아니|아니다|음성|양성)\\s*[.。]?$',
    '가족력',
    MEDDRA_TEST_RESULT_RE.source,
  ].join('|'),
  'i',
);

const MEDDRA_PARTIAL_LEFT_RE = new RegExp(
  [
    '(?:^|[\\s,;(])(?:no|not|without|absence\\s+of|negative\\s+for|denies|denied|rule\\s*out|r\\/o|ro|suspected|possible|probable)\\s*$',
    '(?:^|[\\s,;(])(?:r\\/o|rule\\s*out)\\s+(?:[a-z0-9\\-]+\\s+){0,3}$',
    '(?:^|[\\s,;(])(?:lt|rt|left|right|bilateral|b\\/l)\\.?\\s*(?:[a-z]?\\d(?:\\-[a-z0-9]+)?\\s*)?$',
    '(?:^|[\\s,;(])(?:R\\/O|의증|의심|가족력|좌|우|양측)\\s*[:：]?\\s*$',
  ].join('|'),
  'i',
);

const MEDDRA_PARTIAL_RIGHT_COMMA_RE =
  /^\s*,\s*(?:minimal|mild|moderate|severe|grade\b|stage\b|class\b|type\b|well[- ]controlled|poorly[- ]controlled|controlled|uncontrolled|active|inactive|resolved|improving|worsening|recurrent|persistent|intermittent|경미|경도|중등도|중증|최소|활동성|비활동성)/i;

const MEDDRA_PARTIAL_RIGHT_TEST_RE =
  /^\s*(?:[A-Z]{2,10}|H\.?\s*pylori|CLO)\s+(?:negative|positive|neg|pos)\b/;

const MEDDRA_PARTIAL_RIGHT_KOREAN_RE =
  /^\s*(?:검사\s*)?(?:음성|양성|의증|의심)(?:$|[\s.,;])/;

export function normalizeMeddraEvidenceText(value: string): string {
  return (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isMeddraQualifierFragment(piece: string): boolean {
  return MEDDRA_QUALIFIER_WORD_RE.test(piece.trim());
}

/** Removes repeated safe trailing qualifiers while preserving the diagnosis text itself. */
export function stripMeddraQualifierSuffix(phrase: string): string {
  let current = (phrase ?? '').trim();
  for (let i = 0; i < 3; i += 1) {
    const next = current.replace(MEDDRA_QUALIFIER_SUFFIX_RE, '').trim();
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

export function stripMeddraLeadingQualifier(phrase: string): string {
  const current = (phrase ?? '').trim();
  const next = current.replace(MEDDRA_LEADING_QUALIFIER_RE, '').trim();
  return next || current;
}

/** Safe bases that may be compared to an official dictionary term for exact confirmation. */
export function meddraConfirmationBases(phrase: string): string[] {
  const raw = (phrase ?? '').trim();
  if (!raw) return [];
  const bases = new Set<string>();
  const push = (value: string) => {
    const clean = normalizeMeddraEvidenceText(value);
    if (clean) bases.add(clean);
  };
  push(raw);
  const strippedSuffix = stripMeddraQualifierSuffix(raw);
  push(strippedSuffix);
  push(stripMeddraLeadingQualifier(raw));
  push(stripMeddraLeadingQualifier(strippedSuffix));
  return Array.from(bases);
}

/** Returns a short reason when a phrase must not be auto-confirmed from its own wording. */
export function meddraConfirmationBlockReason(phrase: string): string | null {
  const text = (phrase ?? '').trim();
  if (!text) return '원문 없음';
  if (MEDDRA_NEGATION_OR_UNCERTAIN_RE.test(text)) return '부정·가족력·의증·검사 결과 — 확인 필요';
  return null;
}

export interface MeddraPartialQuoteIssue {
  partial: boolean;
  expanded: string;
  reason: string;
}

function sentenceAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const after = text.slice(end);
  let left = 0;
  const leftMatch = before.match(/[^.!?。！？\n]*$/);
  if (leftMatch) left = start - leftMatch[0].length;
  let right = text.length;
  const rightMatch = after.match(/[^.!?。！？\n]*[.!?。！？]?/);
  if (rightMatch) right = end + rightMatch[0].length;
  const expanded = text.slice(left, right).trim();
  return expanded || text.trim();
}

/**
 * Detects a model quote that dropped an attached modifier or negation/test context nearby.
 * The returned expanded text preserves that context verbatim from the source segment.
 */
export function meddraPartialQuoteIssue(segment: string, rawQuote: string): MeddraPartialQuoteIssue | null {
  const source = (segment ?? '').replace(/\r\n?/g, '\n');
  const quote = (rawQuote ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source.trim() || !quote) return null;
  const index = source.indexOf(quote);
  if (index < 0) return null;
  const left = source.slice(0, index);
  const right = source.slice(index + quote.length);
  const expanded = sentenceAround(source, index, index + quote.length);
  if (MEDDRA_PARTIAL_LEFT_RE.test(left)) {
    return { partial: true, expanded, reason: '앞선 부정·불확실·방향 수식어 누락 — 확인 필요' };
  }
  if (MEDDRA_PARTIAL_RIGHT_COMMA_RE.test(right)) {
    return { partial: true, expanded, reason: '정도·단계 수식어 누락 — 확인 필요' };
  }
  if (MEDDRA_PARTIAL_RIGHT_TEST_RE.test(right) || MEDDRA_PARTIAL_RIGHT_KOREAN_RE.test(right)) {
    return { partial: true, expanded, reason: '검사 결과 문맥 누락 — 확인 필요' };
  }
  return null;
}

/** Best-effort sentence/line context stored with an evidence term for freshness checks. */
export function meddraEvidenceContext(segment: string, quote: string): string {
  const source = (segment ?? '').replace(/\r\n?/g, '\n');
  const cleanQuote = (quote ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source.trim()) return '';
  const index = cleanQuote ? source.indexOf(cleanQuote) : -1;
  if (index < 0) return source.trim();
  return sentenceAround(source, index, index + cleanQuote.length);
}

/** True when the stored evidence context still occurs verbatim in current sources. */
export function meddraEvidenceContextCurrent(sources: readonly string[], context: string | undefined): boolean {
  const clean = (context ?? '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return false;
  return sources.some((source) => source.replace(/\r\n?/g, '\n').includes(clean));
}

/** Generic structural check for section headers that carry no clinical sentence content. */
export function looksLikeMeddraHeaderSegment(segment: string): boolean {
  const clean = (segment ?? '').trim();
  if (!clean || /[가-힣]/.test(clean)) return false;
  if (/[.!?。！？]/.test(clean)) return false;
  const words = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;
  return words.every((word) => /^[A-Z]/.test(word));
}

/** Normalizes punctuation/spacing for drug-mention checks inside a quote. */
export function meddraTextMentionsDrug(text: string, drugName: string, curCaseDrugNames: readonly string[] = []): boolean {
  const haystack = normalizeMeddraEvidenceText(text).replace(/[()[\]{},]/g, ' ');
  const needle = normalizeMeddraEvidenceText(drugName).replace(/[()[\]{},]/g, ' ').trim();
  if (!haystack || !needle) return false;
  if (haystack.includes(needle)) return true;
  for (const candidate of curCaseDrugNames) {
    const full = normalizeMeddraEvidenceText(candidate).replace(/[()[\]{},]/g, ' ').trim();
    if (!full) continue;
    const tokens = full.split(/\s+/).filter(Boolean);
    const bases = new Set<string>([full]);
    if (tokens.length >= 2) bases.add(tokens.slice(0, 2).join(' '));
    const parenIdx = full.indexOf('(');
    if (parenIdx > 1) bases.add(full.slice(0, parenIdx).trim());
    if (Array.from(bases).some((base) => base.length >= 2 && (base === needle || needle === base || base.includes(needle) || needle.includes(base)))) {
      if (Array.from(bases).some((base) => base.length >= 2 && haystack.includes(base))) return true;
    }
  }
  return false;
}
