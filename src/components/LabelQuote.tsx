import React from 'react';
import { matchLabelReactions } from '../domain/labelQuote';
import type { LiteratureItem } from '../types/adr';

/** 근거 카드와 전체 근거표가 함께 쓰는 인용. 복사할 글도 화면과 같은 문장이어야 한다. */
export function visibleLabelQuote(item: LiteratureItem, terms: readonly string[]): string {
  return matchLabelReactions(item, terms).sentences.join('\n') || item.quote;
}

/** 보고한 이상반응이 적힌 문장, 어떤 이름으로 찾았는지, 가져온 원문을 보여 준다. */
export const LabelQuote: React.FC<{ item: LiteratureItem; terms: readonly string[] }> = ({ item, terms }) => {
  const { sentences, viaAlias, missing } = matchLabelReactions(item, terms);
  const note = [
    ...viaAlias.map(({ term, alias }) => `${term} → ‘${alias}’로 적힌 문장`),
    missing.length > 0 ? `같은 이름이 적힌 문장을 찾지 못함: ${missing.join(', ')}` : '',
  ].filter(Boolean).join(' · ');
  return (
    <>
      <div className="lit-quote">{sentences.join('\n') || item.quote}</div>
      {note && <div className="lit-group-meta">{note}</div>}
      {sentences.length > 0 && (
        <details className="lit-source">
          <summary>가져온 허가사항 원문 보기</summary>
          <div className="lit-quote">{item.quote}</div>
        </details>
      )}
    </>
  );
};
