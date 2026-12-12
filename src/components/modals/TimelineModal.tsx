import React from 'react';
import type { AdrCase } from '../../types/adr';
import { groupTimelineEvents, parseTimelineTime, timelineForDisplay } from '../../domain/adrUpdate';

interface TimelineModalProps {
  curCase: AdrCase;
  selectedTimelineIdx: number | null;
  setSelectedTimelineIdx: (idx: number | null) => void;
  onClose: () => void;
}

export const TimelineModal: React.FC<TimelineModalProps> = ({
  curCase, selectedTimelineIdx, setSelectedTimelineIdx, onClose,
}) => {
const events = timelineForDisplay(curCase);
        const simultaneous = new Map(groupTimelineEvents(events).filter((group) => group.items.length > 1)
          .map((group) => [group.items[0], group.items.length]));
        const defaultIdx = events.findIndex((t) => t.adr);
        const activeIdx =
          selectedTimelineIdx !== null && events[selectedTimelineIdx]
            ? selectedTimelineIdx
            : defaultIdx >= 0
              ? defaultIdx
              : events.length > 0
                ? 0
                : -1;
        const activeEvent = activeIdx >= 0 ? events[activeIdx] : null;
        const datedEvents = events.map((event) => {
          const parsed = parseTimelineTime(event.time);
          if (!parsed?.clock) return null;
          const timestamp = Date.parse(`${parsed.date}T${parsed.clock}:00Z`);
          return Number.isFinite(timestamp) ? timestamp : null;
        });
        // When the whole chart has dates only, use a day scale (not clock positions).
        const dayOnly = datedEvents.every((date) => date === null);
        const dayEvents = events.map((event) => {
          const parsed = parseTimelineTime(event.time);
          const day = parsed && !parsed.clock ? parsed.date : undefined;
          if (!day) return null;
          const value = Date.parse(`${day}T00:00:00Z`);
          return Number.isFinite(value) ? value : null;
        });
        const plotEvents = dayOnly ? dayEvents : datedEvents;
        const validDates = plotEvents.filter((date): date is number => date !== null);
        const firstDate = validDates.length ? Math.min(...validDates) : null;
        const lastDate = validDates.length ? Math.max(...validDates) : null;
        const span = firstDate !== null && lastDate !== null ? lastDate - firstDate : 0;
        const sameCalendarDay =
          firstDate !== null &&
          lastDate !== null &&
          new Date(firstDate).toISOString().slice(0, 10) === new Date(lastDate).toISOString().slice(0, 10);
        const chartDate = sameCalendarDay && !dayOnly && firstDate !== null ? new Date(firstDate).toISOString().slice(0, 10) : undefined;
        const positionForDate = (date: number) =>
          span > 0 && firstDate !== null ? 6 + ((date - firstDate) / span) * 88 : 50;
        const ticks =
          firstDate === null || lastDate === null
            ? []
            : span === 0
              ? [firstDate]
              : sameCalendarDay
                ? [firstDate, Math.round((firstDate + lastDate) / 2), lastDate].filter(
                    (ts, idx, all) => all.indexOf(ts) === idx
                  )
                : [firstDate, firstDate + Math.floor(span / 172800000) * 86400000, lastDate].filter(
                    (date, index, values) => values.indexOf(date) === index
                  );
        const formatTick = (date: number) =>
          sameCalendarDay && !dayOnly
            ? new Date(date).toISOString().slice(11, 16)
            : new Date(date).toISOString().slice(0, 10);
        const inferEventRole = (event: typeof events[number]): 'suspect' | 'concom' | 'adr' =>
          event.role ||
          (event.adr ? 'adr' : /의심약|투약 개시|투여중지|용량/.test(event.tag) ? 'suspect' : 'concom');
        const eventDetails = (event: typeof events[number]) => {
          const sameName = (name: string) => name.trim() === event.label.trim() || name.split('(')[0].trim() === event.label.trim();
          const adr = event.adr ? curCase.adrRows.find((row) => sameName(row.term)) : undefined;
          const drug = !event.adr ? [...curCase.suspectRows, ...curCase.concomRows].find((row) => sameName(row.drug)) : undefined;
          return [
            event.detail,
            drug && drug.drug !== event.label ? drug.drug : '',
            drug?.doseNote ? `용량 ${drug.doseNote}` : '',
            drug?.indication ? `투여 목적 ${drug.indication}` : '',
            adr?.timeNote ? `경과 ${adr.timeNote}` : '',
            adr?.sae ? `중대성 ${adr.sae}` : '',
            adr?.action ? `조치 ${adr.action}` : '',
            adr?.outcome ? `결과 ${adr.outcome}` : '',
          ].filter(Boolean).filter((text, index, all) => all.indexOf(text) === index);
        };
        return (
          <div className="modal wide" data-testid="timeline-horizontal-modal">
            <div className="modal-head">
              <h3>투약 · 증상 타임라인 (가로 차트)</h3>
              <button type="button" className="icon-xs" onClick={onClose}>✕</button>
            </div>
            <div className="modal-body">
              {events.length === 0 ? (
                <div className="card" style={{ color: 'var(--ink-muted)', fontSize: 12.5 }}>
                  투약 시작/종료일 또는 이상반응 발현/종료일이 입력되면 가로 타임라인이 생성됩니다.
                </div>
              ) : (
                <>
                  {chartDate && (
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 6 }}>
                      기준일 {chartDate} · 시각별 정렬
                    </div>
                  )}
                  <div className="htl-wrap">
                    <div className="htl-axis">
                      <span>약물 / 이상반응</span>
                      <div className="htl-ticks">
                        {ticks.map((tick) => (
                          <span key={tick} style={{ left: `${positionForDate(tick)}%` }}>{formatTick(tick)}</span>
                        ))}
                      </div>
                    </div>
                    {events.map((t, idx) => {
                      const eventDate = plotEvents[idx];
                      const position = eventDate === null ? null : positionForDate(eventDate);
                      const details = eventDetails(t);
                      const isSelected = idx === activeIdx;
                      const role = inferEventRole(t);
                      const eventTime = parseTimelineTime(t.time);
                      const eventDateLabel = eventTime?.date || t.time;
                      return (
                        <div
                          key={`${t.time}_${t.label}_${idx}`}
                          className={`htl-row ${role} ${isSelected ? 'selected' : ''}`}
                          onClick={() => setSelectedTimelineIdx(idx)}
                        >
                          <div>
                            <div className="htl-lbl">
                              {t.label}
                              {simultaneous.has(t) && <span className="tl-simultaneous-badge">동시 투여 {simultaneous.get(t)}건</span>}
                              {role === 'suspect' && <span className="tl-badge suspect">의심약</span>}
                            </div>
                            <div className="htl-sub">
                              <strong className="htl-clock">{eventTime?.clock || '시각 미기록'}</strong>{' '}
                              <span>{eventDateLabel === chartDate ? t.tag : `${eventDateLabel} · ${t.tag}`}</span>
                            </div>
                            {details.map((detail, detailIndex) => <div key={detailIndex} className="htl-detail">{detail}</div>)}
                          </div>
                          <div className="htl-track">
                            {position !== null && <button
                              type="button"
                              className={`tl-pin ${dayOnly ? 'day-only' : ''} ${
                                t.tag === '회복됨'
                                  ? 'recovered'
                                  : t.adr
                                    ? ''
                                    : role === 'suspect'
                                      ? 'drug suspect'
                                      : 'drug concom'
                              }`}
                              style={{ left: `${position}%` }}
                              aria-label={`${t.label} ${t.time}${dayOnly ? ' 시각 미기록' : ''} 시점 상세`}
                              title={`${t.time}${dayOnly ? ' · 시각 미기록' : ''} ${t.detail}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedTimelineIdx(idx);
                              }}
                            />}
                            {position === null && <button type="button" className="btn-xs htl-undated" aria-label={`${t.label} ${t.time} 시점 상세`} onClick={() => setSelectedTimelineIdx(idx)}>{t.time.match(/^\d{4}-\d{2}-\d{2}/) ? '시각 미기록' : '날짜 확인 필요'}</button>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p style={{ fontSize: 11.5, color: 'var(--ink-muted)', margin: 0 }}>
                    ◆ 의심약 · ◇ 병용약 · ● 이상반응 · ● 회복됨 {dayOnly ? '(날짜별 배치 · 시각 미기록)' : '(같은 시각 사건은 세로로 같은 위치에 정렬됩니다)'}
                  </p>
                  {activeEvent && (
                    <div className="card" data-testid="timeline-selected-detail" style={{ background: 'var(--surface-sub)' }}>
                      <div className="card-head" style={{ marginBottom: 4 }}>
                        <strong>{activeEvent.label}</strong>
                        <span className={`tl-badge ${activeEvent.tag === '회복됨' ? 'recovered' : activeEvent.adr ? 'adr' : inferEventRole(activeEvent) === 'suspect' ? 'suspect' : 'concom'}`}>{activeEvent.time} · {activeEvent.tag}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ink-soft)' }}>{activeEvent.detail}</div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
};
