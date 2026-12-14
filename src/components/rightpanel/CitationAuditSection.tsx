import React from 'react';
import type { AdrCase, CitationAuditStatus } from '../../types/adr';
import { hasCitationIdentifier } from '../../utils/drugQuery';

interface CitationAuditSectionProps {
  curCase: AdrCase;
  citationAuditBusy: boolean;
  onAuditCitations?: () => void;
}

const auditStatusLabels: Record<CitationAuditStatus, string> = {
  ok: '확인됨',
  mismatch: '불일치',
  unverified: '확인 불가',
  fabricated: '미존재 (환각 의심)',
};

export const CitationAuditSection: React.FC<CitationAuditSectionProps> = ({
  curCase, citationAuditBusy, onAuditCitations,
}) => {
  const citationAudits = curCase.citationAudits || [];
  const hasCitationsInText = hasCitationIdentifier(`${curCase.opinion}\n${curCase.detail}`);
  if (citationAudits.length === 0 && !hasCitationsInText) return null;
  return (
    <section className="citation-audit-box" aria-label="검토의견 인용 확인">
      <div className="citation-audit-head">
        <span className="citation-audit-title">검토의견 인용 확인 (감사 전용)</span>
        {onAuditCitations && (
          <button type="button" className="btn-xs" disabled={citationAuditBusy} onClick={onAuditCitations}>
            {citationAuditBusy ? '확인 중…' : '인용 다시 확인'}
          </button>
        )}
      </div>
      {citationAudits.length > 0 ? (
        <div className="citation-audit-list">
          {citationAudits.map((item) => (
            <div key={`${item.kind}:${item.normalizedId}`} className="citation-audit-item">
              <div className="citation-audit-top">
                <span className="citation-audit-raw">{item.raw}</span>
                <span className={`citation-badge ${item.status}`}>{auditStatusLabels[item.status]}</span>
              </div>
              {item.resolvedTitle && (
                <div className="citation-audit-meta">
                  {item.resolvedTitle}
                  {item.resolvedYear ? ` (${item.resolvedYear})` : ''}
                </div>
              )}
              <div className="citation-audit-reason">{item.reason}</div>
              {item.url && (
                <div className="lit-foot">
                  <a href={item.url} target="_blank" rel="noopener noreferrer">공식 서지 확인 ↗</a>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="citation-audit-reason">
          PMID·DOI 인용이 감지되었습니다. [인용 다시 확인]을 눌러 실존 여부를 점검할 수 있습니다.
        </div>
      )}
    </section>
  );
};
