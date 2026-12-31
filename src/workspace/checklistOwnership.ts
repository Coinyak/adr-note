import type { AdrCase, CausalityChecklistItem, PairEval } from '../types/adr';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import {
  enrichChecklistItems,
  getCaseKorItems,
  getCaseNaranjoItems,
  mergeLockedChecklistItems,
} from '../domain/evalChecklist';
import { isOffTablePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import { pairKey } from './pairEvaluation';

export type ChecklistScale = 'kor' | 'naranjo';

/** 체크리스트 편집/복원의 명시적 소유 범위. 사례 수준과 특정 약물-이상반응 쌍을 구분한다. */
export type ChecklistEditTarget =
  | { kind: 'case' }
  | { kind: 'pair'; pairKey: string };

/** 체크리스트 문항 편집/복원의 대상 사례, 소유 범위, 수정 문항 번호 및 알림 문구. */
export interface ChecklistItemEditMeta {
  caseId?: string;
  target?: ChecklistEditTarget;
  /** 하위 호환 별칭. target이 없으면 pair 대상으로 해석한다. */
  targetPairKey?: string;
  editedSlots?: readonly number[];
  resetScale?: ChecklistScale;
  toastMessage?: string;
}

export interface EvalSummaryPatchResult {
  next: AdrCase;
  status: 'applied' | 'unchanged' | 'rejected';
}

export const SCALE_FIELDS: Record<ChecklistScale, {
  summaryKey: 'kor' | 'naranjo';
  itemsKey: 'korItems' | 'naranjoItems';
  aiSummaryKey: 'aiKor' | 'aiNaranjo';
  aiItemsKey: 'aiKorItems' | 'aiNaranjoItems';
  format: (items: CausalityChecklistItem[]) => string;
}> = {
  kor: { summaryKey: 'kor', itemsKey: 'korItems', aiSummaryKey: 'aiKor', aiItemsKey: 'aiKorItems', format: formatKorSummary },
  naranjo: { summaryKey: 'naranjo', itemsKey: 'naranjoItems', aiSummaryKey: 'aiNaranjo', aiItemsKey: 'aiNaranjoItems', format: formatNaranjoSummary },
};

export const SCALES: readonly ChecklistScale[] = ['kor', 'naranjo'];

/** 문항 라벨 앞부분의 1-based 문항 번호를 반환한다. */
export function checklistSlot(label: string): number | null {
  const slot = Number.parseInt(label, 10);
  return Number.isInteger(slot) && slot > 0 ? slot : null;
}

export const onTablePairsOf = (pairs: readonly PairEval[] = []) => pairs.filter((pair) => !isOffTablePair(pair));

export const stripChecklistLocks = (items?: readonly CausalityChecklistItem[]): CausalityChecklistItem[] | undefined => (
  items?.some((item) => item.locked)
    ? items.map(({ locked: _locked, ...rest }) => rest)
    : items ? [...items] : items
);

export function sameChecklistItemValue(a: CausalityChecklistItem, b: CausalityChecklistItem): boolean {
  return a.state === b.state
    && a.score === b.score
    && (a.note ?? '') === (b.note ?? '')
    && Boolean(a.unanswered) === Boolean(b.unanswered);
}

/** 체크리스트 편집이 유일하게 귀속되는 비-표밖 대표 쌍. 동점·모호·표밖이면 null이다. */
export function editableChecklistTargetPair(pairEvals: readonly PairEval[] = []): PairEval | null {
  if (pairEvals.length === 0) return null;
  const candidate = pairEvals.length === 1 && !isOffTablePair(pairEvals[0])
    ? pairEvals[0]
    : uniqueRepresentativePair(pairEvals);
  return candidate && !isOffTablePair(candidate) ? candidate : null;
}

/**
 * 사례 요약에 저장된 잠금 중 어떤 쌍의 잠금 값과도 정확히 일치하지 않는 사례 소유 잠금만 추려낸다.
 * 같은 문항 번호라도 메모·점수·상태·미응답 여부가 다르면 별개의 사례 잠금으로 보존한다.
 */
export function caseOwnedChecklistLocks(
  summaryItems: readonly CausalityChecklistItem[] | undefined,
  pairs: readonly PairEval[] | undefined,
  kind: ChecklistScale,
): CausalityChecklistItem[] {
  const locked = summaryItems?.filter((item) => item.locked) ?? [];
  if (locked.length === 0) return [];
  if (!pairs?.length) return locked;
  const { itemsKey } = SCALE_FIELDS[kind];
  return locked.filter((item) => {
    const slot = checklistSlot(item.label);
    if (slot === null) return true;
    return !pairs.some((pair) => (pair[itemsKey] ?? []).some((pItem) => (
      Boolean(pItem.locked)
      && checklistSlot(pItem.label) === slot
      && sameChecklistItemValue(item, pItem)
    )));
  });
}

export function lockedSlotSet(items: readonly CausalityChecklistItem[] | undefined): Set<number> {
  const slots = new Set<number>();
  for (const item of items ?? []) {
    if (!item.locked) continue;
    const slot = checklistSlot(item.label);
    if (slot !== null) slots.add(slot);
  }
  return slots;
}

export function unshadowedCaseLocks(
  own: readonly CausalityChecklistItem[] | undefined,
  caseLocks: readonly CausalityChecklistItem[],
): CausalityChecklistItem[] {
  if (!caseLocks.length) return [];
  const ownLockedSlots = lockedSlotSet(own);
  return caseLocks.filter((item) => {
    const slot = checklistSlot(item.label);
    return slot === null || !ownLockedSlots.has(slot);
  });
}

export function mergeUnshadowedCaseLocks(
  own: readonly CausalityChecklistItem[],
  caseLocks: readonly CausalityChecklistItem[],
): CausalityChecklistItem[] {
  const unshadowed = unshadowedCaseLocks(own, caseLocks);
  return unshadowed.length ? mergeLockedChecklistItems([...own], unshadowed) : [...own];
}

/**
 * 쌍 문항을 상단 사례 요약에 투영할 때 쌍 소유의 locked 플래그를 벗기고,
 * 사례 소유 잠금만 locked 상태로 유지해 삭제된 쌍의 복사본이 사례 잠금으로 되살아나지 않게 한다.
 */
export function projectSummaryChecklistItems(
  displayItems: readonly CausalityChecklistItem[] | undefined,
  caseLocks: readonly CausalityChecklistItem[],
): CausalityChecklistItem[] | undefined {
  const unlocked = stripChecklistLocks(displayItems);
  if (!caseLocks.length) return unlocked;
  if (!unlocked?.length) return [...caseLocks];
  return mergeLockedChecklistItems(unlocked, [...caseLocks]);
}

/** 이 쌍의 표시·요약에서 사례 소유 잠금(미덮임 슬롯)을 함께 반영할지 여부. AI 다중 쌍은 순수 쌍 값을 유지한다. */
export function shouldOverlayCaseLocksOnPair(
  pairs: readonly PairEval[],
  targetPair: PairEval,
): boolean {
  return onTablePairsOf(pairs).length === 1 || targetPair.source !== 'ai';
}

/** 평가 창과 단일 쌍 리뷰에서 표시할 문항. 다중 AI 쌍에서는 쌍 자체 문항을 순수하게 보여 준다. */
export function resolveModalChecklistItems(
  curCase: AdrCase,
  kind: ChecklistScale,
  targetPair: PairEval | null,
): CausalityChecklistItem[] {
  const { itemsKey } = SCALE_FIELDS[kind];
  const own = targetPair?.[itemsKey];
  if (own?.length && targetPair) {
    const pairs = curCase.evalSummary.pairEvals ?? [];
    if (shouldOverlayCaseLocksOnPair(pairs, targetPair)) {
      const caseLocks = caseOwnedChecklistLocks(curCase.evalSummary[itemsKey], pairs, kind);
      return enrichChecklistItems(mergeUnshadowedCaseLocks(own, caseLocks), kind);
    }
    return enrichChecklistItems(own, kind);
  }
  return kind === 'kor' ? getCaseKorItems(curCase) : getCaseNaranjoItems(curCase);
}

/** 우측 패널과 평가 창이 동일한 대상·소유권 규칙으로 척도 요약을 표시하도록 하는 단일 경로. */
export function resolveDisplayedScaleSummary(curCase: AdrCase, kind: ChecklistScale): string {
  const { summaryKey, itemsKey, format } = SCALE_FIELDS[kind];
  const targetPair = editableChecklistTargetPair(curCase.evalSummary.pairEvals);
  if (targetPair) {
    const resolvedItems = resolveModalChecklistItems(curCase, kind, targetPair);
    const pairs = curCase.evalSummary.pairEvals ?? [];
    if (shouldOverlayCaseLocksOnPair(pairs, targetPair) && targetPair[itemsKey]?.length) {
      const caseLocks = caseOwnedChecklistLocks(curCase.evalSummary[itemsKey], pairs, kind);
      if (unshadowedCaseLocks(targetPair[itemsKey], caseLocks).length > 0) {
        return resolveEffectiveScaleSummary(format(resolvedItems), resolvedItems, kind);
      }
    }
    return resolveEffectiveScaleSummary(
      targetPair[summaryKey],
      targetPair[itemsKey]?.length ? resolvedItems : undefined,
      kind,
    );
  }
  return resolveEffectiveScaleSummary(curCase.evalSummary[summaryKey], curCase.evalSummary[itemsKey], kind);
}

/** 단일 비-표밖 쌍 리뷰 경로에서 쌍 소유 한국형 잠금을 누락하지 않도록 유효 문항을 반환한다. */
export function resolveEffectiveSinglePairKorItems(curCase: AdrCase): CausalityChecklistItem[] | undefined {
  const pairs = curCase.evalSummary.pairEvals ?? [];
  if (onTablePairsOf(pairs).length === 1) {
    const target = editableChecklistTargetPair(pairs);
    if (target?.korItems?.length) return resolveModalChecklistItems(curCase, 'kor', target);
  }
  return curCase.evalSummary.korItems;
}

export const pairSetKey = (pairs: readonly PairEval[] = []) => (
  pairs.map((pair) => pairKey(pair.term, pair.drug)).sort().join('|')
);
