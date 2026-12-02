import type { AdrCase } from '../types/adr';
import { BUILTIN_KO_EN_GENERIC_MAP } from './drugQuery';

export type KaersTokenKind = 'plain' | 'adr' | 'drug' | 'grade';

export interface KaersHighlightToken {
  text: string;
  kind: KaersTokenKind;
}

const GRADE_VERDICT_REGEX_SRC = [
  '(?:WHO-UMC(?:\\s*기준)?\\s*)?(?:Certain|Probable|Possible|Unlikely|Conditional|Unassessable)(?:\\s*\\([^)]+\\))?',
  'WHO-UMC(?:\\s*기준)?',
  'Definite',
  'Doubtful',
  '상당히\\s*확실함',
  '가능성\\s*적음',
  '확실함',
  '가능함',
  '평가불가',
  '평가\\s*곤란',
  '비중대',
  '중대성(?:\\s*\\(SAE\\))?',
].join('|');

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectAdrTerms(curCase: AdrCase): string[] {
  const out = new Set<string>();
  for (const row of curCase.adrRows || []) {
    const raw = (row.term || '').trim();
    if (!raw) continue;
    if (raw.length >= 2) out.add(raw);
    const outer = raw.split('(')[0].trim();
    if (outer.length >= 2) out.add(outer);
    const paren = raw.match(/\(([^)]+)\)/)?.[1]?.trim();
    if (paren && paren.length >= 2) {
      for (const part of paren.split(/[/,·\s]+/)) {
        const clean = part.trim();
        if (clean.length >= 2) out.add(clean);
      }
    }
  }
  return Array.from(out);
}

function collectSuspectDrugTerms(curCase: AdrCase): string[] {
  const out = new Set<string>();
  const addTerm = (raw?: string) => {
    const clean = (raw || '').trim();
    if (clean.length >= 2) out.add(clean);
  };

  for (const row of curCase.suspectRows || []) {
    const raw = (row.drug || '').trim();
    if (!raw) continue;
    addTerm(raw);
    const base = raw.split('(')[0].trim();
    addTerm(base);
    addTerm(row.kpicQuery);
    const firstWord = base.split(/\s+/)[0]?.trim();
    addTerm(firstWord);

    const low = `${raw} ${row.kpicQuery || ''}`.toLowerCase();
    for (const [keys, enGeneric] of BUILTIN_KO_EN_GENERIC_MAP) {
      if (keys.some((k) => low.includes(k)) || low.includes(enGeneric)) {
        addTerm(enGeneric);
        for (const k of keys) addTerm(k);
      }
    }
  }

  // 상단 "의심의약품: ..." 표기도 약물 하이라이트 후보로 포함한다.
  const detailLines = [curCase.detail, curCase.rawEmr].filter(Boolean).join('\n').split(/\r?\n/);
  for (const line of detailLines) {
    const m = line.match(/^\s*(?:보고된\s*(?:약품|의심의약품|약물)|의심\s*의약품|의심약)\s*(?:[:.\-]|은|는)\s*(.+)$/);
    if (m?.[1]) {
      const val = m[1].trim().replace(/[.。,]+$/, '').trim();
      addTerm(val);
      addTerm(val.split(/[\s(/,]+/)[0]);
    }
  }

  return Array.from(out);
}

/**
 * KAERS 요약 박스에서 이상반응(adr), 의심약제(drug), 인과성·중대성 판정(grade)을
 * 비겹침 최장 일치 기준으로 토큰화해 색·굵기 강조를 적용한다.
 */
export function tokenizeKaersSummary(text: string, curCase: AdrCase): KaersHighlightToken[] {
  const source = text || '';
  if (!source) return [];

  type Candidate = { term: string; kind: Exclude<KaersTokenKind, 'plain'> };
  const candidates: Candidate[] = [];
  for (const t of collectAdrTerms(curCase)) candidates.push({ term: t, kind: 'adr' });
  for (const t of collectSuspectDrugTerms(curCase)) candidates.push({ term: t, kind: 'drug' });

  const termKindMap = new Map<string, Exclude<KaersTokenKind, 'plain'>>();
  const uniqueLiterals: string[] = [];
  for (const cand of candidates) {
    const key = cand.term.toLowerCase();
    if (!termKindMap.has(key)) {
      termKindMap.set(key, cand.kind);
      uniqueLiterals.push(cand.term);
    }
  }
  uniqueLiterals.sort((a, b) => b.length - a.length);

  const parts: string[] = [`(?<grade>${GRADE_VERDICT_REGEX_SRC})`];
  if (uniqueLiterals.length > 0) {
    parts.push(`(?<lit>${uniqueLiterals.map(escapeRegExp).join('|')})`);
  }

  const re = new RegExp(parts.join('|'), 'gi');
  const tokens: KaersHighlightToken[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(source)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > cursor) {
      tokens.push({ text: source.slice(cursor, match.index), kind: 'plain' });
    }
    const kind: KaersTokenKind = match.groups?.grade
      ? 'grade'
      : termKindMap.get(match[0].toLowerCase()) || 'plain';
    tokens.push({ text: match[0], kind });
    cursor = match.index + match[0].length;
  }

  if (cursor < source.length) {
    tokens.push({ text: source.slice(cursor), kind: 'plain' });
  }
  return tokens;
}
