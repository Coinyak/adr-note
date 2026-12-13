import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import {
  buildTimelineFromCase,
  groupTimelineEvents,
  parseTimelineTime,
  timelineForDisplay,
} from '../domain/timeline';
import type { TimelineEvent } from '../types/adr';

describe('domain/timeline', () => {
  test('generates sorted events with extracted contextual clocks from structured rows and narrative', () => {
    const base = createBlankCase();
    const syntheticCase = {
      ...base,
      isBlank: false,
      suspectRows: [
        {
          drug: '가상약 Alpha',
          kpicQuery: '',
          dose: '50mg',
          doseNote: '08:15 투여',
          freq: '',
          interval: '',
          startDate: '2026-11-26',
          endDate: '2026-11-26',
          indication: '합성 적응증',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        },
      ],
      adrRows: [
        {
          term: '두드러기',
          meddra: '',
          startDate: '2026-11-26',
          endDate: '2026-11-26',
          timeNote: '09:05 발현, 14:20 소실',
          outcome: '회복됨',
          sae: '비중대',
          action: '투여중지',
        },
      ],
      detail: '# 2026-11-26 11:30\n - 가상약 Alpha 투여중지',
    };

    const events = buildTimelineFromCase(syntheticCase);
    expect(events.map((ev) => [ev.tag, ev.time])).toEqual([
      ['의심약 · 투약 개시', '2026-11-26 08:15'],
      ['이상반응 발현', '2026-11-26 09:05'],
      ['의심약 · 투여중지', '2026-11-26 11:30'],
      ['회복됨', '2026-11-26 14:20'],
    ]);
    expect(events.map((ev) => ev.pct)).toEqual([6, 18, 51, 90]);
    expect(events[0]).toMatchObject({ endPct: 51, single: false });
    expect(events[1]).toMatchObject({ endPct: 90, single: false });
    expect(events.every((ev) => ev.pct >= 0 && ev.pct <= 100)).toBe(true);
  });

  test('builds separate end events even when only endDate is recorded on suspect and adr rows', () => {
    const base = createBlankCase();
    const endOnlyCase = {
      ...base,
      isBlank: false,
      suspectRows: [
        {
          drug: '가상약 Gamma',
          kpicQuery: '',
          dose: '',
          doseNote: '',
          freq: '',
          interval: '',
          startDate: '',
          endDate: '2026-11-28',
          indication: '',
          meddraCode: '',
          action: '투여중지',
          rechallenge: '',
          lot: '',
        },
      ],
      adrRows: [
        {
          term: '소양증',
          meddra: '',
          startDate: '',
          endDate: '2026-11-29',
          timeNote: '18:10 소실',
          outcome: '회복됨',
          sae: '비중대',
          action: '투여중지',
        },
      ],
    };

    const events = buildTimelineFromCase(endOnlyCase);
    expect(events.map((ev) => [ev.tag, ev.time])).toEqual([
      ['의심약 · 투여중지', '2026-11-28'],
      ['회복됨', '2026-11-29 18:10'],
    ]);
  });

  test('enriches saved date-only records with unambiguous structured clock and sorts without mutating saved data', () => {
    const base = createBlankCase();
    const saved: TimelineEvent[] = [
      { time: '2026-11-26 16:00', label: '퇴원 안내', tag: '메모', adr: false, pct: 80, single: true, detail: '' },
      { time: '2026-11-26', label: '가상약 Beta', tag: '의심약 · 투약 개시', adr: false, pct: 50, single: true, detail: '' },
      { time: '2026-11-26', label: '수동 타임라인', tag: '사용자 추가', adr: false, pct: 50, single: true, detail: '' },
    ];
    const savedSnapshot = JSON.stringify(saved);
    const savedCase = {
      ...base,
      suspectRows: [
        {
          drug: '가상약 Beta',
          kpicQuery: '',
          dose: '25mg',
          doseNote: '07:45 투약 개시',
          freq: '',
          interval: '',
          startDate: '2026-11-26',
          endDate: '',
          indication: '',
          meddraCode: '',
          action: '',
          rechallenge: '',
          lot: '',
        },
      ],
      timeline: saved,
    };

    const displayed = timelineForDisplay(savedCase);
    expect(displayed.map((ev) => [ev.label, ev.time])).toEqual([
      ['가상약 Beta', '2026-11-26 07:45'],
      ['퇴원 안내', '2026-11-26 16:00'],
      ['수동 타임라인', '2026-11-26'],
    ]);
    expect(JSON.stringify(savedCase.timeline)).toBe(savedSnapshot);
  });

  test('groups simultaneous drug administrations and rejects invalid calendar dates', () => {
    expect(parseTimelineTime('2026-02-30 10:00')).toBeNull();
    expect(parseTimelineTime('2026-11-26 25:00')).toBeNull();
    expect(parseTimelineTime('2026-11-26 9:05')).toEqual({ date: '2026-11-26', clock: '09:05' });

    const groups = groupTimelineEvents([
      { time: '2026-11-26 09:00', role: 'suspect', label: '약물 A', tag: '의심약 · 투약 개시', pct: 20, single: true, adr: false, detail: '' },
      { time: '2026-11-26 09:00', role: 'concom', label: '약물 B', tag: '병용', pct: 20, single: true, adr: false, detail: '' },
      { time: '2026-11-26 09:00', role: 'adr', label: '발진', tag: '이상반응 발현', pct: 20, single: true, adr: true, detail: '' },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].items.map((item) => item.label)).toEqual(['약물 A', '약물 B']);
    expect(groups[1].items.map((item) => item.label)).toEqual(['발진']);
  });
});
