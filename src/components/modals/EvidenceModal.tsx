import React from 'react';
import type { AdrCase } from '../../types/adr';
import { matchLabelReactions } from '../../domain/labelQuote';
import { isLinkOnlyLiteratureItem } from '../../utils/drugQuery';

interface EvidenceModalProps {
  curCase: AdrCase;
  onClose: () => void;
}

export const EvidenceModal: React.FC<EvidenceModalProps> = ({ curCase, onClose }) => {
const hasRealExcerpts = curCase.evidence.some((e) => !isLinkOnlyLiteratureItem(e));
        const visibleEvidence = hasRealExcerpts
          ? curCase.evidence.filter((e) => !isLinkOnlyLiteratureItem(e))
          : curCase.evidence;
        return (
        <div className="modal wide" data-testid="evidence-modal">
          <div className="modal-head"><h3>의심약 · 병용약 허가사항 및 문헌 근거 전체 표</h3><button type="button" className="icon-xs" onClick={onClose}>✕</button></div>
          <div className="modal-body">
            <table className="wide-tbl">
              <thead><tr><th>약물명</th><th>기재 상태</th><th>원문 발췌</th><th>공식 링크</th></tr></thead>
              <tbody>
                {visibleEvidence.map((e, i) => {
                  const linkOnly = isLinkOnlyLiteratureItem(e);
                  return (
                    <tr key={i}>
                      <td><b>{e.drug}</b><br /><span style={{ fontSize: 11 }}>{e.role}</span></td>
                      <td style={{ color: linkOnly ? 'var(--ink-muted)' : 'var(--green)', fontWeight: 700 }}>{e.status}</td>
                      <td><div className="lit-quote">{matchLabelReactions(e, curCase.adrRows.map((row) => row.term)).sentences.join('\n') || e.quote}</div></td>
                      <td><a href={e.url} target="_blank" rel="noopener noreferrer">{e.sourceLabel}</a></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        );
};
