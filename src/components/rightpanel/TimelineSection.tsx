import React from 'react';
import type { AdrCase, TimelineEvent } from '../../types/adr';
import { groupTimelineEvents, parseTimelineTime, timelineForDisplay } from '../../domain/adrUpdate';

interface TimelineSectionProps {
  curCase: AdrCase;
  onOpenTimelineModal?: () => void;
}

export const TimelineSection: React.FC<TimelineSectionProps> = ({ curCase, onOpenTimelineModal }) => (
            <div className="card">
              <div className="card-head">
                <div className="card-title"><span className="dot-ind blue" />투약 · 증상 타임라인</div>
                {onOpenTimelineModal && (
                  <button type="button" className="btn-xs" onClick={onOpenTimelineModal}>가로 차트</button>
                )}
              </div>
              {curCase.timeline.length > 0 ? (() => {
                const inferRole = (t: TimelineEvent): 'suspect' | 'concom' | 'adr' =>
                  t.role || (t.adr ? 'adr' : /의심약|투약 개시|투여중지|용량/.test(t.tag) ? 'suspect' : 'concom');
                const roleRank = (r: 'suspect' | 'concom' | 'adr') => (r === 'suspect' ? 0 : r === 'adr' ? 1 : 2);
                const groups = groupTimelineEvents(timelineForDisplay(curCase));
                const days = new Map<string, typeof groups>();
                for (const group of groups) {
                  const date = parseTimelineTime(group.time)?.date || '';
                  const day = days.get(date) || [];
                  day.push(group);
                  days.set(date, day);
                }
                const renderTimelineEntry = (t: TimelineEvent, key: string) => {
                  const role = inferRole(t);
                  const isSuspect = role === 'suspect';
                  const isConcom = role === 'concom';
                  const isRecovered = t.tag === '회복됨';
                  return (
                    <div
                      key={key}
                      className={`tl-entry ${isSuspect ? 'suspect' : isConcom ? 'concom' : 'adr'} ${isRecovered ? 'recovered' : ''}`}
                    >
                      <div className="tl-entry-head">
                        <b className="tl-entry-lbl">{t.label}</b>
                        <span className={`tl-badge ${isRecovered ? 'recovered' : t.adr ? 'adr' : isSuspect ? 'suspect' : 'concom'}`}>
                          {t.tag}
                        </span>
                      </div>
                      {t.detail && <div className="tl-entry-detail">{t.detail}</div>}
                    </div>
                  );
                };
                return (
                  <div className="tl-vert" data-testid="vertical-timeline">
                    {[...days].sort(([left], [right]) => left && right ? left.localeCompare(right) : Number(!left) - Number(!right)).map(([date, day]) => (
                      <section className="tl-day" key={date || 'undated'}>
                        <h4 className="tl-day-date">{date || '날짜 확인 필요'}</h4>
                        {day.map((grp, gi) => {
                      const sortedItems = [...grp.items].sort((a, b) => roleRank(inferRole(a)) - roleRank(inferRole(b)));
                      const parsed = parseTimelineTime(grp.time);
                      const datePart = parsed?.date || grp.time;
                      const clockPart = parsed?.clock;
                      const drugCount = sortedItems.length;
                      const primaryItems = sortedItems.filter((x) => inferRole(x) !== 'concom');
                      const concomItems = sortedItems.filter((x) => inferRole(x) === 'concom');
                      const visibleConcom = concomItems.length > 3 ? concomItems.slice(0, 2) : concomItems;
                      const hiddenConcom = concomItems.length > 3 ? concomItems.slice(2) : [];
                      const hasSuspect = sortedItems.some((x) => inferRole(x) === 'suspect');
                      const hasAdr = sortedItems.some((x) => x.adr);
                      const allRecovered = sortedItems.every((x) => x.tag === '회복됨');
                      return (
                        <div key={`${grp.time}_${gi}`} className="tl-node tl-group">
                          <div className="tl-time" role="group" aria-label={clockPart ? `${datePart} ${clockPart}` : `${datePart} 시각 미기록`}>
                            <span className="tl-clock">{clockPart || '시각 미기록'}</span>
                            {!parsed && <span>{datePart}</span>}
                          </div>
                          <div
                            className={`tl-dot ${
                              allRecovered ? 'recovered' : hasAdr ? 'adr' : hasSuspect ? 'suspect' : 'concom'
                            }`}
                          />
                          <div className="tl-body">
                            {drugCount >= 2 && (
                              <div className="tl-simultaneous-badge">
                                동시 투여 {drugCount}건
                              </div>
                            )}
                            <div className="tl-group-list">
                              {primaryItems.map((t, pi) => renderTimelineEntry(t, `p_${gi}_${pi}`))}
                              {visibleConcom.map((t, ci) => renderTimelineEntry(t, `c_${gi}_${ci}`))}
                              {hiddenConcom.length > 0 && (
                                <details className="tl-concom-more">
                                  <summary>병용약 +{hiddenConcom.length}건 더보기</summary>
                                  <div className="tl-group-list">
                                    {hiddenConcom.map((t, hi) => renderTimelineEntry(t, `h_${gi}_${hi}`))}
                                  </div>
                                </details>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                        })}
                      </section>
                    ))}
                  </div>
                );
              })() : (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>기록 없음</div>
              )}
            </div>
);
