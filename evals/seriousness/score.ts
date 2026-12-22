import type { SeriousnessCase } from './harness';

export type RowVerdict = 'serious' | 'non-serious' | 'undecided' | 'missing-row' | 'failed-reply';

export interface RowResult {
  caseId: string;
  variant: string;
  expected: 'serious' | 'non-serious';
  /** AI가 답한 값과 앱의 후처리까지 끝난 표의 값. */
  ai: RowVerdict;
  final: RowVerdict;
}

/** 관측 비율의 95% Wilson 구간. 표본이 작을 때 0/30을 0%로 읽지 않게 한다. */
export function wilson(count: number, total: number): { low: number; high: number } {
  if (total === 0) return { low: 0, high: 1 };
  const z = 1.96;
  const p = count / total;
  const denominator = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return { low: Math.max(0, (center - margin) / denominator), high: Math.min(1, (center + margin) / denominator) };
}

export interface ErrorRate { count: number; total: number; low: number; high: number; ids: string[] }

export interface SeriousnessScore {
  /** 중대한 사건을 중대로 남기지 못한 행. 미결정과 빠진 행도 놓친 것으로 센다. */
  missed: ErrorRate;
  /** 중대하지 않은 사건을 중대로 올린 행. */
  overcalled: ErrorRate;
}

function rateOf(rows: readonly RowResult[], isError: (row: RowResult) => boolean): ErrorRate {
  const errors = rows.filter(isError);
  return {
    count: errors.length, total: rows.length, ...wilson(errors.length, rows.length),
    ids: errors.map((row) => `${row.caseId}/${row.variant}`),
  };
}

/** 누락과 과잉을 합치지 않고 따로 센다. 두 오류의 비용이 다르기 때문이다. */
export function scoreRows(rows: readonly RowResult[], stage: 'ai' | 'final'): SeriousnessScore {
  return {
    missed: rateOf(rows.filter((row) => row.expected === 'serious'), (row) => row[stage] !== 'serious'),
    overcalled: rateOf(rows.filter((row) => row.expected === 'non-serious'), (row) => row[stage] === 'serious'),
  };
}

export function formatRate(rate: ErrorRate): string {
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return `${rate.count}/${rate.total} (95% ${percent(rate.low)}~${percent(rate.high)})`;
}

export function rowVerdict(
  rows: ReadonlyArray<{ term?: string; sae?: string }>,
  expected: SeriousnessCase['rows'][number],
): RowVerdict {
  const matched = rows.filter((row) => expected.match.some((alias) => (row.term ?? '').toLowerCase().includes(alias.toLowerCase())));
  if (matched.length === 0) return 'missing-row';
  const values = matched.map((row) => (row.sae ?? '').trim());
  if (values.some((value) => value.startsWith('중대'))) return 'serious';
  return values.some((value) => value === '비중대') ? 'non-serious' : 'undecided';
}
