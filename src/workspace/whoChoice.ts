import type { AdrCase, CausalityChecklistItem, EvalSummary, PairEval } from '../types/adr';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import {
  enrichChecklistItems,
  getCaseKorItems,
  getCaseNaranjoItems,
  mergeLockedChecklistItems,
} from '../domain/evalChecklist';
import { isOffTablePair, representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { pairKey } from './pairEvaluation';

type ChecklistScale = 'kor' | 'naranjo';

/** 체크리스트 문항 편집의 귀속 대상 쌍과 실제로 수정된 1-based 문항 번호. */
export interface ChecklistItemEditMeta {
  targetPairKey?: string;
  editedSlots?: readonly number[];
}

const SCALE_FIELDS: Record<ChecklistScale, {
  summaryKey: 'kor' | 'naranjo';
  itemsKey: 'korItems' | 'naranjoItems';
  format: (items: CausalityChecklistItem[]) => string;
}> = {
  kor: { summaryKey: 'kor', itemsKey: 'korItems', format: formatKorSummary },
  naranjo: { summaryKey: 'naranjo', itemsKey: 'naranjoItems', format: formatNaranjoSummary },
};

const SCALES: readonly ChecklistScale[] = ['kor', 'naranjo'];

/** 문항 라벨 앞부분의 1-based 문항 번호를 반환한다. */
export function checklistSlot(label: string): number | null {
  const slot = Number.parseInt(label, 10);
  return Number.isInteger(slot) && slot > 0 ? slot : null;
}

/** 어떤 쌍들에 대해 고른 대표 등급인지 나타낸다. */
const pairSetKey = (pairs: readonly PairEval[] = []) => pairs.map((pair) => pairKey(pair.term, pair.drug)).sort().join('|');

const stripChecklistLocks = (items?: CausalityChecklistItem[]) => (
  items?.some((item) => item.locked)
    ? items.map(({ locked: _locked, ...rest }) => rest)
    : items
);

const samePair = (a?: PairEval | null, b?: PairEval | null) =>
  Boolean(a && b && pairKey(a.term, a.drug) === pairKey(b.term, b.drug) && a.id === b.id);

/** 체크리스트 편집이 유일하게 귀속되는 비-표밖 대표 쌍. 동점·모호·표밖이면 null이다. */
export function editableChecklistTargetPair(pairEvals: readonly PairEval[] = []): PairEval | null {
  if (pairEvals.length === 0) return null;
  const candidate = pairEvals.length === 1 && !isOffTablePair(pairEvals[0])
    ? pairEvals[0]
    : uniqueRepresentativePair(pairEvals);
  return candidate && !isOffTablePair(candidate) ? candidate : null;
}

/**
 * 어느 쌍에도 잠겨 있지 않은 구버전 사례 수준 잠금만 추려낸다.
 * 특정 쌍이 소유한 잠금은 대표 전환·재계산 시 다른 쌍에 재병합하지 않는다.
 */
export function unownedLegacyCaseLocks(
  summaryItems: readonly CausalityChecklistItem[] | undefined,
  pairs: readonly PairEval[] | undefined,
  kind: ChecklistScale,
): CausalityChecklistItem[] {
  const locked = summaryItems?.filter((item) => item.locked) ?? [];
  if (locked.length === 0) return [];
  if (!pairs?.length) return locked;
  const { itemsKey } = SCALE_FIELDS[kind];
  const pairOwnedSlots = new Set<number>();
  for (const pair of pairs) {
    for (const item of pair[itemsKey] ?? []) {
      if (!item.locked) continue;
      const slot = checklistSlot(item.label);
      if (slot !== null) pairOwnedSlots.add(slot);
    }
  }
  return locked.filter((item) => {
    const slot = checklistSlot(item.label);
    return slot === null || !pairOwnedSlots.has(slot);
  });
}

/** 평가 창에서 표시할 문항. 편집 대상 쌍의 자체 문항을 우선하고, 소유 불명 구버전 잠금만 읽기 병합한다. */
export function resolveModalChecklistItems(
  curCase: AdrCase,
  kind: ChecklistScale,
  targetPair: PairEval | null,
): CausalityChecklistItem[] {
  const { itemsKey } = SCALE_FIELDS[kind];
  const own = targetPair?.[itemsKey];
  if (own?.length) {
    const legacy = unownedLegacyCaseLocks(curCase.evalSummary[itemsKey], curCase.evalSummary.pairEvals, kind);
    const merged = legacy.length ? mergeLockedChecklistItems(own, legacy) : own;
    return enrichChecklistItems(merged, kind);
  }
  return kind === 'kor' ? getCaseKorItems(curCase) : getCaseNaranjoItems(curCase);
}

function itemChanged(prev: CausalityChecklistItem | undefined, next: CausalityChecklistItem): boolean {
  if (!prev) return Boolean(next.locked);
  return prev.state !== next.state
    || prev.score !== next.score
    || prev.note !== next.note
    || Boolean(prev.locked) !== Boolean(next.locked)
    || Boolean(prev.unanswered) !== Boolean(next.unanswered);
}

function detectEditedSlots(
  prevItems: readonly CausalityChecklistItem[] | undefined,
  nextItems: readonly CausalityChecklistItem[],
  explicitSlots?: readonly number[],
): Set<number> {
  if (explicitSlots?.length) return new Set(explicitSlots);
  const prevBySlot = new Map<number, CausalityChecklistItem>();
  for (const item of prevItems ?? []) {
    const slot = checklistSlot(item.label);
    if (slot !== null) prevBySlot.set(slot, item);
  }
  const changed = new Set<number>();
  for (const item of nextItems) {
    const slot = checklistSlot(item.label);
    if (slot !== null && itemChanged(prevBySlot.get(slot), item)) {
      changed.add(slot);
    }
  }
  return changed;
}

function resolveTargetPair(pairs: readonly PairEval[], meta?: ChecklistItemEditMeta): PairEval | null {
  if (!meta?.targetPairKey) return editableChecklistTargetPair(pairs);
  const matches = pairs.filter((pair) => !isOffTablePair(pair) && pairKey(pair.term, pair.drug) === meta.targetPairKey);
  return matches.length === 1 ? matches[0] : null;
}

function patchChecklistItems(
  targetOwn: readonly CausalityChecklistItem[] | undefined,
  patchedItems: readonly CausalityChecklistItem[],
  editedSlots: ReadonlySet<number>,
): CausalityChecklistItem[] {
  const patchedBySlot = new Map<number, CausalityChecklistItem>();
  for (const item of patchedItems) {
    const slot = checklistSlot(item.label);
    if (slot !== null && editedSlots.has(slot)) patchedBySlot.set(slot, item);
  }
  if (!targetOwn?.length) {
    return [...patchedBySlot.values()];
  }
  const seen = new Set<number>();
  const next = targetOwn.map((item) => {
    const slot = checklistSlot(item.label);
    if (slot !== null && patchedBySlot.has(slot)) {
      seen.add(slot);
      return patchedBySlot.get(slot)!;
    }
    return item;
  });
  for (const [slot, item] of patchedBySlot) {
    if (!seen.has(slot)) next.push(item);
  }
  return next;
}

/** choosePairWho에서 특정 쌍이 아니라 평가 창에서 고른 대표 등급을 가리킨다. */
export const CASE_GRADE = 'case';

/** 평가자가 고르지 않았을 때 쓰는 등급. */
const automaticWho = (pair: PairEval) => pair.aiWho || pair.ruleWho || pair.who;

/** 다시 계산해도 평가자가 고른 대표 등급을 지킨다. 약이나 이상반응이 바뀌면 이어 쓰지 않는다. */
export function keptWho(previous: EvalSummary, pairs: readonly PairEval[]): Partial<EvalSummary> {
  return previous.whoLockedFor && previous.whoLockedFor === pairSetKey(pairs)
    ? { who: previous.who, whoLockedFor: previous.whoLockedFor }
    : { whoLockedFor: undefined };
}

/** 쌍별 등급이 바뀐 뒤 상단 요약을 대표 쌍에 맞춘다. 이전 쌍의 잠긴 문항을 새 대표로 옮기지 않는다. */
function withRepresentative(summary: EvalSummary, pairEvals: PairEval[], keepWho: boolean): EvalSummary {
  const prev = representativePair(summary.pairEvals);
  const next = representativePair(pairEvals);
  const moved = Boolean(next) && !samePair(prev, next);
  const scalePatch: Partial<EvalSummary> = {};
  if (next && moved) {
    for (const kind of SCALES) {
      const { summaryKey, itemsKey, format } = SCALE_FIELDS[kind];
      const legacy = unownedLegacyCaseLocks(summary[itemsKey], summary.pairEvals, kind);
      const nextOwn = next[itemsKey];
      if (legacy.length === 0) {
        scalePatch[summaryKey] = next[summaryKey];
        scalePatch[itemsKey] = nextOwn;
      } else if (nextOwn?.length) {
        const merged = mergeLockedChecklistItems(nextOwn, legacy);
        scalePatch[itemsKey] = merged;
        scalePatch[summaryKey] = format(merged);
      }
    }
  }
  return {
    ...summary,
    pairEvals,
    ...(keepWho ? {} : { who: next?.who ?? '미평가' }),
    ...scalePatch,
  };
}

/**
 * 쌍별 비교에서 등급을 고른다. null이면 선택을 풀고 자동 판정으로 되돌린다.
 * 평가 창에서 고른 대표 등급은 쌍별 선택보다 우선하며, 화면에 그렇게 알린다.
 */
export function choosePairWho(c: AdrCase, pairId: string, who: string | null): AdrCase {
  const pairEvals = (c.evalSummary.pairEvals ?? []).map((pair) => (pair.id !== pairId ? pair
    : who === null ? { ...pair, who: automaticWho(pair), whoLocked: undefined } : { ...pair, who, whoLocked: true }));
  const only = pairEvals.length === 1 ? pairEvals[0] : null;
  const whoLockedFor = only ? (only.whoLocked ? pairSetKey(pairEvals) : undefined) : pairId === CASE_GRADE ? undefined : c.evalSummary.whoLockedFor;
  return { ...c, evalSummary: { ...withRepresentative(c.evalSummary, pairEvals, Boolean(whoLockedFor && !only)), whoLockedFor } };
}

function applyChecklistPatch(
  summary: EvalSummary,
  pairs: PairEval[],
  patch: Partial<EvalSummary>,
  meta?: ChecklistItemEditMeta,
): { pairEvals: PairEval[]; summaryPatch: Partial<EvalSummary>; touchedPairs: boolean } {
  const hasAnyChecklistKey = SCALES.some((kind) => SCALE_FIELDS[kind].itemsKey in patch);
  if (!hasAnyChecklistKey) {
    return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false };
  }
  const target = resolveTargetPair(pairs, meta);
  let nextPairs = pairs;
  let touchedPairs = false;
  const summaryPatch: Partial<EvalSummary> = {};

  for (const kind of SCALES) {
    const { summaryKey, itemsKey, format } = SCALE_FIELDS[kind];
    if (!(itemsKey in patch)) continue;
    const incoming = patch[itemsKey];
    if (incoming === undefined) {
      if (target) {
        nextPairs = nextPairs.map((pair) => (
          pair.id === target.id ? { ...pair, [itemsKey]: stripChecklistLocks(pair[itemsKey]) } : pair
        ));
        touchedPairs = true;
      }
      summaryPatch[itemsKey] = undefined;
      continue;
    }
    if (!target) {
      // 귀속 쌍이 모호하거나 표 밖이면 기존 쌍·사례 값을 모두 보존한다.
      continue;
    }
    const baseForDiff = summary[itemsKey]?.length ? summary[itemsKey] : target[itemsKey];
    const editedSlots = detectEditedSlots(baseForDiff, incoming, meta?.editedSlots);
    if (editedSlots.size === 0) continue;

    const currentTarget = nextPairs.find((pair) => pair.id === target.id) ?? target;
    const hadFullOwn = Boolean(currentTarget[itemsKey]?.length);
    const updatedItems = patchChecklistItems(currentTarget[itemsKey], incoming, editedSlots);
    const updatedSummary = summaryKey in patch
      ? (hadFullOwn ? format(updatedItems) : patch[summaryKey])
      : undefined;

    nextPairs = nextPairs.map((pair) => (
      pair.id === target.id
        ? {
            ...pair,
            [itemsKey]: updatedItems,
            ...(updatedSummary !== undefined ? { [summaryKey]: updatedSummary } : {}),
          }
        : pair
    ));
    touchedPairs = true;

    const currentRep = representativePair(nextPairs);
    if (currentRep && pairKey(currentRep.term, currentRep.drug) === pairKey(target.term, target.drug)) {
      const legacy = unownedLegacyCaseLocks(summary[itemsKey], nextPairs, kind);
      const displayItems = legacy.length && updatedItems.length
        ? mergeLockedChecklistItems(updatedItems, legacy)
        : updatedItems;
      summaryPatch[itemsKey] = displayItems;
      if (updatedSummary !== undefined) {
        summaryPatch[summaryKey] = legacy.length && hadFullOwn ? format(displayItems) : updatedSummary;
      }
    }
  }

  return { pairEvals: nextPairs, summaryPatch, touchedPairs };
}

/** 평가 창에서 고친 값을 반영한다. 문항 편집은 귀속 쌍의 변경된 문항 번호에만 반영한다. */
export function applyEvalSummaryPatch(
  c: AdrCase,
  patch: Partial<EvalSummary>,
  meta?: ChecklistItemEditMeta,
): AdrCase {
  const pairs = c.evalSummary.pairEvals ?? [];
  if (pairs.length === 0) {
    return { ...c, evalSummary: { ...c.evalSummary, ...patch } };
  }
  const { korItems: _kItems, naranjoItems: _nItems, kor: _kor, naranjo: _nar, ...nonChecklistPatch } = patch;
  const preserveNonChecklist: Partial<EvalSummary> = { ...nonChecklistPatch };
  if ('kor' in patch && !('korItems' in patch)) preserveNonChecklist.kor = patch.kor;
  if ('naranjo' in patch && !('naranjoItems' in patch)) preserveNonChecklist.naranjo = patch.naranjo;

  if ('whoLockedFor' in patch) {
    const resetPairs = pairs.map((pair) => (pair.whoLocked ? { ...pair, who: automaticWho(pair), whoLocked: undefined } : pair));
    const { pairEvals, summaryPatch } = applyChecklistPatch(c.evalSummary, resetPairs, patch, meta);
    return {
      ...c,
      evalSummary: {
        ...withRepresentative(c.evalSummary, pairEvals, false),
        ...preserveNonChecklist,
        ...summaryPatch,
      },
    };
  }

  const whoSynced = patch.who && pairs.length === 1 ? [{ ...pairs[0], who: patch.who, whoLocked: true }] : pairs;
  const { pairEvals, summaryPatch, touchedPairs } = applyChecklistPatch(c.evalSummary, whoSynced, patch, meta);
  if (!patch.who && !touchedPairs && Object.keys(preserveNonChecklist).length === 0 && Object.keys(summaryPatch).length === 0) {
    return c;
  }
  return {
    ...c,
    evalSummary: {
      ...c.evalSummary,
      ...preserveNonChecklist,
      ...summaryPatch,
      pairEvals,
      ...(patch.who ? { whoLockedFor: pairSetKey(pairs) } : {}),
    },
  };
}
