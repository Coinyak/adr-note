import type { EmrIndexStats, EmrSpanEvidenceRef, EmrSpanSearchHit } from './emrIndex';
import type {
  ClarificationFact,
  EditQuestionItem,
  EvalSummary,
  QuestionsStatus,
  StructuredProposal,
} from './evaluation';
import type { ReportConfig, WritingFormat } from './settings';

export * from './llm';
export * from './evaluation';
export * from './settings';

export type WorkflowStep = 1 | 2 | 3;
export type DeskTheme = 'clean' | 'warm' | 'sage';
export type AiAuraStyle = 'mist' | 'shards' | 'wave' | 'off';
export type AiAuraIntensity = 'subtle' | 'vivid';
export type OriginTransitionStyle = 'deck' | 'peel' | 'slide' | 'lift' | 'hinge';

export interface UiSettings {
  aiAuraStyle: AiAuraStyle;
  aiAuraIntensity: AiAuraIntensity;
  originTransition: OriginTransitionStyle;
}
export type ChatScope = 'ask' | 'write' | 'edit' | 'review';

export type DocFont = 'gothic' | 'myeongjo' | 'nanum' | 'mono';

export type ChatChoiceId =
  | 'summary'
  | 'draft'
  | 'adopt_emr_edit'
  | 'adopt_emr_write'
  | 'rule_save'
  | 'rule_cancel'
  | 'rule_answer'
  | 'custom';

export interface ChatChoiceOption {
  id: ChatChoiceId;
  label: string;
  request?: string;
}

export interface ChatChoicePrompt {
  question: string;
  originalRequest: string;
  attachmentLabels: string[];
  options: ChatChoiceOption[];
  resolvedOptionId?: ChatChoiceId;
  resolvedRequest?: string;
}

export interface ChatRuleConfirmPrompt {
  caseId: string;
  text: string;
  /** 규칙으로 읽은 원래 말. 오인이면 이 말을 AI에 보내 답을 받는다. */
  sourceText: string;
  /** 이 카드가 보고서 한정 규칙을 새로 넣었는지. 취소할 때 이 카드가 넣은 규칙만 뺀다. */
  addedRule?: boolean;
  reportText?: string;
  promotedFromReport?: boolean;
  remainingRequest?: string;
  status: 'pending' | 'applied' | 'cancelled';
}

export interface ChatFieldJump {
  label: string;
  targetAriaLabel: string;
  targetTestId?: string;
}

export interface FailedLiteratureTarget {
  key: string;
  drugQuery: string;
  genericEn?: string;
  displayDrug: string;
  reactionHint?: string;
  partner?: string;
}

export interface ChatLiteratureRetry {
  caseId: string;
  failedTargets: FailedLiteratureTarget[];
  resolved?: boolean;
}

export interface ChatProposalCardItem {
  targetId: string;
  targetKind: 'fix' | 'structured';
  order: number;
  title: string;
  detail: string;
  applied?: boolean;
}

export interface ChatUndoAction {
  caseId: string;
  label: string;
  reverted?: boolean;
}

export type KaersAuditStatus = 'present' | 'partial' | 'missing';

export interface KaersAuditItem {
  id:
    | 'report_meta'
    | 'patient_id'
    | 'suspect_drug'
    | 'suspect_regimen'
    | 'adr_event'
    | 'adr_timeline_outcome'
    | 'clinical_narrative'
    | 'causality_opinion';
  code: string;
  title: string;
  required: boolean;
  status: KaersAuditStatus;
  summary: string;
  evidenceLocation: string;
  evidenceExcerpt?: string;
  jumpTarget?: ChatFieldJump;
}

export interface KaersCompletenessAudit {
  items: KaersAuditItem[];
  presentCount: number;
  partialCount: number;
  missingCount: number;
  requiredMissingCount: number;
  scorePercent: number;
}

export type MeddraChatOutcome = 'matched' | 'no-match' | 'no-terms' | 'no-index' | 'unavailable';

/** 실제 로컬 MedDRA 조회 실행 결과. 후속 질문과 실패 안내가 AI 추측이 아니라 이 기록을 근거로 답하게 한다. */
export interface MeddraChatRecord {
  outcome: MeddraChatOutcome;
  terms: string[];
  fromCurrentCase?: boolean;
  items?: Array<{ input: string; matched: boolean }>;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'ai';
  text: string;
  meta: string;
  attachmentLabels?: string[];
  choicePrompt?: ChatChoicePrompt;
  ruleConfirm?: ChatRuleConfirmPrompt;
  fieldJumps?: ChatFieldJump[];
  literatureRetry?: ChatLiteratureRetry;
  medicalSources?: Array<{ label: string; url?: string }>;
  proposalCards?: ChatProposalCardItem[];
  undoAction?: ChatUndoAction;
  meddraLookup?: MeddraChatRecord;
  meddraTable?: import('./meddra').MeddraChatTable;
  /** 채팅·리뷰 중 접힌 원문을 온디맨드로 재조회한 스팬 목록. */
  emrRepullHits?: EmrSpanSearchHit[];
  /** Exact rule/context block sent to the model for this answer. */
  contextSnapshot?: string;
}

export interface ChatThread {
  id: string;
  caseId?: string;
  parentThreadId?: string;
  sourceMessageId?: string;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface ChatSendOptions {
  clarificationJudgment?: boolean;
  editedMessageId?: string;
  choiceMessageId?: string;
  choiceId?: ChatChoiceId;
  emrCandidateText?: string;
  structuredContext?: ChatStructuredContext;
  /** 공통 규칙 승인 뒤 남은 요청을 이어서 실행할 때 승인 시점의 설정. 다른 요청으로 넘어가지 않게 인자로 전달한다. */
  approvedRuleConfig?: ReportConfig;
}

export type ChatContextAction =
  | 'explain_reasoning'
  | 'previous_drug'
  | 'apply_ordinal'
  | 'undo_last_change'
  | 'style_only'
  | 'selected_scope'
  | 'exclude_condition'
  | 'alternative_drug'
  | 'humanize'
  | 'general';

export interface ChatSelectionContext {
  caseId: string;
  threadId?: string;
  source: 'title' | 'detail' | 'opinion' | 'table';
  text: string;
  start?: number;
  end?: number;
  fieldLabel?: string;
  rowKey?: string;
  capturedAt: string;
}

export interface ChatAppliedChangeContext {
  actionId: string;
  caseId: string;
  threadId?: string;
  label: string;
  summaryBefore: string;
  summaryAfter: string;
  undoAvailable: boolean;
  targetFields: string[];
  appliedAt: string;
}

export interface ChatDocumentContext {
  title: string;
  stage: WorkflowStep;
  detailLength: number;
  suspectCount: number;
  adrCount: number;
  concomCount: number;
  reviewStale: boolean;
}

/** Structured state assembled per request from the active document and conversation. */
export interface ChatStructuredContext {
  selection?: ChatSelectionContext;
  lastAppliedChange?: ChatAppliedChangeContext;
  mentionedDrugs: string[];
  mentionedConditions: string[];
  document?: ChatDocumentContext;
  threadId?: string;
}

export interface DocStyle {
  font: DocFont;
  size: number;
  lineHeight: number;
  align: 'left' | 'justify';
}

export interface MetaField {
  k: string;
  v: string;
  manual?: true;
}

export interface PatientInfoSet {
  id: string;
  name: string;
  fields: string[];
}

export interface AdrRow {
  term: string;
  meddra: string;
  meddraLabel?: string;
  startDate: string;
  endDate: string;
  timeNote: string;
  outcome: string;
  sae: string;
  action: string;
  evidenceSpans?: EmrSpanEvidenceRef[];
}

export interface SuspectRow {
  drug: string;
  kpicQuery: string;
  dose: string;
  doseNote: string;
  freq: string;
  interval: string;
  startDate: string;
  endDate: string;
  indication: string;
  meddraCode: string;
  action: string;
  rechallenge: string;
  lot: string;
  evidenceSpans?: EmrSpanEvidenceRef[];
}

export interface ConcomRow {
  drug: string;
  kpicQuery: string;
  dose: string;
  doseNote: string;
  freq: string;
  interval: string;
  startDate: string;
  endDate: string;
  indication: string;
  meddraCode: string;
  action: string;
  note: string;
  evidenceSpans?: EmrSpanEvidenceRef[];
}

export interface FixSuggestion {
  id: string;
  type: 'spell' | 'clinical';
  typeLabel: string;
  orig: string;
  sugg: string;
  desc: string;
  applied: boolean;
  dictAdded: boolean;
  appliedTo: string | null;
  offset?: number;
}

export interface LiteratureItem {
  drug: string;
  role: string;
  status: string;
  quote: string;
  sourceLabel: string;
  url: string;
}

export type CitationAuditStatus = 'ok' | 'mismatch' | 'unverified' | 'fabricated';

export interface CitationAuditItem {
  raw: string;
  kind: 'pmid' | 'doi';
  normalizedId: string;
  status: CitationAuditStatus;
  resolvedTitle?: string;
  resolvedYear?: string;
  url?: string;
  reason: string;
  checkedAt: string;
}

export interface MeddraTag {
  ko: string;
  en: string;
  code: string;
  source?: 'auto';
}

export interface TimelineEvent {
  time: string;
  role?: 'suspect' | 'concom' | 'adr';
  label: string;
  tag: string;
  pct: number;
  endPct?: number;
  single: boolean;
  adr: boolean;
  detail: string;
}

export interface OpinionParts {
  clinical: string;
  concomDiff: string;
  literature: string;
  severity: string;
  rechallenge: string;
}

export interface WritingNoteAnchor {
  text: string;
  start: number;
  before: string;
  after: string;
  unique: boolean;
}

export interface WritingNote {
  id: string;
  text: string;
  anchor?: WritingNoteAnchor;
}

export type CheckpointReason = 'ai_detail_apply' | 'ai_full_review' | 'ai_large_write' | 'manual';

export interface CaseCheckpoint {
  id: string;
  caseId: string;
  createdAt: string;
  restoredAt?: string;
  label: string;
  reason: CheckpointReason;
  snapshot: AdrCase;
}

export interface EvaluationRuleSetSnapshot {
  profileId?: string | null;
  profileName?: string;
  commonRuleIds: string[];
  caseRules: string[];
  profileRuleIds: string[];
  /** Evaluation criteria and policy actually sent with this evaluation. */
  criteria?: string;
  policy?: 'clinical' | 'strict';
  /** Common rule texts are snapshotted because ids can be edited or reused later. */
  commonRules?: { id: string; text: string }[];
  /** 충돌·범위 밖 규칙을 뺀, 실제 요청에 전달한 규칙. 없으면 이전 버전의 기록이다. */
  deliveredRules?: { scope: string; text: string }[];
  /** 실행 당시 선택한 평가 도구. 이후 설정 변경으로 과거 결과를 다시 판정하지 않는다. */
  evalTools?: ReportConfig['evalTools'];
  writingFormat?: WritingFormat;
}

export interface EvaluationPairSnapshot {
  key: string;
  term: string;
  drug: string;
  who: string;
  sae: string;
  ctcae?: string;
}

export interface EvaluationHistoryEntry {
  id: string;
  evaluatedAt: string;
  model: {
    provider: string;
    model: string;
  };
  ruleSet: EvaluationRuleSetSnapshot;
  pairs: EvaluationPairSnapshot[];
  severity: string;
  opinion: string;
  /** false면 이 실행에서 AI가 검토의견을 쓰지 않았다(이전 의견 유지·로컬 생성·보류). */
  aiOpinion?: boolean;
  reviewedHash?: string;
}

export interface AdrCase {
  id: string;
  dateSort: string;
  dateBadge: string;
  shortLabel: string;
  patientName: string;
  regNo: string;
  sexAge: string;
  dept: string;
  dx: string;
  isBlank: boolean;
  simpleWrite?: boolean;
  writeShowMeta?: boolean;
  writeShowOpinion?: boolean;
  showMeta: boolean;
  showOpinion: boolean;
  meta: MetaField[];
  suspectedDrug: string;
  severityRank: number;
  title: string;
  rawEmr: string;
  /** AI 요약·정리본이 적용된 뒤 원문 입력으로 rawEmr가 덮어써지지 않도록 잠근다. */
  rawEmrLocked?: boolean;
  emrSourceId?: string;
  emrStats?: EmrIndexStats;
  adrRows: AdrRow[];
  suspectRows: SuspectRow[];
  concomRows: ConcomRow[];
  detailTimeline?: (withReg: boolean) => string;
  detailProse?: (withReg: boolean) => string;
  opinionPartsText?: OpinionParts;
  detail: string;
  opinion: string;
  customDetailEdited?: boolean;
  customOpinionEdited?: boolean;
  fixes: FixSuggestion[];
  evalSummary: EvalSummary;
  timeline: TimelineEvent[];
  evidence: LiteratureItem[];
  citationAudits?: CitationAuditItem[];
  meddra: MeddraTag[];
  meddraReviewTerms?: import('./meddra').MeddraReviewExtractionTerm[];
  originalDetail?: string;
  writingNotes?: WritingNote[];
  lastStep?: WorkflowStep;
  /** 최초 리뷰에서 원시 EMR 상세내용 자동 정리를 한 번만 허용하기 위한 표식. */
  detailDistilledOnce?: boolean;
  reviewedAt?: string;
  reviewedHash?: string;
  lastReviewModel?: {
    provider: string;
    model: string;
  };
  reviewRuleSetLabel?: string;
  editQuestions?: string[];
  editQuestionItems?: EditQuestionItem[];
  clarificationCoverage?: { edit?: { basis: string; status: QuestionsStatus | 'offline' | 'failed' }; review?: { basis: string; requestBasis?: string; status: QuestionsStatus | 'offline' | 'failed' } };
  clarificationFacts?: ClarificationFact[];
  clarificationEnding?: { basis: string; status: 'verified' | 'unconfirmed'; gaps: string[] };
  pendingProposals?: StructuredProposal[];
  aiCausalityNote?: string;
  checkpoints?: CaseCheckpoint[];
  evaluationHistory?: EvaluationHistoryEntry[];
}
