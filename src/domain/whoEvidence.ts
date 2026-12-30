import { WHO_OFFICIAL_CATS } from '../constants/kaers';
import type { AdrCase, CausalityChecklistItem, EvalCheckState, PairEval, WhoCheckItem } from '../types/adr';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { normalizeModelText } from '../utils/modelText';
import { isOffTablePair, uniqueRepresentativePair } from './gradeStatus';
import { KOR_ALLOWED_SCORES } from './scaleTotal';

const emptyWhoChecks = (): Record<string, WhoCheckItem[]> =>
  Object.fromEntries(
    WHO_OFFICIAL_CATS.map((cat) => [
      cat.key,
      cat.items.map((): WhoCheckItem => ({ state: 'na', note: '' })),
    ]),
  );

const UNMARKED: WhoCheckItem = { state: 'na', note: '' };

function normalizeName(value: string): string {
  return normalizeModelText(value || '')
    .normalize('NFKC')
    .replaceAll('\t', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('\r', ' ')
    .split(' ')
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function pairMatchesCurrentTable(curCase: AdrCase, pair: PairEval): boolean {
  if (isOffTablePair(pair)) return false;
  const termKey = normalizeName(pair.term);
  if (!termKey) return false;
  const realAdrs = curCase.adrRows.filter((row) => !isPlaceholderText(row.term));
  if (realAdrs.filter((row) => normalizeName(row.term) === termKey).length !== 1) return false;
  const realSuspects = curCase.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  const drugKey = normalizeName(pair.drug);
  if (!drugKey) return realSuspects.length === 0;
  const realConcoms = curCase.concomRows.filter((row) => !isPlaceholderText(row.drug));
  return [...realSuspects, ...realConcoms].some((row) => normalizeName(row.drug) === drugKey);
}

function parseKorSlot(label: string): number | null {
  const text = (label ?? '').trim();
  if (!text) return null;
  const direct = Number.parseInt(text, 10);
  if (Number.isInteger(direct) && direct >= 1 && direct <= 8) return direct;
  if ((text[0] === 'Q' || text[0] === 'q') && text.length > 1) {
    const qSlot = Number.parseInt(text.slice(1).trimStart(), 10);
    if (Number.isInteger(qSlot) && qSlot >= 1 && qSlot <= 8) return qSlot;
  }
  return null;
}

function applyAiItems(
  map: Map<number, CausalityChecklistItem>,
  items: readonly CausalityChecklistItem[] | undefined,
): void {
  if (!items?.length) return;
  for (const item of items) {
    if (item.locked || item.unanswered) continue;
    const slot = parseKorSlot(item.label);
    if (slot === null) continue;
    if (typeof item.score === 'number' && KOR_ALLOWED_SCORES[slot] && !KOR_ALLOWED_SCORES[slot].includes(item.score)) continue;
    const note = (item.note ?? '').trim();
    if (item.state === 'ok' || item.state === 'no' || note.length > 0) {
      map.set(slot, { ...item, note });
    }
  }
}

function applyLockedItems(
  map: Map<number, CausalityChecklistItem>,
  items: readonly CausalityChecklistItem[] | undefined,
): void {
  if (!items?.length) return;
  for (const item of items) {
    if (!item.locked) continue;
    const slot = parseKorSlot(item.label);
    if (slot === null) continue;
    const note = (item.note ?? '').trim();
    const state: EvalCheckState = item.state === 'ok' || item.state === 'no' ? item.state : 'na';
    map.set(slot, { ...item, state, note });
  }
}

function sourceKorItemsBySlot(curCase: AdrCase): Map<number, CausalityChecklistItem> {
  const bySlot = new Map<number, CausalityChecklistItem>();
  const pairs = curCase.evalSummary.pairEvals ?? [];
  const realAdrs = curCase.adrRows.filter((row) => !isPlaceholderText(row.term));
  const realSuspects = curCase.suspectRows.filter((row) => !isPlaceholderText(row.drug));
  if (pairs.length > 0) {
    const rep = uniqueRepresentativePair(pairs);
    if (!rep || !pairMatchesCurrentTable(curCase, rep)) return bySlot;
    if (rep.aiKorItems?.length) {
      applyAiItems(bySlot, rep.aiKorItems);
    } else if (rep.source === 'ai' && rep.korItems?.length) {
      applyAiItems(bySlot, rep.korItems);
    }
    applyLockedItems(bySlot, rep.korItems);
    if (pairs.length === 1 && realAdrs.length === 1 && realSuspects.length <= 1) {
      applyLockedItems(bySlot, curCase.evalSummary.korItems);
    }
    return bySlot;
  }
  if (realAdrs.length !== 1 || realSuspects.length > 1) return bySlot;
  applyLockedItems(bySlot, curCase.evalSummary.korItems);
  return bySlot;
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
 * AI가 이미 작성한 한국형 v2.0 문항 근거(korItems) 또는 평가자 잠금 문항을 WHO-UMC 기준표에 투영한다.
 * 등급에서 근거를 거꾸로 만들지 않으며, 대표 쌍이 모호하거나 표와 맞지 않거나 답하지 않은 문항은 미확인으로 둔다.
 */
export function buildWhoChecksFromKorItems(curCase: AdrCase): Record<string, WhoCheckItem[]> {
  const bySlot = sourceKorItemsBySlot(curCase);
  if (bySlot.size === 0) return emptyWhoChecks();

  const q1 = bySlot.get(1);
  const q2 = bySlot.get(2);
  const q4 = bySlot.get(4);
  const q5 = bySlot.get(5);
  const q7 = bySlot.get(7);
  const alt = combineAltCause(q4, q5);

  const probableRechallenge: WhoCheckItem = q7
    ? {
        state: q7.state === 'ok' ? 'no' : 'na',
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
