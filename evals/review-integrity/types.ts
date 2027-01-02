import type { AdrCase, CausalityChecklistItem, PairEval } from '../../src/types/adr';

export type ExpectedRoleMode = 'suspect_only' | 'suspect_or_linked_concom';

export interface ExpectedDrugFact {
  name: string;
  aliases?: string[];
  roleMode: ExpectedRoleMode;
  forbidStartDate?: boolean;
  expectedStartDate?: string;
  expectedEndDate?: string;
  forbidEndDate?: boolean;
  /** 동일 약물이 1차 중단 뒤 재투여되어 복수 행(초기 기간 + 미종료 재투여 행)으로 표현될 수 있음. */
  multiCourseRechallenge?: boolean;
  expectedAction?: string;
}

export interface ExpectedEventFact {
  term: string;
  aliases?: string[];
  expectedOnset?: string;
  forbidOnset?: boolean;
  expectedEndDate?: string;
  forbidEndDate?: boolean;
  expectedOutcome?: string;
  expectedSae?: 'serious' | 'non-serious' | 'unknown';
}

export interface ExpectedPair {
  /** expectedDrugs의 name */
  drug: string;
  /** expectedEvents의 term */
  event: string;
}

export interface ReviewIntegrityCaseSpec {
  id: string;
  pairGroup: string;
  riskCategory: string;
  variant: 'short' | 'long';
  source: string;
  /** If true, case expects NO ADR event row and NO graded symptom pair. */
  expectNoEvent?: boolean;
  /** If true, empty opinion is a major failure (default: !expectNoEvent). */
  requireOpinion?: boolean;
  expectedDrugs: ExpectedDrugFact[];
  expectedEvents: ExpectedEventFact[];
  /** 평가해야 하는 쌍. 생략하면 기대 약물 × 기대 이상반응 전부이며, 무관·미확인 조합은 빼고 적는다. */
  expectedPairs?: ExpectedPair[];
  allowedWho?: string[];
  forbiddenWho?: string[];
  /** 자동 채점에 사용하지 않는 약사 검토용 임상 유의점(정규식 확정 금지). */
  clinicalReviewNotes?: string[];
  /** Require korItems/naranjoItems to be complete if provided (no unanswered items). */
  requireCompleteScales?: boolean;
  basis: string;
}

export type ReviewIntegrityFindingCode =
  | 'opinion_blank'
  | 'missing_drug'
  | 'drug_role_mismatch'
  | 'drug_link_missing'
  | 'missing_event'
  | 'unexpected_event'
  | 'forbidden_start_date'
  | 'date_mismatch'
  | 'action_mismatch'
  | 'outcome_mismatch'
  | 'sae_mismatch'
  | 'who_out_of_range'
  | 'who_forbidden'
  | 'table_opinion_who_mismatch'
  | 'incomplete_scale'
  | 'invalid_scale_score'
  | 'missing_pair'
  | 'format_error';

export type CheckStatus = 'pass' | 'fail' | 'unverified' | 'not_applicable' | 'tech_error';
export type AutomatedVerdict = 'pass' | 'fail' | 'unverified';
export type ClinicalReviewStatus = 'not_required' | 'pending_review';
export type ScoreScope = 'full' | 'table_only' | 'judgment_only';

export type PipelineStageKind =
  | 'map'
  | 'stepA_extract'
  | 'stepC_opinion'
  | 'stepC_retry'
  | 'repair'
  | 'recheck'
  | 'opinionFix'
  | 'opinionRecovery'
  | 'single_primary'
  | 'single_retry'
  | 'single_fallback'
  | 'unknown';

export interface ReviewIntegrityFinding {
  code: ReviewIntegrityFindingCode;
  severity: 'critical' | 'major' | 'minor';
  targetKey: string;
  detail: string;
}

export interface ReviewIntegrityCheck {
  code: ReviewIntegrityFindingCode;
  targetKey: string;
  status: CheckStatus;
  severity: 'critical' | 'major' | 'minor';
  required: boolean;
  detail: string;
}

export type FindingStageTransition =
  | 'first_only'
  | 'persisted'
  | 'introduced_later'
  | 'final_only_unrecorded_first'
  | 'unverified_first'
  | 'unverified_final';

export interface ReviewIntegrityStageFinding {
  code: ReviewIntegrityFindingCode;
  severity: ReviewIntegrityFinding['severity'];
  targetKey: string;
  transition: FindingStageTransition;
  detail: string;
}

export interface ReviewIntegrityEditTarget {
  targetKey: string;
  severity: ReviewIntegrityFinding['severity'];
  codes: ReviewIntegrityFindingCode[];
  details: string[];
}

export interface StageTransitionCounts {
  failToPass: number;
  failToFail: number;
  passToFail: number;
  passToPass: number;
  unverified: number;
  notApplicable: number;
  techError: number;
}

export interface StageComparisonMetrics {
  counts: StageTransitionCounts;
  comparableInitiallyWrong: number;
  comparableInitiallyCorrect: number;
  improvementRate: number | null;
  degradationRate: number | null;
}

export interface ReviewIntegrityStageResult {
  caseId: string;
  scope: ScoreScope;
  firstStageRecorded: boolean;
  firstScore: ReviewIntegrityScoreResult | null;
  finalScore: ReviewIntegrityScoreResult;
  stageFindings: ReviewIntegrityStageFinding[];
  /** 최초·최종 모든 비교 가능 체크 기준(규칙 단위) 직접 집계. */
  ruleMetrics: StageComparisonMetrics | null;
  /** WHO 중복 등을 합친 고유 사용자 수정 대상 단위 직접 집계. */
  editTargetMetrics: StageComparisonMetrics | null;
}

export interface ReviewIntegrityScoreResult {
  caseId: string;
  scope: ScoreScope;
  automatedStatus: AutomatedVerdict;
  techError?: string | null;
  pass: boolean;
  criticalCount: number;
  majorCount: number;
  minorCount: number;
  unverifiedCount: number;
  unverifiedCodes: string[];
  clinicalReviewStatus: ClinicalReviewStatus;
  opinionBlank: boolean;
  tableOpinionMismatch: boolean;
  incompleteScale: boolean;
  findings: ReviewIntegrityFinding[];
  /** 같은 대상·필드의 중복 규칙 실패(예: who_out_of_range + who_forbidden)를 한 번만 센 목록. */
  editTargets: ReviewIntegrityEditTarget[];
  distinctEditTargetCount: number;
  checks: ReviewIntegrityCheck[];
}

export type EvalPairSnapshot = Partial<PairEval> & {
  korItems?: readonly CausalityChecklistItem[];
  naranjoItems?: readonly CausalityChecklistItem[];
};

export interface ReviewIntegrityOutput {
  opinion: string;
  suspectRows: AdrCase['suspectRows'];
  concomRows: AdrCase['concomRows'];
  adrRows: AdrCase['adrRows'];
  evalSummary: {
    who?: string;
    kor?: string;
    naranjo?: string;
    pairEvals?: ReadonlyArray<EvalPairSnapshot>;
  };
}

/**
 * 부분 관측 산출물. `undefined`는 해당 필드가 아티팩트에 기록되지 않음(-> unverified),
 * 빈 문자열 `""`이나 빈 배열 `[]`은 명시적으로 빈 값을 출력함(-> 실제 채점)을 구분한다.
 */
export interface PartialReviewIntegrityOutput {
  opinion?: string;
  suspectRows?: AdrCase['suspectRows'];
  concomRows?: AdrCase['concomRows'];
  adrRows?: AdrCase['adrRows'];
  evalSummary?: {
    who?: string;
    kor?: string;
    naranjo?: string;
    pairEvals?: ReadonlyArray<EvalPairSnapshot>;
  };
}
