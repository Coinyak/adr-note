export type ClarificationStatus = 'open' | 'answered' | 'unknown' | 'deferred' | 'not_applicable' | 'reopened';
export type QuestionsStatus = 'omitted' | 'explicit_empty' | 'present' | 'partial' | 'invalid' | 'local_only';
export type ClarificationValue =
  | { kind: 'drug_action'; value: 'continued' | 'stopped' | 'reduced' }
  | { kind: 'dechallenge' | 'rechallenge'; value: 'yes' | 'no' }
  | { kind: 'alternative_cause'; value: 'disease' | 'other_drug' | 'procedure' | 'other' | 'none' };

export interface ClarificationPreview {
  target: 'detail' | 'opinion' | 'suspect' | 'concom' | 'adr' | 'patient';
  field: string;
  before: string;
  after: string;
  rowKey?: string;
}

export interface ClarificationFact {
  slot: string;
  value: string;
  source: 'recorded' | 'inferred' | 'user';
  evidence?: string;
  drug?: string;
  adr?: string;
  tags?: string[];
}

export interface EditQuestionOption {
  label: string;
  value: string;
  replaceOrig?: string;
  structuredValue?: ClarificationValue;
  preview?: ClarificationPreview;
  target?: 'suspect' | 'concom' | 'adr' | 'patient' | 'detail';
  resolution?: 'unknown' | 'not_applicable';
  focusTargetAriaLabel?: string;
}

export interface EditQuestionItem {
  id: string;
  question: string;
  reason?: string;
  options: EditQuestionOption[];
  selectedOption?: string;
  selectedOptions?: string[];
  allowMultiple?: boolean;
  resolved?: boolean;
  status?: ClarificationStatus;
  slot?: string;
  purpose?: string;
  impact?: string;
  supplemental?: boolean;
  answerValue?: ClarificationValue;
  targetDrug?: string;
  targetAdr?: string;
  evidenceQuote?: string;
  whyItMatters?: string;
  answerSource?: 'chart' | 'patient' | 'clinician' | 'evaluator' | 'user';
  supplementalQuote?: string;
  clinicalTags?: string[];
  key?: string;
  derived?: boolean;
  targetRowKind?: 'suspect' | 'adr' | 'concom';
  targetRowKey?: string;
  dateField?: 'startDate' | 'endDate';
}

export interface StructuredProposal {
  id: string;
  kind: 'title' | 'detail' | 'patient' | 'adr' | 'suspect' | 'concom' | 'causality' | 'opinion' | 'split' | 'symptomGroup';
  label: string;
  summary: string;
  payload: Record<string, unknown>;
  applied: boolean;
  rejected?: boolean;
  warning?: string;
  /** 일괄 적용에서 제외하고 사용자가 카드에서 직접 확인할 때만 처리한다. */
  confirmOnly?: boolean;
  /** 적용 직전 재검증에서 원문·인용과 달라 보류된 후보. 후보를 수정하면 해제된다. */
  blocked?: boolean;
}

export interface ConditionShift {
  term: string;
  tip: string;
  result: string;
}

export interface DoubtItem {
  id: string;
  text: string;
  resolved: boolean;
}

export type EvalCheckState = 'ok' | 'no' | 'na';

export type EvalTab = 'who' | 'kor' | 'naranjo' | 'ctcae';

export interface WhoCheckItem {
  state: EvalCheckState;
  note: string;
}

export interface CausalityChecklistItem {
  label: string;
  state: EvalCheckState;
  score: number;
  note: string;
  locked?: boolean;
  /** AI가 이 문항의 점수를 적지 않았다. score 0은 자리표시이며 AI가 준 0점이 아니다. */
  unanswered?: boolean;
  okScore?: number;
  noScore?: number;
}

/** 재평가에서 다시 계산하지 않고 보존할 수동 수정(잠금) 문항. */
export interface ExistingLockedItems {
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

export interface CtcaeGradeCheck {
  grade: number;
  label: string;
  definition: string;
  state: EvalCheckState;
  note: string;
}

export interface SaeCriterionCheck {
  label: string;
  state: EvalCheckState;
  note: string;
}

export interface PairEval {
  id: string;
  /** adrRows의 이상반응명과 같은 문자열로 연결된다. */
  term: string;
  drug: string;
  who: string;
  kor: string;
  naranjo: string;
  ctcae: string;
  sae: string;
  outcome: string;
  source?: 'ai' | 'rule';
  /** AI가 낸 WHO 등급과 앱이 공식 규칙으로 계산한 WHO 등급. 평가자가 비교해 고를 수 있게 둘 다 남긴다. */
  aiWho?: string;
  /** 앱이 등급만 다시 물어 AI가 낮춘 쌍의 처음 답. */
  aiFirstWho?: string;
  /** AI가 실제로 제출한 원요약(수동 잠금·규칙 병합 전 보존, 구문서는 미기재). */
  aiKor?: string;
  aiNaranjo?: string;
  /** AI가 실제로 제출한 비잠금 원문항(공식 배점 스냅만 적용, 필터·잠금·규칙 병합 전 보존). */
  aiKorItems?: CausalityChecklistItem[];
  aiNaranjoItems?: CausalityChecklistItem[];
  ruleWho?: string;
  /** AI 등급이 확인된 사실과 어긋나 규칙 등급을 표시했다. */
  /** 예전 저장 문서에만 있다. 지금은 AI 등급을 규칙 등급으로 바꾸지 않는다. */
  whoBlocked?: boolean;
  /** 평가자가 고른 WHO 등급. 다시 리뷰하거나 계산해도 바꾸지 않는다. */
  whoLocked?: boolean;
  /** AI 등급을 막은 이유나 앱이 확인하지 못한 기준. */
  gradeConflict?: string;
  /** WHO 잠금·도구 숨김 상태에서도 계속 노출할 척도·문항 미응답 및 표 충돌 안내(a~d). */
  scaleConflict?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
  /** 표 밖 쌍(id가 off_)을 만들 때의 표 이름들. 기존 이름이 빠지면 그 쌍은 이어 쓰지 않는다. */
  tableNames?: string;
}

export interface EvalSummary {
  who: string;
  /** 평가자가 대표 등급을 고른 때의 쌍 구성. 구성이 달라지면 고른 등급을 이어 쓰지 않는다. */
  whoLockedFor?: string;
  /** 있으면 AI 리뷰가 반영된 사례다. who는 AI가 보고서 전체에 적은 유효한 등급이고, whoFor는 그때의 쌍 구성이다(whoLockedFor와 같은 방식). */
  aiReview?: { who?: string; whoFor?: string };
  kor: string;
  naranjo: string;
  ctcae: string;
  ctcaeReason?: string;
  ctcaeSource?: 'ai' | 'auto' | 'manual';
  conditions: ConditionShift[];
  /** 예전 문서에만 있다. 화면에 쓰지 않는다. */
  kaersBox?: string;
  emrBox: string;
  doubts: DoubtItem[];
  /** 이상반응 행(또는 의심약-이상반응 쌍)별 등급. 여러 건을 한 값으로 덮지 않기 위해 쓴다. */
  pairEvals?: PairEval[];
  whoChecks?: Record<string, WhoCheckItem[]>;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
  ctcaeGrades?: CtcaeGradeCheck[];
  saeItems?: SaeCriterionCheck[];
}
