import type { CausalityChecklistItem, EvalCheckState } from '../types/adr';
import {
  computeKorGrade,
  computeNaranjoGrade,
  formatKorSummary,
  formatNaranjoSummary,
} from './causalityRules';
import {
  KOR_SCORE_SPEC,
  NARANJO_SCORE_SPEC,
  mergeLockedChecklistItems,
  type ScoreItemSpec,
} from './evalChecklist';

/** 한국형 v2.0 8문항별 공식 허용 점수. */
export const KOR_ALLOWED_SCORES: Record<number, readonly number[]> = {
  1: [3, 0, -3],
  2: [3, 0, -2],
  3: [1, 0, -1],
  4: [2, 0, -3],
  5: [1, 0, -1],
  6: [3, 2, 0],
  7: [3, 0, -2],
  8: [3, 0, -1],
};

/** Naranjo 10문항별 공식 허용 점수. */
export const NARANJO_ALLOWED_SCORES: Record<number, readonly number[]> = {
  1: [1, 0],
  2: [2, 0, -1],
  3: [1, 0],
  4: [2, 0, -1],
  5: [2, 0, -1],
  6: [1, 0, -1],
  7: [1, 0],
  8: [1, 0],
  9: [1, 0],
  10: [1, 0],
};

export interface SanitizedCausalityChecklist {
  items: CausalityChecklistItem[];
  total: number;
  grade: string;
  summary: string;
}

function resolveSlot(label: string, specs: readonly ScoreItemSpec[]): number | null {
  const text = (label || '').trim();
  if (!text) return null;
  const prefix = text.match(/^(\d+)\s*[.)\]]?\s*/);
  if (prefix) {
    const slot = Number(prefix[1]);
    return slot >= 1 && slot <= specs.length ? slot : null;
  }
  const lowered = text.toLowerCase();
  const found = specs.findIndex((spec) => {
    const body = spec.label.replace(/^\d+\.\s*/, '').toLowerCase();
    return lowered === spec.label.toLowerCase() || lowered === body || lowered.includes(body);
  });
  return found >= 0 ? found + 1 : null;
}

function snapStateForScore(
  state: EvalCheckState,
  score: number,
  spec: ScoreItemSpec,
): EvalCheckState {
  if (score > 0) return state === 'ok' ? state : 'ok';
  if (score < 0) return state === 'no' ? state : 'no';
  if (state === 'no' && spec.noScore === 0) return 'no';
  if (state === 'ok' && spec.okScore === 0) return 'ok';
  return 'na';
}

function normalizeChecklistItem(
  spec: ScoreItemSpec,
  raw: CausalityChecklistItem | undefined,
  allowed: readonly number[],
): CausalityChecklistItem {
  const base = { label: spec.label, okScore: spec.okScore, noScore: spec.noScore, locked: false };
  if (!raw) return { ...base, state: 'na', score: 0, note: '' };
  let state: EvalCheckState = raw.state === 'ok' || raw.state === 'no' || raw.state === 'na' ? raw.state : 'na';
  let score = typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : 0;
  if (!allowed.includes(score)) {
    score = state === 'ok' ? spec.okScore : state === 'no' ? spec.noScore : 0;
  } else {
    state = snapStateForScore(state, score, spec);
  }
  return { ...base, state, score, note: (raw.note || '').trim() };
}

function itemsBySlot(
  items: readonly CausalityChecklistItem[] | undefined,
  specs: readonly ScoreItemSpec[],
): Map<number, CausalityChecklistItem> {
  const mapped = new Map<number, CausalityChecklistItem>();
  for (const item of items ?? []) {
    const slot = resolveSlot(item.label, specs);
    if (slot && !mapped.has(slot)) mapped.set(slot, item);
  }
  return mapped;
}

/**
 * AI가 채운 한국형·Naranjo 문항을 공식 배점 화이트리스트에 맞춰 스냅하고
 * 누락 문항은 폴백으로 보충한 뒤 잠금 문항만 병합해 총점·등급을 재합산한다.
 */
export function sanitizeAndScoreAiChecklist(
  rawItems: CausalityChecklistItem[] | undefined,
  kind: 'kor' | 'naranjo',
  existingLocked?: CausalityChecklistItem[],
  fallbackItems?: CausalityChecklistItem[],
): SanitizedCausalityChecklist | null {
  if (!rawItems?.length) return null;
  const specs = kind === 'kor' ? KOR_SCORE_SPEC : NARANJO_SCORE_SPEC;
  const allowedMap = kind === 'kor' ? KOR_ALLOWED_SCORES : NARANJO_ALLOWED_SCORES;
  const rawBySlot = itemsBySlot(rawItems, specs);
  const fallbackBySlot = itemsBySlot(fallbackItems, specs);
  const generated = specs.map((spec, index) => {
    const slot = index + 1;
    const raw = rawBySlot.get(slot) ?? fallbackBySlot.get(slot);
    return normalizeChecklistItem(spec, raw, allowedMap[slot] ?? [spec.okScore, 0, spec.noScore]);
  });
  const items = mergeLockedChecklistItems(generated, existingLocked);
  const total = items.reduce((sum, item) => sum + (item.score || 0), 0);
  const grade = kind === 'kor' ? computeKorGrade(total) : computeNaranjoGrade(total);
  const summary = kind === 'kor' ? formatKorSummary(items) : formatNaranjoSummary(items);
  return { items, total, grade, summary };
}

/** AI가 WHO-UMC Probable 이상으로 평가하면서 스스로 단독 대체원인 항목을 부여한 자기모순을 찾는다. */
export function hasChecklistSelfContradiction(
  aiWho: string | undefined,
  korItems?: readonly CausalityChecklistItem[],
): string | null {
  const grade = (aiWho || '').match(/(Certain|Probable)/i)?.[1];
  if (!grade || !korItems?.length) return null;
  const scoreOfSlot = (slot: number): number | null => {
    const byPrefix = korItems.find((item) => {
      const prefix = (item.label || '').trim().match(/^(\d+)\s*[.)\]]?/);
      return prefix ? Number(prefix[1]) === slot : false;
    });
    const item = byPrefix ?? korItems[slot - 1];
    return typeof item?.score === 'number' ? item.score : null;
  };
  const conflicts: string[] = [];
  if (scoreOfSlot(4) === -3) conflicts.push('병용약물 단독 설명 가능(-3)');
  if (scoreOfSlot(5) === -1) conflicts.push('비약물요인 단독 설명 가능(-1)');
  if (conflicts.length === 0) return null;
  return `AI 자기모순: ${conflicts.join(' · ')} 항목을 부여했는데 WHO ${grade} 이상으로 평가`;
}
