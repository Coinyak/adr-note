import type { AdrCase } from '../types/adr';
import { extractMeddraLookupTerms, splitMeddraListTerms } from './chatActions';
import { extractMeddraCodes, isMeddraInstructionOnly, stripMeddraBoilerplate } from './meddraChatBoundary';

export type MeddraChatMode = 'codes' | 'simple' | 'contextual';

const LIST_MARKER_RE = /^\s*(?:#\s*(?:\d{1,2}[.)]?|[.)])|\d{1,2}[.)]|[①-⑳]|[-•*])\s*\S/;

const CONTEXTUAL_LINE_RE = new RegExp(
  [
    ',\\s*(?:minimal|mild|moderate|severe|suspected|probable|possible|early|late|active|chronic|acute|improved|resolved|neg(?:ative)?|pos(?:itive)?)\\b',
    ',\\s*(?:grade|stage|class|type|severity|risk|score)\\b',
    '\\b(?:grade|stage|class)\\s+[a-z0-9]+\\b',
    '\\b(?:r\\/o|rule\\s*out|s\\/p|status\\s*post|negative|positive|neg|pos|clo|h\\.?\\s*pylori|test(?:ed)?|suspected|probable|possible|family\\s+history|fhx|no\\s+evidence|without|absent|denies|no)\\b',
    '(?:R\\/O|의증|가족력|음성|양성|검사|의심|부정|없음|아니|배제|제외)',
    '[?？]',
    '\\.\\s+\\S',
  ].join('|'),
  'i',
);

export function meddraLineLooksContextual(line: string): boolean {
  return CONTEXTUAL_LINE_RE.test(line);
}

/** A modifier after a comma can begin an independent entry. Let dictionary
 * evidence resolve that ambiguity. Standalone qualifiers, negation and
 * clinical uncertainty remain attached to the original line. */
export function ambiguousListEntries(text: string): string[] {
  const candidates = new Set<string>();
  for (const { cleaned } of extractMeddraRequestContentLines(text)) {
    if (!meddraLineLooksContextual(cleaned)) continue;
    const parts = splitMeddraListTerms(cleaned);
    if (parts.length < 2 || parts.some(meddraLineLooksContextual)) return [];
    for (const part of parts.slice(1)) {
      if (!meddraLineLooksContextual(', ' + part)) continue;
      if (!part.includes(' ')) return [];
      candidates.add(part);
    }
  }
  return [...candidates];
}

function isSimpleTerm(term: string): boolean {
  const clean = term.replace(/\s+/g, ' ').trim();
  if (clean.length < 2) return false;
  if (isMeddraInstructionOnly(clean)) return false;
  return !meddraLineLooksContextual(clean);
}

interface ContentLine {
  raw: string;
  cleaned: string;
  numbered: boolean;
}

export function extractMeddraRequestContentLines(text: string): ContentLine[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: ContentLine[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const numbered = LIST_MARKER_RE.test(trimmed);
    const cleaned = stripMeddraBoilerplate(trimmed).replace(/\s+/g, ' ').trim();
    if (!cleaned || isMeddraInstructionOnly(cleaned)) continue;
    out.push({ raw: trimmed, cleaned, numbered });
  }
  return out;
}

/**
 * Chooses the lookup strategy: direct 8-digit codes, a clear simple list/single term,
 * or a clinical-context request that must be interpreted by the model with the full original.
 */
function isPureCodeLine(line: ContentLine): boolean {
  const codes = extractMeddraCodes(line.raw);
  if (codes.length === 0) return false;
  let residue = line.raw;
  for (const code of codes) residue = residue.replace(code, ' ');
  residue = residue
    .replace(/[(（）)]/g, ' ')
    .replace(/(?:랑|이랑|하고|와|과|및|[,;])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!residue) return true;
  const cleaned = stripMeddraBoilerplate(residue).replace(/\s+/g, ' ').trim();
  return !cleaned || isMeddraInstructionOnly(cleaned);
}

export function classifyMeddraChatInput(
  text: string,
  curCase: AdrCase,
  options: { terms?: string[]; confirmedEntries?: ReadonlySet<string> } = {},
): MeddraChatMode {
  if (options.terms && options.terms.length > 0) return 'simple';
  const trimmed = text.trim();
  if (!trimmed) return 'simple';
  const contentLines = extractMeddraRequestContentLines(trimmed);
  if (contentLines.length === 0) return 'simple';
  if (contentLines.some((line) => !isPureCodeLine(line) && meddraLineLooksContextual(line.cleaned))) {
    const entries = ambiguousListEntries(trimmed);
    if (!entries.length || !entries.every((term) => options.confirmedEntries?.has(term))) return 'contextual';
  }
  const hasExplicitCodes = extractMeddraCodes(trimmed).length > 0;
  const naive = extractMeddraLookupTerms(trimmed, curCase);
  if (hasExplicitCodes) {
    if (naive.fromCurrentCase) return 'codes';
    if (naive.terms.length === 0) return 'codes';
    const allSimpleOrCode = naive.terms.every((term) => /^\d{8}$/.test(term) || isSimpleTerm(term));
    return allSimpleOrCode ? 'codes' : 'contextual';
  }
  return naive.fromCurrentCase || naive.terms.every(isSimpleTerm) ? 'simple' : 'contextual';
}

export function isMeddraRequestOrJudgmentTerm(term: string): boolean {
  const clean = (term ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return true;
  if (isMeddraInstructionOnly(clean)) return true;
  if (/(?:해\s*줘|해주세요|해\s*주십시오|알려\s*줘|알려주세요|알려\s*주십시오|찾아\s*줘|조회\s*해|검색\s*해|보여\s*줘|판단해|설명해|검토해|분석해|평가해)/.test(clean)) {
    return true;
  }
  if (/(?:인과성|상호작용|평가|판단|분석|해석)/.test(clean) && /(?:약물|약과|관련|어떤지|어떻게|해줘|알려|판단)/.test(clean)) {
    return true;
  }
  return false;
}

export function filterMeddraLookupContextTerms(terms: readonly string[]): string[] {
  return terms.filter((term) => !isMeddraRequestOrJudgmentTerm(term));
}

/** Removes date/blank verification clauses so a combined request keeps its actual code terms. */
export function extractMeddraTermsIgnoringLookupClauses(
  text: string,
  curCase: AdrCase,
): { terms: string[]; fromCurrentCase: boolean } {
  const cleaned = (text || '')
    .replace(
      /(?:발현일|종료일|시작일|투여일|투여\s*기간|날짜|일자|빈칸|빈\s*칸)[^,;\n]{0,16}(?:확인|검사|점검|대조|체크|봐|맞는지)(?:하고|해서|해\s*주고|한\s*(?:뒤|후)|후)?\s*/g,
      ' ',
    )
    .trim();
  return extractMeddraLookupTerms(cleaned, curCase);
}
