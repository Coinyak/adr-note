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

const MEDDRA_KOREAN_TEST_RESULT_RE = /(?:음성|양성)\s*[.。]?$/;

const MEDDRA_NEGATION_OR_UNCERTAIN_CORE_RE = new RegExp(
  [
    '^(?:no|not|without|negative\\s+for|absence\\s+of|no\\s+(?:evidence|signs?|history)\\s+of|free\\s+of|denies|denied|rule\\s*out|r\\/o|ro|suspected|suspicious\\s+for|possible|probable|questionable)\\b',
    '(?:^|[\\s,;(])(?:no|without)\\s+[a-z0-9\\-]+(?:\\s+[a-z0-9\\-]+){0,6}\\s+(?:seen|noted|found|evidence|present|identified|detected)\\b',
    '(?:^|[\\s,;(])(?:no\\s+(?:evidence|signs?|history)\\s+of|free\\s+of)\\b',
    '\\b(?:r\\/o|rule\\s*out)\\b',
    '(?:^|[\\s,;(])가족력\\s*[:：]?',
    '(?:^|[\\s,(])(?:의증|의심|배제|제외)(?:$|[\\s.,;:)\\]!?]|됨|함)',
    '(?:^|[\\s,(])부정(?:함|됨)?(?:$|[.,;:)\\]!?])',
    '(?:없음|아님|아니|아니다)\\s*[.。]?$',
    '가족력',
  ].join('|'),
  'i',
);

const MEDDRA_NEGATION_OR_UNCERTAIN_RE = new RegExp(
  [
    MEDDRA_NEGATION_OR_UNCERTAIN_CORE_RE.source,
    MEDDRA_KOREAN_TEST_RESULT_RE.source,
    MEDDRA_TEST_RESULT_RE.source,
  ].join('|'),
  'i',
);

const MEDDRA_PARTIAL_LEFT_RE = new RegExp(
  [
    '(?:^|[\\s,;(])(?:no|not|without|absence\\s+of|negative\\s+for|no\\s+(?:evidence|signs?|history)\\s+of|free\\s+of|denies|denied|rule\\s*out|r\\/o|ro|suspected|possible|probable)\\s*$',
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

/**
 * Checks whether an AI-interpreted quote must be downgraded from `lookup` to `defer`.
 * Unlike `meddraConfirmationBlockReason`, an attached test result (e.g.
 * `"Chronic superficial gastritis CLO Negative"`) stays allowed when the model queries
 * only the non-test diagnosis part.
 */
export function meddraInterpretationBlockReason(quote: string, queries: readonly string[]): string | null {
  const text = (quote ?? '').trim();
  if (!text) return '원문 없음';
  if (MEDDRA_NEGATION_OR_UNCERTAIN_CORE_RE.test(text)) return '부정·가족력·의증 — 확인 필요';
  if (MEDDRA_KOREAN_TEST_RESULT_RE.test(text)) return '검사 결과 — 확인 필요';
  const testResultRe = new RegExp(MEDDRA_TEST_RESULT_RE.source, 'i');
  if (testResultRe.test(text)) {
    const withoutTest = text
      .replace(new RegExp(MEDDRA_TEST_RESULT_RE.source, 'gi'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const bases = meddraConfirmationBases(withoutTest);
    const normWithoutTest = normalizeMeddraEvidenceText(withoutTest);
    const queriesExcludeTest = queries.length > 0 && queries.every((query) =>
      !testResultRe.test(query) && !MEDDRA_KOREAN_TEST_RESULT_RE.test(query));
    const matchesDiagnosisPart = queries.some((query) => {
      const normQuery = normalizeMeddraEvidenceText(query);
      return Boolean(normQuery) && (bases.includes(normQuery) || normWithoutTest.includes(normQuery));
    });
    if (withoutTest.length >= 3 && queriesExcludeTest && matchesDiagnosisPart) {
      return null;
    }
    return '검사 결과 — 확인 필요';
  }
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

const MEDDRA_KNOWN_HEADER_SET = new Set([
  'assessment',
  'plan',
  'assessment & plan',
  'assessment and plan',
  'a/p',
  'a&p',
  'past history',
  'past medical history',
  'medical history',
  'pmh',
  'pmhx',
  'history of present illness',
  'present illness',
  'hpi',
  'chief complaint',
  'chief complaints',
  'cc',
  'physical exam',
  'physical examination',
  'pe',
  'review of systems',
  'ros',
  'vital signs',
  'vitals',
  'lab',
  'labs',
  'laboratory',
  'laboratory results',
  'imaging',
  'impression',
  'imp',
  'diagnosis',
  'diagnoses',
  'discharge diagnosis',
  'final diagnosis',
  'dx',
  'problem list',
  'medication',
  'medications',
  'current medications',
  'allergies',
  'family history',
  'social history',
  'hospital course',
  'clinical course',
  'progress note',
  'summary',
  'procedure',
  'procedures',
  'orders',
  'findings',
  'conclusion',
  'recommendation',
  'recommendations',
  'follow up',
  'follow-up',
  'f/u',
  'tx',
  'rx',
]);

const MEDDRA_KOREAN_PARTICLE_RE =
  /^(?:[^a-z0-9가-힣]|(?:은|는|이|가|을|를|의|에|에서|에게|한테|께|로|으로|와|과|도|만|부터|까지|랑|이랑|하고)(?:$|[^a-z0-9가-힣]))/;

function containsDrugToken(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) return false;
    const leftOk = idx === 0 || !/[a-z0-9가-힣]/.test(haystack[idx - 1]);
    const end = idx + needle.length;
    const after = haystack.slice(end);
    let rightOk = end === haystack.length;
    if (!rightOk) {
      if (/[a-z0-9]$/.test(needle)) {
        rightOk = !/^[a-z0-9]/.test(after);
      } else if (/[가-힣]$/.test(needle)) {
        rightOk = MEDDRA_KOREAN_PARTICLE_RE.test(after);
      } else {
        rightOk = true;
      }
    }
    if (leftOk && rightOk) return true;
    from = idx + 1;
  }
  return false;
}

/** True when the stored evidence context still occurs verbatim at sentence/line boundaries in current sources. */
export function meddraEvidenceContextCurrent(sources: readonly string[], context: string | undefined): boolean {
  const clean = (context ?? '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return false;
  const endsWithPunct = /[.!?。！？]$/.test(clean);
  return sources.some((source) => {
    const normalized = source.replace(/\r\n?/g, '\n');
    let from = 0;
    while (from <= normalized.length - clean.length) {
      const idx = normalized.indexOf(clean, from);
      if (idx < 0) return false;
      const before = normalized.slice(0, idx);
      const end = idx + clean.length;
      const right = normalized.slice(end);
      const leftOk = idx === 0 || /(?:^|[.!?。！？\n])[ \t]*$/.test(before);
      const rightOk = end === normalized.length || (
        endsWithPunct ? /^\s/.test(right) : /^[ \t]*(?:$|[.!?。！？\n])/.test(right)
      );
      if (leftOk && rightOk) return true;
      from = idx + 1;
    }
    return false;
  });
}

/** Generic structural check for known EMR section headers that carry no clinical sentence content. */
export function looksLikeMeddraHeaderSegment(segment: string): boolean {
  const clean = (segment ?? '').trim();
  if (!clean || /[가-힣]/.test(clean)) return false;
  if (/[.!?。！？]/.test(clean)) return false;
  if (/^[A-Za-z][A-Za-z0-9 &/-]{0,30}:$/.test(clean)) {
    const headerWords = clean.slice(0, -1).split(/[^A-Za-z0-9]+/).filter(Boolean);
    return headerWords.length >= 1 && headerWords.length <= 4;
  }
  const normalized = clean.replace(/\s+/g, ' ').toLowerCase();
  return MEDDRA_KNOWN_HEADER_SET.has(normalized);
}

/** Normalizes punctuation/spacing for drug-mention checks inside a quote. */
export function meddraTextMentionsDrug(text: string, drugName: string, curCaseDrugNames: readonly string[] = []): boolean {
  const normalize = (value: string) =>
    normalizeMeddraEvidenceText(value).replace(/[()[\]{},.:;/]/g, ' ').replace(/\s+/g, ' ').trim();
  const haystack = normalize(text);
  const needle = normalize(drugName);
  if (!haystack || !needle) return false;
  if (containsDrugToken(haystack, needle)) return true;
  for (const candidate of curCaseDrugNames) {
    const full = normalize(candidate);
    if (!full) continue;
    const tokens = full.split(/\s+/).filter(Boolean);
    const bases = new Set<string>([full]);
    if (tokens.length >= 2) bases.add(tokens.slice(0, 2).join(' '));
    const parenIdx = candidate.indexOf('(');
    if (parenIdx > 1) {
      const beforeParen = normalize(candidate.slice(0, parenIdx));
      if (beforeParen) bases.add(beforeParen);
    }
    const baseList = Array.from(bases).filter((base) => base.length >= 2);
    const candidateMatchesNeedle = baseList.some((base) =>
      base === needle || containsDrugToken(base, needle) || containsDrugToken(needle, base));
    if (candidateMatchesNeedle && baseList.some((base) => containsDrugToken(haystack, base))) {
      return true;
    }
  }
  return false;
}
