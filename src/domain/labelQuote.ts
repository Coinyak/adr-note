import type { LiteratureItem } from '../types/adr';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';
import { MEDDRA_EQUIVALENT_GROUPS } from './meddraSynonyms';
import { SYMPTOM_TIMELINE_ALIASES } from './timeline';

type LabelItem = Pick<LiteratureItem, 'role' | 'status' | 'quote'>;

export interface LabelReactionMatch {
  /** 보고된 이상반응이 적힌 원문 문장. 원문 순서를 지킨다. */
  sentences: string[];
  /** 이름이 그대로 없어 같은 뜻의 이름으로 찾은 것. */
  viaAlias: { term: string; alias: string }[];
  missing: string[];
}

const HANGUL_RE = /[가-힣]/;
/** 이보다 짧은 이름은 띄어쓰기를 무시하고 찾지 않는다. `손발 진전`이 `발진`으로 읽힌다. */
const MIN_FLEXIBLE_LENGTH = 4;

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** 같은 뜻의 이름만 쓴다. 타임라인 표의 두 번째 목록은 `발진`-`홍반`처럼 느슨한 검색어라 쓰지 않는다. */
const ALIAS_GROUPS = [
  ...MEDDRA_EQUIVALENT_GROUPS,
  ...SYMPTOM_TIMELINE_ALIASES.map(([names]) => names),
].map((group) => group.map(normalize));

/** 국내 허가사항 본문을 읽어 온 항목인지 본다. 링크만 있는 항목, DUR 안내, 영문 라벨은 아니다. */
export function isKoreanLabelItem(item: LabelItem): boolean {
  return !isLinkOnlyLiteratureItem(item)
    && item.role.includes('1순위')
    && !item.role.includes('DUR')
    && HANGUL_RE.test(item.quote);
}

function splitSentences(text: string): string[] {
  return text.split(/\n+|(?<=다\.)\s+/).map((sentence) => sentence.trim()).filter(Boolean);
}

/**
 * 이름이 따로 선 낱말로 적힌 문장만 고른다. `폐부종`은 `부종`이 아니고 `간질성 폐렴`은 `간질`이 아니다.
 * 찾지 못하는 쪽이 다른 병을 잘못 인용하는 것보다 안전하다.
 */
function sentencesWith(sentences: readonly string[], name: string): string[] {
  const letters = Array.from(normalize(name).replace(/[\s\-‐-―]+/g, ''), (letter) => letter.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&'));
  if (letters.length < 2) return [];
  const body = letters.length >= MIN_FLEXIBLE_LENGTH
    ? letters.join('[\\s\\-‐-―]*')
    : normalize(name).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const pattern = new RegExp(`(?<![가-힣a-z])${body}(?!성|[a-z])`);
  return sentences.filter((sentence) => pattern.test(normalize(sentence)));
}

/** `전신 두드러기`처럼 앞에 꾸미는 말이 띄어 붙은 이름도 같은 묶음의 한글 이름으로 찾는다. */
function aliasesOf(term: string): string[] {
  const plain = normalize(term);
  return ALIAS_GROUPS
    .filter((group) => group.some((name) => plain === name || (HANGUL_RE.test(name) && plain.endsWith(` ${name}`))))
    .flatMap((group) => group.filter((name) => HANGUL_RE.test(name) && name !== plain));
}

/** 허가사항에서 보고된 이상반응이 적힌 문장을 이름별로 찾는다. 원문은 고치지 않는다. */
export function matchLabelReactions(item: LabelItem, terms: readonly string[]): LabelReactionMatch {
  const match: LabelReactionMatch = { sentences: [], viaAlias: [], missing: [] };
  if (!isKoreanLabelItem(item)) return match;
  const sentences = splitSentences(item.quote);
  const found = new Set<string>();
  for (const term of new Set(terms.map((value) => value.trim()).filter(Boolean))) {
    const exact = sentencesWith(sentences, term);
    exact.forEach((sentence) => found.add(sentence));
    if (exact.length > 0) continue;
    const alias = aliasesOf(term).find((name) => sentencesWith(sentences, name).length > 0);
    if (!alias) { match.missing.push(term); continue; }
    match.viaAlias.push({ term, alias });
    sentencesWith(sentences, alias).forEach((sentence) => found.add(sentence));
  }
  match.sentences = sentences.filter((sentence) => found.has(sentence));
  return match;
}

/** 밖으로 내보내는 글에 쓸 인용. 이름이 그대로 적힌 문장만 돌려주고 동의어로 찾은 문장은 넣지 않는다. */
export function exactLabelQuotes(item: LabelItem, terms: readonly string[]): string[] {
  if (!isKoreanLabelItem(item)) return [];
  const sentences = splitSentences(item.quote);
  const found = new Set(terms.flatMap((term) => sentencesWith(sentences, term)));
  return sentences.filter((sentence) => found.has(sentence));
}
