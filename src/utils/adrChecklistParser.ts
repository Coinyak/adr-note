import type { CausalityChecklistItem } from '../types/adr';

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** AI가 반환한 한국형/Naranjo 문항 배열({label,state,score,note})을 느슨하게 파싱한다. */
export function parseChecklistItems(raw: unknown): CausalityChecklistItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: CausalityChecklistItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const it = entry as Record<string, unknown>;
    const label = asTrimmedString(it.label);
    if (!label) continue;
    const stateRaw = asTrimmedString(it.state).toLowerCase();
    const scoreRaw = Number(it.score);
    items.push({
      label,
      state: stateRaw === 'ok' || stateRaw === 'no' || stateRaw === 'na' ? stateRaw : 'na',
      score: Number.isFinite(scoreRaw) ? scoreRaw : 0,
      note: asTrimmedString(it.note) || asTrimmedString(it.reason),
    });
  }
  return items.length > 0 ? items : undefined;
}
