import type { AdrCase, CausalityChecklistItem, EvalSummary, PairEval } from '../types/adr';
import { buildUnansweredChecklistItems, ensureAllChecklistSlots, getCaseKorItems, getCaseNaranjoItems } from '../domain/evalChecklist';
import { isOffTablePair, representativePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { isLegacySummaryNoteOnlyOverlay, resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import {
  canonicalChecklistLabel,
  checklistSlot,
  editableChecklistTargetPair,
  hasLockedItems,
  lockedItemsOf,
  pairSetKey,
  SCALE_FIELDS,
  SCALES,
  stripChecklistLocks,
  type ChecklistEditTarget,
  type ChecklistItemEditMeta,
  type ChecklistScale,
  type ChecklistSlotAction,
  type EvalSummaryPatchResult,
} from './checklistOwnership';
import { pairKey } from './pairEvaluation';

export {
  checklistSlot,
  editableChecklistTargetPair,
  resolveChecklistPresentation,
  resolveDisplayedScaleSummary,
  resolveEffectiveSinglePairKorItems,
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

const samePair = (a?: PairEval | null, b?: PairEval | null) => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return pairKey(a.term, a.drug) === pairKey(b.term, b.drug) && a.id === b.id;
};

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

/** 대상 자신의 최신 문항 배열에서 지정 슬롯 하나만 갱신한다. 다른 대상에서 점수를 빌려오지 않는다. */
function updateOwnSlot(
  ownItems: readonly CausalityChecklistItem[],
  scale: ChecklistScale,
  slot: number,
  mutate: (item: CausalityChecklistItem) => CausalityChecklistItem,
): CausalityChecklistItem[] {
  let found = false;
  const next = ownItems.map((item) => {
    if (checklistSlot(item.label) === slot) {
      found = true;
      return mutate(item);
    }
    return item;
  });
  if (!found) {
    next.push(mutate({
      label: canonicalChecklistLabel(scale, slot),
      state: 'na',
      score: 0,
      note: '',
      unanswered: true,
    }));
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

/** 쌍별 등급이 바뀐 뒤 상단 요약을 대표 쌍에 맞춘다. 사례 잠금과 쌍 잠금은 서로 침범하지 않는다. */
function withRepresentative(summary: EvalSummary, pairEvals: PairEval[], keepWho: boolean): EvalSummary {
  const prev = representativePair(summary.pairEvals);
  const next = representativePair(pairEvals);
  const prevUnique = uniqueRepresentativePair(summary.pairEvals);
  const nextUnique = uniqueRepresentativePair(pairEvals);
  const moved = !samePair(prev, next) || !samePair(prevUnique, nextUnique);
  const scalePatch: Partial<EvalSummary> = {};
  if (next && moved) {
    for (const kind of SCALES) {
      const { summaryKey, itemsKey, aiItemsKey } = SCALE_FIELDS[kind];
      const caseItems = summary[itemsKey];
      const caseLocks = lockedItemsOf(caseItems);
      const displaySource = nextUnique && !isOffTablePair(nextUnique) ? nextUnique : next;
      if (caseLocks.length > 0) {
        const showCase = !nextUnique || isOffTablePair(nextUnique) || !hasLockedItems(nextUnique[itemsKey]);
        if (showCase) continue;
        scalePatch[summaryKey] = resolveEffectiveScaleSummary(displaySource[summaryKey], displaySource[itemsKey], kind, displaySource[aiItemsKey]);
      } else {
        scalePatch[itemsKey] = stripChecklistLocks(displaySource[itemsKey]);
        scalePatch[summaryKey] = resolveEffectiveScaleSummary(displaySource[summaryKey], displaySource[itemsKey], kind, displaySource[aiItemsKey]);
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

function restoredPairScale(target: PairEval, scale: ChecklistScale): { items?: CausalityChecklistItem[]; summary: string } {
  const { summaryKey, itemsKey, aiItemsKey, aiSummaryKey, format } = SCALE_FIELDS[scale];
  const aiItems = target[aiItemsKey];
  const rawAiSummary = target[aiSummaryKey];
  if (!aiItems?.length && rawAiSummary && rawAiSummary !== '미평가') {
    return { items: undefined, summary: rawAiSummary };
  }
  const restored = aiItems?.length ? stripChecklistLocks(aiItems) : stripChecklistLocks(target[itemsKey]);
  const fallbackSummary = restored?.length ? format(restored) : target[summaryKey];
  const rawSummary = aiItems?.length && rawAiSummary && rawAiSummary !== '미평가' ? rawAiSummary : fallbackSummary;
  const summary = resolveEffectiveScaleSummary(rawSummary, restored?.length ? restored : undefined, scale, aiItems);
  return { items: restored, summary };
}

function applyChecklistSlotAction(
  c: AdrCase,
  summary: EvalSummary,
  pairs: PairEval[],
  action: ChecklistSlotAction,
  resolvedTarget: Exclude<ResolvedChecklistTarget, { kind: 'rejected' }>,
): { pairEvals: PairEval[]; summaryPatch: Partial<EvalSummary>; touchedPairs: boolean; touchedChecklist: boolean } {
  const scale = action.scale;
  const { summaryKey, itemsKey, aiItemsKey, format } = SCALE_FIELDS[scale];
  const caseItems = summary[itemsKey];
  const caseLocks = lockedItemsOf(caseItems);
  const summaryPatch: Partial<EvalSummary> = {};

  if (action.kind === 'reset') {
    if (resolvedTarget.kind === 'pair') {
      const target = pairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
      if (!hasLockedItems(target[itemsKey])) {
        return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
      }
      const { items: restored, summary: restoredSummary } = restoredPairScale(target, scale);
      const nextPairs = pairs.map((pair) => (
        pair.id === target.id ? { ...pair, [itemsKey]: restored, [summaryKey]: restoredSummary } : pair
      ));
      const uniqueRep = uniqueRepresentativePair(nextPairs);
      if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(target.term, target.drug)) {
        if (caseLocks.length === 0) {
          summaryPatch[itemsKey] = stripChecklistLocks(restored);
          summaryPatch[summaryKey] = restoredSummary;
        } else {
          summaryPatch[summaryKey] = resolveEffectiveScaleSummary(summary[summaryKey], caseItems, scale);
        }
      }
      return { pairEvals: nextPairs, summaryPatch, touchedPairs: true, touchedChecklist: true };
    }
    if (!hasLockedItems(caseItems)) {
      return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
    }
    summaryPatch[itemsKey] = undefined;
    if (pairs.length > 0) {
      const rep = representativePair(pairs);
      if (rep) summaryPatch[summaryKey] = resolveEffectiveScaleSummary(rep[summaryKey], rep[itemsKey], scale, rep[aiItemsKey]);
    }
    return { pairEvals: pairs, summaryPatch, touchedPairs: false, touchedChecklist: true };
  }

  const mutate = (item: CausalityChecklistItem): CausalityChecklistItem => {
    if (action.kind === 'note') {
      return { ...item, note: action.note, locked: true };
    }
    const { unanswered: _dropUnanswered, ...rest } = item;
    if (action.kind === 'badge') {
      return { ...rest, state: action.state, score: action.score, locked: true };
    }
    return { ...rest, state: action.state, score: action.score, note: action.note, locked: true };
  };

  if (resolvedTarget.kind === 'case') {
    const baseItems = caseItems?.length
      ? ensureAllChecklistSlots(caseItems, scale)
      : (scale === 'kor' ? getCaseKorItems(c) : getCaseNaranjoItems(c));
    const updatedItems = updateOwnSlot(baseItems, scale, action.slot, mutate);
    if (valuesEqual(updatedItems, caseItems)) {
      return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
    }
    summaryPatch[itemsKey] = updatedItems;
    if (action.kind !== 'note' || !summary[summaryKey] || summary[summaryKey] === '미평가') {
      summaryPatch[summaryKey] = format(updatedItems);
    }
    return { pairEvals: pairs, summaryPatch, touchedPairs: false, touchedChecklist: true };
  }

  const currentTarget = pairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
  const ownItems = currentTarget[itemsKey];
  const baseOwn = ownItems?.length ? ensureAllChecklistSlots(ownItems, scale) : buildUnansweredChecklistItems(scale);
  const updatedItems = updateOwnSlot(baseOwn, scale, action.slot, mutate);
  if (valuesEqual(updatedItems, ownItems)) {
    return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
  }
  const updatedSummary = action.kind === 'note'
    ? currentTarget[summaryKey]
    : format(updatedItems);
  const nextPairs = pairs.map((pair) => (
    pair.id === currentTarget.id
      ? { ...pair, [itemsKey]: updatedItems, ...(action.kind !== 'note' ? { [summaryKey]: updatedSummary } : {}) }
      : pair
  ));
  const uniqueRep = uniqueRepresentativePair(nextPairs);
  if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(currentTarget.term, currentTarget.drug)) {
    const legacyOverlay = action.kind === 'note'
      && isLegacySummaryNoteOnlyOverlay(currentTarget[summaryKey], updatedItems, scale, currentTarget[aiItemsKey]);
    if (caseLocks.length === 0 && (!legacyOverlay || Boolean(caseItems?.length))) {
      summaryPatch[itemsKey] = stripChecklistLocks(updatedItems);
    }
    if (action.kind !== 'note') {
      summaryPatch[summaryKey] = updatedSummary;
    }
  }
  return { pairEvals: nextPairs, summaryPatch, touchedPairs: true, touchedChecklist: true };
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

  for (const kind of SCALES) {
    const { summaryKey, itemsKey, aiItemsKey, format } = SCALE_FIELDS[kind];
    if (!(itemsKey in patch)) continue;
    const incoming = patch[itemsKey];
    const caseItems = summary[itemsKey];
    const caseLocks = lockedItemsOf(caseItems);

    if (incoming === undefined) {
      if (resolvedTarget.kind === 'pair') {
        const target = nextPairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
        if (hasLockedItems(target[itemsKey])) {
          const { items: restored, summary: restoredSummary } = restoredPairScale(target, kind);
          nextPairs = nextPairs.map((pair) => (
            pair.id === target.id ? { ...pair, [itemsKey]: restored, [summaryKey]: restoredSummary } : pair
          ));
          touchedPairs = true;
          touchedChecklist = true;
          const uniqueRep = uniqueRepresentativePair(nextPairs);
          if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(target.term, target.drug)) {
            if (caseLocks.length === 0) {
              summaryPatch[itemsKey] = stripChecklistLocks(restored);
              summaryPatch[summaryKey] = restoredSummary;
            } else {
              summaryPatch[summaryKey] = resolveEffectiveScaleSummary(summary[summaryKey], caseItems, kind);
            }
          }
        }
      } else if (hasLockedItems(caseItems)) {
        summaryPatch[itemsKey] = undefined;
        if (pairs.length > 0) {
          const rep = representativePair(nextPairs);
          if (rep) summaryPatch[summaryKey] = resolveEffectiveScaleSummary(rep[summaryKey], rep[itemsKey], kind, rep[aiItemsKey]);
        }
        touchedChecklist = true;
      }
      continue;
    }

    if (resolvedTarget.kind === 'case') {
      const editedSlots = detectEditedSlots(caseItems, incoming, meta?.editedSlots);
      if (editedSlots.size === 0) continue;
      const updatedItems = patchChecklistItems(caseItems, incoming, editedSlots, true);
      if (valuesEqual(updatedItems, caseItems)) continue;
      summaryPatch[itemsKey] = updatedItems;
      if (summaryKey in patch) summaryPatch[summaryKey] = format(updatedItems);
      touchedChecklist = true;
      continue;
    }

    const currentTarget = nextPairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
    const editedSlots = detectEditedSlots(currentTarget[itemsKey], incoming, meta?.editedSlots);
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
      if (caseLocks.length === 0) {
        summaryPatch[itemsKey] = stripChecklistLocks(updatedItems);
      }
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
  const hasChecklistOp = Boolean(meta?.action) || SCALES.some((kind) => SCALE_FIELDS[kind].itemsKey in patch);
  const resolvedTarget = hasChecklistOp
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
    const { pairEvals, summaryPatch, touchedChecklist } = meta?.action
      ? applyChecklistSlotAction(c, c.evalSummary, resetPairs, meta.action, resolvedTarget)
      : applyChecklistPatch(c.evalSummary, resetPairs, patch, resolvedTarget, meta);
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
  const { pairEvals, summaryPatch, touchedPairs, touchedChecklist } = meta?.action
    ? applyChecklistSlotAction(c, c.evalSummary, whoSynced, meta.action, resolvedTarget)
    : applyChecklistPatch(c.evalSummary, whoSynced, patch, resolvedTarget, meta);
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
