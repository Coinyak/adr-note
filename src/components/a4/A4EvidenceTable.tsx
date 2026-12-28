import React from 'react';
import type { AdrCase } from '../../types/adr';
import { LabelQuote } from '../LabelQuote';

/** 보고서 본문의 `7. 참고 문헌`. 라벨 원문은 길어서 접어 두고 이상반응이 적힌 문장만 보여 준다. */
export const A4EvidenceTable: React.FC<{ curCase: AdrCase }> = ({ curCase }) => {
  const terms = curCase.adrRows.map((row) => row.term);
  return (
    <div className="tbl-scroll">
      <table className="a4-tight-tbl">
        <thead>
          <tr>
            <th style={{ width: '23%' }}>성분</th>
            <th style={{ width: '19%' }}>출처</th>
            <th>근거</th>
          </tr>
        </thead>
        <tbody>
          {curCase.evidence.length === 0 && (
            <tr><td colSpan={3} style={{ color: 'var(--ink-muted)', textAlign: 'center' }}>없음</td></tr>
          )}
          {curCase.evidence.map((r, i) => (
            <tr key={i}>
              <td><b>{r.drug}</b><br /><span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{r.role}</span></td>
              <td>
                <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700 }}>{r.sourceLabel}</a>
                <br /><span style={{ fontSize: 10, color: 'var(--green)' }}>{r.status}</span>
              </td>
              <td><LabelQuote item={r} terms={terms} foldSource /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
