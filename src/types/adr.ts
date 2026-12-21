import type { ExtractionPolicySettings } from './governance';
import type { EmrIndexStats, EmrSpanEvidenceRef, EmrSpanSearchHit } from './emrIndex';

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
export type PolicyMode = 'clinical' | 'strict';
export type StoredPolicyMode = PolicyMode | 'academic';
export type ChatScope = 'ask' | 'write' | 'edit' | 'review';

export type DocFont = 'gothic' | 'myeongjo' | 'nanum' | 'mono';
export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export type ChatChoiceId = 'summary' | 'draft' | 'adopt_emr_edit' | 'adopt_emr_write' | 'custom';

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

export type ProviderKind =
  | 'auto'
  | 'codexCli'
  | 'claudeCli'
  | 'antigravityCli'
  | 'geminiCli'
  | 'ollamaLocal'
  | 'ollamaCloud'
  | 'openAiApi'
  | 'anthropicApi'
  | 'geminiApi'
  | 'openRouterApi'
  | 'customOpenAi';

/** Native multi-turn history sent to API/Ollama providers and serialized for CLIs. */
export interface LlmChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmConfig {
  provider: ProviderKind;
  model: string;
  ollamaLocalUrl: string;
  ollamaCloudUrl: string;
  customBaseUrl: string;
  maskPhiForCloud: boolean;
  confirmPhiBeforeSend?: boolean;
  enabledProviders?: string[];
  visibleModels?: Record<string, string[]>;
  /** 사용자가 직접 입력해 추가한 모델. 서버 목록이 오래됐거나 비공개 배포여도 유지한다. */
  customModels?: Record<string, string[]>;
  visibleModelModes?: Record<string, 'auto' | 'manual'>;
  fallbackOrder?: string[];
  reasoningEffort?: ReasoningEffort;
}

export type PhiMaskCategory =
  | 'patient'
  | 'reporter'
  | 'rrn'
  | 'reg'
  | 'dob'
  | 'phone'
  | 'email'
  | 'address'
  | 'custom';

/** A value the case already knows is an identifier, as opposed to a manual extra word. */
export type StructuredPhiCategory = 'reg' | 'dob' | 'phone' | 'address' | 'reporter';

export interface StructuredPhiTerm {
  category: StructuredPhiCategory;
  value: string;
}

export interface PhiMaskItem {
  token: string;
  category: PhiMaskCategory | string;
  label: string;
  original: string;
  count: number;
}

export interface PhiMaskResult {
  maskedText: string;
  tokens: Record<string, string>;
  items: PhiMaskItem[];
}

export interface ProviderStatus {
  id: string;
  label: string;
  category: string;
  installed?: boolean;
  authenticated?: boolean;
  available: boolean;
  detail: string;
  models: string[];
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
  /** AI 상향 등급을 규칙 근거와 맞지 않아 보수적으로 유지했을 때의 안내. */
  gradeConflict?: string;
  korItems?: CausalityChecklistItem[];
  naranjoItems?: CausalityChecklistItem[];
}

export interface EvalSummary {
  who: string;
  kor: string;
  naranjo: string;
  ctcae: string;
  ctcaeReason?: string;
  ctcaeSource?: 'ai' | 'auto' | 'manual';
  conditions: ConditionShift[];
  kaersBox: string;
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

export interface CustomRule {
  id: string;
  text: string;
  enabled: boolean;
}

export type StyleRuleScope = 'case' | 'profile' | 'global';

export interface EvaluationProfile {
  id: string;
  name: string;
  criteria?: string;
  styleRules?: string[];
  policy: PolicyMode;
  evalTools: ReportConfig['evalTools'];
  opinionParts: ReportConfig['opinionParts'];
  ending: ReportConfig['ending'];
}

export type WritingFormat = 'timeline' | 'prose' | 'emr_extract' | 'custom';

export interface WritingSettings extends ExtractionPolicySettings {
  format: WritingFormat;
  length: 'short' | 'standard' | 'detailed';
  instructions: string;
  /** `emr_extract`에서 여러 외래 기록을 합칠지, 노이즈를 지울지, 검사 표와 정규 오더를 붙일지 정한다. */
  emrExtract?: {
    mergeVisits: boolean;
    removeNoise: boolean;
    preserveLabTables: boolean;
    attachOrders: boolean;
  };
}

export interface ReportConfig {
  sections: {
    patient: boolean;
    adr: boolean;
    detail: boolean;
    opinion: boolean;
    suspect: boolean;
    concom: boolean;
    refs: boolean;
  };
  showRegNo: boolean;
  detailStyle: 'timeline' | 'prose';
  evalTools: {
    who: boolean;
    kor: boolean;
    naranjo: boolean;
    ctcae: boolean;
  };
  opinionParts: {
    clinical: boolean;
    concomDiff: boolean;
    literature: boolean;
    causality: boolean;
    severity: boolean;
    rechallenge: boolean;
  };
  ending: 'concise' | 'polite';
  customRules: CustomRule[];
  evaluationProfiles: EvaluationProfile[];
  activeEvaluationProfileId?: string | null;
  activeEvaluationCriteria?: string;
  activeEvaluationProfileName?: string;
  activeEvaluationStyleRules?: string[];
}

export interface KopsWarning {
  orig: string;
  safe: string;
  reason: string;
}

export interface PathBCase {
  id: string;
  title: string;
  emr: string;
  detail: string;
  evalText: string;
}

export interface UserRefItem {
  id: string;
  name: string;
  role: string;
  summary: string;
}
