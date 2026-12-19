import type { ClinicalFactsPayload } from '../../services/tauri/clinical';
import type { AdrCase, EditQuestionItem, PairEval } from '../../types/adr';
import type { buildTemporalWhatIfMatrix } from '../causalityRules';

export type VerifierCode = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';

export interface VerificationViolation {
  code: VerifierCode;
  severity: 'error' | 'warning';
  message: string;
  rowKey?: string;
  spanId?: string;
  pairKey?: string;
  sentence?: string;
  details?: Record<string, unknown>;
}

export interface VerificationResult {
  code: VerifierCode;
  ok: boolean;
  violations: VerificationViolation[];
  warnings: string[];
}

export interface SpanRefLike {
  spanId?: string;
  span_id?: string;
  quote?: string;
}

export interface SpanLike {
  spanId?: string;
  span_id?: string;
  rawExcerpt?: string;
  raw_excerpt?: string;
  charStart?: number;
  charEnd?: number;
  char_start?: number;
  char_end?: number;
  sectionKind?: string;
  section_kind?: string;
  docType?: string;
  doc_type?: string;
}

export interface AnnotationLike {
  spanId?: string;
  span_id?: string;
  polarity?: string;
  temporality?: string;
  adminStatus?: string;
  admin_status?: string;
  experiencer?: string;
  riskSignals?: string[];
}

export interface RowWithSpans {
  drug?: string;
  term?: string;
  meddra?: string;
  meddraCode?: string;
  evidenceSpans?: SpanRefLike[];
  spanIds?: string[];
  spanId?: string;
  spanRefs?: SpanRefLike[];
  startDate?: string;
  endDate?: string;
  timeNote?: string;
  startTime?: string;
  outcome?: string;
  sae?: string;
}

export interface ComparisonCard {
  kind: 'llm_vs_rule';
  scope: string;
  llmGrade: string;
  ruleGrade: string;
  llmSpans: string[];
  missingCriteria: string[];
  whatIf: ReturnType<typeof buildTemporalWhatIfMatrix>;
  actionable: 'choose';
}

export interface Tier1AuditInput {
  facts: ClinicalFactsPayload;
  ruleWho?: string;
  aiWho?: string;
  ruleEval?: { who: string };
  aiEval?: { who: string };
  opinion?: string;
  policy?: 'clinical' | 'strict';
  /** 원문·표에 회복/호전 단서가 있는지(중단 후 호전 미상이어도 AI Probable을 허용). */
  hasRecoveryEvidence?: boolean;
}

export interface Tier1AuditResult extends VerificationResult {
  cards: ComparisonCard[];
}

export interface ParityConflict {
  pairKey: string;
  term: string;
  drug: string;
  field: 'who' | 'kor' | 'naranjo' | 'severity' | 'outcome';
  found: string;
  expected: string;
  sentence: string;
}

export interface ParityInput {
  adrRows?: readonly RowWithSpans[];
  suspectRows?: readonly RowWithSpans[];
  concomRows?: readonly RowWithSpans[];
  opinion?: string;
  detail?: string;
  pairEvals?: readonly PairEval[];
}

export interface ParityResult extends VerificationResult {
  conflicts: ParityConflict[];
}

export interface CitationBadge {
  id: string;
  kind: 'pmid' | 'doi';
  status: '확인됨' | '불일치' | '확인 불가' | '미존재';
  label: string;
}

export interface LiteratureAuditInput {
  opinion?: string;
  detail?: string;
  evidence?: ReadonlyArray<{ quote?: string; url?: string; sourceLabel?: string; source_label?: string; drug?: string }>;
  citationAudits?: ReadonlyArray<{ raw: string; status: string; reason?: string }>;
  adrRows?: ReadonlyArray<{ term?: string; meddra?: string }>;
  suspectRows?: ReadonlyArray<{ drug?: string; meddraCode?: string }>;
  concomRows?: ReadonlyArray<{ drug?: string; meddraCode?: string }>;
  meddraDictionary?: MeddraDictionarySnapshot;
}

export interface LiteratureAuditResult extends VerificationResult {
  badges: CitationBadge[];
}

export interface MeddraDictionaryEntryLike {
  code: string;
  term?: string;
  currency?: string;
}

export interface MeddraDictionarySnapshot {
  loaded: boolean;
  entries: readonly MeddraDictionaryEntryLike[];
  failedCodes?: readonly string[];
}

export interface CrossVerificationInput {
  caseData?: AdrCase;
  facts?: ClinicalFactsPayload;
  spans?: readonly SpanLike[];
  annotations?: readonly AnnotationLike[];
  opinion?: string;
  detail?: string;
  evidence?: LiteratureAuditInput['evidence'];
  pairEvals?: readonly import('../../types/adr').PairEval[];
  meddraDictionary?: MeddraDictionarySnapshot;
  ruleEval?: { who: string };
  aiEval?: { who: string };
  policy?: 'clinical' | 'strict';
  hasRecoveryEvidence?: boolean;
  parsedRows?: {
    adrRows?: readonly RowWithSpans[];
    suspectRows?: readonly RowWithSpans[];
    concomRows?: readonly RowWithSpans[];
  };
}

export interface CrossVerificationOutput {
  ok: boolean;
  results: VerificationResult[];
  violations: VerificationViolation[];
  cards: ComparisonCard[];
  isolatedRowKeys: string[];
  questions: EditQuestionItem[];
  badges: CitationBadge[];
  needsTargetedRepair: boolean;
}
