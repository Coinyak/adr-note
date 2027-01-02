/** 쌍 하나의 한국형·Naranjo 값을 정한다. 우선순위는 평가자 잠금, 평가자 답변, AI, 규칙 순이다. */
import { formatKorSummary, formatNaranjoSummary } from '../domain/causalityRules';
import { buildScaleOmittedFallback, isAnsweredItem, sanitizeAndScoreAiChecklist } from '../domain/causalityScoring';
import { resolveAnsweredChecklistScores, type FactAnswerOverrides } from '../domain/clinicalFactAuthority';
import {
  buildDefaultKorItems,
  buildDefaultNaranjoItems,
  enrichChecklistItems,
  formatCausalityScaleSummary,
  mergeLockedChecklistItems,
} from '../domain/evalChecklist';
import { isLegacySummaryNoteOnlyOverlay, resolveChecklistSlot } from '../domain/scaleTotal';
import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem } from '../types/adr';

type Scale = 'kor' | 'naranjo';

function applyEvaluatorAnswers(
  items: CausalityChecklistItem[],
  kind: Scale,
  overrides: FactAnswerOverrides,
  isRuleOnly = false,
) {
  const scores = resolveAnsweredChecklistScores(kind, overrides);
  let changed = false;
  const next = items.map((item) => {
    const slot = resolveChecklistSlot(item.label, kind);
    const resolved = slot !== null ? scores.get(slot) : undefined;
    if (item.locked) return item;
    if (resolved !== undefined) {
      const sameScore = item.score === resolved.score && !item.unanswered;
      if (sameScore && (!resolved.syncNoteOnSameScore || item.note === resolved.note)) return item;
      changed = true;
      const state = resolved.score > 0 ? ('ok' as const) : ('no' as const);
      return { ...item, state, score: resolved.score, note: resolved.note, unanswered: undefined };
    }
    if (isRuleOnly && kind === 'naranjo' && !overrides.continued && item.score === 0) {
      const disc = overrides.discontinuation !== undefined ? overrides.discontinuation : overrides.dechallenge;
      const negNote = slot === 3 && disc === 'no'
        ? '평가자 답변 반영 (중단 후 호전 없음)'
        : slot === 8 && overrides.doseReduction === 'no'
          ? '평가자 답변 반영 (감량 후 호전 없음)'
          : '';
      if (negNote && (item.note !== negNote || item.state !== 'no' || item.unanswered)) {
        changed = true;
        return { ...item, state: 'no' as const, score: 0, note: negNote, unanswered: undefined };
      }
    }
    return item;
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
  currentSummary?: string;
  locked?: CausalityChecklistItem[];
  overrides: FactAnswerOverrides;
  /** AI가 이 쌍에 답했으면 빠진 척도를 규칙 값으로 만들지 않는다. */
  hasAiPairResponse: boolean;
  rule: { summary: string; items?: CausalityChecklistItem[] };
}): PairScale {
  const { kind, aiItems, aiSummary, currentSummary, locked, overrides, hasAiPairResponse, rule } = params;
  const format = kind === 'kor' ? formatKorSummary : formatNaranjoSummary;
  const answeredAi = aiItems?.some((item) => !item.locked && isAnsweredItem(item));
  if (answeredAi) {
    const scored = sanitizeAndScoreAiChecklist(aiItems, kind, locked)!;
    const items = applyEvaluatorAnswers(scored.items, kind, overrides);
    return { summary: format(items), items, fromAi: scored.aiAuthoredItems.length > 0 };
  }
  const written = aiSummary && aiSummary !== '미평가' ? aiSummary : '';
  if (hasAiPairResponse) {
    const hasLocked = Boolean(locked?.some((item) => item.locked));
    const hasUnansweredRows = Boolean(locked?.some((item) => item.unanswered));
    if (hasLocked) {
      if (written && isLegacySummaryNoteOnlyOverlay(currentSummary ?? written, locked, kind)) {
        return { summary: written, items: locked, fromAi: true };
      }
      if (hasUnansweredRows && locked) {
        return { summary: format(locked), items: locked, fromAi: false };
      }
      return { ...buildScaleOmittedFallback(kind, locked), fromAi: false };
    }
    if (hasUnansweredRows && locked) {
      return { summary: format(locked), items: locked, fromAi: false };
    }
    return written ? { summary: written, fromAi: true } : { summary: '미평가', fromAi: false };
  }
  const base = rule.items ? mergeLockedChecklistItems(rule.items, locked, kind) : undefined;
  const items = base && applyEvaluatorAnswers(base, kind, overrides, true);
  return { summary: items && (Boolean(locked?.some((item) => item.locked)) || items !== base) ? format(items) : rule.summary, items, fromAi: false };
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
