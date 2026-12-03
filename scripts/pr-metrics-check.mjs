import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizePulls } from './pr-metrics.mjs';

test('summarizes elapsed review time and counts explicitly labeled merged PRs', () => {
  const mergedAt = '2026-12-03T12:00:00Z';
  const rows = [
    { createdAt: '2026-12-03T10:00:00Z', mergedAt, labels: [{ name: 'quality:rework' }] },
    { createdAt: '2026-12-03T02:00:00Z', mergedAt, labels: [{ name: 'quality:regression' }] },
    { createdAt: '2026-12-01T12:00:00Z', mergedAt, labels: [] },
  ];
  assert.deepEqual(summarizePulls(rows, '2026-12-03'), {
    sinceUtc: '2026-12-03',
    merged: 3,
    medianHoursToMerge: 10,
    rework: { count: 1, percent: 33.3 },
    regressionFixes: { count: 1, percent: 33.3 },
  });
});

test('handles an even sample, dates outside the window, and an empty sample', () => {
  const rows = [
    { createdAt: '2026-12-03T07:00:00Z', mergedAt: '2026-12-03T08:00:00Z', labels: [] },
    { createdAt: '2026-12-03T09:00:00Z', mergedAt: '2026-12-03T12:00:00Z', labels: [] },
    { createdAt: '2026-12-02T00:00:00Z', mergedAt: '2026-12-02T05:00:00Z', labels: [] },
  ];
  assert.equal(summarizePulls(rows, '2026-12-03').medianHoursToMerge, 2);
  assert.equal(summarizePulls(rows, '2026-12-04').medianHoursToMerge, null);
  assert.equal(summarizePulls(rows, '2026-12-04').rework.percent, null);
  assert.throws(() => summarizePulls(rows, '2026-02-30'), /YYYY-MM-DD/);
});
