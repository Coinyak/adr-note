import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const hour = 3_600_000;
const limit = 1000;

function windowStart(since) {
  const date = new Date(since + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== since) {
    throw new Error('Enter a valid UTC date in YYYY-MM-DD format.');
  }
  return date.getTime();
}

export function summarizePulls(pulls, since, until) {
  const from = windowStart(since);
  const to = until ? windowStart(until) : Infinity;
  if (to <= from) throw new Error("The end date must be after the start date.");
  const merged = pulls.filter(pull => Date.parse(pull.mergedAt) >= from && Date.parse(pull.mergedAt) < to);
  const hours = merged.map(pull => (Date.parse(pull.mergedAt) - Date.parse(pull.createdAt)) / hour).sort((a, b) => a - b);
  const size = merged.length;
  const middle = Math.floor(size / 2);
  const median = size % 2 ? hours[middle] : (hours[middle - 1] + hours[middle]) / 2;
  const rounded = value => Math.round(value * 10) / 10;
  const measure = label => {
    const count = merged.filter(pull => pull.labels.some(item => item.name === label)).length;
    return { count, percent: size ? rounded(100 * count / size) : null };
  };
  return {
    sinceUtc: since,
    ...(until ? { untilUtcExclusive: until } : {}),
    merged: size,
    medianHoursToMerge: size ? rounded(median) : null,
    rework: measure('quality:rework'),
    regressionFixes: measure('quality:regression'),
  };
}

export function comparePulls(pulls, since, until) {
  const from = windowStart(since);
  const to = windowStart(until);
  if (to <= from) throw new Error('The end date must be after the start date.');
  const previousStart = new Date(from - (to - from)).toISOString().slice(0, 10);
  return {
    previous: summarizePulls(pulls, previousStart, since),
    current: summarizePulls(pulls, since, until),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [since, until, ...extra] = process.argv.slice(2);
    if (!since || extra.length) throw new Error('Usage: npm run metrics -- YYYY-MM-DD [YYYY-MM-DD]');
    const from = windowStart(since);
    const to = until ? windowStart(until) : null;
    if (to !== null && to <= from) throw new Error('The end date must be after the start date.');
    const searchStart = until ? new Date(from - (to - from)).toISOString().slice(0, 10) : since;
    const pulls = JSON.parse(execFileSync('gh', [
      'pr', 'list', '--base', 'main', '--state', 'merged', '--search', 'merged:>=' + searchStart,
      '--limit', String(limit), '--json', 'createdAt,mergedAt,labels',
    ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }));
    if (pulls.length >= limit) throw new Error('GitHub search reached its 1000-result limit. Choose a later start date.');
    console.log(JSON.stringify(until ? comparePulls(pulls, since, until) : summarizePulls(pulls, since), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
