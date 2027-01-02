import type { AdrCase, CausalityChecklistItem, EvalCheckState, PairEval } from '../types/adr';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  buildUnansweredChecklistItems,
  deriveClinicalFacts,
  enrichChecklistItems,
  ensureAllChecklistSlots,
  getCaseKorItems,
  getCaseNaranjoItems,
} from '../domain/evalChecklist';
import { isOffTablePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import {
  hasLegacySummaryText,
  isLegacySummaryNoteOnlyOverlay,
  KOR_SCORE_SPEC,
  NARANJO_SCORE_SPEC,
  parseValidSummaryScore,
  resolveChecklistSlot,
  resolveEffectiveScaleSummary,
} from '../domain/scaleTotal';
import { isPlaceholderText } from '../utils/casePlaceholder';
import { classifyDrugMatch, normalizePairPart, pairKey } from './pairEvaluation';

export type ChecklistScale = 'kor' | 'naranjo';

/** 체크리스트 편집/복원의 명시적 소유 범위. 사례 수준과 특정 약물-이상반응 쌍을 구분한다. */
export type ChecklistEditTarget =
  | { kind: 'case' }
  | { kind: 'pair'; pairKey: string };

/** 표시 배열 전체 대신 변경 의도만 전달하는 문항 단위 동작. */
export type ChecklistSlotAction =
  | { kind: 'note'; scale: ChecklistScale; slot: number; note: string }
  | { kind: 'badge'; scale: ChecklistScale; slot: number; state: EvalCheckState; score: number }
  | { kind: 'answer_conflict'; scale: ChecklistScale; slot: number; state: EvalCheckState; score: number; note: string }
  | { kind: 'reset'; scale: ChecklistScale };

/** 체크리스트 문항 편집/복원의 대상 사례, 소유 범위, 수정 문항 번호 및 알림 문구. */
export interface ChecklistItemEditMeta {
  caseId?: string;
  target?: ChecklistEditTarget;
  /** 하위 호환 별칭. target이 없으면 pair 대상으로 해석한다. */
  targetPairKey?: string;
  editedSlots?: readonly number[];
  resetScale?: ChecklistScale;
  action?: ChecklistSlotAction;
  toastMessage?: string;
}

export interface EvalSummaryPatchResult {
  next: AdrCase;
  status: 'applied' | 'unchanged' | 'rejected';
}

export interface ChecklistPresentation {
  target: ChecklistEditTarget;
  targetPair: PairEval | null;
  targetLabel: string;
  items: CausalityChecklistItem[];
  summary: string;
  switchPair: PairEval | null;
  canSwitchScope: boolean;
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

/** 문항 라벨의 1-based 문항 번호를 공용 규칙으로 반환한다. */
export function checklistSlot(label: string, kind?: ChecklistScale): number | null {
  return resolveChecklistSlot(label, kind);
}

export function canonicalChecklistLabel(scale: ChecklistScale, slot: number): string {
  const spec = scale === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  return spec[slot - 1]?.label ?? `${slot}.`;
}

export const onTablePairsOf = (pairs: readonly PairEval[] = []) => pairs.filter((pair) => !isOffTablePair(pair));

export const lockedItemsOf = (items?: readonly CausalityChecklistItem[]): CausalityChecklistItem[] =>
  items?.filter((item) => item.locked) ?? [];

export const hasLockedItems = (items?: readonly CausalityChecklistItem[]): boolean =>
  Boolean(items?.some((item) => item.locked));

export const stripChecklistLocks = (items?: readonly CausalityChecklistItem[]): CausalityChecklistItem[] | undefined => (
  items?.some((item) => item.locked)
    ? items.map(({ locked: _locked, ...rest }) => rest)
    : items ? [...items] : items
);

/** 표에 없는 쌍을 제외하고 pairKey가 유일하게 매칭되는 편집 가능 쌍을 반환한다. */
export function findUniqueEditablePair(pairEvals: readonly PairEval[] = [], targetPairKey: string): PairEval | null {
  const matches = pairEvals.filter((pair) => !isOffTablePair(pair) && pairKey(pair.term, pair.drug) === targetPairKey);
  return matches.length === 1 ? matches[0] : null;
}

/** 체크리스트 편집이 유일하게 귀속되는 비-표밖 대표 쌍. 동점·모호·표밖·중복이면 null이다. */
export function editableChecklistTargetPair(pairEvals: readonly PairEval[] = []): PairEval | null {
  if (pairEvals.length === 0) return null;
  const candidate = pairEvals.length === 1 && !isOffTablePair(pairEvals[0])
    ? pairEvals[0]
    : uniqueRepresentativePair(pairEvals);
  if (!candidate || isOffTablePair(candidate)) return null;
  return findUniqueEditablePair(pairEvals, pairKey(candidate.term, candidate.drug));
}

function defaultUnlockedRuleItems(curCase: AdrCase, kind: ChecklistScale): CausalityChecklistItem[] {
  const facts = deriveClinicalFacts(curCase);
  const built = kind === 'kor' ? buildDefaultKorItems(facts, curCase) : buildDefaultNaranjoItems(facts, curCase);
  return enrichChecklistItems(stripChecklistLocks(built) ?? [], kind);
}

/**
 * 한 번에 한 소유 대상(사례 또는 유일한 비-표밖 대표 쌍)만 골라
 * 편집 대상·문항·총점·등급·전환 가능 여부를 함께 산출한다.
 * 다른 대상의 문항이나 잠금을 섞어 합계를 만들지 않는다.
 */
export function resolveChecklistPresentation(
  curCase: AdrCase,
  kind: ChecklistScale,
  explicitTarget?: ChecklistEditTarget,
): ChecklistPresentation {
  const { summaryKey, itemsKey, aiItemsKey } = SCALE_FIELDS[kind];
  const pairs = curCase.evalSummary.pairEvals ?? [];
  const repPair = editableChecklistTargetPair(pairs);
  const caseItems = curCase.evalSummary[itemsKey];
  const hasCaseLocks = hasLockedItems(caseItems);
  const hasRepPairLocks = Boolean(repPair && hasLockedItems(repPair[itemsKey]));

  let targetPair: PairEval | null;
  if (explicitTarget?.kind === 'case') {
    targetPair = null;
  } else if (explicitTarget?.kind === 'pair') {
    // 열린 창의 명시 편집 대상은 보고서 대표 순위가 바뀌거나 동점이 되어도 유일하게 존재하면 유지한다.
    const explicitPair = findUniqueEditablePair(pairs, explicitTarget.pairKey);
    targetPair = explicitPair ?? (!repPair || (hasCaseLocks && !hasRepPairLocks) ? null : repPair);
  } else if (!repPair || (hasCaseLocks && !hasRepPairLocks)) {
    targetPair = null;
  } else {
    targetPair = repPair;
  }

  const isTargetCurrentRep = Boolean(
    targetPair && repPair && pairKey(targetPair.term, targetPair.drug) === pairKey(repPair.term, repPair.drug),
  );
  const switchPair = repPair && (!targetPair || !isTargetCurrentRep || hasCaseLocks) ? repPair : null;
  const canSwitchScope = Boolean((!targetPair && repPair) || (targetPair && (!isTargetCurrentRep || hasCaseLocks)));

  const target: ChecklistEditTarget = targetPair
    ? { kind: 'pair', pairKey: pairKey(targetPair.term, targetPair.drug) }
    : { kind: 'case' };
  const targetLabel = targetPair
    ? [targetPair.drug, targetPair.term].filter(Boolean).join(' — ')
    : !repPair && pairs.length > 0
      ? '사례 (동점 · 대표 쌍 미확정)'
      : '사례';

  if (targetPair) {
    const own = targetPair[itemsKey];
    const aiOwn = targetPair[aiItemsKey];
    const rawSummary = targetPair[summaryKey];
    const items = own?.length
      ? enrichChecklistItems(ensureAllChecklistSlots(own, kind), kind)
      : curCase.evalSummary.aiReview || hasLegacySummaryText(rawSummary, kind)
        ? buildUnansweredChecklistItems(kind)
        : defaultUnlockedRuleItems(curCase, kind);
    const summary = resolveEffectiveScaleSummary(
      rawSummary,
      own?.length ? own : undefined,
      kind,
      aiOwn,
    );
    return { target, targetPair, targetLabel, items, summary, switchPair, canSwitchScope };
  }

  const rawSummary = curCase.evalSummary[summaryKey];
  const items = caseItems?.length
    ? enrichChecklistItems(ensureAllChecklistSlots(caseItems, kind), kind)
    : (kind === 'kor' ? getCaseKorItems(curCase) : getCaseNaranjoItems(curCase));
  const summary = resolveEffectiveScaleSummary(
    rawSummary,
    caseItems?.length ? caseItems : undefined,
    kind,
  );
  return { target, targetPair: null, targetLabel, items, summary, switchPair, canSwitchScope };
}

/** 우측 패널·평가 창·내보내기가 동일한 단일 대상 규칙으로 척도 요약을 표시하도록 하는 공용 경로. */
export function resolveDisplayedScaleSummary(curCase: AdrCase, kind: ChecklistScale): string {
  return resolveChecklistPresentation(curCase, kind).summary;
}

/** 단일 비-표밖 쌍 리뷰 경로에서 현재 표시 대상 소유 한국형 문항을 섞지 않고 반환한다. */
export function resolveEffectiveSinglePairKorItems(
  curCase: AdrCase,
  rows?: Pick<AdrCase, 'adrRows' | 'suspectRows'> & { pairEvals?: readonly Partial<PairEval>[] },
): CausalityChecklistItem[] | undefined {
  const pairs = curCase.evalSummary.pairEvals ?? [];
  if (onTablePairsOf(pairs).length === 1) {
    const presentation = resolveChecklistPresentation(curCase, 'kor');
    const owner = presentation.targetPair;
    if (!owner) return curCase.evalSummary.korItems;
    if (rows) {
      const terms = rows.adrRows.filter(row => !isPlaceholderText(row.term));
      const drugs = rows.suspectRows.filter(row => !isPlaceholderText(row.drug));
      const sameTerm = (term: string) => normalizePairPart(term) === normalizePairPart(owner.term);
      const sameDrug = (drug: string) => {
        const match = classifyDrugMatch(owner.drug, drug);
        return match === 'exact' || match === 'compatible';
      };
      if (terms.length !== 1 || !sameTerm(terms[0].term) || drugs.length !== 1 || !sameDrug(drugs[0].drug)) return undefined;
      if (rows.pairEvals?.some(pair => (pair.drug && !sameDrug(pair.drug)) || (pair.term && !sameTerm(pair.term)))) return undefined;
    }
    return owner.korItems;
  }
  return curCase.evalSummary.korItems;
}

export const pairSetKey = (pairs: readonly PairEval[] = []) => (
  pairs.map((pair) => pairKey(pair.term, pair.drug)).sort().join('|')
);

function itemChanged(prev: CausalityChecklistItem | undefined, next: CausalityChecklistItem): boolean {
  if (!prev) return Boolean(next.locked);
  return prev.state !== next.state
    || prev.score !== next.score
    || (prev.note ?? '') !== (next.note ?? '')
    || Boolean(prev.locked) !== Boolean(next.locked)
    || Boolean(prev.unanswered) !== Boolean(next.unanswered);
}

/** 변경된 슬롯 번호 집합을 판별한다(명시 슬롯이 있으면 우선). */
export function detectEditedSlots(
  prevItems: readonly CausalityChecklistItem[] | undefined,
  nextItems: readonly CausalityChecklistItem[],
  scale: ChecklistScale,
  explicitSlots?: readonly number[],
): Set<number> {
  if (explicitSlots?.length) return new Set(explicitSlots);
  const prevBySlot = new Map<number, CausalityChecklistItem>();
  for (const item of prevItems ?? []) {
    const slot = checklistSlot(item.label, scale);
    if (slot !== null) prevBySlot.set(slot, item);
  }
  const changed = new Set<number>();
  for (const item of nextItems) {
    const slot = checklistSlot(item.label, scale);
    if (slot !== null && itemChanged(prevBySlot.get(slot), item)) changed.add(slot);
  }
  return changed;
}

/** 지정된 변경 슬롯만 기존 대상 배열에 비파괴적으로 반영한다. */
export function patchChecklistItems(
  targetOwn: readonly CausalityChecklistItem[] | undefined,
  patchedItems: readonly CausalityChecklistItem[],
  editedSlots: ReadonlySet<number>,
  scale: ChecklistScale,
  keepFullBaseUnlocked = false,
): CausalityChecklistItem[] {
  const patchedBySlot = new Map<number, CausalityChecklistItem>();
  for (const item of patchedItems) {
    const slot = checklistSlot(item.label, scale);
    if (slot !== null && editedSlots.has(slot)) patchedBySlot.set(slot, item);
  }
  if (!targetOwn?.length) {
    if (!keepFullBaseUnlocked) return [...patchedBySlot.values()];
    return patchedItems.map((item) => {
      const slot = checklistSlot(item.label, scale);
      if (slot !== null && patchedBySlot.has(slot)) return patchedBySlot.get(slot)!;
      const { locked: _locked, ...rest } = item;
      return rest;
    });
  }
  const seen = new Set<number>();
  const next = targetOwn.map((item) => {
    const slot = checklistSlot(item.label, scale);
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

/** 대상 자신의 최신 문항 배열에서 지정 슬롯 하나만 비파괴적으로 갱신한다(중복 시 잠금 우선). */
export function updateOwnSlot(
  ownItems: readonly CausalityChecklistItem[],
  scale: ChecklistScale,
  slot: number,
  mutate: (item: CausalityChecklistItem) => CausalityChecklistItem,
): CausalityChecklistItem[] {
  let targetIdx = -1;
  for (let i = 0; i < ownItems.length; i += 1) {
    if (checklistSlot(ownItems[i].label, scale) !== slot) continue;
    if (targetIdx === -1 || (!ownItems[targetIdx].locked && ownItems[i].locked)) {
      targetIdx = i;
    }
  }
  if (targetIdx >= 0) {
    return ownItems.map((item, i) => (i === targetIdx ? mutate(item) : item));
  }
  const spec = (scale === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC)[slot - 1];
  return [
    ...ownItems,
    mutate({
      label: canonicalChecklistLabel(scale, slot),
      state: 'na',
      score: 0,
      note: '',
      unanswered: true,
      ...(spec ? { okScore: spec.okScore, noScore: spec.noScore } : {}),
    }),
  ];
}

/** 쌍의 잠금을 해제하고 AI 원답 또는 명시 미응답 상태로 복원한다. */
export function restoredPairScale(target: PairEval, scale: ChecklistScale): { items?: CausalityChecklistItem[]; summary: string } {
  const { summaryKey, itemsKey, aiItemsKey, aiSummaryKey, format } = SCALE_FIELDS[scale];
  const aiItems = target[aiItemsKey];
  const rawAiSummary = target[aiSummaryKey];
  const own = target[itemsKey];
  if (!aiItems?.length && rawAiSummary && rawAiSummary !== '미평가') {
    const hadExplicitRows = Boolean(
      own?.length && (
        own.some((item) => !item.locked)
        || (parseValidSummaryScore(target[summaryKey], scale) === null && own.every((item) => item.unanswered))
      ),
    );
    if (hadExplicitRows && own) {
      const resetItems = own.map((item) => (
        item.locked ? { ...item, locked: false, note: '', state: 'na' as const, score: 0, unanswered: true } : item
      ));
      return { items: resetItems, summary: format(resetItems) };
    }
    return { items: undefined, summary: rawAiSummary };
  }
  // 별도 AI 원답이 없는 구형 기록은 메모를 빼면 총점만 남는다.
  if (isLegacySummaryNoteOnlyOverlay(target[summaryKey], own, scale, aiItems)) {
    return { summary: target[summaryKey] };
  }
  const restored = aiItems?.length ? stripChecklistLocks(aiItems) : stripChecklistLocks(own);
  const fallbackSummary = restored?.length ? format(restored) : target[summaryKey];
  const rawSummary = aiItems?.length && rawAiSummary && rawAiSummary !== '미평가' ? rawAiSummary : fallbackSummary;
  const summary = resolveEffectiveScaleSummary(rawSummary, restored?.length ? restored : undefined, scale, aiItems);
  return { items: restored, summary };
}
