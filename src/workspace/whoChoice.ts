import type { AdrCase, CausalityChecklistItem, EvalSummary, PairEval } from '../types/adr';
import { getCaseKorItems, getCaseNaranjoItems } from '../domain/evalChecklist';
import { isOffTablePair, representativePair, representativeWho, uniqueRepresentativePair } from '../domain/gradeStatus';
import { isLegacySummaryNoteOnlyOverlay, resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import {
  detectEditedSlots,
  editableChecklistTargetPair,
  findUniqueEditablePair,
  hasLockedItems,
  lockedItemsOf,
  pairSetKey,
  patchChecklistItems,
  restoredPairScale,
  SCALE_FIELDS,
  SCALES,
  stripChecklistLocks,
  updateOwnSlot,
  type ChecklistEditTarget,
  type ChecklistItemEditMeta,
  type ChecklistSlotAction,
  type EvalSummaryPatchResult,
} from './checklistOwnership';
import { pairKey } from './pairEvaluation';

export {
  checklistSlot,
  editableChecklistTargetPair,
  findUniqueEditablePair,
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

/** choosePairWho에서 특정 쌍이 아니라 평가 창에서 고른 대표 등급을 가리킨다. */
export const CASE_GRADE = 'case';

const automaticWho = (pair: PairEval, { aiReview }: EvalSummary) =>
  pair.aiWho || (aiReview ? '미평가' : pair.ruleWho || pair.who);

/** 다시 계산해도 평가자가 고른 대표 등급을 지킨다. 약이나 이상반응이 바뀌면 이어 쓰지 않는다. */
export function keptWho(previous: EvalSummary, pairs: readonly PairEval[]): Partial<EvalSummary> {
  return previous.whoLockedFor && previous.whoLockedFor === pairSetKey(pairs)
    ? { who: previous.who, whoLockedFor: previous.whoLockedFor }
    : { whoLockedFor: undefined };
}

/** AI가 보고서 전체에 적은 등급도 리뷰 당시의 약·이상반응 구성에만 쓴다. 구성이 바뀌면 AI 리뷰 표시만 남긴다. */
export const keptAiReview = (aiReview: EvalSummary['aiReview'], pairs: readonly PairEval[]): EvalSummary['aiReview'] =>
  aiReview?.who && aiReview.whoFor !== pairSetKey(pairs) ? {} : aiReview;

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
      const effSummary = resolveEffectiveScaleSummary(displaySource[summaryKey], displaySource[itemsKey], kind, displaySource[aiItemsKey]);
      if (caseLocks.length > 0) {
        const showCase = !nextUnique || isOffTablePair(nextUnique) || !hasLockedItems(nextUnique[itemsKey]);
        if (showCase) continue;
        scalePatch[summaryKey] = effSummary;
      } else {
        const isLegacyOverlay = isLegacySummaryNoteOnlyOverlay(effSummary, displaySource[itemsKey], kind, displaySource[aiItemsKey]);
        scalePatch[itemsKey] = isLegacyOverlay ? undefined : stripChecklistLocks(displaySource[itemsKey]);
        scalePatch[summaryKey] = effSummary;
      }
    }
  }
  return {
    ...summary,
    pairEvals,
    ...(keepWho ? {} : { who: representativeWho(pairEvals, summary.aiReview) }),
    ...scalePatch,
  };
}

/**
 * 쌍별 비교에서 등급을 고른다. null이면 선택을 풀고 자동 판정으로 되돌린다.
 * 평가 창에서 고른 대표 등급은 쌍별 선택보다 우선하며, 화면에 그렇게 알린다.
 */
export function choosePairWho(c: AdrCase, pairId: string, who: string | null): AdrCase {
  const pairEvals = (c.evalSummary.pairEvals ?? []).map((pair) => (pair.id !== pairId ? pair
    : who === null ? { ...pair, who: automaticWho(pair, c.evalSummary), whoLocked: undefined } : { ...pair, who, whoLocked: true }));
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
    const match = findUniqueEditablePair(pairs, explicit.pairKey);
    return match ? { kind: 'pair', pair: match } : { kind: 'rejected' };
  }
  if (explicit?.kind === 'case') return { kind: 'case' };
  if (pairs.length === 0) return { kind: 'case' };
  const auto = editableChecklistTargetPair(pairs);
  return auto ? { kind: 'pair', pair: auto } : { kind: 'case' };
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

  const currentTarget = resolvedTarget.kind === 'pair'
    ? pairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair
    : undefined;
  const owner = currentTarget ?? summary;
  const ownItems = owner[itemsKey];
  const baseItems = currentTarget || ownItems?.length
    ? ownItems ?? []
    : (scale === 'kor' ? getCaseKorItems(c) : getCaseNaranjoItems(c));
  const updatedItems = updateOwnSlot(baseItems, scale, action.slot, mutate);
  if (valuesEqual(updatedItems, ownItems)) {
    return { pairEvals: pairs, summaryPatch: {}, touchedPairs: false, touchedChecklist: false };
  }
  // 마지막 미응답을 잠그면 구형 총점에 메모만 붙인 행과 구별할 수 없다. 잠그기 전의 실효 요약을 보존한다.
  const stored = owner[summaryKey];
  const updatedSummary = action.kind === 'note' && stored && stored !== '미평가'
    ? resolveEffectiveScaleSummary(stored, ownItems, scale, currentTarget?.[aiItemsKey])
    : format(updatedItems);
  if (!currentTarget) {
    summaryPatch[itemsKey] = updatedItems;
    summaryPatch[summaryKey] = updatedSummary;
    return { pairEvals: pairs, summaryPatch, touchedPairs: false, touchedChecklist: true };
  }
  const nextPairs = pairs.map((pair) => (
    pair.id === currentTarget.id
      ? { ...pair, [itemsKey]: updatedItems, [summaryKey]: updatedSummary }
      : pair
  ));
  const uniqueRep = uniqueRepresentativePair(nextPairs);
  if (uniqueRep && pairKey(uniqueRep.term, uniqueRep.drug) === pairKey(currentTarget.term, currentTarget.drug)) {
    const legacyOverlay = isLegacySummaryNoteOnlyOverlay(updatedSummary, updatedItems, scale, currentTarget[aiItemsKey]);
    if (caseLocks.length === 0) {
      if (!legacyOverlay) summaryPatch[itemsKey] = stripChecklistLocks(updatedItems);
      else if (!caseItems?.length) summaryPatch[itemsKey] = undefined;
      summaryPatch[summaryKey] = updatedSummary;
    } else if (action.kind !== 'note' || updatedSummary !== currentTarget[summaryKey]) {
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
      const editedSlots = detectEditedSlots(caseItems, incoming, kind, meta?.editedSlots);
      if (editedSlots.size === 0) continue;
      const updatedItems = patchChecklistItems(caseItems, incoming, editedSlots, kind, true);
      if (valuesEqual(updatedItems, caseItems)) continue;
      summaryPatch[itemsKey] = updatedItems;
      if (summaryKey in patch) summaryPatch[summaryKey] = format(updatedItems);
      touchedChecklist = true;
      continue;
    }

    const currentTarget = nextPairs.find((pair) => pair.id === resolvedTarget.pair.id) ?? resolvedTarget.pair;
    const editedSlots = detectEditedSlots(currentTarget[itemsKey], incoming, kind, meta?.editedSlots);
    if (editedSlots.size === 0) continue;

    const hadFullOwn = Boolean(currentTarget[itemsKey]?.length);
    const updatedItems = patchChecklistItems(currentTarget[itemsKey], incoming, editedSlots, kind);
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
    const resetPairs = pairs.map((pair) => (pair.whoLocked ? { ...pair, who: automaticWho(pair, c.evalSummary), whoLocked: undefined } : pair));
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
  const nextSummary: EvalSummary = touchedPairs && pairs.length > 0
    ? {
      ...withRepresentative(c.evalSummary, pairEvals, Boolean(c.evalSummary.whoLockedFor && c.evalSummary.whoLockedFor === pairSetKey(pairEvals))),
      ...preserveNonChecklist,
      ...summaryPatch,
      ...(patch.who ? { whoLockedFor: pairSetKey(pairs) } : {}),
    }
    : {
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
