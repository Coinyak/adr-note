import type { AdrCase, CausalityChecklistItem, EvalSummary, PairEval } from '../types/adr';
import { isOffTablePair, representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import {
  caseOwnedChecklistLocks,
  checklistSlot,
  editableChecklistTargetPair,
  onTablePairsOf,
  pairSetKey,
  projectSummaryChecklistItems,
  SCALE_FIELDS,
  SCALES,
  stripChecklistLocks,
  unshadowedCaseLocks,
  type ChecklistEditTarget,
  type ChecklistItemEditMeta,
  type EvalSummaryPatchResult,
} from './checklistOwnership';
import { pairKey } from './pairEvaluation';

export {
  caseOwnedChecklistLocks,
  checklistSlot,
  editableChecklistTargetPair,
  projectSummaryChecklistItems,
  resolveDisplayedScaleSummary,
  resolveEffectiveSinglePairKorItems,
  resolveModalChecklistItems,
  shouldOverlayCaseLocksOnPair,
  unshadowedCaseLocks,
  type ChecklistEditTarget,
  type ChecklistItemEditMeta,
  type ChecklistScale,
  type EvalSummaryPatchResult,
} from './checklistOwnership';

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

const samePair = (a?: PairEval | null, b?: PairEval | null) =>
  Boolean(a && b && pairKey(a.term, a.drug) === pairKey(b.term, b.drug) && a.id === b.id);

function itemChanged(prev: CausalityChecklistItem | undefined, next: CausalityChecklistItem): boolean {
  if (!prev) return Boolean(next.locked);
  return prev.state !== next.state
    || prev.score !== next.score
    || (prev.note ?? '') !== (next.note ?? '')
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
    if (slot !== null && itemChanged(prevBySlot.get(slot), item)) changed.add(slot);
  }
  return changed;
}

function patchChecklistItems(
  targetOwn: readonly CausalityChecklistItem[] | undefined,
  patchedItems: readonly CausalityChecklistItem[],
  editedSlots: ReadonlySet<number>,
  keepFullBaseUnlocked = false,
): CausalityChecklistItem[] {
  const patchedBySlot = new Map<number, CausalityChecklistItem>();
  for (const item of patchedItems) {
    const slot = checklistSlot(item.label);
    if (slot !== null && editedSlots.has(slot)) patchedBySlot.set(slot, item);
  }
  if (!targetOwn?.length) {
    if (!keepFullBaseUnlocked) return [...patchedBySlot.values()];
    return patchedItems.map((item) => {
      const slot = checklistSlot(item.label);
      if (slot !== null && patchedBySlot.has(slot)) return patchedBySlot.get(slot)!;
      const { locked: _locked, ...rest } = item;
      return rest;
    });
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

const automaticWho = (pair: PairEval) => pair.aiWho || pair.ruleWho || pair.who;

/** 다시 계산해도 평가자가 고른 대표 등급을 지킨다. 약이나 이상반응이 바뀌면 이어 쓰지 않는다. */
export function keptWho(previous: EvalSummary, pairs: readonly PairEval[]): Partial<EvalSummary> {
  return previous.whoLockedFor && previous.whoLockedFor === pairSetKey(pairs)
    ? { who: previous.who, whoLockedFor: previous.whoLockedFor }
    : { whoLockedFor: undefined };
}

/** 쌍별 등급이 바뀐 뒤 상단 요약을 대표 쌍에 맞춘다. 이전 쌍의 잠긴 문항을 사례 소유 잠금으로 복사하지 않는다. */
function withRepresentative(summary: EvalSummary, pairEvals: PairEval[], keepWho: boolean): EvalSummary {
  const prev = representativePair(summary.pairEvals);
  const next = representativePair(pairEvals);
  const uniqueNext = uniqueRepresentativePair(pairEvals);
  const moved = Boolean(next) && !samePair(prev, next);
  const scalePatch: Partial<EvalSummary> = {};
  if (next && moved) {
    for (const kind of SCALES) {
      const { summaryKey, itemsKey, format } = SCALE_FIELDS[kind];
      const caseLocks = caseOwnedChecklistLocks(summary[itemsKey], summary.pairEvals, kind);
      if (uniqueNext && !isOffTablePair(uniqueNext)) {
        const nextOwn = uniqueNext[itemsKey];
        if (!nextOwn?.length && caseLocks.length > 0) continue;
        const projected = projectSummaryChecklistItems(nextOwn, caseLocks);
        scalePatch[itemsKey] = projected;
        const hasUnshadowed = unshadowedCaseLocks(nextOwn, caseLocks).length > 0;
        scalePatch[summaryKey] = hasUnshadowed && onTablePairsOf(pairEvals).length === 1 && projected?.length
          ? format(projected)
          : uniqueNext[summaryKey];
      } else if (caseLocks.length === 0) {
        scalePatch[summaryKey] = next[summaryKey];
        scalePatch[itemsKey] = projectSummaryChecklistItems(next[itemsKey], []);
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

type ResolvedChecklistTarget =
  | { kind: 'case' }
  | { kind: 'pair'; pair: PairEval }
  | { kind: 'rejected' };

function resolveEditTarget(pairs: readonly PairEval[], meta?: ChecklistItemEditMeta): ResolvedChecklistTarget {
  const explicit: ChecklistEditTarget | undefined = meta?.target
    ?? (meta?.targetPairKey ? { kind: 'pair', pairKey: meta.targetPairKey } : undefined);
  if (explicit?.kind === 'pair') {
    const matches = pairs.filter((pair) => !isOffTablePair(pair) && pairKey(pair.term, pair.drug) === explicit.pairKey);
    return matches.length === 1 ? { kind: 'pair', pair: matches[0] } : { kind: 'rejected' };
  }
  if (explicit?.kind === 'case') return { kind: 'case' };
  if (pairs.length === 0) return { kind: 'case' };
  const auto = editableChecklistTargetPair(pairs);
  return auto ? { kind: 'pair', pair: auto } : { kind: 'case' };
}

function applyChecklistPatch(
  summary: EvalSummary,
  pairs: PairEval[],
  patch: Partial<EvalSummary>,
  resolvedTarget: Exclude<ResolvedChecklistTarget, { kind: 'rejected' }>,
  meta?: ChecklistItemEditMeta,
): { pairEvals: PairEval[]; summaryPatch: Partial<EvalSummary>; touchedPairs: boolean; touchedChecklist: boolean } {
  const hasAnyChecklistKey = SCALES.some((kind) => SCALE_FIELDS[kind].itemsKey in patch);
  if (!hasAnyChecklistKey) {
    return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
  }
  let nextPairs = pairs;
  let touchedPairs = false;
  let touchedChecklist = false;
  const summaryPatch: Partial<EvalSummary> = {};
  const onTableCount = onTablePairsOf(pairs).length;

  for (const kind of SCALES) {
    const { summaryKey, itemsKey, aiItemsKey, aiSummaryKey, format } = SCALE_FIELDS[kind];
    if (!(itemsKey in patch)) continue;
    const incoming = patch[itemsKey];
    const caseLocks = caseOwnedChecklistLocks(summary[itemsKey], pairs, kind);

    if (incoming === undefined) {
      if (resolvedTarget.kind === 'pair') {
        const target = nextPairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
        const hasPairLocks = Boolean(target[itemsKey]?.some((item) => item.locked));
        if (hasPairLocks) {
          const restored = target[aiItemsKey]?.length
            ? stripChecklistLocks(target[aiItemsKey])
            : stripChecklistLocks(target[itemsKey]);
          const restoredSummary = target[aiItemsKey]?.length
            ? (target[aiSummaryKey] && target[aiSummaryKey] !== '미평가'
              ? target[aiSummaryKey]
              : (restored?.length ? format(restored) : target[summaryKey]))
            : (restored?.length ? format(restored) : target[summaryKey]);
          nextPairs = nextPairs.map((pair) => (
            pair.id === target.id ? { ...pair, [itemsKey]: restored, [summaryKey]: restoredSummary } : pair
          ));
          touchedPairs = true;
          touchedChecklist = true;
          const uniqueRep = uniqueRepresentativePair(nextPairs);
          if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(target.term, target.drug)) {
            summaryPatch[itemsKey] = projectSummaryChecklistItems(restored, caseLocks);
            summaryPatch[summaryKey] = restoredSummary;
          }
        } else if (onTableCount === 1 && caseLocks.length > 0) {
          summaryPatch[itemsKey] = undefined;
          summaryPatch[summaryKey] = target[summaryKey];
          touchedChecklist = true;
        }
      } else {
        const hasResettable = pairs.length > 0
          ? caseLocks.length > 0
          : Boolean(summary[itemsKey]?.some((item) => item.locked));
        if (hasResettable) {
          summaryPatch[itemsKey] = undefined;
          if (pairs.length > 0) {
            const rep = representativePair(nextPairs);
            if (rep) summaryPatch[summaryKey] = rep[summaryKey];
          }
          touchedChecklist = true;
        }
      }
      continue;
    }

    if (resolvedTarget.kind === 'case') {
      const editedSlots = detectEditedSlots(summary[itemsKey], incoming, meta?.editedSlots);
      if (editedSlots.size === 0) continue;
      const updatedItems = patchChecklistItems(summary[itemsKey], incoming, editedSlots, true);
      if (valuesEqual(updatedItems, summary[itemsKey])) continue;
      summaryPatch[itemsKey] = updatedItems;
      if (summaryKey in patch) summaryPatch[summaryKey] = format(updatedItems);
      touchedChecklist = true;
      continue;
    }

    const currentTarget = nextPairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
    const baseForDiff = currentTarget[itemsKey]?.length ? currentTarget[itemsKey] : summary[itemsKey];
    const editedSlots = detectEditedSlots(baseForDiff, incoming, meta?.editedSlots);
    if (editedSlots.size === 0) continue;

    const hadFullOwn = Boolean(currentTarget[itemsKey]?.length);
    const updatedItems = patchChecklistItems(currentTarget[itemsKey], incoming, editedSlots);
    if (valuesEqual(updatedItems, currentTarget[itemsKey])) continue;
    const updatedSummary = summaryKey in patch
      ? (hadFullOwn ? format(updatedItems) : patch[summaryKey])
      : undefined;

    nextPairs = nextPairs.map((pair) => (
      pair.id === currentTarget.id
        ? { ...pair, [itemsKey]: updatedItems, ...(updatedSummary !== undefined ? { [summaryKey]: updatedSummary } : {}) }
        : pair
    ));
    touchedPairs = true;
    touchedChecklist = true;

    const uniqueRep = uniqueRepresentativePair(nextPairs);
    if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(currentTarget.term, currentTarget.drug)) {
      summaryPatch[itemsKey] = projectSummaryChecklistItems(updatedItems, caseLocks);
      if (updatedSummary !== undefined) summaryPatch[summaryKey] = updatedSummary;
    }
  }

  return { pairEvals: nextPairs, summaryPatch, touchedPairs, touchedChecklist };
}

/** 평가 창 편집·복원 결과를 적용 상태(applied/unchanged/rejected)와 함께 반환한다. */
export function applyEvalSummaryPatchWithStatus(
  c: AdrCase,
  patch: Partial<EvalSummary>,
  meta?: ChecklistItemEditMeta,
): EvalSummaryPatchResult {
  if (meta?.caseId && meta.caseId !== c.id) {
    return { next: c, status: 'rejected' };
  }
  const pairs = c.evalSummary.pairEvals ?? [];
  const hasAnyChecklistKey = SCALES.some((kind) => SCALE_FIELDS[kind].itemsKey in patch);
  const resolvedTarget = hasAnyChecklistKey
    ? resolveEditTarget(pairs, meta)
    : { kind: 'case' as const };
  if (resolvedTarget.kind === 'rejected') {
    return { next: c, status: 'rejected' };
  }

  const { korItems: _kItems, naranjoItems: _nItems, kor: _kor, naranjo: _nar, ...nonChecklistPatch } = patch;
  const preserveNonChecklist: Partial<EvalSummary> = { ...nonChecklistPatch };
  if ('kor' in patch && !('korItems' in patch)) preserveNonChecklist.kor = patch.kor;
  if ('naranjo' in patch && !('naranjoItems' in patch)) preserveNonChecklist.naranjo = patch.naranjo;

  if ('whoLockedFor' in patch) {
    const hasWhoToReset = Boolean(c.evalSummary.whoLockedFor)
      || ('whoChecks' in patch && c.evalSummary.whoChecks !== undefined)
      || pairs.some((pair) => pair.whoLocked);
    const resetPairs = pairs.map((pair) => (pair.whoLocked ? { ...pair, who: automaticWho(pair), whoLocked: undefined } : pair));
    const { pairEvals, summaryPatch, touchedChecklist } = applyChecklistPatch(c.evalSummary, resetPairs, patch, resolvedTarget, meta);
    const hasNonWhoChange = Object.entries(preserveNonChecklist).some(
      ([k, v]) => k !== 'whoLockedFor' && !valuesEqual(c.evalSummary[k as keyof EvalSummary], v),
    );
    if (!hasWhoToReset && !touchedChecklist && !hasNonWhoChange) {
      return { next: c, status: 'unchanged' };
    }
    const baseSummary = pairs.length > 0
      ? { ...withRepresentative(c.evalSummary, pairEvals, false), ...preserveNonChecklist, ...summaryPatch }
      : { ...c.evalSummary, ...preserveNonChecklist, ...summaryPatch };
    return { next: { ...c, evalSummary: baseSummary }, status: 'applied' };
  }

  const whoChanged = Boolean(patch.who) && (
    patch.who !== c.evalSummary.who
    || c.evalSummary.whoLockedFor !== pairSetKey(pairs)
  );
  const whoSynced = patch.who && pairs.length === 1
    ? [{ ...pairs[0], who: patch.who, whoLocked: true }]
    : pairs;
  const { pairEvals, summaryPatch, touchedPairs, touchedChecklist } = applyChecklistPatch(
    c.evalSummary,
    whoSynced,
    patch,
    resolvedTarget,
    meta,
  );
  const hasNonChecklistChange = Object.entries(preserveNonChecklist).some(
    ([k, v]) => !valuesEqual(c.evalSummary[k as keyof EvalSummary], v),
  );
  if (!whoChanged && !touchedPairs && !touchedChecklist && !hasNonChecklistChange) {
    return { next: c, status: 'unchanged' };
  }
  const nextSummary: EvalSummary = {
    ...c.evalSummary,
    ...preserveNonChecklist,
    ...summaryPatch,
    ...(pairs.length > 0 ? { pairEvals } : {}),
    ...(patch.who && pairs.length > 0 ? { whoLockedFor: pairSetKey(pairs) } : {}),
  };
  return { next: { ...c, evalSummary: nextSummary }, status: 'applied' };
}

/** 평가 창에서 고친 값을 반영한다. 문항 편집은 명시된 대상(사례 또는 쌍)의 변경된 문항 번호에만 반영한다. */
export function applyEvalSummaryPatch(
  c: AdrCase,
  patch: Partial<EvalSummary>,
  meta?: ChecklistItemEditMeta,
): AdrCase {
  return applyEvalSummaryPatchWithStatus(c, patch, meta).next;
}
