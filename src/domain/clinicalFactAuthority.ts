import type { ClinicalFactsPayload } from '../services/tauri/clinical';
import { hasPriorExposureOrAggravationOrConflict, type SameDayPairContext } from './temporalCompare';
import { evaluateTableDates, type TemporalEvidenceResult } from './temporalFacts';

export type FactEvidenceSource = 'narrative' | 'user_answer' | 'unknown';

export interface ClinicalFactSources {
  dechallenge: FactEvidenceSource;
  concom: FactEvidenceSource;
  nonDrug: FactEvidenceSource;
}

export interface FactAnswerOverrides {
  continued: boolean;
  dechallenge: 'yes' | 'no' | 'clear' | 'none';
  rechallenge: 'yes' | 'no' | 'clear' | 'none';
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
  rechallenge: 'none',
  alternativeCause: 'none',
};

export const UNKNOWN_FACT_SOURCES: ClinicalFactSources = {
  dechallenge: 'unknown',
  concom: 'unknown',
  nonDrug: 'unknown',
};

/**
 * 명시적 평가자 확인 질문 답변을 사실 객체에 적용하는 단일 경로.
 * 결론이 나지 않은 질문(`clear`)은 등급을 올릴 근거를 없애도, 이미 기록된 낮출 근거는 없애지 않는다.
 */
export function applyFactAnswerOverrides<
  T extends {
    dechallengeImproved?: boolean | null;
    rechallengeRecurred?: boolean | null;
    nonDrugExplain?: boolean | null;
    concomCanExplain?: boolean | null;
  },
>(facts: T, overrides: FactAnswerOverrides): T {
  if (
    !overrides.continued
    && overrides.dechallenge === 'none'
    && overrides.rechallenge === 'none'
    && overrides.alternativeCause === 'none'
  ) {
    return facts;
  }
  const next = { ...facts };
  if (overrides.continued) {
    next.dechallengeImproved = null;
  } else if (overrides.dechallenge === 'clear') {
    next.dechallengeImproved = next.dechallengeImproved === false ? false : null;
  } else if (overrides.dechallenge !== 'none') {
    next.dechallengeImproved = overrides.dechallenge === 'yes';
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
