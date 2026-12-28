import React from 'react';
import { findWord, matchLabelReactions, type LabelQuote as Quote } from '../domain/labelQuote';
import type { LiteratureItem } from '../types/adr';

/** 근거 카드와 전체 근거표가 함께 쓰는 인용. 복사할 글도 화면과 같은 문장이어야 한다. */
export function visibleLabelQuote(item: LiteratureItem, terms: readonly string[]): string {
  return matchLabelReactions(item, terms).quotes.map(({ sentence }) => sentence).join('\n') || item.quote;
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

/** 보고한 이상반응이 적힌 문장, 찾지 못한 이름, 가져온 원문을 보여 준다. */
export const LabelQuote: React.FC<{ item: LiteratureItem; terms: readonly string[] }> = ({ item, terms }) => {
  const { quotes, missing } = matchLabelReactions(item, terms);
  return (
    <>
      <div className="lit-quote">
        {quotes.length > 0
          ? quotes.map((quote, index) => <React.Fragment key={quote.sentence}>{index > 0 && '\n'}{markWords(quote)}</React.Fragment>)
          : item.quote}
      </div>
      {missing.length > 0 && <div className="lit-group-meta">해당 문장을 찾지 못함: {missing.join(', ')}</div>}
      {quotes.length > 0 && (
        <details className="lit-source">
          <summary>가져온 원문 보기</summary>
          <div className="lit-quote">{item.quote}</div>
        </details>
      )}
    </>
  );
};
