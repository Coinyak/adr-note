import React from 'react';
import type { AdrCase } from '../../types/adr';
import { writtenTableFacts } from '../../workspace/writtenTableFacts';

/** WHO-UMC 기준표 위에 표의 칸 값을 읽기 전용으로 한 번만 보여 준다. */
export const WrittenTableFacts: React.FC<{ curCase: AdrCase }> = ({ curCase }) => {
  const { ambiguous, entries } = writtenTableFacts(curCase);
  if (entries.length === 0) return null;
  return (
    <section className="card written-facts" data-testid="written-table-facts" aria-label="표에 적힌 내용">
      <strong>표에 적힌 내용</strong>
      {ambiguous && <p>의심약·이상반응이 여러 개라 한 쌍의 값을 고르지 않았습니다.</p>}
      <dl>
        {entries.map(([label, value], index) => (
          <div key={`${label}-${index}`}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
};
