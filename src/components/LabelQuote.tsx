import React from 'react';
import { citationText, findWord, isLabelItem, matchLabelReactions, type LabelQuote as Quote } from '../domain/labelQuote';
import type { LiteratureItem } from '../types/adr';

/** 근거 카드에서 복사할 인용. 내보낼 수 있는 문장이 없으면 앞뒤 조건이 남아 있는 원문을 준다. */
export function copyableLabelQuote(item: LiteratureItem, terms: readonly string[]): string {
  return citationText(item, terms) || item.quote;
}

/** 보고한 이상반응에 해당하는 말을 색으로 표시한다. */
function markWords({ sentence, words }: Quote): React.ReactNode[] {
  const spans = words.flatMap((word) => findWord(sentence, word) ?? [])
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const { start, end } of spans) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    parts.push(sentence.slice(at, from), <mark key={from} className="lit-word">{sentence.slice(from, end)}</mark>);
    at = end;
  }
  return [...parts, sentence.slice(at)];
}

interface LabelQuoteProps {
  item: LiteratureItem;
  terms: readonly string[];
  /** 고른 문장이 없어도 긴 라벨 원문을 펼치지 않는다. */
  foldSource?: boolean;
}

/** 보고한 이상반응이 적힌 문장, 라벨에서 찾지 못한 이름, 가져온 원문을 보여 준다. 논문은 제목을 먼저 보여 준다. */
export const LabelQuote: React.FC<LabelQuoteProps> = ({ item, terms, foldSource = false }) => {
  const { quotes, missing } = matchLabelReactions(item, terms);
  const label = isLabelItem(item);
  const source = label ? item.quote : item.abstractText;
  const folded = Boolean(source) && (!label || quotes.length > 0 || foldSource);
  return (
    <>
      {(!label || !folded) && <div className="lit-quote">{item.quote}</div>}
      {quotes.length > 0 && (
        <div className="lit-quote">
          {quotes.map((quote, index) => <React.Fragment key={quote.sentence}>{index > 0 && '\n'}{quote.heading.map((line) => `${line}\n`)}{markWords(quote)}</React.Fragment>)}
        </div>
      )}
      {label && missing.length > 0 && <div className="lit-group-meta">해당 문장을 찾지 못함: {missing.join(', ')}</div>}
      {folded && (
        <details className="lit-source">
          <summary>{label ? '가져온 원문 보기' : '초록 보기'}</summary>
          <div className="lit-quote">{source}</div>
        </details>
      )}
    </>
  );
};
