import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import type { CausalityChecklistItem, EvalCheckState } from '../types/adr';
import { hasPriorExposureOrAggravationOrConflict, type SameDayPairContext } from './temporalCompare';
import { resolveChecklistSlot } from './scaleTotal';
import { evaluateTableDates, type TemporalEvidenceResult } from './temporalFacts';

export interface ChecklistAnswerConflict {
  kind: 'kor' | 'naranjo';
  slot: number;
  answerSummary: string;
  correctionScore: number;
  correctionState: EvalCheckState;
  correctionNote: string;
  keepScore?: number;
  keepState?: EvalCheckState;
  keepNote?: string;
  message: string;
}

export type FactEvidenceSource = 'narrative' | 'user_answer' | 'unknown';

export interface ClinicalFactSources {
  dechallenge: FactEvidenceSource;
  concom: FactEvidenceSource;
  nonDrug: FactEvidenceSource;
}

export type TriAnswerOverride = 'yes' | 'no' | 'clear' | 'none';

export interface FactAnswerOverrides {
  continued: boolean;
  /** 감량 또는 중단 후 호전 여부(한국형 2번 기준). */
  dechallenge: TriAnswerOverride;
  /** 완전 중단 후 호전 여부(Naranjo 3번 기준). 생략 시 구버전 호출 호환으로 dechallenge를 따른다. */
  discontinuation?: TriAnswerOverride;
  /** 감량 후 호전 여부(Naranjo 8번 기준). */
  doseReduction?: TriAnswerOverride;
  rechallenge: TriAnswerOverride;
  alternativeCause: { nonDrug: boolean; concom: boolean } | 'clear' | 'none';
}

export interface DerivedFactBundle {
  /** 규칙 전용 평가 및 비교·안내에 쓰는 전체 사실(자유서술 추론 포함). */
  facts: ClinicalFactsPayload;
  /** AI 보호 경로(점수 강제 변경·WHO 차단·V5 오류·KAERS 치명 경고)에 쓰는 표·답변·잠금 기준 사실. */
  authoritativeFacts: ClinicalFactsPayload;
  /** 명시적 평가자 답변 우선 판정에 쓰는 출처 맵. */
  sources: ClinicalFactSources;
}

export const NO_ANSWER_OVERRIDES: FactAnswerOverrides = {
  continued: false,
  dechallenge: 'none',
  discontinuation: 'none',
  doseReduction: 'none',
  rechallenge: 'none',
  alternativeCause: 'none',
};

export const UNKNOWN_FACT_SOURCES: ClinicalFactSources = {
  dechallenge: 'unknown',
  concom: 'unknown',
  nonDrug: 'unknown',
};

function effectiveDiscontinuationOverride(overrides: FactAnswerOverrides): TriAnswerOverride {
  return overrides.discontinuation !== undefined ? overrides.discontinuation : overrides.dechallenge;
}

/**
 * 평가자의 확인 질문 답변이 점수를 하나로 정하는 문항만 고르는 단일 결정 지점.
 * 계속 투여·모름·보류·감량 단독의 N3는 아무것도 덮어쓰지 않는다.
 */
export function resolveAnsweredChecklistScores(
  kind: 'kor' | 'naranjo',
  overrides: FactAnswerOverrides,
): Map<number, { score: number; note: string; syncNoteOnSameScore?: boolean }> {
  const scores = new Map<number, { score: number; note: string; syncNoteOnSameScore?: boolean }>();
  const { dechallenge, rechallenge, alternativeCause: alt, continued, doseReduction = 'none' } = overrides;
  const disc = effectiveDiscontinuationOverride(overrides);
  if (kind === 'kor') {
    if (!continued && dechallenge === 'yes') {
      const resolved = disc !== 'yes' && doseReduction === 'yes'
        ? { score: 3, note: '평가자 답변 반영 (감량 후 호전)', syncNoteOnSameScore: true }
        : disc === 'yes' && doseReduction === 'yes'
          ? { score: 3, note: '평가자 답변 반영 (감량·중단 후 호전)', syncNoteOnSameScore: true }
          : disc === 'yes'
            ? { score: 3, note: '평가자 답변 반영 (중단 후 호전)', syncNoteOnSameScore: true }
            : { score: 3, note: '평가자 답변 반영' };
      scores.set(2, resolved);
    } else if (!continued && dechallenge === 'no') {
      const resolved = disc === 'no' && doseReduction === 'no'
        ? { score: -2, note: '평가자 답변 반영 (감량·중단 후 호전 없음)', syncNoteOnSameScore: true }
        : disc === 'no'
          ? { score: -2, note: '평가자 답변 반영 (중단 후 호전 없음)', syncNoteOnSameScore: true }
          : doseReduction === 'no'
            ? { score: -2, note: '평가자 답변 반영 (감량 후 호전 없음)', syncNoteOnSameScore: true }
            : { score: -2, note: '평가자 답변 반영' };
      scores.set(2, resolved);
    }
    if (rechallenge === 'yes') scores.set(7, { score: 3, note: '평가자 답변 반영' });
    if (rechallenge === 'no') scores.set(7, { score: -2, note: '평가자 답변 반영' });
    if (typeof alt === 'object') {
      if (alt.concom) scores.set(4, { score: -3, note: '평가자 답변 반영' });
      if (alt.nonDrug) scores.set(5, { score: -1, note: '평가자 답변 반영' });
      if (!alt.concom && !alt.nonDrug) {
        scores.set(4, { score: 2, note: '평가자 답변 반영' });
        scores.set(5, { score: 1, note: '평가자 답변 반영' });
      }
    }
  } else {
    // N3(중단/길항제)와 N8(용량/속도)는 독립 근거가 공존할 수 있으므로 부정 답변으로 0점 덮어쓰지 않는다.
    if (!continued && disc === 'yes') scores.set(3, { score: 1, note: '평가자 답변 반영' });
    if (!continued && doseReduction === 'yes') scores.set(8, { score: 1, note: '평가자 답변 반영 (감량 후 호전)' });
    if (rechallenge === 'yes') scores.set(4, { score: 2, note: '평가자 답변 반영' });
    if (rechallenge === 'no') scores.set(4, { score: -1, note: '평가자 답변 반영' });
    if (typeof alt === 'object') {
      if (alt.concom || alt.nonDrug) scores.set(5, { score: -1, note: '평가자 답변 반영' });
      else scores.set(5, { score: 2, note: '평가자 답변 반영' });
    }
  }
  return scores;
}

/**
 * 구조화된 평가자 답변과 AI/비잠금 문항 점수 간 상충을 자유서술 파싱 없이 식별한다.
 * 독립 근거 가능성(특이 길항제·증량 악화·감량 호전)이 있는 문항은 점수를 덮어쓰지 않고
 * 확인·정정 가능한 상충으로 반환한다.
 */
export function resolveChecklistAnswerConflicts(
  kind: 'kor' | 'naranjo',
  items: readonly CausalityChecklistItem[] | undefined,
  overrides: FactAnswerOverrides,
): ChecklistAnswerConflict[] {
  if (!items?.length || overrides.continued) return [];
  const disc = effectiveDiscontinuationOverride(overrides);
  const red = overrides.doseReduction ?? 'none';
  const conflicts: ChecklistAnswerConflict[] = [];
  for (const item of items) {
    if (item.locked || item.unanswered || item.score <= 0) continue;
    const slot = resolveChecklistSlot(item.label, kind);
    if (kind === 'naranjo' && slot === 3 && disc === 'no') {
      conflicts.push({
        kind,
        slot,
        answerSummary: '중단 후 호전 없음',
        correctionScore: 0,
        correctionState: 'no',
        correctionNote: '평가자 답변 반영 (중단 후 호전 없음)',
        keepScore: item.score,
        keepState: item.state,
        message: 'Naranjo 3번(+1) 근거와 평가자 답변(중단 후 호전 없음) 상충 — 중단 근거만이면 0점으로 정정, 특이 길항제 근거가 있으면 유지',
      });
    } else if (kind === 'naranjo' && slot === 8 && red === 'no') {
      conflicts.push({
        kind,
        slot,
        answerSummary: '감량 후 호전 없음',
        correctionScore: 0,
        correctionState: 'no',
        correctionNote: '평가자 답변 반영 (감량 후 호전 없음)',
        keepScore: item.score,
        keepState: item.state,
        message: 'Naranjo 8번(+1) 근거와 평가자 답변(감량 후 호전 없음) 상충 — 감량 근거만이면 0점으로 정정, 증량 악화 근거가 있으면 유지',
      });
    } else if (kind === 'kor' && slot === 2 && overrides.dechallenge === 'clear' && red === 'yes' && disc === 'no') {
      conflicts.push({
        kind,
        slot,
        answerSummary: '감량 후 호전 있음 · 중단 후 호전 없음',
        correctionScore: -2,
        correctionState: 'no',
        correctionNote: '평가자 답변 반영 (중단 후 호전 없음)',
        keepScore: 3,
        keepState: 'ok',
        keepNote: '평가자 답변 반영 (감량 후 호전 · 중단 후 호전 없음)',
        message: '한국형 2번(+3) 근거와 평가자 답변(감량 후 호전 · 중단 후 호전 없음) 상충 — 평가창에서 사유·점수 확인 필요',
      });
    }
  }
  return conflicts;
}

/**
 * 명시적 평가자 확인 질문 답변을 사실 객체에 적용하는 단일 경로.
 * 결론이 나지 않은 질문(`clear`)은 등급을 올릴 근거를 없애도, 이미 기록된 낮출 근거는 없애지 않는다.
 */
export function applyFactAnswerOverrides<
  T extends {
    dechallengeImproved?: boolean | null;
    discontinuationImproved?: boolean | null;
    doseDependent?: boolean | null;
    rechallengeRecurred?: boolean | null;
    nonDrugExplain?: boolean | null;
    concomCanExplain?: boolean | null;
  },
>(facts: T, overrides: FactAnswerOverrides): T {
  const disc = effectiveDiscontinuationOverride(overrides);
  const red = overrides.doseReduction ?? 'none';
  if (
    !overrides.continued
    && overrides.dechallenge === 'none'
    && disc === 'none'
    && red === 'none'
    && overrides.rechallenge === 'none'
    && overrides.alternativeCause === 'none'
  ) {
    return facts;
  }
  const next = { ...facts };
  if (overrides.continued) {
    next.dechallengeImproved = null;
    if ('discontinuationImproved' in next) next.discontinuationImproved = null;
  } else {
    if (overrides.dechallenge === 'clear') {
      next.dechallengeImproved = next.dechallengeImproved === false ? false : null;
    } else if (overrides.dechallenge !== 'none') {
      next.dechallengeImproved = overrides.dechallenge === 'yes';
    }
    if ('discontinuationImproved' in next) {
      if (disc === 'clear') {
        next.discontinuationImproved = next.discontinuationImproved === false ? false : null;
      } else if (disc !== 'none') {
        next.discontinuationImproved = disc === 'yes';
      }
    }
    if ('doseDependent' in next) {
      if (red === 'clear') {
        next.doseDependent = next.doseDependent === false ? false : null;
      } else if (red !== 'none') {
        next.doseDependent = red === 'yes';
      }
    }
  }
  if (overrides.rechallenge === 'clear') {
    next.rechallengeRecurred = next.rechallengeRecurred === false ? false : null;
  } else if (overrides.rechallenge !== 'none') {
    next.rechallengeRecurred = overrides.rechallenge === 'yes';
  }
  if (overrides.alternativeCause === 'clear') {
    next.nonDrugExplain = next.nonDrugExplain || null;
    next.concomCanExplain = next.concomCanExplain || null;
  } else if (overrides.alternativeCause !== 'none') {
    next.nonDrugExplain = overrides.alternativeCause.nonDrug;
    next.concomCanExplain = overrides.alternativeCause.concom;
  }
  return next;
}

/**
 * 표의 실제 투여·발현 날짜/시각만 비교한다.
 * 본문 전언, 관찰 메모, 서술형 시간관계, 빈 본문은 평가불가·강제 변경으로 쓰지 않고 보완 가능 공백으로 둔다.
 * 같은 날 시각 역전의 선행 노출·악화·충돌 보호 가드는 그대로 유지한다.
 */
export function deriveAuthoritativeTemporalEvidence(
  suspectDates: readonly string[],
  adrDates: readonly string[],
  detail: string,
  pairContext?: SameDayPairContext,
): TemporalEvidenceResult {
  const table = evaluateTableDates(suspectDates, adrDates);
  if (table.hasValidAfterOrSame) return { temporalOk: true, temporalState: 'plausible_dated' };
  if (table.hasDiffDayInvalidBefore) return { temporalOk: false, temporalState: 'contradictory' };
  if (table.hasSameDayInvalidBefore) {
    return hasPriorExposureOrAggravationOrConflict(detail, pairContext)
      ? { temporalOk: null, temporalState: 'missing_supplementable' }
      : { temporalOk: false, temporalState: 'contradictory' };
  }
  return { temporalOk: null, temporalState: 'missing_supplementable' };
}

/**
 * 규칙용 전체 사실(baseFullFacts)과 표/답변/잠금 근거를 구분해
 * 비교용 `facts`, AI 보호용 `authoritativeFacts`, 출처 맵 `sources`를 함께 만든다.
 * 표의 미회복은 AI 차단 근거로 쓰지 않고(P1), 평가자 명시 답변만 `authoritativeFacts`에 반영한다.
 */
export function buildFactBundle(params: {
  baseFullFacts: ClinicalFactsPayload;
  tableTemporal: TemporalEvidenceResult;
  overrides: FactAnswerOverrides;
  lockedSpecificTestPositive?: boolean;
  authOverrides?: Partial<Pick<ClinicalFactsPayload, 'rechallengeRecurred' | 'specificTestPositive'>>;
}): DerivedFactBundle {
  const {
    baseFullFacts,
    tableTemporal,
    overrides,
    lockedSpecificTestPositive = false,
    authOverrides,
  } = params;

  const fullFacts = applyFactAnswerOverrides(baseFullFacts, overrides);
  const authoritativeFacts = applyFactAnswerOverrides(
    {
      ...baseFullFacts,
      ...authOverrides,
      temporalOk: tableTemporal.temporalOk,
      temporalState: tableTemporal.temporalState,
      dechallengeImproved: null,
      discontinuationImproved: null,
      doseDependent: null,
      concomCanExplain: null,
      nonDrugExplain: null,
    },
    overrides,
  );
  const altSource = (fallback: boolean | null): FactEvidenceSource =>
    overrides.alternativeCause === 'clear'
      ? 'unknown'
      : overrides.alternativeCause !== 'none'
        ? 'user_answer'
        : fallback !== null ? 'narrative' : 'unknown';
  const sources: ClinicalFactSources = {
    dechallenge: overrides.continued || overrides.dechallenge === 'yes' || overrides.dechallenge === 'no'
      ? 'user_answer'
      : overrides.dechallenge === 'clear'
        ? 'unknown'
        : baseFullFacts.dechallengeImproved !== null ? 'narrative' : 'unknown',
    concom: altSource(baseFullFacts.concomCanExplain),
    nonDrug: altSource(baseFullFacts.nonDrugExplain),
  };

  if (lockedSpecificTestPositive) {
    fullFacts.specificTestPositive = true;
    authoritativeFacts.specificTestPositive = true;
  }

  return { facts: fullFacts, authoritativeFacts, sources };
}
