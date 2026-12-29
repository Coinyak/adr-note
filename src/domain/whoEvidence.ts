import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import type { AdrCase, CausalityChecklistItem, EvalCheckState, WhoCheckItem } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { uniqueRepresentativePair } from './gradeStatus';

const emptyWhoChecks = (): Record<string, WhoCheckItem[]> =>
  Object.fromEntries(
    WHO_OFFICIAL_CATS.map((cat) => [
      cat.key,
      cat.items.map((): WhoCheckItem => ({ state: 'na', note: '' })),
    ]),
  );

const UNMARKED: WhoCheckItem = { state: 'na', note: '' };

function sourceKorItems(curCase: AdrCase): CausalityChecklistItem[] | null {
  const pairs = curCase.evalSummary.pairEvals ?? [];
  if (pairs.length > 0) {
    const rep = uniqueRepresentativePair(pairs);
    if (!rep) return null;
    if (rep.aiKorItems && rep.aiKorItems.length > 0) return rep.aiKorItems;
    if (rep.source === 'ai' && rep.korItems && rep.korItems.length > 0) return rep.korItems;
    if (pairs.length === 1 && rep.source !== 'rule' && curCase.evalSummary.korItems?.length) {
      return curCase.evalSummary.korItems;
    }
    return null;
  }
  const adrs = curCase.adrRows.filter((row) => !isPlaceholderText(row.term));
  const suspects = curCase.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  if (adrs.length > 1 || suspects.length > 1) return null;
  return curCase.evalSummary.korItems?.length ? curCase.evalSummary.korItems : null;
}

function answeredBySlot(items: readonly CausalityChecklistItem[]): Map<number, CausalityChecklistItem> {
  const map = new Map<number, CausalityChecklistItem>();
  for (const item of items) {
    const slot = Number.parseInt(item.label, 10);
    if (!Number.isInteger(slot) || slot < 1) continue;
    const note = (item.note ?? '').trim();
    if (item.state === 'ok' || item.state === 'no' || note.length > 0) {
      map.set(slot, { ...item, note });
    }
  }
  return map;
}

const directItem = (item?: CausalityChecklistItem): WhoCheckItem =>
  item
    ? { state: item.state === 'ok' || item.state === 'no' ? item.state : 'na', note: (item.note ?? '').trim() }
    : { ...UNMARKED };

const invertedItem = (item?: CausalityChecklistItem): WhoCheckItem => {
  if (!item) return { ...UNMARKED };
  const state: EvalCheckState = item.state === 'ok' ? 'no' : item.state === 'no' ? 'ok' : 'na';
  return { state, note: (item.note ?? '').trim() };
};

function combineAltCause(
  q4?: CausalityChecklistItem,
  q5?: CausalityChecklistItem,
): { ruledOut: WhoCheckItem; explained: WhoCheckItem } {
  const noteParts = [
    q4?.note?.trim() ? `병용약물: ${q4.note.trim()}` : '',
    q5?.note?.trim() ? `비약물요인: ${q5.note.trim()}` : '',
  ].filter(Boolean);
  const note = noteParts.join(' / ');
  if (!q4 && !q5) {
    return { ruledOut: { ...UNMARKED }, explained: { ...UNMARKED } };
  }
  const hasAlt = q4?.state === 'no' || q5?.state === 'no';
  const bothRuledOut = q4?.state === 'ok' && q5?.state === 'ok';
  const ruledOutState: EvalCheckState = hasAlt ? 'no' : bothRuledOut ? 'ok' : 'na';
  const explainedState: EvalCheckState = hasAlt ? 'ok' : bothRuledOut ? 'no' : 'na';
  return {
    ruledOut: { state: ruledOutState, note },
    explained: { state: explainedState, note },
  };
}

/**
 * AI가 이미 작성한 한국형 v2.0 문항 근거(korItems)를 WHO-UMC 기준표에 투영한다.
 * 등급에서 근거를 거꾸로 만들지 않으며, 대표 쌍이 모호하거나 답하지 않은 문항은 미확인으로 둔다.
 */
export function buildWhoChecksFromKorItems(curCase: AdrCase): Record<string, WhoCheckItem[]> {
  const items = sourceKorItems(curCase);
  if (!items || items.length === 0) return emptyWhoChecks();
  const bySlot = answeredBySlot(items);
  if (bySlot.size === 0) return emptyWhoChecks();

  const q1 = bySlot.get(1);
  const q2 = bySlot.get(2);
  const q4 = bySlot.get(4);
  const q5 = bySlot.get(5);
  const q7 = bySlot.get(7);
  const alt = combineAltCause(q4, q5);

  const probableRechallenge: WhoCheckItem = q7
    ? {
        state: q7.state === 'ok' || q7.state === 'no' ? 'no' : 'na',
        note: (q7.note ?? '').trim(),
      }
    : { ...UNMARKED };

  const possibleDechallenge: WhoCheckItem = q2
    ? {
        state: q2.state === 'ok' ? 'no' : 'na',
        note: (q2.note ?? '').trim(),
      }
    : { ...UNMARKED };

  return {
    Certain: [directItem(q1), { ...alt.ruledOut }, directItem(q2), directItem(q7)],
    Probable: [directItem(q1), { ...alt.ruledOut }, directItem(q2), probableRechallenge],
    Possible: [directItem(q1), { ...alt.explained }, possibleDechallenge],
    Unlikely: [invertedItem(q1), { ...alt.explained }],
    Conditional: [{ ...UNMARKED }, { ...UNMARKED }],
    Unassessable: [{ ...UNMARKED }],
  };
}
