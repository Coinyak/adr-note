/** 쌍 하나의 한국형·Naranjo 값을 정한다. 우선순위는 평가자 잠금, 평가자 답변, AI, 규칙 순이다. */
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { buildScaleOmittedFallback, isAnsweredItem, sanitizeAndScoreAiChecklist } from '../domain/causalityScoring';
import type { FactAnswerOverrides } from '../domain/clinicalFactAuthority';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  enrichChecklistItems,
  formatCausalityScaleSummary,
  mergeLockedChecklistItems,
} from '../domain/evalChecklist';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem } from '../types/adr';

type Scale = 'kor' | 'naranjo';

/** 평가자의 확인 질문 답변이 점수를 하나로 정하는 문항만 고른다. 계속 투여·모름·보류는 아무것도 정하지 않는다. */
function answeredScores(kind: Scale, overrides: FactAnswerOverrides): Map<number, number> {
  const scores = new Map<number, number>();
  const set = (kor: [number, number], naranjo: [number, number]) => {
    const [slot, score] = kind === 'kor' ? kor : naranjo;
    scores.set(slot, score);
  };
  const { dechallenge, rechallenge, alternativeCause: alt, continued } = overrides;
  if (!continued && dechallenge === 'yes') set([2, 3], [3, 1]);
  if (!continued && dechallenge === 'no') set([2, -2], [3, 0]);
  if (rechallenge === 'yes') set([7, 3], [4, 2]);
  if (rechallenge === 'no') set([7, -2], [4, -1]);
  if (typeof alt === 'object') {
    if (alt.concom) set([4, -3], [5, -1]);
    if (alt.nonDrug) set([5, -1], [5, -1]);
    if (!alt.concom && !alt.nonDrug) {
      set([4, 2], [5, 2]);
      set([5, 1], [5, 2]);
    }
  }
  return scores;
}

function applyEvaluatorAnswers(items: CausalityChecklistItem[], kind: Scale, overrides: FactAnswerOverrides) {
  const scores = answeredScores(kind, overrides);
  let changed = false;
  const next = items.map((item) => {
    const score = scores.get(Number.parseInt(item.label, 10));
    if (item.locked || score === undefined || (item.score === score && !item.unanswered)) return item;
    changed = true;
    const state = score > 0 ? ('ok' as const) : ('no' as const);
    return { ...item, state, score, note: '평가자 답변 반영', unanswered: undefined };
  });
  return changed ? next : items;
}

export interface PairScale {
  summary: string;
  items?: CausalityChecklistItem[];
  /** AI가 문항 점수나 요약을 주었는지. */
  fromAi: boolean;
}

export function resolvePairScale(params: {
  kind: Scale;
  aiItems?: CausalityChecklistItem[];
  aiSummary?: string;
  locked?: CausalityChecklistItem[];
  overrides: FactAnswerOverrides;
  /** AI가 이 쌍에 답했으면 빠진 척도를 규칙 값으로 만들지 않는다. */
  hasAiPairResponse: boolean;
  rule: { summary: string; items?: CausalityChecklistItem[] };
}): PairScale {
  const { kind, aiItems, aiSummary, locked, overrides, hasAiPairResponse, rule } = params;
  const format = kind === 'kor' ? formatKorSummary : formatNaranjoSummary;
  const answeredAi = aiItems?.some((item) => !item.locked && isAnsweredItem(item));
  if (answeredAi) {
    const scored = sanitizeAndScoreAiChecklist(aiItems, kind, locked)!;
    const items = applyEvaluatorAnswers(scored.items, kind, overrides);
    return { summary: format(items), items, fromAi: scored.aiAuthoredItems.length > 0 };
  }
  const written = aiSummary && aiSummary !== '미평가' ? aiSummary : '';
  if (hasAiPairResponse) {
    if (locked?.some((item) => item.locked)) return { ...buildScaleOmittedFallback(kind, locked), fromAi: false };
    return written ? { summary: written, fromAi: true } : { summary: '미평가', fromAi: false };
  }
  const base = rule.items ? mergeLockedChecklistItems(rule.items, locked) : undefined;
  const items = base && applyEvaluatorAnswers(base, kind, overrides);
  const hasLocked = Boolean(locked?.some((item) => item.locked));
  return { summary: items && (hasLocked || items !== base) ? format(items) : rule.summary, items, fromAi: false };
}

/**
 * 원격(Rust) 인과성 평가 결과에서 한국형·Naranjo 문항과 요약 문자열을 일관되게 만든다.
 * 평가불가 응답은 점수를 확정 표기하지 않고 `평가불가 (정보 부족)` 형식으로 유지한다.
 */
export function resolveRemoteCausalityScale(params: {
  kind: Scale;
  remoteItems?: CausalityChecklistItem[];
  remoteScore: number;
  remoteGrade: string;
  facts: ClinicalFactsPayload;
  targetCase: AdrCase;
  existingLocked?: CausalityChecklistItem[];
}): { items: CausalityChecklistItem[]; summary: string } {
  const { kind, remoteItems, remoteScore, remoteGrade, facts, targetCase, existingLocked } = params;
  const base = remoteItems?.length
    ? enrichChecklistItems(remoteItems, kind)
    : (kind === 'kor' ? buildDefaultKorItems(facts, targetCase) : buildDefaultNaranjoItems(facts, targetCase));
  const items = mergeLockedChecklistItems(base, existingLocked);
  const isUnassessable = remoteGrade === 'Unassessable' || remoteGrade === '평가불가';
  const summary = isUnassessable
    ? formatCausalityScaleSummary(remoteScore, remoteGrade)
    : kind === 'kor'
      ? formatKorSummary(items)
      : formatNaranjoSummary(items);
  return { items, summary };
}
