import type { AdrCase, CausalityChecklistItem, EvalCheckState, PairEval } from '../types/adr';
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  deriveClinicalFacts,
  enrichChecklistItems,
  getCaseKorItems,
  getCaseNaranjoItems,
  KOR_SCORE_SPEC,
  NARANJO_SCORE_SPEC,
} from '../domain/evalChecklist';
import { isOffTablePair, uniqueRepresentativePair } from '../domain/gradeStatus';
import { resolveEffectiveScaleSummary } from '../domain/scaleTotal';
import { pairKey } from './pairEvaluation';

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

/** 문항 라벨 앞부분의 1-based 문항 번호를 반환한다. */
export function checklistSlot(label: string): number | null {
  const slot = Number.parseInt(label, 10);
  return Number.isInteger(slot) && slot > 0 ? slot : null;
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

/** 체크리스트 편집이 유일하게 귀속되는 비-표밖 대표 쌍. 동점·모호·표밖이면 null이다. */
export function editableChecklistTargetPair(pairEvals: readonly PairEval[] = []): PairEval | null {
  if (pairEvals.length === 0) return null;
  const candidate = pairEvals.length === 1 && !isOffTablePair(pairEvals[0])
    ? pairEvals[0]
    : uniqueRepresentativePair(pairEvals);
  return candidate && !isOffTablePair(candidate) ? candidate : null;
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
  const { summaryKey, itemsKey } = SCALE_FIELDS[kind];
  const pairs = curCase.evalSummary.pairEvals ?? [];
  const repPair = editableChecklistTargetPair(pairs);
  const caseItems = curCase.evalSummary[itemsKey];
  const hasCaseLocks = hasLockedItems(caseItems);
  const hasRepPairLocks = Boolean(repPair && hasLockedItems(repPair[itemsKey]));
  const canSwitchScope = Boolean(repPair && hasCaseLocks);
  const switchPair = canSwitchScope ? repPair : null;

  let targetPair: PairEval | null;
  if (explicitTarget?.kind === 'case' && (canSwitchScope || !repPair)) {
    targetPair = null;
  } else if (explicitTarget?.kind === 'pair' && repPair && pairKey(repPair.term, repPair.drug) === explicitTarget.pairKey) {
    targetPair = repPair;
  } else if (!repPair || (hasCaseLocks && !hasRepPairLocks)) {
    targetPair = null;
  } else {
    targetPair = repPair;
  }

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
    const items = own?.length
      ? enrichChecklistItems(own, kind)
      : defaultUnlockedRuleItems(curCase, kind);
    const summary = resolveEffectiveScaleSummary(
      targetPair[summaryKey],
      own?.length ? items : undefined,
      kind,
    );
    return { target, targetPair, targetLabel, items, summary, switchPair, canSwitchScope };
  }

  const items = caseItems?.length
    ? enrichChecklistItems(caseItems, kind)
    : (kind === 'kor' ? getCaseKorItems(curCase) : getCaseNaranjoItems(curCase));
  const summary = resolveEffectiveScaleSummary(
    curCase.evalSummary[summaryKey],
    caseItems?.length ? items : undefined,
    kind,
  );
  return { target, targetPair: null, targetLabel, items, summary, switchPair, canSwitchScope };
}

/** 지정 대상의 문항만 반환한다. 사례 잠금과 쌍 문항을 섞지 않는다. */
export function resolveModalChecklistItems(
  curCase: AdrCase,
  kind: ChecklistScale,
  targetPair: PairEval | null,
): CausalityChecklistItem[] {
  const { itemsKey } = SCALE_FIELDS[kind];
  if (targetPair) {
    const own = targetPair[itemsKey];
    return own?.length
      ? enrichChecklistItems(own, kind)
      : defaultUnlockedRuleItems(curCase, kind);
  }
  const caseItems = curCase.evalSummary[itemsKey];
  return caseItems?.length
    ? enrichChecklistItems(caseItems, kind)
    : (kind === 'kor' ? getCaseKorItems(curCase) : getCaseNaranjoItems(curCase));
}

/** 우측 패널·평가 창·내보내기가 동일한 단일 대상 규칙으로 척도 요약을 표시하도록 하는 공용 경로. */
export function resolveDisplayedScaleSummary(curCase: AdrCase, kind: ChecklistScale): string {
  return resolveChecklistPresentation(curCase, kind).summary;
}

/** 단일 비-표밖 쌍 리뷰 경로에서 현재 표시 대상 소유 한국형 문항을 섞지 않고 반환한다. */
export function resolveEffectiveSinglePairKorItems(curCase: AdrCase): CausalityChecklistItem[] | undefined {
  const pairs = curCase.evalSummary.pairEvals ?? [];
  if (onTablePairsOf(pairs).length === 1) {
    const presentation = resolveChecklistPresentation(curCase, 'kor');
    return presentation.target.kind === 'pair' ? presentation.targetPair?.korItems : curCase.evalSummary.korItems;
  }
  return curCase.evalSummary.korItems;
}

export const pairSetKey = (pairs: readonly PairEval[] = []) => (
  pairs.map((pair) => pairKey(pair.term, pair.drug)).sort().join('|')
);
