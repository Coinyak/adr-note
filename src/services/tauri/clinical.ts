import type { CausalityChecklistItem, ExistingLockedItems, PolicyMode } from '../../types/adr';
import { isTauriEnv, tauriInvoke } from './core';

export type TemporalEvidenceState =
  | 'plausible_dated'
  | 'plausible_narrative'
  | 'plausible_window_only'
  | 'contradictory'
  | 'missing_supplementable'
  | 'missing_unverifiable';

export type DataSufficiency = 'sufficient' | 'partial_temporal_gap' | 'insufficient';

/**
 * 약물상호작용 기여 축. 병용약이 단독 원인이 아니라 의심약 반응의
 * 조건을 만든 경우를 `concomCanExplain`(단독 설명 가능)과 구분한다.
 * - `known`: 허가사항·문헌 근거로 확인된 상호작용. 병용약 단독 설명 불가와 동일 취급.
 * - `suspected`: 원문·비고에 상호작용 기여 서술만 있음. 감점만 중립화하고 가점은 없음.
 * - `none`/미지정: 기존 동작.
 */
export type InteractionContribution = 'none' | 'suspected' | 'known';

export interface ClinicalFactsPayload {
  temporalOk: boolean | null;
  /** Optional for backward compatibility; resolves from temporalOk when omitted. */
  temporalState?: TemporalEvidenceState;
  dechallengeImproved: boolean | null;
  priorExposureAdr: boolean | null;
  concomCanExplain: boolean | null;
  /** Optional for backward compatibility; omitted means 'none'. */
  interactionContribution?: InteractionContribution;
  nonDrugExplain: boolean | null;
  labelStatus: string;
  rechallengeRecurred: boolean | null;
  specificTestPositive: boolean | null;
  placeboRecurred: boolean | null;
  toxicLevelDetected: boolean | null;
  doseDependent: boolean | null;
  objectiveEvidence: boolean;
  delayedAfterStop: boolean;
  firstDoseIrr: boolean;
  ctcaeGrade: number;
  saeHospitalization: boolean;
  saeMedicallyImportant: boolean;
}

export interface CausalityEvaluationResult {
  policy: string;
  whoGrade: string;
  korScore: number;
  korGrade: string;
  korItems?: CausalityChecklistItem[];
  naranjoScore: number;
  naranjoGrade: string;
  naranjoItems?: CausalityChecklistItem[];
  ctcaeSummary: string;
  emrLabelAdvice: string;
  temporalState?: string;
  dataSufficiency?: DataSufficiency;
}

export async function evaluateCausalitySafe(
  facts: ClinicalFactsPayload,
  policy: PolicyMode,
  existingLocked?: ExistingLockedItems | null,
): Promise<CausalityEvaluationResult | null> {
  if (!isTauriEnv()) return null;
  const lockedItems = existingLocked
    ? {
        korItems: (existingLocked.korItems ?? []).filter((item) => item.locked),
        naranjoItems: (existingLocked.naranjoItems ?? []).filter((item) => item.locked),
      }
    : null;
  return tauriInvoke<CausalityEvaluationResult>('evaluate_causality_cmd', {
    facts,
    policy,
    existingLocked: lockedItems,
  });
}
