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

export interface ClinicalFactsPayload {
  temporalOk: boolean | null;
  /** Optional for backward compatibility; resolves from temporalOk when omitted. */
  temporalState?: TemporalEvidenceState;
  /** 감량 또는 중단 후 호전(한국형 2번). */
  dechallengeImproved: boolean | null;
  /** 완전 중단 후 호전(Naranjo 3번). 생략된 구버전 요청은 `dechallengeImproved`를 따른다. */
  discontinuationImproved?: boolean | null;
  priorExposureAdr: boolean | null;
  concomCanExplain: boolean | null;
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
        korItems: (existingLocked.korItems ?? []).filter((item) => item.locked && !item.unanswered),
        naranjoItems: (existingLocked.naranjoItems ?? []).filter((item) => item.locked && !item.unanswered),
      }
    : null;
  return tauriInvoke<CausalityEvaluationResult>('evaluate_causality_cmd', {
    facts,
    policy,
    existingLocked: lockedItems,
  });
}
