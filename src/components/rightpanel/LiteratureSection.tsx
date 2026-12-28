import React from 'react';
import type { AdrCase } from '../../types/adr';
import { matchLabelReactions } from '../../domain/labelQuote';
import { groupLiteratureByDrug, isLinkOnlyLiteratureItem } from '../../utils/drugQuery';
import { CitationAuditSection } from './CitationAuditSection';

interface LiteratureSectionProps {
  curCase: AdrCase;
  litBusy: boolean;
  citationAuditBusy: boolean;
  onFetchLiveLiterature?: () => void;
  onOpenEvidenceModal?: () => void;
  onAuditCitations?: () => void;
  onCopyText: (txt: string, msg: string) => void;
}

export const LiteratureSection: React.FC<LiteratureSectionProps> = ({
  curCase, litBusy, citationAuditBusy, onFetchLiveLiterature, onOpenEvidenceModal, onAuditCitations, onCopyText,
}) => (
            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind green" />의심약 · 병용약 문헌 근거</div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {onFetchLiveLiterature && (
                    <button type="button" className="btn-xs" disabled={litBusy} onClick={onFetchLiveLiterature}>
                      {litBusy ? '조회 중…' : '문헌 조회'}
                    </button>
                  )}
                  {onOpenEvidenceModal && (
                    <button type="button" className="btn-xs" onClick={onOpenEvidenceModal}>전체 근거표</button>
                  )}
                </div>
              </div>
              {curCase.evidence.length > 0 ? (() => {
                const groups = groupLiteratureByDrug(curCase.evidence, [
                  ...curCase.suspectRows.map((r) => ({ drug: r.drug, kpicQuery: r.kpicQuery, isSuspect: true })),
                  ...curCase.concomRows.map((r) => ({ drug: r.drug, kpicQuery: r.kpicQuery, isSuspect: false })),
                ]);
                return (
                  <div className="lit-stack">
                    {groups.map((grp) => {
                      const excerptItems = grp.items.filter(({ item }) => !isLinkOnlyLiteratureItem(item));
                      const linkOnlyItems = grp.items.filter(({ item }) => isLinkOnlyLiteratureItem(item));
                      const summarySource = excerptItems.length > 0 ? excerptItems : linkOnlyItems;
                      const sourcesSummary = Array.from(
                        new Set(summarySource.map(({ item }) => item.sourceLabel?.trim()).filter(Boolean))
                      ).join(' · ');
                      const isPrimarySuspect = grp.role.includes('1순위') || grp.role.includes('의심');
                      return (
                        <details key={grp.key} className="lit-drug-group">
                          <summary className="lit-drug-group-head">
                            <span className="lit-drug-group-head-main">
                              <span className="lit-drug-group-head-top">
                                <span className="lit-drug">{grp.displayTitle}</span>
                                <span className={`lit-role-tag ${isPrimarySuspect ? '' : 'concom'}`}>{grp.role}</span>
                              </span>
                              {sourcesSummary && <span className="lit-group-meta">{sourcesSummary}</span>}
                            </span>
                            <span className="lit-group-right">
                              <span className="lit-group-count">
                                {excerptItems.length > 0 ? `${excerptItems.length}건` : '공식 링크'}
                              </span>
                              <span className="lit-chevron" aria-hidden="true">▾</span>
                            </span>
                          </summary>
                          <div className="lit-drug-group-body">
                            {excerptItems.map(({ item, matchKind }, idx) => {
                              const { sentences, viaAlias, missing } = matchLabelReactions(item, curCase.adrRows.map((row) => row.term));
                              const quote = sentences.join('\n') || item.quote;
                              const matchNote = [
                                ...viaAlias.map(({ term, alias }) => `${term} → ‘${alias}’로 적힌 문장`),
                                missing.length > 0 ? `같은 이름이 적힌 문장을 찾지 못함: ${missing.join(', ')}` : '',
                              ].filter(Boolean).join(' · ');
                              return (
                              <div key={`${grp.key}_${idx}`} className="lit-entry">
                                <div className="lit-entry-top">
                                  <div className="lit-status">{item.status}</div>
                                  <span className={`lit-match-tag ${matchKind}`}>
                                    {matchKind === 'product' ? '동일 제품' : '성분 공통'}
                                  </span>
                                </div>
                                <div className="lit-quote">{quote}</div>
                                {matchNote && <div className="lit-group-meta">{matchNote}</div>}
                                {sentences.length > 0 && (
                                  <details className="lit-source">
                                    <summary>가져온 허가사항 원문 보기</summary>
                                    <div className="lit-quote">{item.quote}</div>
                                  </details>
                                )}
                                <div className="lit-foot">
                                  <a href={item.url} target="_blank" rel="noopener noreferrer">{item.sourceLabel}</a>
                                  <button
                                    type="button"
                                    className="ico-btn"
                                    title="문헌 인용 복사"
                                    onClick={() => onCopyText(quote, '문헌 인용문을 복사했습니다.')}
                                  >
                                    <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                                  </button>
                                </div>
                              </div>
                              );
                            })}
                            {linkOnlyItems.length > 0 && (
                              <div className="lit-ref-links">
                                <span className="lit-ref-links-lbl">
                                  {excerptItems.length > 0 ? '국내 허가사항 확인' : '공식 허가사항 직접 확인'}
                                </span>
                                <div className="lit-ref-links-list">
                                  {linkOnlyItems.map(({ item }, idx) => (
                                    <a key={`${grp.key}_link_${idx}`} href={item.url} target="_blank" rel="noopener noreferrer">
                                      {item.sourceLabel || `${item.drug} ↗`}
                                    </a>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </details>
                      );
                    })}
                  </div>
                );
              })() : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                  약물명이 식별되면 약학정보원·허가사항 근거를 표시합니다.
                </div>
              )}
              <CitationAuditSection
                curCase={curCase}
                citationAuditBusy={citationAuditBusy}
                onAuditCitations={onAuditCitations}
              />
            </div>
);
