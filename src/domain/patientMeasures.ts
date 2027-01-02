import type { MetaField } from '../types/adr';
import type { ParsedPatientPatch } from '../utils/adrResponseParser';

const FIELDS = [['체중', 'weight'], ['키', 'height']] as const;
const TEXT_FIELDS = [['병동', 'ward'], ['보고일', 'reportDate'], ['보고자', 'reporter']] as const;
/** 띄어쓰기와 끝의 `병동`만 다르면 같은 값이다. */
const compact = (value = '') => { const text = value.replaceAll(' ', '').toLowerCase(); return text.endsWith('병동') ? text.slice(0, -2) : text; };

const read = (value = '') => ({
  amount: value.match(/\d+(?:\.\d+)?/)?.[0],
  unit: value.match(/kg|cm|lb|킬로|센티|m(?![a-z])/i)?.[0].toLowerCase(),
});

/** 평가자가 적은 체중·키와 숫자나 단위가 다르거나, 적은 병동·보고일·보고자와 다른 AI 값을 빼고, 어떤 값을 지켰는지 알려 준다. */
export function keepMeasures(existing: readonly MetaField[], patch: ParsedPatientPatch): { rest: ParsedPatientPatch; warning?: string } {
  const rest = { ...patch };
  const kept: string[] = [];
  for (const [label, field] of FIELDS) {
    const value = existing.find((item) => item.k === label)?.v;
    const [mine, incoming] = [read(value), read(patch[field])];
    if (!mine.amount || !incoming.amount) continue;
    if (Number(mine.amount) === Number(incoming.amount) && (!mine.unit || !incoming.unit || mine.unit === incoming.unit)) continue;
    kept.push(`${label} ${value}(AI 값 ${patch[field]?.trim()})`);
    delete rest[field];
  }
  for (const [label, field] of TEXT_FIELDS) {
    const value = existing.find((item) => item.k === label)?.v;
    const [mine, incoming] = [compact(value), compact(patch[field])];
    if (!mine || !incoming) continue;
    if (mine !== incoming) kept.push(`${label} ${value}(AI 값 ${patch[field]?.trim()})`);
    delete rest[field];
  }
  return kept.length > 0
    ? { rest, warning: `적어 둔 값을 유지했습니다: ${kept.join(', ')}. 어느 값이 맞는지 확인해 주세요.` }
    : { rest };
}
